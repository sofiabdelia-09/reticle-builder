// Modelo del Generador de Pixel Art, sin DOM: los ajustes, el documento
// (grilla de la imagen + encuadre + retoques) y lo que se guarda en la sesión.
// Los documentos son inmutables: el historial sólo guarda referencias.
import { hexToRgb, isHex } from './color.ts';
import { applyEdits, editsFromJSON, editsToJSON, recordEdits, remapEdits, type EditLayer, type GridSize } from './pixeledits.ts';
import type { DitherMode } from './pixeldither.ts';
import { MAX_GRID_CELLS, type BgMode, type Cell, type PixelGrid, type QuantizeGridOpts, type SampledGrid } from './pixelize.ts';
import { MAX_COLORS, MIN_COLORS, type ColorMetric } from './pixelquant.ts';
import { cropToContent, mirrorGrid, shiftGrid, type MirrorAxis } from './pixeltools.ts';
import { PALETTES } from './palettes.ts';

export const MIN_COLS = 8;
export const MAX_COLS = 200;
export const MAX_BRUSH = 12;
export const MAX_CELL_PX = 400;

// ------------------------------------------------------------- ajustes ----

/** Lo que define cómo se pixela. Entra en el historial. */
export interface Settings {
  cols: number;
  grayscale: boolean;
  alphaThreshold: number; // 0..1
  removeBg: boolean;
  bgColor: string;
  bgTolerance: number; // 0..1
  bgMode: BgMode;
  paletteId: string; // 'original' | 'cc' | 'custom' | 'p0'..'pN'
  customPalette: string[];
  reduce: boolean; // reducir a maxColors (sólo sin paleta)
  maxColors: number;
  fixedColors: string[];
  metric: ColorMetric;
  dither: DitherMode | 'none';
  ditherStrength: number; // 0..1
}

export type SizeMode = 'px' | 'cm';

/** Preferencias de dibujo y exportación: no cambian la grilla ni van al historial. */
export interface Prefs {
  brush: string;
  brushSize: number;
  symmetryX: boolean;
  symmetryY: boolean;
  fillShapes: boolean;
  contiguous: boolean; // balde: sólo lo conectado
  showGrid: boolean;
  sizeMode: SizeMode;
  cellPx: number;
  cm: number;
  cmSide: 'width' | 'height';
  pngBg: boolean;
  pngBgColor: string;
  perCell: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  cols: 64,
  grayscale: false,
  alphaThreshold: 0.5,
  removeBg: false,
  bgColor: '#FFFFFF',
  bgTolerance: 0.12,
  bgMode: 'global',
  paletteId: 'original',
  customPalette: [],
  reduce: false,
  maxColors: 16,
  fixedColors: [],
  metric: 'oklab',
  dither: 'none',
  ditherStrength: 0.7,
};

export const DEFAULT_PREFS: Prefs = {
  brush: '#000000',
  brushSize: 1,
  symmetryX: false,
  symmetryY: false,
  fillShapes: false,
  contiguous: true,
  showGrid: false,
  sizeMode: 'px',
  cellPx: 16,
  cm: 20,
  cmSide: 'width',
  pngBg: false,
  pngBgColor: '#FFFFFF',
  perCell: false,
};

/** Lista de HEX pegada (una por línea, o con comas o espacios), sin repetidos. */
export function parseHexList(text: string): string[] {
  return cleanColors(text.split(/[\s,;]+/));
}

/** Deja sólo los HEX válidos, en mayúsculas, con # y sin repetidos. */
export function cleanColors(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const c of list) if (typeof c === 'string' && isHex(c)) out.add(`#${c.trim().replace('#', '').toUpperCase()}`);
  return [...out];
}

type Raw = Record<string, unknown>;
const asRaw = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});

function reader(raw: Raw) {
  return {
    num(k: string, def: number, min: number, max: number, integer = false): number {
      const v = raw[k];
      if (typeof v !== 'number' || !Number.isFinite(v)) return def;
      const c = Math.min(max, Math.max(min, v));
      return integer ? Math.round(c) : c;
    },
    bool: (k: string, def: boolean): boolean => (typeof raw[k] === 'boolean' ? (raw[k] as boolean) : def),
    hex: (k: string, def: string): string => cleanColors([raw[k]])[0] ?? def,
    pick: <T extends string>(k: string, def: T, allowed: readonly T[]): T =>
      allowed.includes(raw[k] as T) ? (raw[k] as T) : def,
  };
}

/** Valida campo por campo lo guardado (sesión o metadata de un SVG). */
export function readSettings(data: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const raw = asRaw(data);
  const r = reader(raw);
  return {
    cols: r.num('cols', base.cols, MIN_COLS, MAX_COLS, true),
    grayscale: r.bool('grayscale', base.grayscale),
    alphaThreshold: r.num('alphaThreshold', base.alphaThreshold, 0, 1),
    removeBg: r.bool('removeBg', base.removeBg),
    bgColor: r.hex('bgColor', base.bgColor),
    bgTolerance: r.num('bgTolerance', base.bgTolerance, 0, 1),
    bgMode: r.pick('bgMode', base.bgMode, ['global', 'edges']),
    paletteId: r.pick('paletteId', base.paletteId, ['original', 'cc', 'custom', ...PALETTES.map((p) => p.id)]),
    customPalette: Array.isArray(raw.customPalette) ? cleanColors(raw.customPalette) : base.customPalette,
    reduce: r.bool('reduce', base.reduce),
    maxColors: r.num('maxColors', base.maxColors, MIN_COLORS, MAX_COLORS, true),
    fixedColors: Array.isArray(raw.fixedColors) ? cleanColors(raw.fixedColors).slice(0, MAX_COLORS) : base.fixedColors,
    metric: r.pick('metric', base.metric, ['rgb', 'oklab']),
    dither: r.pick('dither', base.dither, ['none', 'bayer4', 'bayer8', 'floyd']),
    ditherStrength: r.num('ditherStrength', base.ditherStrength, 0, 1),
  };
}

export function readPrefs(data: unknown, base: Prefs = DEFAULT_PREFS): Prefs {
  const r = reader(asRaw(data));
  return {
    brush: r.hex('brush', base.brush),
    brushSize: r.num('brushSize', base.brushSize, 1, MAX_BRUSH, true),
    symmetryX: r.bool('symmetryX', base.symmetryX),
    symmetryY: r.bool('symmetryY', base.symmetryY),
    fillShapes: r.bool('fillShapes', base.fillShapes),
    contiguous: r.bool('contiguous', base.contiguous),
    showGrid: r.bool('showGrid', base.showGrid),
    sizeMode: r.pick('sizeMode', base.sizeMode, ['px', 'cm']),
    cellPx: r.num('cellPx', base.cellPx, 1, MAX_CELL_PX, true),
    cm: r.num('cm', base.cm, 0.5, 500),
    cmSide: r.pick('cmSide', base.cmSide, ['width', 'height']),
    pngBg: r.bool('pngBg', base.pngBg),
    pngBgColor: r.hex('pngBgColor', base.pngBgColor),
    perCell: r.bool('perCell', base.perCell),
  };
}

/** Ajustes → opciones de `quantizeSamples`, con la paleta ya resuelta. */
export function quantizeOpts(s: Settings, palette: string[] | null): QuantizeGridOpts {
  return {
    grayscale: s.grayscale,
    palette,
    maxColors: s.reduce ? s.maxColors : null,
    fixedColors: s.fixedColors,
    metric: s.metric,
    dither: s.dither === 'none' ? null : { mode: s.dither, strength: s.ditherStrength },
  };
}

/** Una grilla ya armada (un SVG importado) como muestreo, para poder cambiarle los colores. */
export function samplesFromGrid(grid: PixelGrid): SampledGrid {
  const rgb = new Uint8ClampedArray(grid.cells.length * 3);
  const filled = new Uint8Array(grid.cells.length);
  grid.cells.forEach((c, i) => {
    if (c == null) return;
    const { r, g, b } = hexToRgb(c);
    filled[i] = 1;
    rgb.set([r, g, b], i * 3);
  });
  return { cols: grid.cols, rows: grid.rows, rgb, filled };
}

// ------------------------------------------------------------ encuadre ----

/** Cambios de encuadre. Las medidas son fracciones del ancho y el alto, para
 *  poder repetirlos cuando se vuelve a pixelar con otra resolución. */
export type FrameOp =
  | { t: 'flip'; axis: MirrorAxis }
  | { t: 'shift'; dx: number; dy: number } // lo que sale por un lado entra por el otro
  | { t: 'crop'; x: number; y: number; w: number; h: number };

export function applyOp(grid: PixelGrid, op: FrameOp): PixelGrid {
  const { cols, rows, cells } = grid;
  if (op.t === 'flip') return mirrorGrid(grid, op.axis);
  if (op.t === 'shift') return shiftGrid(grid, Math.round(op.dx * cols), Math.round(op.dy * rows), true);
  const w = Math.min(cols, Math.max(1, Math.round(op.w * cols)));
  const h = Math.min(rows, Math.max(1, Math.round(op.h * rows)));
  const x0 = Math.min(cols - w, Math.max(0, Math.round(op.x * cols)));
  const y0 = Math.min(rows - h, Math.max(0, Math.round(op.y * rows)));
  const out: Cell[] = [];
  for (let y = y0; y < y0 + h; y++) out.push(...cells.slice(y * cols + x0, y * cols + x0 + w));
  return { cols: w, rows: h, cells: out };
}

/** Recorte al dibujo, o null si no hay nada que recortar. */
export function cropOp(grid: PixelGrid): FrameOp | null {
  const c = cropToContent(grid);
  if (!c || (c.grid.cols === grid.cols && c.grid.rows === grid.rows)) return null;
  return { t: 'crop', x: c.x / grid.cols, y: c.y / grid.rows, w: c.grid.cols / grid.cols, h: c.grid.rows / grid.rows };
}

function pushOp(ops: FrameOp[], op: FrameOp): FrameOp[] {
  const last = ops[ops.length - 1];
  if (last?.t === 'shift' && op.t === 'shift') {
    const merged = { t: 'shift' as const, dx: last.dx + op.dx, dy: last.dy + op.dy };
    const still = Math.abs(merged.dx % 1) < 1e-9 && Math.abs(merged.dy % 1) < 1e-9;
    return still ? ops.slice(0, -1) : [...ops.slice(0, -1), merged];
  }
  if (last?.t === 'flip' && op.t === 'flip' && last.axis === op.axis) return ops.slice(0, -1);
  return [...ops, op];
}

// ----------------------------------------------------------- documento ----

/** Los retoques tal como se hicieron, con el tamaño de grilla de ese momento. */
export interface EditOrigin extends GridSize {
  edits: EditLayer;
}

export interface PixelDoc {
  readonly settings: Settings;
  readonly ops: FrameOp[];
  /** Grilla que sale de la imagen, ya encuadrada y sin retoques. */
  readonly base: PixelGrid;
  /** De acá se recalculan los retoques en cada resolución: bajar y volver a
   *  subir no los degrada. */
  readonly origin: EditOrigin;
  readonly edits: EditLayer;
  readonly grid: PixelGrid; // base + edits: lo que se ve y se exporta
}

/** Arma el documento a partir de una base ya encuadrada. */
export function composeDoc(settings: Settings, base: PixelGrid, ops: FrameOp[], origin?: EditOrigin): PixelDoc {
  const from = origin ?? { cols: base.cols, rows: base.rows, edits: new Map() };
  const edits = remapEdits(from.edits, from, base);
  return { settings, ops, base, origin: from, edits, grid: applyEdits(base, edits) };
}

/** Vuelve a pixelar: `raw` es la grilla nueva, sin encuadrar. Conserva encuadre y retoques. */
export function rebuildDoc(doc: PixelDoc, settings: Settings, raw: PixelGrid): PixelDoc {
  return composeDoc(settings, doc.ops.reduce(applyOp, raw), doc.ops, doc.origin);
}

/** Registra como retoque la diferencia entre la grilla actual y `after`. Si no
 *  cambió nada devuelve el mismo documento. */
export function editDoc(doc: PixelDoc, after: PixelGrid): PixelDoc {
  if (!after.cells.some((c, i) => c !== doc.grid.cells[i])) return doc;
  const edits = recordEdits(doc.edits, doc.grid, after);
  return { ...doc, edits, origin: { cols: after.cols, rows: after.rows, edits }, grid: after };
}

export function clearEdits(doc: PixelDoc): PixelDoc {
  return composeDoc(doc.settings, doc.base, doc.ops);
}

/** Refleja, desplaza o recorta todo, retoques incluidos. */
export function frameDoc(doc: PixelDoc, op: FrameOp): PixelDoc {
  // La capa pasa por la misma operación como una grilla más: '' = celda borrada.
  const marks: PixelGrid = { cols: doc.grid.cols, rows: doc.grid.rows, cells: new Array(doc.grid.cells.length).fill(null) };
  for (const [i, c] of doc.edits) marks.cells[i] = c ?? '';
  const moved = applyOp(marks, op);
  const edits: EditLayer = new Map();
  moved.cells.forEach((c, i) => {
    if (c != null) edits.set(i, c === '' ? null : c);
  });
  const base = applyOp(doc.base, op);
  return composeDoc(doc.settings, base, pushOp(doc.ops, op), { cols: base.cols, rows: base.rows, edits });
}

/** Cuántos retoques originales no se ven con la resolución actual (al achicar,
 *  varias celdas caen en una sola y gana una). */
export function lostEdits(doc: PixelDoc): number {
  const { origin, edits, base } = doc;
  let lost = 0;
  for (const [i, value] of origin.edits) {
    const x = Math.floor((((i % origin.cols) + 0.5) * base.cols) / origin.cols);
    const y = Math.floor(((Math.floor(i / origin.cols) + 0.5) * base.rows) / origin.rows);
    const at = y * base.cols + x;
    if (!edits.has(at) || edits.get(at) !== value) lost++;
  }
  return lost;
}

// -------------------------------------------------------------- sesión ----

interface PackedGrid {
  cols: number;
  rows: number;
  colors: string[];
  runs: number[]; // pares [índice en colors (-1 = transparente), cantidad]
}

export function packGrid(grid: PixelGrid): PackedGrid {
  const index = new Map<string, number>();
  const runs: number[] = [];
  for (const c of grid.cells) {
    let k = -1;
    if (c != null) {
      k = index.get(c) ?? index.size;
      index.set(c, k);
    }
    if (runs.length && runs[runs.length - 2] === k) runs[runs.length - 1]++;
    else runs.push(k, 1);
  }
  return { cols: grid.cols, rows: grid.rows, colors: [...index.keys()], runs };
}

const validSize = (cols: unknown, rows: unknown): boolean =>
  Number.isInteger(cols) && Number.isInteger(rows) && (cols as number) > 0 && (rows as number) > 0 &&
  (cols as number) * (rows as number) <= MAX_GRID_CELLS;

export function unpackGrid(data: unknown): PixelGrid | null {
  const { cols, rows, colors, runs } = asRaw(data);
  if (!validSize(cols, rows) || !Array.isArray(colors) || !Array.isArray(runs)) return null;
  if (!colors.every((c) => typeof c === 'string' && /^#[0-9A-F]{6}$/.test(c))) return null;
  const total = (cols as number) * (rows as number);
  const cells: Cell[] = [];
  for (let i = 0; i < runs.length; i += 2) {
    const [k, n] = [runs[i], runs[i + 1]];
    if (!Number.isInteger(k) || k < -1 || k >= colors.length) return null;
    if (!Number.isInteger(n) || n < 1 || cells.length + n > total) return null;
    for (let j = 0; j < n; j++) cells.push(k < 0 ? null : colors[k]);
  }
  return cells.length === total ? { cols: cols as number, rows: rows as number, cells } : null;
}

export interface SessionData {
  doc: PixelDoc;
  prefs: Prefs;
  /** Grilla de partida cuando no hay imagen (SVG importado). */
  source: PixelGrid | null;
  /** La imagen se guarda aparte; este id dice si es la de esta sesión. */
  imageId: string | null;
}

export function sessionToJSON(s: SessionData): unknown {
  const { doc } = s;
  return {
    v: 2,
    settings: doc.settings,
    prefs: s.prefs,
    ops: doc.ops,
    base: packGrid(doc.base),
    edits: { cols: doc.origin.cols, rows: doc.origin.rows, list: editsToJSON(doc.origin.edits) },
    source: s.source ? packGrid(s.source) : null,
    imageId: s.imageId,
  };
}

function readOps(data: unknown): FrameOp[] {
  if (!Array.isArray(data)) return [];
  const out: FrameOp[] = [];
  const nums = (o: Raw, keys: string[]): boolean => keys.every((k) => Number.isFinite(o[k]));
  for (const item of data) {
    const o = asRaw(item);
    if (o.t === 'flip' && (o.axis === 'x' || o.axis === 'y')) out.push({ t: 'flip', axis: o.axis });
    else if (o.t === 'shift' && nums(o, ['dx', 'dy'])) out.push({ t: 'shift', dx: o.dx as number, dy: o.dy as number });
    else if (o.t === 'crop' && nums(o, ['x', 'y', 'w', 'h'])) {
      out.push({ t: 'crop', x: o.x as number, y: o.y as number, w: o.w as number, h: o.h as number });
    }
  }
  return out;
}

/** Lee una sesión del formato actual; null si no se puede usar. */
export function sessionFromJSON(data: unknown): SessionData | null {
  const raw = asRaw(data);
  const base = raw.v === 2 ? unpackGrid(raw.base) : null;
  if (!base) return null;
  const e = asRaw(raw.edits);
  const origin = validSize(e.cols, e.rows)
    ? { cols: e.cols as number, rows: e.rows as number, edits: editsFromJSON(e.list) }
    : undefined;
  if (origin) for (const i of origin.edits.keys()) if (i >= origin.cols * origin.rows) origin.edits.delete(i);
  return {
    doc: composeDoc(readSettings(raw.settings), base, readOps(raw.ops), origin),
    prefs: readPrefs(raw.prefs),
    source: unpackGrid(raw.source),
    imageId: typeof raw.imageId === 'string' ? raw.imageId : null,
  };
}

export interface LegacySession {
  settings: Settings;
  prefs: Prefs;
  grid: PixelGrid; // con los retoques ya mezclados
  img: string | null;
}

/** Lee la sesión v1, la de antes de separar los retoques. */
export function legacySession(data: unknown): LegacySession | null {
  const raw = asRaw(data);
  const g = asRaw(raw.grid);
  if (raw.v !== 1 || !validSize(g.cols, g.rows) || !Array.isArray(g.cells)) return null;
  if (g.cells.length !== (g.cols as number) * (g.rows as number)) return null;
  return {
    // la versión vieja comparaba siempre en RGB
    settings: readSettings(raw.state, { ...DEFAULT_SETTINGS, metric: 'rgb' }),
    prefs: readPrefs(raw.state),
    grid: { cols: g.cols as number, rows: g.rows as number, cells: g.cells.map((c) => cleanColors([c])[0] ?? null) },
    img: typeof raw.img === 'string' && raw.img.startsWith('data:image/') ? raw.img : null,
  };
}

/** Recupera los retoques de una sesión v1 comparando con lo que da la imagen.
 *  La copia guardada de la imagen puede estar reducida, así que las diferencias
 *  mínimas de color no cuentan. */
export function guessEdits(base: PixelGrid, saved: PixelGrid, tolerance = 24): EditLayer {
  const edits: EditLayer = new Map();
  if (base.cols !== saved.cols || base.rows !== saved.rows) return edits;
  saved.cells.forEach((c, i) => {
    const b = base.cells[i];
    if (c === b) return;
    if (c != null && b != null) {
      const [p, q] = [hexToRgb(c), hexToRgb(b)];
      if (Math.hypot(p.r - q.r, p.g - q.g, p.b - q.b) <= tolerance) return;
    }
    edits.set(i, c);
  });
  return edits;
}
