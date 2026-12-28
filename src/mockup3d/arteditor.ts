// Editor de arte 2D del Estudio 3D: capas (imagen / texto / forma) por zona
// imprimible. El estado canónico es un `ArtAreaData` por zona (JSON puro, en
// px del lienzo nativo de la zona); de ahí salen el lienzo final que consume
// el motor 3D como textura y la vista interactiva (que dibuja ESE mismo lienzo
// final, así lo que se ve en el editor es exactamente lo que se imprime).
import './arteditor.css';
import type { ArtAreaState, ArtEditor, ArtEditorInit, Placement, PrintArea } from './types.ts';
import { removeSolidBackground } from '../mockupbg.ts';
import { createColorPicker } from '../colorpicker.ts';

// ------------------------------------------------------------- modelo ----

export type BlendMode = 'normal' | 'multiply' | 'screen' | 'overlay';

interface LayerBase {
  id: string;
  name: string;
  x: number; // centro, en px de la zona
  y: number;
  w: number; // tamaño mostrado (sin rotar), en px de la zona
  h: number;
  rotation: number; // radianes
  opacity: number; // 0..1
  blend: BlendMode;
  flipH: boolean;
  flipV: boolean;
  locked: boolean;
  hidden: boolean;
  lockAspect: boolean;
}

export interface ImageLayer extends LayerBase {
  type: 'image';
  src: string; // dataURL acotada (cabe en localStorage)
  nw: number;
  nh: number;
  removeBg: boolean;
  bgColor: string;
  bgTolerance: number; // 0..1
  tile: boolean; // repetir en mosaico por toda la zona (all-over)
  tileGap: number; // separación entre repeticiones, fracción del tamaño
}

export interface TextLayer extends LayerBase {
  type: 'text';
  text: string;
  font: string; // pila CSS de font-family
  weight: number;
  italic: boolean;
  size: number; // px de la zona
  color: string;
  lineHeight: number; // múltiplo del tamaño
  tracking: number; // milésimas de em (como Photoshop)
  align: 'left' | 'center' | 'right';
  stroke: boolean;
  strokeColor: string;
  strokeWidth: number; // % del tamaño de fuente (escala sola con el texto)
  arc: number; // -100..100, curvatura en arco
}

export interface ShapeLayer extends LayerBase {
  type: 'shape';
  shape: 'rect' | 'ellipse';
  fill: boolean;
  fillColor: string;
  stroke: boolean;
  strokeColor: string;
  strokeWidth: number; // px de la zona
  radius: number; // 0..1 del semi-lado menor
}

export type ArtLayer = ImageLayer | TextLayer | ShapeLayer;

/** Estado serializable de una zona. `w`/`h` = medida de la zona de origen,
 *  para poder adaptar el arte si se restaura en una zona de otra proporción. */
export interface ArtAreaData {
  v: 1;
  w: number;
  h: number;
  bgOn: boolean;
  bgColor: string;
  layers: ArtLayer[]; // de atrás hacia adelante
}

export interface ArtEditorView {
  zoom: number; // px de pantalla por px de zona
  ox: number; // posición en pantalla (relativa al lienzo) del origen de la zona
  oy: number;
}

/** El editor concreto: el contrato + la vista actual (para tests/overlays). */
export type ArtEditorImpl = ArtEditor & {
  getView(): ArtEditorView;
  /** Capa seleccionada de la zona activa (para la barra flotante del 3D). */
  selection(): ArtSelection | null;
  /** Acción sobre la selección sin pasar por el lienzo 2D (el anfitrión las
   *  ofrece sobre el modelo). Devuelve si había algo que hacer. */
  actOnSelection(action: SelectionAction): boolean;
  /** Avisa cada vez que cambia la selección o sus datos visibles. */
  onSelection: (() => void) | null;
  /** Medida en px y densidad del PNG que entrega `exportArea` (para avisos). */
  exportInfo(areaId: string): { width: number; height: number; dpi: number } | null;
};

export interface ArtSelection {
  id: string;
  name: string;
  type: ArtLayer['type'];
  locked: boolean;
}

export type SelectionAction =
  | 'commit' // cierra el gesto en curso (un paso de deshacer); no pide selección
  | 'remove'
  | 'duplicate'
  | 'deselect'
  | 'center'
  | 'contain'
  | 'grow'
  | 'shrink'
  | 'rotateLeft'
  | 'rotateRight'
  | 'left'
  | 'right'
  | 'up'
  | 'down';

const IMG_CAP = 1600; // lado mayor de las imágenes que se guardan
const HISTORY_MAX = 80;
const MIN_SIZE = 4;
const WARN_CHARS = 4_000_000; // ~4 MB de dataURLs: localStorage ronda los 5
const EXPORT_DPI = 300; // estándar de DTF / serigrafía / sublimado
const EXPORT_MAX = 8192; // lado mayor del PNG exportado

// --- PNG: densidad física (chunk pHYs) ---
let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// `canvas.toBlob` no escribe la densidad y el archivo se abre a 72 dpi (o sea,
// a un tamaño físico cualquiera). Se inserta el chunk pHYs justo después del
// IHDR para que Photoshop / el RIP de la imprenta lo abran a la medida real.
async function withPngDensity(blob: Blob, pxPerMeter: number): Promise<Blob> {
  const src = new Uint8Array(await blob.arrayBuffer());
  const IHDR_END = 33; // firma (8) + IHDR (4 + 4 + 13 + 4)
  const isPng = src.length > IHDR_END && src[0] === 0x89 && src[1] === 0x50 && src[12] === 0x49 && src[13] === 0x48;
  if (!isPng) return blob;
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  dv.setUint32(8, pxPerMeter);
  dv.setUint32(12, pxPerMeter);
  chunk[16] = 1; // unidad: metro
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));
  return new Blob([src.subarray(0, IHDR_END), chunk, src.subarray(IHDR_END)], { type: 'image/png' });
}

const uid = (): string => 'l' + Math.random().toString(36).slice(2, 10);
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const DEG = Math.PI / 180;

function cloneArea(s: ArtAreaData): ArtAreaData {
  return { ...s, layers: s.layers.map((l) => ({ ...l })) };
}

function emptyArea(a: PrintArea): ArtAreaData {
  return { v: 1, w: a.width, h: a.height, bgOn: false, bgColor: '#FFFFFF', layers: [] };
}

// ------------------------------------------------------------ fuentes ----

interface FontChoice {
  label: string;
  css: string;
}

const GENERIC_FONTS: FontChoice[] = [
  { label: 'Sans del sistema', css: 'system-ui, -apple-system, "Segoe UI", sans-serif' },
  { label: 'Serif', css: 'Georgia, "Times New Roman", serif' },
  { label: 'Monoespaciada', css: 'ui-monospace, "Courier New", monospace' },
];

// Web-safe + las libres de Google más usadas: sólo se listan las que el
// sistema tiene instaladas (no se descarga nada).
const FONT_CANDIDATES: Array<[string, string]> = [
  ['Arial', 'sans-serif'], ['Helvetica Neue', 'sans-serif'], ['Verdana', 'sans-serif'],
  ['Tahoma', 'sans-serif'], ['Trebuchet MS', 'sans-serif'], ['Segoe UI', 'sans-serif'],
  ['Impact', 'sans-serif'], ['Arial Black', 'sans-serif'], ['Futura', 'sans-serif'],
  ['Gill Sans', 'sans-serif'], ['Avenir Next', 'sans-serif'], ['Optima', 'sans-serif'],
  ['Georgia', 'serif'], ['Times New Roman', 'serif'], ['Palatino', 'serif'],
  ['Baskerville', 'serif'], ['Didot', 'serif'], ['Rockwell', 'serif'],
  ['Courier New', 'monospace'], ['Consolas', 'monospace'], ['Menlo', 'monospace'],
  ['Comic Sans MS', 'cursive'], ['Brush Script MT', 'cursive'], ['Copperplate', 'fantasy'],
  ['Inter', 'sans-serif'], ['Roboto', 'sans-serif'], ['Open Sans', 'sans-serif'],
  ['Montserrat', 'sans-serif'], ['Poppins', 'sans-serif'], ['Lato', 'sans-serif'],
  ['Raleway', 'sans-serif'], ['Nunito', 'sans-serif'], ['Oswald', 'sans-serif'],
  ['Bebas Neue', 'sans-serif'], ['Anton', 'sans-serif'], ['Ubuntu', 'sans-serif'],
  ['Noto Sans', 'sans-serif'], ['Source Sans 3', 'sans-serif'], ['Fira Sans', 'sans-serif'],
  ['Work Sans', 'sans-serif'], ['DM Sans', 'sans-serif'], ['Cantarell', 'sans-serif'],
  ['DejaVu Sans', 'sans-serif'], ['Liberation Sans', 'sans-serif'],
  ['Playfair Display', 'serif'], ['Merriweather', 'serif'], ['Lora', 'serif'],
  ['Noto Serif', 'serif'], ['DejaVu Serif', 'serif'], ['Liberation Serif', 'serif'],
  ['Roboto Mono', 'monospace'], ['JetBrains Mono', 'monospace'], ['Fira Code', 'monospace'],
  ['DejaVu Sans Mono', 'monospace'], ['Lobster', 'cursive'], ['Pacifico', 'cursive'],
  ['Dancing Script', 'cursive'], ['Permanent Marker', 'cursive'],
];

let measureCtx: CanvasRenderingContext2D | null = null;
function mctx(): CanvasRenderingContext2D {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
  return measureCtx;
}

let fontCache: FontChoice[] | null = null;
// Detección clásica por ancho: si el texto mide distinto con la fuente adelante
// de un genérico que con el genérico solo, la fuente existe.
function availableFonts(): FontChoice[] {
  if (fontCache) return fontCache;
  const ctx = mctx();
  const probe = 'mmmmmmmmmmlli10WQ@gy';
  const width = (family: string): number => {
    ctx.font = `72px ${family}`;
    return ctx.measureText(probe).width;
  };
  const base = { mono: width('monospace'), serif: width('serif') };
  const found: FontChoice[] = [];
  for (const [name, generic] of FONT_CANDIDATES) {
    const has = width(`"${name}", monospace`) !== base.mono || width(`"${name}", serif`) !== base.serif;
    if (has) found.push({ label: name, css: `"${name}", ${generic}` });
  }
  fontCache = [...GENERIC_FONTS, ...found];
  return fontCache;
}

const WEIGHTS: Array<[number, string]> = [
  [300, 'Fina'], [400, 'Normal'], [500, 'Media'], [600, 'Seminegrita'],
  [700, 'Negrita'], [800, 'Extranegrita'], [900, 'Negra'],
];

// ------------------------------------------------------ layout de texto ----

interface TextRun {
  s: string;
  x: number;
  y: number;
  rot: number;
}

interface TextLayout {
  font: string;
  runs: TextRun[];
  centered: boolean; // los runs se anclan al centro (arco) o a la izquierda
  w: number;
  h: number;
  strokePx: number;
}

function fontString(l: TextLayer): string {
  return `${l.italic ? 'italic ' : ''}${l.weight} ${l.size}px ${l.font}`;
}

// Calcula dónde va cada tramo de texto, relativo al centro de la caja. Con
// tracking o arco se ubica letra por letra (se pierde el kerning, a cambio de
// controlar el avance); si no, una pasada por línea.
function layoutText(l: TextLayer): TextLayout {
  const ctx = mctx();
  const font = fontString(l);
  ctx.font = font;
  const fm = ctx.measureText('Hg');
  const asc = fm.fontBoundingBoxAscent || l.size * 0.8;
  const desc = fm.fontBoundingBoxDescent || l.size * 0.2;
  const lh = l.size * l.lineHeight;
  const track = (l.size * l.tracking) / 1000;
  const perChar = track !== 0 || l.arc !== 0;
  const lines = l.text.split('\n').map((line) => {
    if (!perChar) return { chars: [line], adv: [ctx.measureText(line).width], width: ctx.measureText(line).width };
    const chars = Array.from(line);
    const adv = chars.map((c) => ctx.measureText(c).width);
    const width = Math.max(0, adv.reduce((a, b) => a + b, 0) + track * (chars.length - 1));
    return { chars, adv, width };
  });
  const maxW = Math.max(1, ...lines.map((x) => x.width));
  const strokePx = l.stroke ? (l.size * l.strokeWidth) / 100 : 0;
  const pad = strokePx + l.size * 0.06;
  const runs: TextRun[] = [];
  const startOf = (width: number): number =>
    l.align === 'left' ? -maxW / 2 : l.align === 'right' ? maxW / 2 - width : -width / 2;

  if (l.arc === 0) {
    const blockH = lines.length * lh;
    lines.forEach((line, i) => {
      const y = -blockH / 2 + i * lh + (lh - (asc + desc)) / 2 + asc;
      let x = startOf(line.width);
      line.chars.forEach((c, k) => {
        runs.push({ s: c, x, y, rot: 0 });
        x += line.adv[k] + track;
      });
    });
    return { font, runs, centered: false, w: maxW + pad * 2, h: blockH + pad * 2, strokePx };
  }

  // Arco: la línea más ancha abarca `theta`; el resto comparte el centro.
  const theta = (Math.abs(l.arc) / 100) * Math.PI * 1.5;
  const R = maxW / theta;
  const up = l.arc > 0;
  const mid = (lines.length - 1) / 2;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  lines.forEach((line, i) => {
    const Ri = Math.max(l.size * 0.35, R + (up ? mid - i : i - mid) * lh);
    let s = startOf(line.width);
    line.chars.forEach((c, k) => {
      const phi = (s + line.adv[k] / 2) / Ri;
      const x = Ri * Math.sin(phi);
      const y = up ? -Ri * Math.cos(phi) : Ri * Math.cos(phi);
      const rot = up ? phi : -phi;
      runs.push({ s: c, x, y, rot });
      const cr = Math.cos(rot);
      const sr = Math.sin(rot);
      const hw = line.adv[k] / 2;
      for (const [cx, cy] of [[-hw, -asc], [hw, -asc], [hw, desc], [-hw, desc]]) {
        const px = x + cx * cr - cy * sr;
        const py = y + cx * sr + cy * cr;
        minX = Math.min(minX, px);
        maxX = Math.max(maxX, px);
        minY = Math.min(minY, py);
        maxY = Math.max(maxY, py);
      }
      s += line.adv[k] + track;
    });
  });
  if (!runs.length) {
    minX = maxX = minY = maxY = 0;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  for (const r of runs) {
    r.x -= cx;
    r.y -= cy;
  }
  return {
    font,
    runs,
    centered: true,
    w: Math.max(1, maxX - minX) + pad * 2,
    h: Math.max(l.size * 0.5, maxY - minY) + pad * 2,
    strokePx,
  };
}

const layoutCache = new Map<string, { key: string; lay: TextLayout }>();
function textLayout(l: TextLayer): TextLayout {
  const key = [l.text, l.font, l.weight, l.italic, l.size, l.lineHeight, l.tracking, l.align, l.stroke, l.strokeWidth, l.arc].join('|');
  const hit = layoutCache.get(l.id);
  if (hit && hit.key === key) return hit.lay;
  const lay = layoutText(l);
  layoutCache.set(l.id, { key, lay });
  return lay;
}

// La caja de un texto la define su contenido: se recalcula tras cada cambio.
function fitText(l: TextLayer): void {
  const lay = textLayout(l);
  l.w = lay.w;
  l.h = lay.h;
}

// ------------------------------------------------------------ geometría ----

interface Pt {
  x: number;
  y: number;
}

function corners(l: LayerBase): Pt[] {
  const c = Math.cos(l.rotation);
  const s = Math.sin(l.rotation);
  const hw = l.w / 2;
  const hh = l.h / 2;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => ({
    x: l.x + sx * hw * c - sy * hh * s,
    y: l.y + sx * hw * s + sy * hh * c,
  }));
}

// Semi-extensión de la caja envolvente alineada a los ejes (ya rotada).
function halfExtent(l: LayerBase): { hx: number; hy: number } {
  const c = Math.abs(Math.cos(l.rotation));
  const s = Math.abs(Math.sin(l.rotation));
  return { hx: (l.w * c + l.h * s) / 2, hy: (l.w * s + l.h * c) / 2 };
}

function hitLayer(l: LayerBase, px: number, py: number): boolean {
  const dx = px - l.x;
  const dy = py - l.y;
  const c = Math.cos(l.rotation);
  const s = Math.sin(l.rotation);
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  return Math.abs(lx) <= l.w / 2 && Math.abs(ly) <= l.h / 2;
}

const HANDLE_SIGNS: Array<[number, number]> = [
  [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
];

// Cuánto se aleja del centro de la zona la caja conjunta de las capas.
function reach(layers: ArtLayer[], w: number, h: number): { ex: number; ey: number } {
  let ex = 0;
  let ey = 0;
  for (const l of layers) {
    if (l.hidden) continue;
    const { hx, hy } = halfExtent(l);
    ex = Math.max(ex, Math.abs(l.x - hx - w / 2), Math.abs(l.x + hx - w / 2));
    ey = Math.max(ey, Math.abs(l.y - hy - h / 2), Math.abs(l.y + hy - h / 2));
  }
  return { ex, ey };
}

// Reescala un arte hecho para otra medida de zona, desde el centro. La escala
// es la raíz de la relación de superficies: ida × vuelta = 1, así pasear entre
// productos de distinta proporción no achica el diseño (con `min(w, h)` cada
// ida y vuelta lo reducía y a la tercera era un punto). Sólo si el conjunto no
// entra en la zona nueva se reduce lo justo; lo que ya sobresalía en la zona
// de origen (estampado a sangre) conserva ese mismo exceso.
function adaptArea(s: ArtAreaData, a: PrintArea): void {
  if (s.w === a.width && s.h === a.height) return;
  let k = Math.sqrt((a.width * a.height) / (s.w * s.h));
  const { ex, ey } = reach(s.layers, s.w, s.h);
  if (ex > 0 && ey > 0) {
    // Factor con el que el conjunto entra justo: antes (tope 1) y después.
    const before = Math.min(1, s.w / 2 / ex, s.h / 2 / ey);
    const after = Math.min(a.width / 2 / (ex * k), a.height / 2 / (ey * k));
    if (after < before) k *= after / before;
  }
  for (const l of s.layers) {
    l.x = a.width / 2 + (l.x - s.w / 2) * k;
    l.y = a.height / 2 + (l.y - s.h / 2) * k;
    l.w *= k;
    l.h *= k;
    if (l.type === 'text') l.size *= k;
    if (l.type === 'shape') l.strokeWidth *= k;
  }
  s.w = a.width;
  s.h = a.height;
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && isFinite(v) ? v : d);
const str = (v: unknown, d: string): string => (typeof v === 'string' ? v : d);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);

// Valida/completa una capa venida de un estado guardado (puede ser viejo o
// estar a medias): nunca confiar en el JSON de localStorage.
function normalizeLayer(raw: unknown): ArtLayer | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const blend = (['normal', 'multiply', 'screen', 'overlay'] as const).find((b) => b === r.blend) ?? 'normal';
  const base: LayerBase = {
    id: str(r.id, uid()),
    name: str(r.name, ''),
    x: num(r.x, 0),
    y: num(r.y, 0),
    w: Math.max(1, num(r.w, 100)),
    h: Math.max(1, num(r.h, 100)),
    rotation: num(r.rotation, 0),
    opacity: clamp(num(r.opacity, 1), 0, 1),
    blend,
    flipH: bool(r.flipH, false),
    flipV: bool(r.flipV, false),
    locked: bool(r.locked, false),
    hidden: bool(r.hidden, false),
    lockAspect: bool(r.lockAspect, true),
  };
  if (r.type === 'image' && typeof r.src === 'string') {
    return {
      ...base,
      type: 'image',
      src: r.src,
      nw: Math.max(1, num(r.nw, base.w)),
      nh: Math.max(1, num(r.nh, base.h)),
      removeBg: bool(r.removeBg, false),
      bgColor: str(r.bgColor, '#FFFFFF'),
      bgTolerance: clamp(num(r.bgTolerance, 0.2), 0, 1),
      tile: bool(r.tile, false),
      tileGap: clamp(num(r.tileGap, 0), 0, 2),
    };
  }
  if (r.type === 'text') {
    return {
      ...base,
      type: 'text',
      text: str(r.text, 'Texto'),
      font: str(r.font, GENERIC_FONTS[0].css),
      weight: num(r.weight, 700),
      italic: bool(r.italic, false),
      size: Math.max(2, num(r.size, 120)),
      color: str(r.color, '#111111'),
      lineHeight: clamp(num(r.lineHeight, 1.1), 0.5, 3),
      tracking: clamp(num(r.tracking, 0), -200, 1000),
      align: r.align === 'left' || r.align === 'right' ? r.align : 'center',
      stroke: bool(r.stroke, false),
      strokeColor: str(r.strokeColor, '#FFFFFF'),
      strokeWidth: clamp(num(r.strokeWidth, 4), 0, 30),
      arc: clamp(num(r.arc, 0), -100, 100),
    };
  }
  if (r.type === 'shape') {
    return {
      ...base,
      type: 'shape',
      shape: r.shape === 'ellipse' ? 'ellipse' : 'rect',
      fill: bool(r.fill, true),
      fillColor: str(r.fillColor, '#33FF88'),
      stroke: bool(r.stroke, false),
      strokeColor: str(r.strokeColor, '#111111'),
      strokeWidth: Math.max(0, num(r.strokeWidth, 8)),
      radius: clamp(num(r.radius, 0), 0, 1),
    };
  }
  return null;
}

function adoptState(raw: ArtAreaState | undefined, a: PrintArea): ArtAreaData {
  const out = emptyArea(a);
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.layers)) return out;
  out.w = Math.max(1, num(r.w, a.width));
  out.h = Math.max(1, num(r.h, a.height));
  out.bgOn = bool(r.bgOn, false);
  out.bgColor = str(r.bgColor, '#FFFFFF');
  out.layers = r.layers.map(normalizeLayer).filter((l): l is ArtLayer => l !== null);
  adaptArea(out, a);
  // La métrica del texto depende de las fuentes de ESTA máquina.
  for (const l of out.layers) if (l.type === 'text') fitText(l);
  return out;
}

// --------------------------------------------------------------- íconos ----

const ICONS: Record<string, string> = {
  image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M4 17l5-5 4 4 2.5-2.5L20 18"/>',
  text: '<path d="M5 7V4.5h14V7M12 4.5v15M9 19.5h6"/>',
  rect: '<rect x="4" y="5.5" width="16" height="13" rx="3"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.5" ry="7"/>',
  eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 5.7c.5-.1.9-.2 1.4-.2 6.4 0 10 6.5 10 6.5s-1.1 2-3.1 3.8M6.5 7.3C3.6 9.2 2 12 2 12s3.6 6.5 10 6.5c1.5 0 2.800-.3 4-.8M9.900 9.900a2.800 2.800 0 004 4"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 017.6-1.700"/>',
  trash: '<path d="M4 7h16M9 7V4.500h6V7M6.500 7l1 12.500h9l1-12.500M10 11v5M14 11v5"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  up: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  flipH: '<path d="M12 3v18M8 7l-5 5 5 5V7zM16 7l5 5-5 5V7z"/>',
  flipV: '<path d="M3 12h18M7 8l5-5 5 5H7zM7 16l5 5 5-5H7z"/>',
  centerH: '<path d="M12 3v18"/><rect x="6" y="8" width="12" height="8" rx="1.500"/>',
  centerV: '<path d="M3 12h18"/><rect x="8" y="6" width="8" height="12" rx="1.500"/>',
  alignL: '<path d="M4 3v18"/><rect x="7" y="8" width="11" height="8" rx="1.500"/>',
  alignR: '<path d="M20 3v18"/><rect x="6" y="8" width="11" height="8" rx="1.500"/>',
  alignT: '<path d="M3 4h18"/><rect x="8" y="7" width="8" height="11" rx="1.500"/>',
  alignB: '<path d="M3 20h18"/><rect x="8" y="6" width="8" height="11" rx="1.500"/>',
  contain: '<rect x="3" y="3" width="18" height="18" rx="2.500" stroke-dasharray="3 2.500"/><rect x="8" y="6.500" width="8" height="11" rx="1"/>',
  cover: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/><rect x="8.500" y="8.500" width="7" height="7" rx="1"/>',
  stretch: '<path d="M3 12h18M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3M12 3v18M12 3L9 6M12 3l3 3M12 21l-3-3M12 21l3-3"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10.500a5.500 5.500 0 010 11H11"/>',
  redo: '<path d="M15 14l5-5-5-5M20 9H9.500a5.500 5.500 0 000 11H13"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  checker: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/>',
  link: '<path d="M10 14a4 4 0 005.700 0l3-3a4 4 0 00-5.700-5.700l-1 1M14 10a4 4 0 00-5.700 0l-3 3a4 4 0 005.700 5.700l1-1"/>',
  textL: '<path d="M4 6h16M4 12h10M4 18h14"/>',
  textC: '<path d="M4 6h16M7 12h10M5 18h14"/>',
  textR: '<path d="M4 6h16M10 12h10M6 18h14"/>',
  tile: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
  grip: '<circle cx="9" cy="6" r="1.300" fill="currentColor"/><circle cx="15" cy="6" r="1.300" fill="currentColor"/><circle cx="9" cy="12" r="1.300" fill="currentColor"/><circle cx="15" cy="12" r="1.300" fill="currentColor"/><circle cx="9" cy="18" r="1.300" fill="currentColor"/><circle cx="15" cy="18" r="1.300" fill="currentColor"/>',
};

function icon(name: string): string {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.800" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function iconBtn(name: string, title: string, onClick: () => void, cls = 'ae-ibtn'): HTMLButtonElement {
  const b = el('button', cls);
  b.type = 'button';
  b.innerHTML = icon(name);
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', onClick);
  return b;
}

function isTyping(t: EventTarget | null): boolean {
  const e = t as HTMLElement | null;
  if (!e || !e.tagName) return false;
  return e.tagName === 'INPUT' || e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable;
}

// -------------------------------------------------------------- editor ----

type Op =
  | { kind: 'move'; id: string; px: number; py: number; ox: number; oy: number; moved: boolean }
  | { kind: 'scale'; id: string; sx: number; sy: number; orig: ArtLayer; moved: boolean }
  | { kind: 'rotate'; id: string; orig: number; start: number; moved: boolean }
  | { kind: 'pan'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'pinch'; dist: number; mx: number; my: number; zoom: number; ox: number; oy: number };

interface Guide {
  axis: 'x' | 'y';
  pos: number;
}

export function createArtEditor(init: ArtEditorInit): ArtEditorImpl {
  const ext = init;
  let areas: PrintArea[] = [];
  let st: Record<string, ArtAreaData> = {};
  const canvases: Record<string, HTMLCanvasElement> = {};
  let active = '';
  const selByArea: Record<string, string | null> = {};
  let surfaceColor = '#f2f2ee';
  let selectionCb: (() => void) | null = null;
  let checker = false;
  let destroyed = false;

  // --- historial ---
  let hist: Array<Record<string, ArtAreaData>> = [];
  let hi = -1;
  let commitTimer = 0;
  // Arrastre del arte sobre el modelo 3D: el anfitrión llama a
  // `moveSelectionTo` en cada movimiento y el gesto recién se confirma (UN
  // paso de deshacer) cuando se suelta el puntero, no por temporizador.
  let gesture = false;
  const held = new Set<number>(); // punteros apretados en toda la ventana

  // --- vista ---
  let zoom = 1;
  let ox = 0;
  let oy = 0;
  let fitMode = true;
  let stageW = 0;
  let stageH = 0;

  // --- interacción ---
  let op: Op | null = null;
  let guides: Guide[] = [];
  let hoverId: string | null = null;
  let spaceDown = false;
  let overStage = false;
  let coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const pointers = new Map<number, Pt>();
  let clipboard: ArtLayer | null = null;

  // --- redibujado coalescido ---
  const dirty = new Set<string>();
  let raf = 0;

  // ---------------------------------------------------------- DOM base ----
  const root = el('div', 'ae-stage');
  const canvas = el('canvas', 'ae-canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Lienzo del diseño');
  const ctx = canvas.getContext('2d')!;
  const chip = el('div', 'ae-chip');
  const emptyHint = el('div', 'ae-empty');
  emptyHint.innerHTML = `<strong>Soltá tu diseño acá</strong><span>PNG, JPG, SVG o WebP · también podés pegar con Ctrl+V</span>`;
  const dropVeil = el('div', 'ae-drop', 'Soltá para agregar la imagen');
  dropVeil.hidden = true;
  const toolbar = el('div', 'ae-toolbar');
  root.append(canvas, chip, emptyHint, dropVeil, toolbar);
  init.stageHost.appendChild(root);

  const undoBtn = iconBtn('undo', 'Deshacer (Ctrl+Z)', () => undo(), 'ae-tbtn');
  const redoBtn = iconBtn('redo', 'Rehacer (Ctrl+Mayús+Z)', () => redo(), 'ae-tbtn');
  const zoomOutBtn = iconBtn('minus', 'Alejar', () => zoomBy(1 / 1.25), 'ae-tbtn');
  const zoomLabel = el('button', 'ae-tbtn ae-zoomlabel', '100%');
  zoomLabel.type = 'button';
  zoomLabel.title = 'Ajustar a la vista';
  zoomLabel.addEventListener('click', () => fitView());
  const zoomInBtn = iconBtn('plus', 'Acercar', () => zoomBy(1.25), 'ae-tbtn');
  const fitBtn = iconBtn('fit', 'Ajustar a la vista', () => fitView(), 'ae-tbtn');
  const checkerBtn = iconBtn('checker', 'Fondo: color del producto / damero', () => {
    checker = !checker;
    checkerBtn.classList.toggle('is-on', checker);
    requestDraw();
  }, 'ae-tbtn');
  const sep = (): HTMLElement => el('span', 'ae-tsep');
  toolbar.append(undoBtn, redoBtn, sep(), zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, sep(), checkerBtn);

  const panel = el('div', 'ae-panel');
  const tabsEl = el('div', 'ae-tabs');
  const addEl = el('div', 'ae-add');
  const listWrap = el('section', 'control-group ae-group');
  const listEl = el('div', 'ae-layers');
  const propsEl = el('div', 'ae-props');
  const zoneEl = el('section', 'control-group ae-group');
  const placeEl = el('section', 'control-group ae-group');
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/png,image/jpeg,image/svg+xml,image/webp,image/gif';
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    void addFiles(files);
  });
  const listTitle = el('h2', undefined, 'Capas');
  listWrap.append(listTitle, listEl);
  panel.append(tabsEl, addEl, listWrap, placeEl, propsEl, zoneEl, fileInput);
  init.panelHost.appendChild(panel);

  const addBtn = (ic: string, label: string, title: string, fn: () => void): HTMLButtonElement => {
    const b = el('button', 'ae-addbtn');
    b.type = 'button';
    b.innerHTML = `${icon(ic)}<span>${label}</span>`;
    b.title = title;
    b.addEventListener('click', fn);
    return b;
  };
  addEl.append(
    addBtn('image', 'Imagen', 'Subí una imagen (PNG, JPG, SVG, WebP)', () => fileInput.click()),
    addBtn('text', 'Texto', 'Agregar texto', () => addText()),
    addBtn('rect', 'Rect.', 'Agregar rectángulo', () => addShape('rect')),
    addBtn('ellipse', 'Elipse', 'Agregar elipse', () => addShape('ellipse')),
  );

  // -------------------------------------------------- acceso al estado ----
  const areaOf = (id: string): PrintArea | undefined => areas.find((a) => a.id === id);
  const curArea = (): PrintArea | undefined => areaOf(active);
  const cur = (): ArtAreaData | undefined => st[active];
  // Subzona de referencia por zona (null = la zona completa): las acciones
  // de alinear/ajustar operan respecto de ella.
  const refByArea: Record<string, string | null> = {};
  let hoverRef: string | null = null;
  const refPlacement = (): Placement | null => {
    const a = curArea();
    const id = refByArea[active];
    return (a && id && a.placements?.find((p) => p.id === id)) || null;
  };
  const placementRect = (a: PrintArea, p: Placement): { x: number; y: number; w: number; h: number } => ({
    x: p.x * a.width,
    y: p.y * a.height,
    w: p.w * a.width,
    h: p.h * a.height,
  });
  const refRect = (): { x: number; y: number; w: number; h: number } => {
    const a = curArea()!;
    const p = refPlacement();
    return p ? placementRect(a, p) : { x: 0, y: 0, w: a.width, h: a.height };
  };
  const sel = (): ArtLayer | null => {
    const s = cur();
    const id = selByArea[active];
    return (s && id && s.layers.find((l) => l.id === id)) || null;
  };

  function select(id: string | null): void {
    if (selByArea[active] === id) return;
    selByArea[active] = id;
    buildList();
    buildProps();
    requestDraw();
  }

  // -------------------------------------------------- imágenes fuente ----
  const images = new Map<string, HTMLImageElement | null>(); // null = cargando
  function getImage(src: string): HTMLImageElement | null {
    const hit = images.get(src);
    if (hit !== undefined) return hit;
    images.set(src, null);
    const img = new Image();
    img.onload = () => {
      images.set(src, img);
      if (destroyed) return;
      invalidateAll();
      buildList();
    };
    img.onerror = () => console.warn('[arteditor] no se pudo decodificar una imagen del estado');
    img.src = src;
    return null;
  }

  const bgCache = new Map<string, { src: string; color: string; tol: number; canvas: HTMLCanvasElement }>();
  function imageSource(l: ImageLayer): CanvasImageSource | null {
    const img = getImage(l.src);
    if (!img) return null;
    if (!l.removeBg) return img;
    const hit = bgCache.get(l.id);
    if (hit && hit.color === l.bgColor && hit.tol === l.bgTolerance && hit.src === l.src) return hit.canvas;
    const c = removeSolidBackground(img, l.bgColor, l.bgTolerance);
    bgCache.set(l.id, { src: l.src, color: l.bgColor, tol: l.bgTolerance, canvas: c });
    return c;
  }

  // ------------------------------------------------------------ dibujo ----
  // `q` = px de salida por px de zona (1 en la textura; > 1 al exportar a 300 dpi).
  function drawImageLayer(c: CanvasRenderingContext2D, l: ImageLayer, a: { width: number; height: number }, q: number): void {
    const src = imageSource(l);
    if (!src) return;
    const fx = l.flipH ? -1 : 1;
    const fy = l.flipV ? -1 : 1;
    if (!l.tile) {
      c.scale(fx, fy);
      c.drawImage(src, -l.w / 2, -l.h / 2, l.w, l.h);
      return;
    }
    // Mosaico: un patrón con la celda (imagen + separación) escalada al
    // tamaño de la capa, cubriendo toda la zona aunque la capa esté rotada.
    const stepX = l.w * (1 + l.tileGap);
    const stepY = l.h * (1 + l.tileGap);
    // La celda se rasteriza a la resolución de salida (con tope de memoria).
    const k = Math.min(q, (q > 1 ? 2048 : 1024) / Math.max(stepX, stepY));
    const tc = document.createElement('canvas');
    tc.width = Math.max(1, Math.round(stepX * k));
    tc.height = Math.max(1, Math.round(stepY * k));
    const t = tc.getContext('2d')!;
    t.translate(tc.width / 2, tc.height / 2);
    t.scale(fx, fy);
    const iw = (l.w / stepX) * tc.width;
    const ih = (l.h / stepY) * tc.height;
    t.drawImage(src, -iw / 2, -ih / 2, iw, ih);
    const pat = c.createPattern(tc, 'repeat');
    if (!pat) return;
    pat.setTransform(new DOMMatrix().translate(-stepX / 2, -stepY / 2).scale(stepX / tc.width, stepY / tc.height));
    const far = Math.max(
      Math.hypot(l.x, l.y), Math.hypot(a.width - l.x, l.y),
      Math.hypot(l.x, a.height - l.y), Math.hypot(a.width - l.x, a.height - l.y),
    );
    c.fillStyle = pat;
    c.fillRect(-far, -far, far * 2, far * 2);
  }

  function shapePath(c: CanvasRenderingContext2D, l: ShapeLayer, inset: number): void {
    const w = Math.max(0.01, l.w - inset * 2);
    const h = Math.max(0.01, l.h - inset * 2);
    c.beginPath();
    if (l.shape === 'ellipse') {
      c.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
      return;
    }
    const r = Math.max(0, Math.min((l.radius * Math.min(l.w, l.h)) / 2 - inset, w / 2, h / 2));
    const x = -w / 2;
    const y = -h / 2;
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function drawTextLayer(c: CanvasRenderingContext2D, l: TextLayer): void {
    const lay = textLayout(l);
    c.scale(l.flipH ? -1 : 1, l.flipV ? -1 : 1);
    c.font = lay.font;
    c.textBaseline = 'alphabetic';
    c.textAlign = lay.centered ? 'center' : 'left';
    c.lineJoin = 'round';
    const each = (fn: (s: string) => void): void => {
      for (const r of lay.runs) {
        c.save();
        c.translate(r.x, r.y);
        if (r.rot) c.rotate(r.rot);
        fn(r.s);
        c.restore();
      }
    };
    // Todo el contorno primero: el trazo de una letra no pisa el relleno vecino.
    if (lay.strokePx > 0) {
      c.strokeStyle = l.strokeColor;
      c.lineWidth = lay.strokePx * 2;
      each((s) => c.strokeText(s, 0, 0));
    }
    c.fillStyle = l.color;
    each((s) => c.fillText(s, 0, 0));
  }

  function drawLayer(c: CanvasRenderingContext2D, l: ArtLayer, a: { width: number; height: number }, q = 1): void {
    c.save();
    c.globalAlpha = l.opacity;
    c.globalCompositeOperation = l.blend === 'normal' ? 'source-over' : l.blend;
    c.translate(l.x, l.y);
    c.rotate(l.rotation);
    if (l.type === 'image') drawImageLayer(c, l, a, q);
    else if (l.type === 'text') drawTextLayer(c, l);
    else {
      if (l.fill) {
        shapePath(c, l, 0);
        c.fillStyle = l.fillColor;
        c.fill();
      }
      if (l.stroke && l.strokeWidth > 0) {
        // Trazo hacia adentro: la caja de la forma no cambia de tamaño.
        shapePath(c, l, l.strokeWidth / 2);
        c.strokeStyle = l.strokeColor;
        c.lineWidth = l.strokeWidth;
        c.stroke();
      }
    }
    c.restore();
  }

  function renderFinal(id: string): void {
    const a = areaOf(id);
    const s = st[id];
    const cv = canvases[id];
    if (!a || !s || !cv) return;
    paintArea(cv.getContext('2d')!, a, s, 1);
  }

  // Dibuja la zona entera (fondo + capas) en un lienzo de `q` × su tamaño. Las
  // capas se vuelven a rasterizar a esa escala: el texto y las formas salen
  // nítidos y las imágenes usan todos los px de su original.
  function paintArea(c: CanvasRenderingContext2D, a: PrintArea, s: ArtAreaData, q: number): void {
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.clearRect(0, 0, c.canvas.width, c.canvas.height);
    c.setTransform(c.canvas.width / a.width, 0, 0, c.canvas.height / a.height, 0, 0);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    if (s.bgOn) {
      c.fillStyle = s.bgColor;
      c.fillRect(0, 0, a.width, a.height);
    }
    for (const l of s.layers) if (!l.hidden) drawLayer(c, l, a, q);
    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  function invalidate(id: string = active): void {
    dirty.add(id);
    schedule();
  }
  function invalidateAll(): void {
    for (const a of areas) dirty.add(a.id);
    schedule();
  }
  function requestDraw(): void {
    schedule();
  }
  function schedule(): void {
    if (raf || destroyed) return;
    raf = requestAnimationFrame(frame);
  }
  function flush(): string[] {
    const ids = [...dirty];
    dirty.clear();
    for (const id of ids) renderFinal(id);
    return ids;
  }
  function frame(): void {
    raf = 0;
    if (destroyed) return;
    const ids = flush();
    drawStage();
    for (const fn of syncers) fn();
    for (const id of ids) init.onChange(id);
  }

  // ------------------------------------------------------------- vista ----
  const toScreen = (p: Pt): Pt => ({ x: ox + p.x * zoom, y: oy + p.y * zoom });
  const toArea = (x: number, y: number): Pt => ({ x: (x - ox) / zoom, y: (y - oy) / zoom });

  // Aire alrededor de la zona. Con el escenario muy bajo (hoja abierta en el
  // celular) el chip de arriba se oculta y la barra se achica, para no
  // regalarle al aire la mitad del alto.
  function pads(): { x: number; top: number; bottom: number } {
    if (stageH < 320) return { x: 12, top: 8, bottom: 52 };
    const narrow = stageW < 520;
    return { x: narrow ? 18 : 48, top: narrow ? 44 : 52, bottom: 64 }; // abajo: la barra flotante
  }

  function fitZoom(): number {
    const a = curArea();
    if (!a || !stageW || !stageH) return 1;
    const p = pads();
    return Math.max(0.01, Math.min((stageW - p.x * 2) / a.width, (stageH - p.top - p.bottom) / a.height));
  }

  // Centro del área útil (entre el chip y la barra), en px del escenario.
  function viewCenter(): Pt {
    const p = pads();
    return { x: stageW / 2, y: p.top + (stageH - p.top - p.bottom) / 2 };
  }

  function fitView(): void {
    const a = curArea();
    if (!a) return;
    fitMode = true;
    zoom = fitZoom();
    const c = viewCenter();
    ox = c.x - (a.width * zoom) / 2;
    oy = c.y - (a.height * zoom) / 2;
    requestDraw();
  }

  function zoomAt(factor: number, sx: number, sy: number): void {
    const f = fitZoom();
    const nz = clamp(zoom * factor, f * 0.3, Math.max(8, f * 4));
    const p = toArea(sx, sy);
    zoom = nz;
    ox = sx - p.x * zoom;
    oy = sy - p.y * zoom;
    fitMode = false;
    requestDraw();
  }
  const zoomBy = (factor: number): void => zoomAt(factor, stageW / 2, stageH / 2);

  function resize(): void {
    const r = root.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    // Con zoom manual, lo que se estaba mirando sigue a la vista: mismo punto
    // en el centro y mismo zoom relativo al encuadre (si no, al abrir la hoja
    // del celular el indicador saltaba de 207 % a 507 % y la capa se iba).
    const keep = !fitMode && stageW > 0 && stageH > 0;
    const c0 = viewCenter();
    const focus = toArea(c0.x, c0.y);
    const rel = zoom / fitZoom();
    stageW = r.width;
    stageH = r.height;
    canvas.width = Math.round(stageW * dpr);
    canvas.height = Math.round(stageH * dpr);
    root.classList.toggle('is-compact', stageH < 320);
    if (keep) {
      const c1 = viewCenter();
      zoom = rel * fitZoom();
      ox = c1.x - focus.x * zoom;
      oy = c1.y - focus.y * zoom;
    } else if (fitMode) fitView();
    // Dibujar ya: cambiar el tamaño limpia el lienzo y esperar al rAF parpadea.
    flushNow();
  }
  function flushNow(): void {
    if (raf) cancelAnimationFrame(raf);
    frame();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(root);

  // Tamaño (en px de pantalla) de tiradores según el tipo de puntero.
  const handleSize = (): number => (coarse ? 15 : 9);
  const handleHit = (): number => (coarse ? 22 : 10);
  const ROT_OFFSET = (): number => (coarse ? 34 : 26);

  function handlePoints(l: ArtLayer): Array<{ sx: number; sy: number; p: Pt }> {
    const c = Math.cos(l.rotation);
    const s = Math.sin(l.rotation);
    const sw = l.w * zoom;
    const sh = l.h * zoom;
    return HANDLE_SIGNS.filter(([sx, sy]) => {
      // En cajas chicas los tiradores laterales taparían la capa.
      if (sx === 0 && sw < 44) return false;
      if (sy === 0 && sh < 44) return false;
      return true;
    }).map(([sx, sy]) => ({
      sx,
      sy,
      p: toScreen({ x: l.x + (sx * l.w * c - sy * l.h * s) / 2, y: l.y + (sx * l.w * s + sy * l.h * c) / 2 }),
    }));
  }

  function rotHandle(l: ArtLayer): Pt {
    const top = toScreen({ x: l.x + (l.h / 2) * Math.sin(l.rotation), y: l.y - (l.h / 2) * Math.cos(l.rotation) });
    const d = ROT_OFFSET();
    return { x: top.x + d * Math.sin(l.rotation), y: top.y - d * Math.cos(l.rotation) };
  }

  function cmLabel(px: number): string {
    const a = curArea();
    if (!a) return '';
    return ((px * a.physicalCm.w) / a.width).toFixed(1).replace('.', ',');
  }

  function drawStage(): void {
    const a = curArea();
    const s = cur();
    const dpr = canvas.width / (stageW || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, stageW, stageH);
    zoomLabel.textContent = `${Math.round((zoom / fitZoom()) * 100)}%`;
    if (!a || !s) return;
    const W = a.width * zoom;
    const H = a.height * zoom;

    // Zona: sombra + fondo (color del producto o damero).
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = checker ? '#2b302d' : surfaceColor;
    ctx.fillRect(ox, oy, W, H);
    ctx.restore();
    if (checker) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, W, H);
      ctx.clip();
      ctx.fillStyle = '#3b413d';
      const q = 10;
      const x0 = Math.max(0, Math.floor(-ox / q));
      const y0 = Math.max(0, Math.floor(-oy / q));
      for (let j = y0; j * q < Math.min(H, stageH - oy); j++) {
        for (let i = x0 + ((x0 + j) % 2); i * q < Math.min(W, stageW - ox); i += 2) {
          ctx.fillRect(ox + i * q, oy + j * q, q, q);
        }
      }
      ctx.restore();
    }

    // El arte: el mismo lienzo final que va a la textura.
    const cv = canvases[active];
    if (cv) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(cv, ox, oy, W, H);
    }

    // Guías del producto (silueta, zona segura…), en coords de la zona.
    if (a.drawGuide) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, oy, W, H);
      ctx.clip();
      ctx.translate(ox, oy);
      ctx.scale(zoom, zoom);
      try {
        a.drawGuide(ctx, a.width, a.height);
      } catch (e) {
        console.warn('[arteditor] drawGuide falló', e);
      }
      ctx.restore();
    }

    // Subzonas y líneas de referencia con nombre.
    if (a.placements?.length || a.guides?.length) {
      const refId = refByArea[active] ?? null;
      ctx.save();
      ctx.font = '600 11px system-ui, sans-serif';
      ctx.textBaseline = 'bottom';
      for (const g of a.guides ?? []) {
        ctx.setLineDash([2, 4]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(34,211,238,0.55)';
        ctx.fillStyle = 'rgba(34,211,238,0.85)';
        ctx.beginPath();
        if (g.axis === 'x') {
          const x = Math.round(ox + g.pos * W) + 0.5;
          ctx.moveTo(x, oy);
          ctx.lineTo(x, oy + H);
        } else {
          const y = Math.round(oy + g.pos * H) + 0.5;
          ctx.moveTo(ox, y);
          ctx.lineTo(ox + W, y);
          if (W > 220) ctx.fillText(g.label.toLowerCase(), ox + 8, y - 3);
        }
        ctx.stroke();
      }
      for (const p of a.placements ?? []) {
        const on = p.id === refId;
        const hot = p.id === hoverRef;
        if (!on && !hot && W < 160) continue;
        const rx = Math.round(ox + p.x * W) + 0.5;
        const ry = Math.round(oy + p.y * H) + 0.5;
        const rw = Math.round(p.w * W);
        const rh = Math.round(p.h * H);
        ctx.setLineDash(on ? [] : [4, 4]);
        ctx.lineWidth = on ? 1.5 : 1;
        ctx.strokeStyle = on ? 'rgba(51,255,136,0.95)' : hot ? 'rgba(51,255,136,0.8)' : 'rgba(51,255,136,0.28)';
        if (on || hot) {
          ctx.fillStyle = 'rgba(51,255,136,0.07)';
          ctx.fillRect(rx, ry, rw, rh);
        }
        ctx.strokeRect(rx, ry, rw, rh);
        if (on || hot) {
          ctx.fillStyle = 'rgba(51,255,136,0.95)';
          ctx.fillText(p.label.toLowerCase(), rx + 2, ry - 3);
        }
      }
      ctx.restore();
    }

    // Borde de la zona imprimible.
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.strokeRect(Math.round(ox) - 0.5, Math.round(oy) - 0.5, Math.round(W) + 1, Math.round(H) + 1);
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = 'rgba(51,255,136,0.85)';
    ctx.strokeRect(Math.round(ox) - 0.5, Math.round(oy) - 0.5, Math.round(W) + 1, Math.round(H) + 1);
    ctx.restore();

    const poly = (l: ArtLayer): void => {
      const pts = corners(l).map(toScreen);
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
    };

    // Resaltado al pasar por encima.
    const cs = sel();
    const hov = hoverId && hoverId !== cs?.id && !op ? s.layers.find((l) => l.id === hoverId) : null;
    if (hov) {
      poly(hov);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(34,211,238,0.7)';
      ctx.stroke();
    }

    // Líneas de snapping.
    if (guides.length) {
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#ff4fd8';
      for (const g of guides) {
        ctx.beginPath();
        if (g.axis === 'x') {
          const x = Math.round(ox + g.pos * zoom) + 0.5;
          ctx.moveTo(x, 0);
          ctx.lineTo(x, stageH);
        } else {
          const y = Math.round(oy + g.pos * zoom) + 0.5;
          ctx.moveTo(0, y);
          ctx.lineTo(stageW, y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // Selección: caja, tiradores y tirador de rotación.
    if (cs && !cs.hidden) {
      poly(cs);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = cs.locked ? 'rgba(255,255,255,0.55)' : '#22d3ee';
      if (cs.locked) ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (!cs.locked) {
        const rh = rotHandle(cs);
        const top = toScreen({ x: cs.x + (cs.h / 2) * Math.sin(cs.rotation), y: cs.y - (cs.h / 2) * Math.cos(cs.rotation) });
        ctx.beginPath();
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(rh.x, rh.y);
        ctx.stroke();
        const hs = handleSize();
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#0891b2';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(rh.x, rh.y, hs * 0.62, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        for (const h of handlePoints(cs)) {
          ctx.save();
          ctx.translate(h.p.x, h.p.y);
          ctx.rotate(cs.rotation);
          ctx.beginPath();
          const corner = h.sx !== 0 && h.sy !== 0;
          const hw = corner ? hs / 2 : h.sx === 0 ? hs * 0.8 : hs * 0.32;
          const hh = corner ? hs / 2 : h.sy === 0 ? hs * 0.8 : hs * 0.32;
          ctx.rect(-hw, -hh, hw * 2, hh * 2);
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
      // Etiqueta con la medida / el ángulo mientras se transforma.
      if (op && (op.kind === 'scale' || op.kind === 'rotate' || op.kind === 'move')) {
        let label = '';
        if (op.kind === 'scale') label = `${cmLabel(cs.w)} × ${cmLabel(cs.h)} cm`;
        else if (op.kind === 'rotate') label = `${Math.round(cs.rotation / DEG)}°`;
        else if (op.moved) label = `X ${cmLabel(cs.x)} · Y ${cmLabel(cs.y)} cm`;
        if (label) {
          const { hy } = halfExtent(cs);
          const c0 = toScreen({ x: cs.x, y: cs.y + hy });
          ctx.font = '600 11px system-ui, sans-serif';
          const tw = ctx.measureText(label).width + 14;
          const lx = clamp(c0.x - tw / 2, 4, stageW - tw - 4);
          const ly = clamp(c0.y + 12, 4, stageH - 26);
          ctx.fillStyle = 'rgba(8,145,178,0.95)';
          ctx.beginPath();
          ctx.roundRect?.(lx, ly, tw, 20, 6);
          if (!ctx.roundRect) ctx.rect(lx, ly, tw, 20);
          ctx.fill();
          ctx.fillStyle = '#fff';
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          ctx.fillText(label, lx + 7, ly + 10.5);
        }
      }
    }
    emptyHint.hidden = s.layers.length > 0;
  }

  // ---------------------------------------------------------- historial ----
  function snapshot(): Record<string, ArtAreaData> {
    const out: Record<string, ArtAreaData> = {};
    for (const id of Object.keys(st)) out[id] = cloneArea(st[id]);
    return out;
  }

  function updateHistoryButtons(): void {
    undoBtn.disabled = hi <= 0 && !commitTimer && !gesture;
    redoBtn.disabled = hi >= hist.length - 1;
  }

  function commit(): void {
    if (commitTimer) {
      clearTimeout(commitTimer);
      commitTimer = 0;
    }
    gesture = false;
    hist.length = hi + 1;
    hist.push(snapshot());
    if (hist.length > HISTORY_MAX) hist.shift();
    hi = hist.length - 1;
    updateHistoryButtons();
    buildList();
    init.onCommit?.();
  }

  // Para ediciones continuas sin evento de "fin" (color picker, flechas).
  function commitSoon(): void {
    if (commitTimer) clearTimeout(commitTimer);
    commitTimer = window.setTimeout(() => {
      commitTimer = 0;
      commit();
    }, 450);
    updateHistoryButtons();
  }

  function restore(snap: Record<string, ArtAreaData>): void {
    for (const id of Object.keys(st)) if (snap[id]) st[id] = cloneArea(snap[id]);
    for (const a of areas) {
      const id = selByArea[a.id];
      if (id && !st[a.id].layers.some((l) => l.id === id)) selByArea[a.id] = null;
    }
    invalidateAll();
    buildPanel();
    updateHistoryButtons();
    init.onCommit?.();
  }

  function undo(): void {
    if (commitTimer || gesture) commit();
    if (hi <= 0) return;
    hi--;
    restore(hist[hi]);
  }

  function redo(): void {
    if (commitTimer || gesture) commit();
    if (hi >= hist.length - 1) return;
    hi++;
    restore(hist[hi]);
  }

  // --------------------------------------------------------- operaciones ----
  function addLayer(l: ArtLayer): void {
    const s = cur();
    if (!s) return;
    s.layers.push(l);
    selByArea[active] = l.id;
    invalidate();
    commit();
    buildPanel();
  }

  function baseProps(name: string, a: PrintArea): LayerBase {
    return {
      id: uid(), name, x: a.width / 2, y: a.height / 2, w: 100, h: 100, rotation: 0, opacity: 1,
      blend: 'normal', flipH: false, flipV: false, locked: false, hidden: false, lockAspect: true,
    };
  }

  // Tinta por defecto que contraste con lo que hay debajo (el fondo de la
  // zona si está pintado; si no, el color del producto): texto casi negro
  // sobre una remera negra no se ve.
  function inkFor(): { ink: string; paper: string } {
    const s = cur();
    const m = /^#?([0-9a-f]{6})$/i.exec((s?.bgOn ? s.bgColor : surfaceColor).trim());
    let lum = 1;
    if (m) {
      const n = parseInt(m[1], 16);
      const lin = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
      lum = 0.2126 * lin(((n >> 16) & 255) / 255) + 0.7152 * lin(((n >> 8) & 255) / 255) + 0.0722 * lin((n & 255) / 255);
    }
    return lum < 0.35 ? { ink: '#FFFFFF', paper: '#111111' } : { ink: '#111111', paper: '#FFFFFF' };
  }

  function addText(text = 'Tu texto'): void {
    const a = curArea();
    if (!a) return;
    const { ink, paper } = inkFor();
    const l: TextLayer = {
      ...baseProps('Texto', a),
      type: 'text',
      text,
      font: GENERIC_FONTS[0].css,
      weight: 800,
      italic: false,
      size: Math.round(Math.min(a.width, a.height) * 0.12),
      color: ink,
      lineHeight: 1.05,
      tracking: 0,
      align: 'center',
      stroke: false,
      strokeColor: paper,
      strokeWidth: 5,
      arc: 0,
    };
    fitText(l);
    // Que el texto inicial nunca arranque más ancho que la zona.
    if (l.w > a.width * 0.86) {
      l.size = Math.max(8, Math.floor((l.size * a.width * 0.86) / l.w));
      fitText(l);
    }
    addLayer(l);
  }

  function addShape(shape: 'rect' | 'ellipse'): void {
    const a = curArea();
    if (!a) return;
    const side = Math.round(Math.min(a.width, a.height) * 0.36);
    addLayer({
      ...baseProps(shape === 'rect' ? 'Rectángulo' : 'Elipse', a),
      type: 'shape',
      shape,
      w: side,
      h: side,
      lockAspect: false,
      fill: true,
      fillColor: '#33FF88',
      stroke: false,
      strokeColor: inkFor().ink,
      strokeWidth: Math.max(2, Math.round(side * 0.04)),
      radius: shape === 'rect' ? 0.18 : 0,
    });
  }

  // Decodifica el archivo y lo guarda como dataURL acotada: PNG para conservar
  // transparencia y bordes nítidos; JPEG si ya venía con pérdida; WebP sólo
  // si el PNG quedó enorme (fotos en PNG).
  async function readImage(file: File): Promise<{ src: string; nw: number; nh: number; img: HTMLImageElement }> {
    const url = URL.createObjectURL(file);
    try {
      const raw = new Image();
      raw.src = url;
      await raw.decode();
      const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
      let iw = raw.naturalWidth || 1024;
      let ih = raw.naturalHeight || 1024;
      const k = isSvg ? IMG_CAP / Math.max(iw, ih) : Math.min(1, IMG_CAP / Math.max(iw, ih));
      iw = Math.max(1, Math.round(iw * k));
      ih = Math.max(1, Math.round(ih * k));
      const c = document.createElement('canvas');
      c.width = iw;
      c.height = ih;
      const cc = c.getContext('2d')!;
      cc.imageSmoothingQuality = 'high';
      cc.drawImage(raw, 0, 0, iw, ih);
      let src = file.type === 'image/jpeg' ? c.toDataURL('image/jpeg', 0.92) : c.toDataURL('image/png');
      if (file.type !== 'image/jpeg' && src.length > 2_200_000) {
        const webp = c.toDataURL('image/webp', 0.95);
        if (webp.startsWith('data:image/webp') && webp.length < src.length) src = webp;
      }
      const img = new Image();
      img.src = src;
      await img.decode();
      return { src, nw: iw, nh: ih, img };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Color del píxel de la esquina: buen candidato a "fondo a quitar".
  function cornerHex(img: HTMLImageElement): string {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const cc = c.getContext('2d')!;
    cc.drawImage(img, 0, 0, 1, 1, 0, 0, 1, 1);
    const d = cc.getImageData(0, 0, 1, 1).data;
    if (d[3] < 128) return '#FFFFFF';
    return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  async function addImage(file: File, at?: Pt): Promise<void> {
    const areaId = active;
    const { src, nw, nh, img } = await readImage(file);
    const a = areaOf(areaId);
    if (!a || destroyed) return;
    if (active !== areaId) setActiveArea(areaId);
    images.set(src, img);
    const k = Math.min((a.width * 0.7) / nw, (a.height * 0.7) / nh);
    addLayer({
      ...baseProps(file.name.replace(/\.[^.]+$/, '') || 'Imagen', a),
      type: 'image',
      src,
      nw,
      nh,
      x: at ? at.x : a.width / 2,
      y: at ? at.y : a.height / 2,
      w: nw * k,
      h: nh * k,
      removeBg: false,
      bgColor: cornerHex(img),
      bgTolerance: 0.18,
      tile: false,
      tileGap: 0,
    });
  }

  async function addFiles(files: File[], at?: Pt): Promise<void> {
    for (const f of files) {
      if (!f.type.startsWith('image/') && !/\.(png|jpe?g|svg|webp|gif)$/i.test(f.name)) continue;
      try {
        await addImage(f, at);
      } catch (e) {
        console.warn('[arteditor] no se pudo leer la imagen', f.name, e);
      }
    }
  }

  function removeLayer(l: ArtLayer): void {
    const s = cur();
    if (!s) return;
    s.layers = s.layers.filter((x) => x !== l);
    if (selByArea[active] === l.id) selByArea[active] = null;
    layoutCache.delete(l.id);
    bgCache.delete(l.id);
    invalidate();
    commit();
    buildPanel();
  }

  function duplicateLayer(l: ArtLayer, offset = true): void {
    const a = curArea();
    if (!a) return;
    const d = Math.round(Math.min(a.width, a.height) * 0.03);
    addLayer({ ...l, id: uid(), locked: false, x: l.x + (offset ? d : 0), y: l.y + (offset ? d : 0) });
  }

  function reorder(l: ArtLayer, to: number): void {
    const s = cur();
    if (!s) return;
    const from = s.layers.indexOf(l);
    to = clamp(to, 0, s.layers.length - 1);
    if (from < 0 || from === to) return;
    s.layers.splice(from, 1);
    s.layers.splice(to, 0, l);
    invalidate();
    commit();
    buildProps();
  }

  type QuickAction = 'centerH' | 'centerV' | 'alignL' | 'alignR' | 'alignT' | 'alignB' | 'contain' | 'cover' | 'stretch';
  function quick(l: ArtLayer, act: QuickAction): void {
    const a = curArea();
    if (!a) return;
    const r = refRect();
    const resizeTo = (k: number): void => {
      if (l.type === 'text') {
        l.size *= k;
        fitText(l);
      } else {
        l.w *= k;
        l.h *= k;
      }
    };
    if (act === 'contain' || act === 'cover') {
      const { hx, hy } = halfExtent(l);
      const kx = r.w / (hx * 2);
      const ky = r.h / (hy * 2);
      resizeTo(act === 'contain' ? Math.min(kx, ky) : Math.max(kx, ky));
      l.x = r.x + r.w / 2;
      l.y = r.y + r.h / 2;
    } else if (act === 'stretch') {
      // Llenar: la capa ocupa exactamente la zona (para estampados all-over).
      l.rotation = 0;
      if (l.type === 'text') {
        resizeTo(Math.min(r.w / l.w, r.h / l.h));
      } else {
        l.w = r.w;
        l.h = r.h;
      }
      l.x = r.x + r.w / 2;
      l.y = r.y + r.h / 2;
    } else {
      const { hx, hy } = halfExtent(l);
      if (act === 'centerH') l.x = r.x + r.w / 2;
      if (act === 'centerV') l.y = r.y + r.h / 2;
      if (act === 'alignL') l.x = r.x + hx;
      if (act === 'alignR') l.x = r.x + r.w - hx;
      if (act === 'alignT') l.y = r.y + hy;
      if (act === 'alignB') l.y = r.y + r.h - hy;
    }
    invalidate();
    commit();
  }

  // ------------------------------------------------------------ snapping ----
  function snapTargets(skip: ArtLayer): { xs: number[]; ys: number[] } {
    const a = curArea()!;
    const xs = [0, a.width / 2, a.width];
    const ys = [0, a.height / 2, a.height];
    for (const p of a.placements ?? []) {
      const r = placementRect(a, p);
      xs.push(r.x, r.x + r.w / 2, r.x + r.w);
      ys.push(r.y, r.y + r.h / 2, r.y + r.h);
    }
    for (const g of a.guides ?? []) (g.axis === 'x' ? xs : ys).push(g.pos * (g.axis === 'x' ? a.width : a.height));
    for (const l of cur()!.layers) {
      if (l === skip || l.hidden || (l.type === 'image' && l.tile)) continue;
      const { hx, hy } = halfExtent(l);
      xs.push(l.x - hx, l.x, l.x + hx);
      ys.push(l.y - hy, l.y, l.y + hy);
    }
    return { xs, ys };
  }

  // Devuelve el corrimiento que alinea alguno de `vals` con el objetivo más
  // cercano dentro del umbral (en px de pantalla), o null.
  function snapAxis(vals: number[], targets: number[]): { d: number; pos: number } | null {
    const thr = (coarse ? 9 : 6) / zoom;
    let best: { d: number; pos: number } | null = null;
    for (const v of vals) {
      for (const t of targets) {
        const d = t - v;
        if (Math.abs(d) <= thr && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, pos: t };
      }
    }
    return best;
  }

  // ------------------------------------------------------ puntero / lienzo ----
  function localPt(ev: { clientX: number; clientY: number }): Pt {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  type Hit =
    | { kind: 'rotate' }
    | { kind: 'handle'; sx: number; sy: number }
    | { kind: 'layer'; layer: ArtLayer }
    | null;

  function topLayerAt(p: Pt): ArtLayer | null {
    const s = cur();
    if (!s) return null;
    for (let i = s.layers.length - 1; i >= 0; i--) {
      const l = s.layers[i];
      if (l.hidden || l.locked) continue;
      if (hitLayer(l, p.x, p.y)) return l;
    }
    return null;
  }

  function hitAt(sp: Pt): Hit {
    const cs = sel();
    if (cs && !cs.locked && !cs.hidden) {
      const r = handleHit();
      const rh = rotHandle(cs);
      if (Math.hypot(sp.x - rh.x, sp.y - rh.y) <= r + 2) return { kind: 'rotate' };
      let best: { sx: number; sy: number; d: number } | null = null;
      for (const h of handlePoints(cs)) {
        const d = Math.hypot(sp.x - h.p.x, sp.y - h.p.y);
        if (d <= r && (!best || d < best.d)) best = { sx: h.sx, sy: h.sy, d };
      }
      if (best) return { kind: 'handle', sx: best.sx, sy: best.sy };
    }
    const p = toArea(sp.x, sp.y);
    // La capa seleccionada tiene prioridad: se la puede seguir moviendo aunque
    // quede tapada por otra.
    if (cs && !cs.locked && !cs.hidden && hitLayer(cs, p.x, p.y)) {
      const top = topLayerAt(p);
      if (!top || top === cs) return { kind: 'layer', layer: cs };
      // Si lo de arriba es más chico que la selección, se asume que se quiere eso.
      if (top.w * top.h >= cs.w * cs.h) return { kind: 'layer', layer: cs };
      return { kind: 'layer', layer: top };
    }
    const top = topLayerAt(p);
    return top ? { kind: 'layer', layer: top } : null;
  }

  const RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
  function cursorFor(h: Hit): string {
    if (spaceDown) return 'grab';
    if (!h) return 'default';
    if (h.kind === 'rotate') return 'crosshair';
    if (h.kind === 'layer') return 'move';
    const cs = sel();
    const ang = Math.atan2(h.sy, h.sx) + (cs?.rotation ?? 0);
    return RESIZE_CURSORS[((Math.round(ang / (Math.PI / 4)) % 4) + 4) % 4];
  }

  function endOp(cancel = false): void {
    if (!op) return;
    const o = op;
    op = null;
    guides = [];
    if ((o.kind === 'move' || o.kind === 'scale' || o.kind === 'rotate') && o.moved) {
      if (cancel) {
        // Volver al último estado confirmado (p. ej. entró un segundo dedo).
        restoreSilently();
      } else commit();
    }
    requestDraw();
  }

  function restoreSilently(): void {
    const snap = hist[hi];
    if (!snap) return;
    for (const id of Object.keys(st)) if (snap[id]) st[id] = cloneArea(snap[id]);
    invalidateAll();
    buildPanel();
  }

  function startPinch(): void {
    const [a, b] = [...pointers.values()];
    op = {
      kind: 'pinch',
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      zoom,
      ox,
      oy,
    };
  }

  function onPointerDown(ev: PointerEvent): void {
    if (ev.pointerType === 'mouse' && ev.button !== 0 && ev.button !== 1) return;
    coarse = ev.pointerType === 'touch';
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(ev.pointerId);
    const sp = localPt(ev);
    pointers.set(ev.pointerId, sp);
    ev.preventDefault();
    if (pointers.size === 2) {
      endOp(true);
      startPinch();
      return;
    }
    if (pointers.size > 2) return;
    if (spaceDown || ev.button === 1) {
      op = { kind: 'pan', sx: sp.x, sy: sp.y, ox, oy };
      canvas.style.cursor = 'grabbing';
      return;
    }
    const h = hitAt(sp);
    const cs = sel();
    if (h?.kind === 'rotate' && cs) {
      const c = toScreen(cs);
      op = { kind: 'rotate', id: cs.id, orig: cs.rotation, start: Math.atan2(sp.y - c.y, sp.x - c.x), moved: false };
    } else if (h?.kind === 'handle' && cs) {
      op = { kind: 'scale', id: cs.id, sx: h.sx, sy: h.sy, orig: { ...cs }, moved: false };
    } else if (h?.kind === 'layer') {
      select(h.layer.id);
      const p = toArea(sp.x, sp.y);
      op = { kind: 'move', id: h.layer.id, px: p.x, py: p.y, ox: h.layer.x, oy: h.layer.y, moved: false };
    } else {
      select(null);
      // Arrastrar en el vacío desplaza la vista (cómodo con el dedo).
      op = { kind: 'pan', sx: sp.x, sy: sp.y, ox, oy };
    }
    requestDraw();
  }

  function onPointerMove(ev: PointerEvent): void {
    const sp = localPt(ev);
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, sp);
    if (!op) {
      if (ev.pointerType === 'touch') return;
      const h = hitAt(sp);
      canvas.style.cursor = cursorFor(h);
      const hid = h?.kind === 'layer' ? h.layer.id : null;
      if (hid !== hoverId) {
        hoverId = hid;
        requestDraw();
      }
      return;
    }
    if (op.kind === 'pinch') {
      if (pointers.size < 2) return;
      const [a, b] = [...pointers.values()];
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const f = fitZoom();
      const nz = clamp(op.zoom * (dist / op.dist), f * 0.3, Math.max(8, f * 4));
      // El punto de la zona bajo el centro del gesto se queda bajo los dedos.
      const ax = (op.mx - op.ox) / op.zoom;
      const ay = (op.my - op.oy) / op.zoom;
      zoom = nz;
      ox = mx - ax * zoom;
      oy = my - ay * zoom;
      fitMode = false;
      requestDraw();
      return;
    }
    if (op.kind === 'pan') {
      const dx = sp.x - op.sx;
      const dy = sp.y - op.sy;
      if (Math.abs(dx) + Math.abs(dy) < 3 && fitMode) return;
      ox = op.ox + dx;
      oy = op.oy + dy;
      fitMode = false;
      requestDraw();
      return;
    }
    const id = op.id;
    const l = cur()?.layers.find((x) => x.id === id);
    if (!l) return;
    const p = toArea(sp.x, sp.y);
    guides = [];
    const noSnap = ev.ctrlKey || ev.metaKey;

    if (op.kind === 'move') {
      let dx = p.x - op.px;
      let dy = p.y - op.py;
      if (!op.moved && Math.hypot(dx, dy) * zoom < 3) return;
      op.moved = true;
      if (ev.shiftKey) {
        if (Math.abs(dx) > Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      let nx = op.ox + dx;
      let ny = op.oy + dy;
      if (!noSnap) {
        const { hx, hy } = halfExtent(l);
        const t = snapTargets(l);
        const sx = snapAxis([nx - hx, nx, nx + hx], t.xs);
        const sy = snapAxis([ny - hy, ny, ny + hy], t.ys);
        if (sx) {
          nx += sx.d;
          guides.push({ axis: 'x', pos: sx.pos });
        }
        if (sy) {
          ny += sy.d;
          guides.push({ axis: 'y', pos: sy.pos });
        }
      }
      l.x = nx;
      l.y = ny;
    } else if (op.kind === 'rotate') {
      const c = toScreen(l);
      let rot = op.orig + Math.atan2(sp.y - c.y, sp.x - c.x) - op.start;
      const step = 15 * DEG;
      if (ev.shiftKey) rot = Math.round(rot / step) * step;
      else if (!noSnap) {
        // Imán suave a los múltiplos de 45°.
        const q = Math.round(rot / (45 * DEG)) * 45 * DEG;
        if (Math.abs(rot - q) < 2.5 * DEG) rot = q;
      }
      // Normalizar a (-180°, 180°].
      rot = Math.atan2(Math.sin(rot), Math.cos(rot));
      l.rotation = rot;
      op.moved = true;
    } else {
      const o = op.orig;
      const c = Math.cos(o.rotation);
      const s = Math.sin(o.rotation);
      const center = ev.altKey;
      // Ancla: el tirador opuesto (o el centro, con Alt), en coords locales.
      const ax = center ? 0 : (-op.sx * o.w) / 2;
      const ay = center ? 0 : (-op.sy * o.h) / 2;
      const dx = p.x - o.x;
      const dy = p.y - o.y;
      const lx = dx * c + dy * s;
      const ly = -dx * s + dy * c;
      const span = center ? 2 : 1;
      let nw = op.sx ? Math.max(MIN_SIZE, (lx - ax) * op.sx * span) : o.w;
      let nh = op.sy ? Math.max(MIN_SIZE, (ly - ay) * op.sy * span) : o.h;
      const uniform = l.type === 'text' || o.lockAspect !== ev.shiftKey;
      const applyUniform = (f: number): void => {
        nw = o.w * f;
        nh = o.h * f;
      };
      if (uniform) {
        if (op.sx && op.sy) applyUniform(Math.max(nw / o.w, nh / o.h));
        else if (op.sx) applyUniform(nw / o.w);
        else applyUniform(nh / o.h);
      }
      // Snapping del borde que se mueve (sólo sin rotación: si no, los bordes
      // no son paralelos a las guías).
      if (!noSnap && !center && Math.abs(Math.sin(o.rotation)) < 1e-3 && Math.cos(o.rotation) > 0) {
        const t = snapTargets(l);
        let snappedX = false;
        if (op.sx) {
          const edge = o.x + ax + op.sx * nw;
          const sn = snapAxis([edge], t.xs);
          if (sn && (sn.pos - (o.x + ax)) * op.sx > MIN_SIZE) {
            nw = (sn.pos - (o.x + ax)) * op.sx;
            guides.push({ axis: 'x', pos: sn.pos });
            snappedX = true;
            if (uniform) applyUniform(nw / o.w);
          }
        }
        if (op.sy && !(uniform && snappedX)) {
          const edge = o.y + ay + op.sy * nh;
          const sn = snapAxis([edge], t.ys);
          if (sn && (sn.pos - (o.y + ay)) * op.sy > MIN_SIZE) {
            nh = (sn.pos - (o.y + ay)) * op.sy;
            guides.push({ axis: 'y', pos: sn.pos });
            if (uniform) applyUniform(nh / o.h);
          }
        }
      }
      if (l.type === 'text' && o.type === 'text') {
        l.size = Math.max(4, o.size * (nw / o.w));
        fitText(l);
        nw = l.w;
        nh = l.h;
      } else {
        l.w = nw;
        l.h = nh;
      }
      const cx = ax + (op.sx * nw) / 2;
      const cy = ay + (op.sy * nh) / 2;
      l.x = o.x + cx * c - cy * s;
      l.y = o.y + cx * s + cy * c;
      op.moved = true;
    }
    invalidate();
  }

  function onPointerUp(ev: PointerEvent): void {
    pointers.delete(ev.pointerId);
    if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
    if (op?.kind === 'pinch') {
      if (pointers.size < 2) op = null;
      return;
    }
    if (pointers.size === 0) {
      endOp(ev.type === 'pointercancel');
      canvas.style.cursor = spaceDown ? 'grab' : 'default';
    }
  }

  function onWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const sp = localPt(ev);
    if (ev.ctrlKey || ev.metaKey) {
      zoomAt(Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0022)), sp.x, sp.y);
    } else {
      const k = ev.deltaMode === 1 ? 16 : 1;
      ox -= (ev.shiftKey ? ev.deltaY : ev.deltaX) * k;
      oy -= (ev.shiftKey ? 0 : ev.deltaY) * k;
      fitMode = false;
      requestDraw();
    }
  }

  function onDblClick(ev: MouseEvent): void {
    const h = hitAt(localPt(ev));
    if (h?.kind === 'layer' && h.layer.type === 'text') {
      select(h.layer.id);
      const ta = propsEl.querySelector<HTMLTextAreaElement>('.ae-textarea');
      if (ta) {
        ta.focus();
        ta.select();
        ta.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('pointerenter', () => (overStage = true));
  canvas.addEventListener('pointerleave', () => {
    overStage = false;
    if (hoverId && !op) {
      hoverId = null;
      requestDraw();
    }
  });
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('dblclick', onDblClick);

  // --- drag & drop de archivos ---
  let dragDepth = 0;
  const hasFiles = (ev: DragEvent): boolean => Array.from(ev.dataTransfer?.types ?? []).includes('Files');
  root.addEventListener('dragenter', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    dragDepth++;
    dropVeil.hidden = false;
  });
  root.addEventListener('dragover', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
  });
  root.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropVeil.hidden = true;
  });
  root.addEventListener('drop', (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    dragDepth = 0;
    dropVeil.hidden = true;
    const a = curArea();
    const sp = localPt(ev);
    const p = toArea(sp.x, sp.y);
    // Si se suelta dentro de la zona, la imagen queda donde cayó.
    const inside = a && p.x >= 0 && p.y >= 0 && p.x <= a.width && p.y <= a.height;
    void addFiles(Array.from(ev.dataTransfer?.files ?? []), inside ? p : undefined);
  });

  // --- teclado y portapapeles (globales; se quitan en destroy) ---
  const visible = (): boolean => root.isConnected && root.getClientRects().length > 0;

  function nudge(l: ArtLayer, dx: number, dy: number, big: boolean): void {
    // 1 px de pantalla (≥ 1 px de zona); con Mayús, 10.
    const step = Math.max(1, Math.round(1 / zoom)) * (big ? 10 : 1);
    l.x += dx * step;
    l.y += dy * step;
    invalidate();
    commitSoon();
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (!visible() || isTyping(ev.target)) return;
    const mod = ev.ctrlKey || ev.metaKey;
    const key = ev.key;
    // Con el cursor sobre el lienzo, espacio es "mano" aunque el foco haya
    // quedado en un botón del panel.
    const onButton = (ev.target as HTMLElement | null)?.tagName === 'BUTTON';
    if (key === ' ' && (overStage || !onButton)) {
      spaceDown = true;
      if (!op) canvas.style.cursor = 'grab';
      ev.preventDefault();
      return;
    }
    if (mod && key.toLowerCase() === 'z') {
      ev.preventDefault();
      if (ev.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && key.toLowerCase() === 'y') {
      ev.preventDefault();
      redo();
      return;
    }
    if (mod && key === '0') {
      ev.preventDefault();
      fitView();
      return;
    }
    const l = sel();
    if (!l) return;
    if (mod && key.toLowerCase() === 'd') {
      ev.preventDefault();
      duplicateLayer(l);
      return;
    }
    if (mod && key.toLowerCase() === 'c') {
      clipboard = { ...l };
      return;
    }
    if (key === 'Escape') {
      select(null);
      return;
    }
    if (l.locked) return;
    if (key === 'Delete' || key === 'Backspace') {
      ev.preventDefault();
      removeLayer(l);
    } else if (key === 'ArrowLeft') {
      ev.preventDefault();
      nudge(l, -1, 0, ev.shiftKey);
    } else if (key === 'ArrowRight') {
      ev.preventDefault();
      nudge(l, 1, 0, ev.shiftKey);
    } else if (key === 'ArrowUp') {
      ev.preventDefault();
      nudge(l, 0, -1, ev.shiftKey);
    } else if (key === 'ArrowDown') {
      ev.preventDefault();
      nudge(l, 0, 1, ev.shiftKey);
    } else if (key === ']') {
      reorder(l, cur()!.layers.indexOf(l) + 1);
      buildList();
    } else if (key === '[') {
      reorder(l, cur()!.layers.indexOf(l) - 1);
      buildList();
    }
  }

  function onKeyUp(ev: KeyboardEvent): void {
    if (ev.key === ' ') {
      spaceDown = false;
      if (!op) canvas.style.cursor = 'default';
    }
  }

  function onPaste(ev: ClipboardEvent): void {
    if (!visible()) return;
    const files = Array.from(ev.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length) {
      ev.preventDefault();
      void addFiles(files);
      return;
    }
    if (isTyping(ev.target)) return;
    if (clipboard) {
      ev.preventDefault();
      duplicateLayer(clipboard);
    }
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('paste', onPaste);

  // -------------------------------------------------------------- panel ----
  let syncers: Array<() => void> = [];
  let pickers: Array<{ destroy: () => void }> = [];

  function buildPanel(): void {
    buildTabs();
    buildList();
    buildProps();
    buildZone();
  }

  function buildTabs(): void {
    tabsEl.replaceChildren();
    tabsEl.hidden = areas.length < 2;
    for (const a of areas) {
      const b = el('button', 'ae-tab');
      b.type = 'button';
      b.dataset.area = a.id;
      b.classList.toggle('is-active', a.id === active);
      const dot = el('i', 'ae-tab-dot');
      dot.hidden = !hasContent(a.id);
      b.append(el('span', undefined, a.label), dot);
      b.title = `${a.label} · ${fmtCm(a.physicalCm.w)} × ${fmtCm(a.physicalCm.h)} cm`;
      b.addEventListener('click', () => {
        setActiveArea(a.id);
        ext.onAreaChange?.(a.id);
      });
      tabsEl.appendChild(b);
    }
  }

  const fmtCm = (v: number): string => (Math.round(v * 10) / 10).toString().replace('.', ',');

  function layerLabel(l: ArtLayer): string {
    if (l.type === 'text') return l.text.split('\n')[0].trim() || 'Texto';
    return l.name || (l.type === 'image' ? 'Imagen' : 'Forma');
  }

  function drawThumb(cv: HTMLCanvasElement, l: ArtLayer): void {
    const c = cv.getContext('2d')!;
    const S = cv.width;
    c.clearRect(0, 0, S, S);
    const k = (S * 0.84) / Math.max(l.w, l.h);
    c.save();
    c.translate(S / 2, S / 2);
    c.scale(k, k);
    // Sin rotación, opacidad ni mosaico: la miniatura identifica la capa.
    const flat = { ...l, x: 0, y: 0, rotation: 0, opacity: 1, blend: 'normal' as BlendMode };
    if (flat.type === 'image') flat.tile = false;
    c.beginPath();
    c.rect(-S / k / 2, -S / k / 2, S / k, S / k);
    c.clip();
    drawLayer(c, flat, { width: l.w, height: l.h });
    c.restore();
  }

  let listDragging = false;
  function buildList(): void {
    if (listDragging) return;
    const s = cur();
    listEl.replaceChildren();
    const layers = s ? [...s.layers].reverse() : [];
    listTitle.textContent = layers.length ? `Capas · ${layers.length}` : 'Capas';
    if (!layers.length) {
      listEl.appendChild(el('p', 'ae-hint', 'Todavía no hay nada en esta zona. Subí una imagen, pegala con Ctrl+V o agregá un texto.'));
    }
    const marker = el('div', 'ae-dropline');
    marker.hidden = true;
    for (const l of layers) {
      const row = el('div', 'ae-layer');
      row.dataset.id = l.id;
      row.classList.toggle('is-selected', selByArea[active] === l.id);
      row.classList.toggle('is-hidden', l.hidden);
      const grip = el('span', 'ae-grip');
      grip.innerHTML = icon('grip');
      grip.title = 'Arrastrá para reordenar';
      const th = el('canvas', 'ae-thumb');
      th.width = th.height = 64;
      drawThumb(th, l);
      const name = el('span', 'ae-layer-name', layerLabel(l));
      const kind = el('span', 'ae-layer-kind', l.type === 'image' ? 'Imagen' : l.type === 'text' ? 'Texto' : 'Forma');
      const meta = el('div', 'ae-layer-meta');
      meta.append(name, kind);
      const eye = iconBtn(l.hidden ? 'eyeOff' : 'eye', l.hidden ? 'Mostrar' : 'Ocultar', () => {
        l.hidden = !l.hidden;
        invalidate();
        commit();
        requestDraw();
      }, 'ae-ibtn ae-ibtn--ghost');
      const lock = iconBtn(l.locked ? 'lock' : 'unlock', l.locked ? 'Desbloquear' : 'Bloquear', () => {
        l.locked = !l.locked;
        commit();
        buildProps();
        requestDraw();
      }, 'ae-ibtn ae-ibtn--ghost');
      lock.classList.toggle('is-on', l.locked);
      eye.classList.toggle('is-on', l.hidden);
      row.append(grip, th, meta, lock, eye);
      listEl.appendChild(row);

      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('button')) return;
        select(l.id);
      });
      row.addEventListener('pointerdown', (ev) => {
        const t = ev.target as HTMLElement;
        if (t.closest('button')) return;
        // Con el dedo sólo el agarre reordena: el resto de la fila deja scrollear.
        if (ev.pointerType === 'touch' && !t.closest('.ae-grip')) return;
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        const startY = ev.clientY;
        let slot = -1;
        const move = (e: PointerEvent): void => {
          if (!listDragging && Math.abs(e.clientY - startY) < 5) return;
          if (!listDragging) {
            listDragging = true;
            row.classList.add('is-dragging');
            row.setPointerCapture(e.pointerId);
          }
          const rows = Array.from(listEl.querySelectorAll<HTMLElement>('.ae-layer'));
          slot = rows.filter((r) => {
            const b = r.getBoundingClientRect();
            return e.clientY > b.top + b.height / 2;
          }).length;
          const lr = listEl.getBoundingClientRect();
          const ref = rows[Math.min(slot, rows.length - 1)].getBoundingClientRect();
          marker.hidden = false;
          marker.style.top = `${(slot < rows.length ? ref.top : ref.bottom) - lr.top - 1}px`;
        };
        const up = (): void => {
          row.removeEventListener('pointermove', move);
          row.removeEventListener('pointerup', up);
          row.removeEventListener('pointercancel', up);
          if (!listDragging) return;
          listDragging = false;
          const d = layers.indexOf(l);
          const nd = slot > d ? slot - 1 : slot;
          if (slot >= 0 && nd !== d) reorder(l, layers.length - 1 - nd);
          selByArea[active] = l.id;
          buildList();
          buildProps();
          requestDraw();
        };
        row.addEventListener('pointermove', move);
        row.addEventListener('pointerup', up);
        row.addEventListener('pointercancel', up);
      });
    }
    listEl.appendChild(marker);
    // Los puntitos de "tiene arte" de las pestañas dependen de las capas.
    tabsEl.querySelectorAll<HTMLElement>('.ae-tab').forEach((b) => {
      const dot = b.querySelector<HTMLElement>('.ae-tab-dot');
      if (dot && b.dataset.area) dot.hidden = !hasContent(b.dataset.area);
    });
  }

  // --- constructores de controles (registran su "sync" para el rAF) ---
  function group(title: string, parent: HTMLElement = propsEl): HTMLElement {
    const g = el('section', 'control-group ae-group');
    g.appendChild(el('h2', undefined, title));
    parent.appendChild(g);
    return g;
  }

  interface NumOpts {
    min?: number;
    max?: number;
    step?: number;
    dec?: number;
    title?: string;
    suffix?: string;
  }
  function numField(prefix: string, get: () => number, set: (v: number) => void, o: NumOpts = {}): HTMLElement {
    const wrap = el('label', 'ae-num');
    if (o.title) wrap.title = o.title;
    const pre = el('span', 'ae-num-pre', prefix);
    const inp = el('input');
    inp.type = 'number';
    inp.step = String(o.step ?? 1);
    if (o.min !== undefined) inp.min = String(o.min);
    if (o.max !== undefined) inp.max = String(o.max);
    inp.inputMode = 'decimal';
    const fmt = (): string => {
      const p = Math.pow(10, o.dec ?? 0);
      return String(Math.round(get() * p) / p);
    };
    inp.value = fmt();
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      if (!isFinite(v)) return;
      set(clamp(v, o.min ?? -Infinity, o.max ?? Infinity));
      invalidate();
    });
    inp.addEventListener('change', () => {
      inp.value = fmt();
      commit();
    });
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') inp.blur();
    });
    syncers.push(() => {
      if (document.activeElement !== inp) {
        const v = fmt();
        if (inp.value !== v) inp.value = v;
      }
    });
    wrap.append(pre, inp);
    if (o.suffix) wrap.appendChild(el('span', 'ae-num-suf', o.suffix));
    return wrap;
  }

  interface SliderOpts {
    min: number;
    max: number;
    step: number;
    fmt?: (v: number) => string;
  }
  function slider(label: string, get: () => number, set: (v: number) => void, o: SliderOpts): HTMLElement {
    const row = el('label', 'ae-slider');
    const out = el('output');
    const inp = el('input');
    inp.type = 'range';
    inp.min = String(o.min);
    inp.max = String(o.max);
    inp.step = String(o.step);
    const fmt = o.fmt ?? ((v: number): string => String(Math.round(v)));
    const sync = (): void => {
      const v = get();
      if (document.activeElement !== inp || !op) inp.value = String(v);
      out.textContent = fmt(v);
      inp.style.setProperty('--ae-fill', `${((clamp(v, o.min, o.max) - o.min) / (o.max - o.min)) * 100}%`);
    };
    inp.addEventListener('input', () => {
      set(parseFloat(inp.value));
      invalidate();
      sync();
    });
    inp.addEventListener('change', () => commit());
    syncers.push(sync);
    sync();
    const head = el('span', 'ae-slider-head');
    head.append(el('span', undefined, label), out);
    row.append(head, inp);
    return row;
  }

  function colorField(label: string, get: () => string, set: (hex: string) => void): HTMLElement {
    const row = el('div', 'ae-color');
    const hex = el('span', 'ae-color-hex', get().toUpperCase());
    const p = createColorPicker({
      getColor: get,
      getAlpha: () => 1,
      hasAlpha: false,
      onChange: (h) => {
        set(h.toUpperCase());
        hex.textContent = h.toUpperCase();
        invalidate();
        commitSoon();
      },
    });
    p.sync();
    pickers.push(p);
    row.append(el('span', 'ae-color-label', label), hex, p.swatch);
    return row;
  }

  function toggle(label: string, get: () => boolean, set: (v: boolean) => void): HTMLElement {
    const row = el('label', 'control-row ae-toggle');
    const inp = el('input', 'toggle-input');
    inp.type = 'checkbox';
    inp.checked = get();
    inp.addEventListener('change', () => {
      set(inp.checked);
      invalidate();
      commit();
      buildProps();
      buildZone();
    });
    row.append(el('span', 'control-label', label), inp);
    return row;
  }

  function selectField(label: string, opts: Array<[string, string]>, get: () => string, set: (v: string) => void): HTMLElement {
    const row = el('label', 'ae-select');
    const s = el('select');
    for (const [v, t] of opts) {
      const o = el('option', undefined, t);
      o.value = v;
      s.appendChild(o);
    }
    s.value = get();
    s.addEventListener('change', () => {
      set(s.value);
      invalidate();
      commit();
    });
    syncers.push(() => {
      if (document.activeElement !== s && s.value !== get()) s.value = get();
    });
    row.append(el('span', 'ae-select-label', label), s);
    return row;
  }

  function buildProps(): void {
    for (const p of pickers) p.destroy();
    pickers = [];
    syncers = [];
    propsEl.replaceChildren();
    const l = sel();
    const a = curArea();
    // Toda vía que cambia la selección pasa por acá: es el punto de aviso.
    selectionCb?.();
    if (!l || !a) return;
    const k = a.physicalCm.w / a.width; // cm por px
    const touchText = (): void => {
      if (l.type === 'text') fitText(l);
    };

    // --- acciones rápidas ---
    const g0 = group(layerLabel(l).slice(0, 28));
    g0.classList.add('ae-group--head');
    const bar = el('div', 'ae-actions');
    const act = (ic: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = iconBtn(ic, title, fn);
      bar.appendChild(b);
      return b;
    };
    const s = cur()!;
    act('centerH', 'Centrar horizontalmente', () => quick(l, 'centerH'));
    act('centerV', 'Centrar verticalmente', () => quick(l, 'centerV'));
    act('alignL', 'Alinear a la izquierda', () => quick(l, 'alignL'));
    act('alignR', 'Alinear a la derecha', () => quick(l, 'alignR'));
    act('alignT', 'Alinear arriba', () => quick(l, 'alignT'));
    act('alignB', 'Alinear abajo', () => quick(l, 'alignB'));
    act('contain', 'Ajustar a la zona (contener)', () => quick(l, 'contain'));
    act('cover', 'Cubrir la zona', () => quick(l, 'cover'));
    act('stretch', 'Llenar la zona (estampado completo)', () => quick(l, 'stretch'));
    act('flipH', 'Voltear horizontal', () => {
      l.flipH = !l.flipH;
      invalidate();
      commit();
    });
    act('flipV', 'Voltear vertical', () => {
      l.flipV = !l.flipV;
      invalidate();
      commit();
    });
    act('up', 'Traer adelante ( ] )', () => {
      reorder(l, s.layers.indexOf(l) + 1);
      buildList();
    });
    act('down', 'Enviar atrás ( [ )', () => {
      reorder(l, s.layers.indexOf(l) - 1);
      buildList();
    });
    act('copy', 'Duplicar (Ctrl+D)', () => duplicateLayer(l));
    act('trash', 'Borrar (Supr)', () => removeLayer(l)).classList.add('ae-ibtn--danger');
    g0.appendChild(bar);
    if (l.locked) g0.appendChild(el('p', 'ae-hint', 'Capa bloqueada: no se mueve desde el lienzo.'));

    // --- transformación ---
    const g1 = group('Posición y tamaño');
    const grid = el('div', 'ae-grid');
    grid.append(
      numField('X', () => l.x * k, (v) => (l.x = v / k), { dec: 1, step: 0.1, title: 'Centro, desde la izquierda (cm)' }),
      numField('Y', () => l.y * k, (v) => (l.y = v / k), { dec: 1, step: 0.1, title: 'Centro, desde arriba (cm)' }),
    );
    const setW = (v: number): void => {
      const px = Math.max(MIN_SIZE, v / k);
      const f = px / l.w;
      if (l.type === 'text') {
        l.size *= f;
        fitText(l);
      } else {
        if (l.lockAspect) l.h *= f;
        l.w = px;
      }
    };
    const setH = (v: number): void => {
      const px = Math.max(MIN_SIZE, v / k);
      const f = px / l.h;
      if (l.type === 'text') {
        l.size *= f;
        fitText(l);
      } else {
        if (l.lockAspect) l.w *= f;
        l.h = px;
      }
    };
    const wField = numField('An', () => l.w * k, setW, { dec: 1, step: 0.1, min: 0.1, title: 'Ancho (cm)' });
    const hField = numField('Al', () => l.h * k, setH, { dec: 1, step: 0.1, min: 0.1, title: 'Alto (cm)' });
    const lockBtn = iconBtn('link', 'Mantener proporción', () => {
      l.lockAspect = !l.lockAspect;
      lockBtn.classList.toggle('is-on', l.lockAspect);
      commit();
    }, 'ae-ibtn ae-linkbtn');
    lockBtn.classList.toggle('is-on', l.lockAspect || l.type === 'text');
    lockBtn.disabled = l.type === 'text';
    const sizeRow = el('div', 'ae-grid ae-grid--size');
    sizeRow.append(wField, lockBtn, hField);
    const grid2 = el('div', 'ae-grid');
    grid2.append(
      numField('∠', () => l.rotation / DEG, (v) => (l.rotation = v * DEG), { dec: 0, min: -360, max: 360, suffix: '°', title: 'Rotación (grados)' }),
      el('span', 'ae-unit-note', 'medidas en cm'),
    );
    g1.append(grid, sizeRow, grid2);
    g1.appendChild(slider('Opacidad', () => l.opacity * 100, (v) => (l.opacity = v / 100), { min: 0, max: 100, step: 1, fmt: (v) => `${Math.round(v)}%` }));
    g1.appendChild(selectField('Fusión', [['normal', 'Normal'], ['multiply', 'Multiplicar'], ['screen', 'Trama'], ['overlay', 'Superponer']], () => l.blend, (v) => (l.blend = v as BlendMode)));

    // --- propias del tipo ---
    if (l.type === 'text') {
      const g = group('Texto');
      const ta = el('textarea', 'ae-textarea');
      ta.rows = 2;
      ta.value = l.text;
      ta.spellcheck = false;
      ta.placeholder = 'Escribí tu texto…';
      ta.addEventListener('input', () => {
        l.text = ta.value;
        touchText();
        invalidate();
      });
      ta.addEventListener('change', () => commit());
      syncers.push(() => {
        if (document.activeElement !== ta && ta.value !== l.text) ta.value = l.text;
      });
      g.appendChild(ta);
      const fonts = availableFonts().map((f): [string, string] => [f.css, f.label]);
      if (!fonts.some(([css]) => css === l.font)) fonts.push([l.font, l.font.split(',')[0].replace(/"/g, '')]);
      const fontSel = selectField('Fuente', fonts, () => l.font, (v) => {
        l.font = v;
        touchText();
      });
      // Cada opción se ve con su propia fuente.
      fontSel.querySelectorAll('option').forEach((o) => (o.style.fontFamily = o.value));
      g.appendChild(fontSel);
      g.appendChild(selectField('Peso', WEIGHTS.map(([w, t]): [string, string] => [String(w), t]), () => String(l.weight), (v) => {
        l.weight = parseInt(v, 10);
        touchText();
      }));
      const row = el('div', 'ae-grid');
      row.append(
        numField('Tam', () => l.size * k * 10, (v) => {
          l.size = Math.max(2, v / k / 10);
          touchText();
        }, { dec: 0, min: 1, suffix: 'mm', title: 'Tamaño de la letra (mm)' }),
        colorField('Color', () => l.color, (h) => (l.color = h)),
      );
      g.appendChild(row);
      const seg = el('div', 'ae-seg');
      const mkSeg = (ic: string, title: string, on: () => boolean, fn: () => void): void => {
        const b = iconBtn(ic, title, () => {
          fn();
          touchText();
          invalidate();
          commit();
          seg.querySelectorAll('button').forEach((x, i) => x.classList.toggle('is-on', segState[i]()));
        }, 'ae-segbtn');
        b.classList.toggle('is-on', on());
        segState.push(on);
        seg.appendChild(b);
      };
      const segState: Array<() => boolean> = [];
      mkSeg('textL', 'Alinear a la izquierda', () => l.align === 'left', () => (l.align = 'left'));
      mkSeg('textC', 'Centrar', () => l.align === 'center', () => (l.align = 'center'));
      mkSeg('textR', 'Alinear a la derecha', () => l.align === 'right', () => (l.align = 'right'));
      const it = el('button', 'ae-segbtn ae-segbtn--italic', 'I');
      it.type = 'button';
      it.title = 'Cursiva';
      it.classList.toggle('is-on', l.italic);
      it.addEventListener('click', () => {
        l.italic = !l.italic;
        it.classList.toggle('is-on', l.italic);
        touchText();
        invalidate();
        commit();
      });
      const segRow = el('div', 'ae-segrow');
      segRow.append(seg, it);
      g.appendChild(segRow);
      g.appendChild(slider('Interlineado', () => l.lineHeight, (v) => {
        l.lineHeight = v;
        touchText();
      }, { min: 0.7, max: 2.2, step: 0.01, fmt: (v) => v.toFixed(2).replace('.', ',') }));
      g.appendChild(slider('Espaciado', () => l.tracking, (v) => {
        l.tracking = v;
        touchText();
      }, { min: -100, max: 600, step: 5 }));
      g.appendChild(slider('Curvatura', () => l.arc, (v) => {
        // Imán al cero: es fácil querer volver a texto recto.
        l.arc = Math.abs(v) < 4 ? 0 : v;
        touchText();
      }, { min: -100, max: 100, step: 1, fmt: (v) => (v === 0 ? 'recto' : `${Math.round(v)}`) }));
      g.appendChild(toggle('Contorno', () => l.stroke, (v) => {
        l.stroke = v;
        touchText();
      }));
      if (l.stroke) {
        g.appendChild(colorField('Color del contorno', () => l.strokeColor, (h) => (l.strokeColor = h)));
        g.appendChild(slider('Grosor', () => l.strokeWidth, (v) => {
          l.strokeWidth = v;
          touchText();
        }, { min: 0.5, max: 20, step: 0.5, fmt: (v) => `${v.toFixed(1).replace('.', ',')}%` }));
      }
    } else if (l.type === 'shape') {
      const g = group(l.shape === 'rect' ? 'Rectángulo' : 'Elipse');
      g.appendChild(toggle('Relleno', () => l.fill, (v) => (l.fill = v)));
      if (l.fill) g.appendChild(colorField('Color de relleno', () => l.fillColor, (h) => (l.fillColor = h)));
      g.appendChild(toggle('Trazo', () => l.stroke, (v) => (l.stroke = v)));
      if (l.stroke) {
        g.appendChild(colorField('Color del trazo', () => l.strokeColor, (h) => (l.strokeColor = h)));
        g.appendChild(slider('Grosor', () => l.strokeWidth * k * 10, (v) => (l.strokeWidth = v / k / 10), {
          min: 0.2, max: 30, step: 0.2, fmt: (v) => `${v.toFixed(1).replace('.', ',')} mm`,
        }));
      }
      if (l.shape === 'rect') {
        g.appendChild(slider('Redondeo', () => l.radius * 100, (v) => (l.radius = v / 100), { min: 0, max: 100, step: 1, fmt: (v) => `${Math.round(v)}%` }));
      }
    } else {
      const g = group('Imagen');
      // Calidad de impresión: px reales de la imagen por cm impreso.
      const dpi = el('p', 'ae-dpi');
      const syncDpi = (): void => {
        const v = Math.round(l.nw / ((l.w * k) / 2.54));
        dpi.textContent = `${l.nw} × ${l.nh} px · ${v} dpi al tamaño actual`;
        dpi.classList.toggle('is-low', v < 120);
        dpi.title = v < 120 ? 'Resolución baja para imprimir a este tamaño' : 'Resolución suficiente';
      };
      syncers.push(syncDpi);
      syncDpi();
      g.appendChild(dpi);
      g.appendChild(toggle('Repetir en mosaico', () => l.tile, (v) => (l.tile = v)));
      if (l.tile) {
        g.appendChild(slider('Separación', () => l.tileGap * 100, (v) => (l.tileGap = v / 100), { min: 0, max: 150, step: 1, fmt: (v) => `${Math.round(v)}%` }));
      }
      g.appendChild(toggle('Quitar fondo', () => l.removeBg, (v) => (l.removeBg = v)));
      if (l.removeBg) {
        g.appendChild(colorField('Color a quitar', () => l.bgColor, (h) => (l.bgColor = h)));
        g.appendChild(slider('Tolerancia', () => l.bgTolerance * 100, (v) => (l.bgTolerance = v / 100), { min: 1, max: 80, step: 1, fmt: (v) => `${Math.round(v)}%` }));
      }
    }
  }

  // Ubicaciones de un clic: elegir una subzona la deja como referencia de las
  // acciones de alinear y, si hay una capa, la encaja centrada adentro.
  function buildPlacements(a: PrintArea, s: ArtAreaData): void {
    placeEl.replaceChildren();
    placeEl.hidden = !a.placements?.length && !a.guides?.length;
    if (placeEl.hidden) return;
    const target = (): ArtLayer | null => sel() ?? [...s.layers].reverse().find((l) => !l.hidden && !l.locked) ?? null;
    const chipBtn = (label: string, title: string, on: boolean, fn: () => void): HTMLButtonElement => {
      const b = el('button', `ae-place${on ? ' is-on' : ''}`, label);
      b.type = 'button';
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };
    if (a.placements?.length) {
      placeEl.appendChild(el('h2', undefined, 'Ubicación'));
      const wrap = el('div', 'ae-places');
      const refId = refByArea[active] ?? null;
      wrap.appendChild(
        chipBtn('Zona completa', 'Alinear respecto de toda la zona', !refId, () => {
          refByArea[active] = null;
          requestDraw();
          buildZone();
        }),
      );
      for (const p of a.placements) {
        const cm = `${fmtCm(p.w * a.physicalCm.w)} × ${fmtCm(p.h * a.physicalCm.h)} cm`;
        const b = chipBtn(p.label, `Ubicar el diseño en «${p.label}» (${cm})`, p.id === refId, () => {
          refByArea[active] = p.id;
          hoverRef = null;
          const l = target();
          if (l) {
            select(l.id);
            quick(l, 'contain');
          } else requestDraw();
          buildZone();
        });
        b.addEventListener('pointerenter', () => {
          hoverRef = p.id;
          requestDraw();
        });
        b.addEventListener('pointerleave', () => {
          if (hoverRef === p.id) hoverRef = null;
          requestDraw();
        });
        wrap.appendChild(b);
      }
      placeEl.appendChild(wrap);
      const rp = refPlacement();
      placeEl.appendChild(
        el('p', 'ae-hint', rp ? `Centrar, alinear y ajustar ahora van respecto de «${rp.label}».` : 'Elegí una ubicación y el diseño se acomoda solo ahí adentro.'),
      );
    }
    if (a.guides?.length) {
      placeEl.appendChild(el('p', 'ae-place-title', 'Alinear a una línea'));
      const wrap = el('div', 'ae-places');
      for (const g of a.guides) {
        const mk = (label: string, title: string, k: -1 | 0 | 1): void => {
          wrap.appendChild(
            chipBtn(label, title, false, () => {
              const l = target();
              if (!l) return;
              select(l.id);
              const { hx, hy } = halfExtent(l);
              // k = -1: el diseño queda antes de la línea; 0: centrado; 1: después.
              if (g.axis === 'x') l.x = g.pos * a.width + k * hx;
              else l.y = g.pos * a.height + k * hy;
              invalidate();
              commit();
            }),
          );
        };
        if (g.axis === 'y') {
          mk(`Sobre ${g.label.toLowerCase()}`, `Apoyar el borde de abajo del diseño en la ${g.label.toLowerCase()}`, -1);
          mk(`Centrado en ${g.label.toLowerCase()}`, `Centrar el diseño en la ${g.label.toLowerCase()}`, 0);
          mk(`Bajo ${g.label.toLowerCase()}`, `Colgar el borde de arriba del diseño de la ${g.label.toLowerCase()}`, 1);
        } else {
          mk(`Centrado en ${g.label.toLowerCase()}`, `Centrar el diseño en ${g.label.toLowerCase()}`, 0);
        }
      }
      placeEl.appendChild(wrap);
    }
  }

  let zonePicker: { destroy: () => void } | null = null;
  function buildZone(): void {
    zonePicker?.destroy();
    zonePicker = null;
    zoneEl.replaceChildren();
    const a = curArea();
    const s = cur();
    if (!a || !s) return;
    zoneEl.appendChild(el('h2', undefined, `Zona · ${a.label}`));
    zoneEl.appendChild(el('p', 'ae-hint', `${fmtCm(a.physicalCm.w)} × ${fmtCm(a.physicalCm.h)} cm · ${a.width} × ${a.height} px`));
    buildPlacements(a, s);
    const row = el('label', 'control-row ae-toggle');
    const inp = el('input', 'toggle-input');
    inp.type = 'checkbox';
    inp.checked = s.bgOn;
    inp.addEventListener('change', () => {
      s.bgOn = inp.checked;
      invalidate();
      commit();
      buildZone();
    });
    row.append(el('span', 'control-label', 'Color de fondo'), inp);
    zoneEl.appendChild(row);
    if (s.bgOn) {
      const cr = el('div', 'ae-color');
      const hex = el('span', 'ae-color-hex', s.bgColor);
      const p = createColorPicker({
        getColor: () => s.bgColor,
        getAlpha: () => 1,
        hasAlpha: false,
        onChange: (h) => {
          s.bgColor = h.toUpperCase();
          hex.textContent = s.bgColor;
          invalidate();
          commitSoon();
        },
      });
      p.sync();
      zonePicker = p;
      cr.append(el('span', 'ae-color-label', 'Relleno pleno (se imprime)'), hex, p.swatch);
      zoneEl.appendChild(cr);
    }
    chip.textContent = `${a.label} · ${fmtCm(a.physicalCm.w)} × ${fmtCm(a.physicalCm.h)} cm`;
  }

  // ---------------------------------------------------------------- API ----
  function setAreas(next: PrintArea[], state?: Record<string, ArtAreaState>): void {
    if (commitTimer) {
      clearTimeout(commitTimer);
      commitTimer = 0;
    }
    op = null;
    guides = [];
    gesture = false;
    // Mismas zonas (el anfitrión reemplaza el arte: saca el ejemplo cuando
    // entra una imagen del usuario, lo re-tiñe…): no es un producto nuevo, así
    // que el historial sigue y el estado que llega pisa el paso actual. Si se
    // reiniciara, la primera imagen subida desde el panel no se podría deshacer.
    const same =
      hi >= 0 && next.length === areas.length &&
      next.every((a, i) => a.id === areas[i].id && a.width === areas[i].width && a.height === areas[i].height);
    const prevSel = same ? { ...selByArea } : {};
    areas = next.slice();
    for (const id of Object.keys(canvases)) if (!areas.some((a) => a.id === id)) delete canvases[id];
    st = {};
    for (const a of areas) {
      const cv = canvases[a.id] ?? document.createElement('canvas');
      if (cv.width !== a.width) cv.width = a.width;
      if (cv.height !== a.height) cv.height = a.height;
      canvases[a.id] = cv;
      st[a.id] = adoptState(state?.[a.id], a);
      const keep = prevSel[a.id];
      selByArea[a.id] = keep && st[a.id].layers.some((l) => l.id === keep) ? keep : null;
    }
    if (!areas.some((a) => a.id === active)) active = areas[0]?.id ?? '';
    if (same) {
      hist.length = hi + 1;
      hist[hi] = snapshot();
    } else {
      hist = [snapshot()];
      hi = 0;
      fitMode = true;
    }
    updateHistoryButtons();
    if (fitMode) fitView();
    buildPanel();
    invalidateAll();
  }

  function setActiveArea(id: string): void {
    if (id === active || !areaOf(id)) return;
    endOp();
    active = id;
    hoverId = null;
    fitMode = true;
    fitView();
    buildPanel();
    requestDraw();
  }

  function hasContent(areaId?: string): boolean {
    const ids = areaId ? [areaId] : areas.map((a) => a.id);
    return ids.some((id) => {
      const s = st[id];
      return !!s && (s.bgOn || s.layers.some((l) => !l.hidden));
    });
  }

  function moveSelectionTo(areaId: string, u: number, v: number): void {
    const a = areaOf(areaId);
    const s = st[areaId];
    if (!a || !s) return;
    if (areaId !== active) setActiveArea(areaId);
    let l = sel();
    if (!l || l.locked) {
      l = [...s.layers].reverse().find((x) => !x.locked && !x.hidden) ?? null;
      if (!l) return;
      select(l.id);
    }
    // Con un puntero apretado es un arrastre: se confirma al soltar. Sin
    // puntero (llamada suelta) queda el temporizador de siempre.
    const dragging = held.size > 0;
    if (dragging && commitTimer) commit(); // lo pendiente de antes es otro paso
    l.x = u * a.width;
    l.y = v * a.height;
    invalidate(areaId);
    if (dragging) {
      gesture = true;
      updateHistoryButtons();
    } else commitSoon();
  }

  function closeGesture(): void {
    if (gesture) commit();
  }
  const onWinPointerDown = (ev: PointerEvent): void => {
    held.add(ev.pointerId);
  };
  const onWinPointerUp = (ev: PointerEvent): void => {
    held.delete(ev.pointerId);
    if (!held.size) closeGesture();
  };
  // Si la ventana pierde el foco puede no llegar nunca el pointerup.
  const onWinBlur = (): void => {
    held.clear();
    closeGesture();
  };
  window.addEventListener('pointerdown', onWinPointerDown, true);
  window.addEventListener('pointerup', onWinPointerUp, true);
  window.addEventListener('pointercancel', onWinPointerUp, true);
  window.addEventListener('blur', onWinBlur);

  function selection(): ArtSelection | null {
    const l = sel();
    return l ? { id: l.id, name: layerLabel(l), type: l.type, locked: l.locked } : null;
  }

  function actOnSelection(action: SelectionAction): boolean {
    if (action === 'commit') {
      if (!commitTimer && !gesture) return false;
      commit();
      return true;
    }
    const l = sel();
    const a = curArea();
    if (!l || !a) return false;
    if (action === 'deselect') {
      select(null);
      return true;
    }
    if (action === 'duplicate') {
      duplicateLayer(l);
      return true;
    }
    if (l.locked) return false;
    if (action === 'remove') {
      removeLayer(l);
      return true;
    }
    if (action === 'center' || action === 'contain') {
      if (action === 'center') {
        l.x = a.width / 2;
        l.y = a.height / 2;
        invalidate();
        commit();
      } else quick(l, 'contain');
    } else if (action === 'grow' || action === 'shrink') {
      const k = action === 'grow' ? 1.08 : 1 / 1.08;
      // Ni invisible de chica ni varias veces más grande que la zona.
      const side = Math.max(l.w, l.h) * k;
      if (side < MIN_SIZE * 3 || side > Math.max(a.width, a.height) * 4) return false;
      if (l.type === 'text') {
        l.size *= k;
        fitText(l);
      } else {
        l.w *= k;
        l.h *= k;
      }
      invalidate();
      commitSoon();
    } else if (action === 'rotateLeft' || action === 'rotateRight') {
      // Pasos de 15° que caen siempre en múltiplos (0°, 15°, 30°…).
      const step = Math.PI / 12;
      const dir = action === 'rotateRight' ? 1 : -1;
      l.rotation = Math.round((l.rotation + dir * step) / step) * step;
      invalidate();
      commitSoon();
    } else {
      // Flechas: medio por ciento del lado menor de la zona por toque.
      const d = Math.max(1, Math.round(Math.min(a.width, a.height) * 0.005));
      if (action === 'left') l.x -= d;
      if (action === 'right') l.x += d;
      if (action === 'up') l.y -= d;
      if (action === 'down') l.y += d;
      invalidate();
      commitSoon();
    }
    return true;
  }

  function selectAt(areaId: string, u: number, v: number): boolean {
    const a = areaOf(areaId);
    const s = st[areaId];
    if (!a || !s) return false;
    if (areaId !== active) setActiveArea(areaId);
    const l = topLayerAt({ x: u * a.width, y: v * a.height });
    select(l ? l.id : null);
    return !!l;
  }

  function serialize(): Record<string, ArtAreaState> {
    if (commitTimer) commit();
    const out = snapshot();
    const seen = new Set<string>();
    let chars = 0;
    for (const s of Object.values(out)) {
      for (const l of s.layers) {
        if (l.type === 'image' && !seen.has(l.src)) {
          seen.add(l.src);
          chars += l.src.length;
        }
      }
    }
    if (chars > WARN_CHARS) {
      console.warn(`[arteditor] el arte pesa ~${(chars / 1e6).toFixed(1)} MB en imágenes: puede no entrar en localStorage.`);
    }
    return out;
  }

  // Escala de salida: 300 dpi según la medida real de la zona. Nunca por
  // debajo del lienzo nativo (pantallas chicas) ni por encima del tope.
  function exportScale(a: PrintArea): number {
    const q = ((a.physicalCm.w / 2.54) * EXPORT_DPI) / a.width;
    return Math.min(EXPORT_MAX / Math.max(a.width, a.height), Math.max(1, isFinite(q) ? q : 1));
  }

  function exportInfo(areaId: string): { width: number; height: number; dpi: number } | null {
    const a = areaOf(areaId);
    if (!a) return null;
    const q = exportScale(a);
    return { width: Math.round(a.width * q), height: Math.round(a.height * q), dpi: Math.round((a.width * q) / (a.physicalCm.w / 2.54)) };
  }

  async function ensureImage(src: string): Promise<void> {
    if (images.get(src)) return;
    const img = new Image();
    img.src = src;
    try {
      await img.decode();
      images.set(src, img);
    } catch {
      /* se exporta sin esa capa, igual que en pantalla */
    }
  }

  // PNG transparente listo para imprimir: se vuelve a dibujar capa por capa a
  // 300 dpi de la medida real (el lienzo de la textura ronda los 130 dpi) y
  // lleva la densidad escrita, así se abre al tamaño físico correcto.
  async function exportArea(areaId: string): Promise<Blob> {
    const a = areaOf(areaId);
    const s = st[areaId];
    if (!a || !s) throw new Error(`Zona desconocida: ${areaId}`);
    await Promise.all(s.layers.filter((l): l is ImageLayer => l.type === 'image' && !l.hidden).map((l) => ensureImage(l.src)));
    let q = exportScale(a);
    for (;;) {
      const cv = document.createElement('canvas');
      cv.width = Math.round(a.width * q);
      cv.height = Math.round(a.height * q);
      const c = cv.getContext('2d');
      let blob: Blob | null = null;
      if (c) {
        paintArea(c, a, s, q);
        blob = await new Promise<Blob | null>((resolve) => cv.toBlob(resolve, 'image/png'));
      }
      cv.width = cv.height = 0; // soltar la memoria ya
      if (blob) return withPngDensity(blob, Math.round((a.width * q) / (a.physicalCm.w / 100)));
      // Lienzo demasiado grande para este navegador (iOS): se baja de a pasos.
      if (q <= 1) throw new Error('No se pudo exportar el arte');
      q = Math.max(1, q * 0.7);
    }
  }

  function destroy(): void {
    destroyed = true;
    if (raf) cancelAnimationFrame(raf);
    if (commitTimer) clearTimeout(commitTimer);
    ro.disconnect();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('paste', onPaste);
    window.removeEventListener('pointerdown', onWinPointerDown, true);
    window.removeEventListener('pointerup', onWinPointerUp, true);
    window.removeEventListener('pointercancel', onWinPointerUp, true);
    window.removeEventListener('blur', onWinBlur);
    for (const p of pickers) p.destroy();
    pickers = [];
    zonePicker?.destroy();
    root.remove();
    panel.remove();
  }

  const api: ArtEditorImpl = {
    canvases,
    setAreas,
    setActiveArea,
    get activeArea() {
      return active;
    },
    setSurfaceColor(color: string) {
      surfaceColor = color;
      requestDraw();
    },
    addImageFile: (file: File) => addImage(file),
    addText,
    moveSelectionTo,
    selectAt,
    hasContent,
    undo,
    redo,
    serialize,
    exportArea,
    exportInfo,
    destroy,
    getView: () => ({ zoom, ox, oy }),
    selection,
    actOnSelection,
    get onSelection() {
      return selectionCb;
    },
    set onSelection(fn: (() => void) | null) {
      selectionCb = fn;
    },
  };

  updateHistoryButtons();
  resize();
  return api;
}
