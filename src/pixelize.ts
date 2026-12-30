import { hexToRgb, rgbToHex } from './color.ts';
import { ditherToPalette, type DitherOpts } from './pixeldither.ts';
import { createMatcher, quantize, type ColorMetric } from './pixelquant.ts';

// Una celda es un color HEX o null (transparente). El modelo es una grilla
// row-major de cols*rows celdas: cada celda es un "píxel" y, al exportar, un <rect>.
export type Cell = string | null;

export interface PixelGrid {
  cols: number;
  rows: number;
  cells: Cell[]; // length = cols * rows
}

/** Límites de la grilla: de lado (imágenes muy altas) y de celdas (SVG importado). */
export const MAX_GRID_SIDE = 1000;
export const MAX_GRID_CELLS = 250_000;

/**
 * Dónde se quita el color de fondo: en toda la imagen (`global`), o sólo lo que
 * está conectado con el borde (`edges`), que respeta ese color dentro del dibujo.
 */
export type BgMode = 'global' | 'edges';

export interface SampleOpts {
  alphaThreshold: number; // 0..1: cobertura mínima de un bloque para contar como píxel
  bg: string | null; // HEX del color de fondo a quitar (null => no quitar nada)
  bgTolerance: number; // 0..1: qué tan parecido a `bg` cuenta como fondo
  bgMode?: BgMode; // por defecto 'global'
}

export interface QuantizeGridOpts {
  grayscale: boolean;
  palette: string[] | null; // HEX[]; null => sin paleta (color promedio del bloque)
  /** Sin paleta: reducir a esta cantidad de colores (2..32). Con paleta se ignora. */
  maxColors?: number | null;
  /** Colores que `maxColors` tiene que conservar. */
  fixedColors?: string[];
  metric?: ColorMetric; // cómo se busca el color más cercano; por defecto 'rgb'
  dither?: DitherOpts | null; // sólo actúa si hay paleta o `maxColors`
}

export interface GridOpts extends SampleOpts, QuantizeGridOpts {}

/** Un color promedio por celda, antes de pasar a gris o ajustar a una paleta. */
export interface SampledGrid {
  cols: number;
  rows: number;
  rgb: Uint8ClampedArray; // 3 valores por celda
  filled: Uint8Array; // 1 = con color, 0 = transparente
}

// distancia máxima posible entre dos colores RGB (sqrt(255^2 * 3))
const MAX_RGB_DIST = 441.6729559300637;

// límite del canvas de trabajo: acota memoria/costo del promediado manual
const MAX_WORK_DIM = 1200;

/**
 * Tamaño de la grilla para una imagen de w×h con `cols` de ancho. Si el alto
 * pasara de MAX_GRID_SIDE se achican las dos medidas, para no deformar.
 */
export function gridSizeFor(w: number, h: number, cols: number): { cols: number; rows: number } {
  const ratio = h / w || 1;
  const c = Math.min(MAX_GRID_SIDE, Math.max(1, Math.round(cols)));
  const rows = Math.max(1, Math.round(c * ratio));
  if (rows <= MAX_GRID_SIDE) return { cols: c, rows };
  return { cols: Math.max(1, Math.round(MAX_GRID_SIDE / ratio)), rows: MAX_GRID_SIDE };
}

// 1 = píxel de fondo. En modo 'edges' inunda desde el borde, atravesando también
// lo que ya era transparente.
function backgroundMask(data: ArrayLike<number>, w: number, h: number, opts: SampleOpts): Uint8Array | null {
  if (!opts.bg) return null;
  const { r, g, b } = hexToRgb(opts.bg);
  const maxDist2 = (MAX_RGB_DIST * opts.bgTolerance) ** 2;
  const total = w * h;
  const like = new Uint8Array(total);
  for (let i = 0, p = 0; i < total; i++, p += 4) {
    const dr = data[p] - r;
    const dg = data[p + 1] - g;
    const db = data[p + 2] - b;
    if (data[p + 3] === 0 || dr * dr + dg * dg + db * db <= maxDist2) like[i] = 1;
  }
  if (opts.bgMode !== 'edges') return like;

  const out = new Uint8Array(total);
  const stack = new Int32Array(total); // cada píxel entra una sola vez
  let top = 0;
  const visit = (i: number) => {
    if (!like[i] || out[i]) return;
    out[i] = 1;
    stack[top++] = i;
  };
  for (let x = 0; x < w; x++) {
    visit(x);
    visit((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    visit(y * w);
    visit(y * w + w - 1);
  }
  while (top) {
    const i = stack[--top];
    const x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < total - w) visit(i + w);
  }
  return out;
}

/**
 * Paso 1, núcleo puro: promedia los píxeles RGBA de cada bloque **ponderando
 * por alfa** (los transparentes no aportan color, así el contorno de un PNG no
 * se ensucia con gris). Un bloque con cobertura menor a `alphaThreshold` queda
 * transparente.
 */
export function samplePixels(
  data: ArrayLike<number>,
  w: number,
  h: number,
  cols: number,
  rows: number,
  opts: SampleOpts,
): SampledGrid {
  const bg = backgroundMask(data, w, h, opts);
  const rgb = new Uint8ClampedArray(cols * rows * 3);
  const filled = new Uint8Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) {
    const y0 = Math.floor((cy * h) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * h) / rows));
    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.floor((cx * w) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * w) / cols));
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * w + x;
          const p = i * 4;
          const a = bg && bg[i] ? 0 : data[p + 3];
          sumR += data[p] * a;
          sumG += data[p + 1] * a;
          sumB += data[p + 2] * a;
          sumA += a;
          n++;
        }
      }
      if (sumA === 0 || sumA / (n * 255) < opts.alphaThreshold) continue; // transparente
      const i = cy * cols + cx;
      filled[i] = 1;
      rgb[i * 3] = Math.round(sumR / sumA);
      rgb[i * 3 + 1] = Math.round(sumG / sumA);
      rgb[i * 3 + 2] = Math.round(sumB / sumA);
    }
  }
  return { cols, rows, rgb, filled };
}

/** Paso 1: imagen → color promedio de cada celda (alto por proporción). */
export function sampleImage(img: HTMLImageElement, cols: number, opts: SampleOpts): SampledGrid {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;

  // canvas de trabajo a resolución nativa (acotada) para promediar nosotros
  let sw = iw;
  let sh = ih;
  const biggest = Math.max(iw, ih);
  if (biggest > MAX_WORK_DIM) {
    const r = MAX_WORK_DIM / biggest;
    sw = Math.max(1, Math.round(iw * r));
    sh = Math.max(1, Math.round(ih * r));
  }
  const size = gridSizeFor(sw, sh, cols);

  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const ctx = tmp.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;
  return samplePixels(data, sw, sh, size.cols, size.rows, opts);
}

/** Paso 2, puro: gris opcional y ajuste a una paleta o a N colores, con tramado opcional. */
export function quantizeSamples(samples: SampledGrid, opts: QuantizeGridOpts): PixelGrid {
  const { cols, rows, filled } = samples;
  const total = cols * rows;
  let rgb = samples.rgb;
  if (opts.grayscale) {
    rgb = new Uint8ClampedArray(total * 3);
    for (let i = 0; i < total; i++) {
      const p = i * 3;
      const avg = Math.round((samples.rgb[p] + samples.rgb[p + 1] + samples.rgb[p + 2]) / 3);
      rgb[p] = rgb[p + 1] = rgb[p + 2] = avg;
    }
  }

  let palette = opts.palette?.length ? opts.palette.map((c) => c.toUpperCase()) : null;
  let indices: Int32Array | null = null;
  if (!palette && opts.maxColors) {
    const q = quantize(rgb, opts.maxColors, { fixed: opts.fixedColors, mask: filled });
    if (q.palette.length) {
      palette = q.palette;
      indices = q.indices;
    }
  }
  if (palette && opts.dither && opts.dither.strength > 0) {
    // con maxColors la paleta sale de OKLab: el ajuste usa la misma distancia
    const metric = opts.metric ?? (indices ? 'oklab' : 'rgb');
    indices = ditherToPalette({ cols, rows, rgb, filled }, palette, opts.dither, metric);
  }
  const match = palette && !indices ? createMatcher(palette, opts.metric) : null;

  const cells: Cell[] = new Array(total).fill(null);
  for (let i = 0; i < total; i++) {
    if (!filled[i]) continue;
    const p = i * 3;
    if (palette) cells[i] = palette[indices ? indices[i] : match!(rgb[p], rgb[p + 1], rgb[p + 2])];
    else cells[i] = rgbToHex(rgb[p], rgb[p + 1], rgb[p + 2]).toUpperCase();
  }
  return { cols, rows, cells };
}

/**
 * Submuestrea una imagen a una grilla de `cols` de ancho (alto por proporción):
 * `sampleImage` + `quantizeSamples`. Si sólo cambian gris/paleta/tramado se
 * puede guardar el muestreo y repetir nada más que el segundo paso.
 */
export function gridFromImage(img: HTMLImageElement, cols: number, opts: GridOpts): PixelGrid {
  return quantizeSamples(sampleImage(img, cols, opts), opts);
}

/**
 * Elige el color de fondo entre las esquinas (RGBA): la primera opaca; si no
 * hay, la más opaca. Con todas transparentes devuelve blanco.
 */
export function pickCorner(corners: ArrayLike<number>[]): string {
  let best: ArrayLike<number> | null = null;
  for (const c of corners) {
    if (c[3] >= 128) {
      best = c;
      break;
    }
    if (c[3] > (best ? best[3] : 0)) best = c;
  }
  return best ? rgbToHex(best[0], best[1], best[2]).toUpperCase() : '#FFFFFF';
}

/**
 * Color del píxel de la esquina superior izquierda (buen candidato a "fondo").
 * Si es transparente prueba las otras: superior derecha, inferior izquierda e
 * inferior derecha.
 */
export function cornerColor(img: HTMLImageElement): string {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const c = document.createElement('canvas');
  c.width = 1;
  c.height = 1;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const read = (x: number, y: number) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.drawImage(img, x, y, 1, 1, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data;
  };
  return pickCorner([read(0, 0), read(w - 1, 0), read(0, h - 1), read(w - 1, h - 1)]);
}

/** Colores distintos presentes en la grilla, con su cantidad de celdas, de mayor a menor. */
export function distinctColors(grid: PixelGrid): { hex: string; count: number }[] {
  const map = new Map<string, number>();
  for (const c of grid.cells) {
    if (c == null) continue;
    map.set(c, (map.get(c) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([hex, count]) => ({ hex, count }))
    .sort((a, b) => b.count - a.count);
}

/**
 * Pinta la grilla 1px por celda en el canvas (que queda en resolución cols×rows).
 * Si `isolate` es un color, atenúa todo salvo las celdas de ese color (modo "capa").
 */
export function drawGrid(canvas: HTMLCanvasElement, grid: PixelGrid, isolate?: string | null): void {
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, grid.cols, grid.rows);
  for (let y = 0; y < grid.rows; y++) {
    for (let x = 0; x < grid.cols; x++) {
      const c = grid.cells[y * grid.cols + x];
      if (c == null) continue;
      ctx.fillStyle = c;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  if (isolate) {
    // velo oscuro sobre todo y luego se repinta el color aislado por encima
    ctx.fillStyle = 'rgba(8, 10, 12, 0.72)';
    ctx.fillRect(0, 0, grid.cols, grid.rows);
    const target = isolate.toUpperCase();
    for (let y = 0; y < grid.rows; y++) {
      for (let x = 0; x < grid.cols; x++) {
        const c = grid.cells[y * grid.cols + x];
        if (c == null || c.toUpperCase() !== target) continue;
        ctx.fillStyle = c;
        ctx.fillRect(x, y, 1, 1);
      }
    }
  }
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface CellRect {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
}

/**
 * Cubre las celdas con color con rectángulos de un solo color, sin
 * superponerlos. Desde cada celda libre prueba crecer primero a lo ancho y
 * primero a lo alto, y se queda con el de mayor área.
 */
export function mergeRects(grid: PixelGrid): CellRect[] {
  const { cols, rows, cells } = grid;
  const done = new Uint8Array(cols * rows);
  const out: CellRect[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const start = y * cols + x;
      const color = cells[start];
      if (color == null || done[start]) continue;
      const free = (xx: number, yy: number) => {
        const i = yy * cols + xx;
        return !done[i] && cells[i] === color;
      };
      const rowFree = (yy: number, w: number) => {
        for (let k = 0; k < w; k++) if (!free(x + k, yy)) return false;
        return true;
      };
      const colFree = (xx: number, h: number) => {
        for (let k = 0; k < h; k++) if (!free(xx, y + k)) return false;
        return true;
      };
      let w = 1;
      while (x + w < cols && free(x + w, y)) w++;
      let h = 1;
      while (y + h < rows && rowFree(y + h, w)) h++;
      let h2 = 1;
      while (y + h2 < rows && free(x, y + h2)) h2++;
      let w2 = 1;
      while (x + w2 < cols && colFree(x + w2, h2)) w2++;
      if (w2 * h2 > w * h) {
        w = w2;
        h = h2;
      }
      for (let yy = y; yy < y + h; yy++) done.fill(1, yy * cols + x, yy * cols + x + w);
      out.push({ x, y, w, h, color });
    }
  }
  return out;
}

export interface GridSVGOpts {
  /** Un <rect> de 1×1 por celda, transparentes incluidas (el formato viejo). */
  perCell?: boolean;
}

/**
 * Genera el SVG a mano: un <rect> por zona rectangular del mismo color
 * (`mergeRects`), sin las celdas transparentes. El viewBox está en unidades de
 * celda y width/height escalan parejo por `cellPx`.
 */
export function gridToSVG(
  grid: PixelGrid,
  cellPx: number,
  meta?: string[],
  config?: Record<string, unknown>,
  opts: GridSVGOpts = {},
): string {
  const { cols, rows, cells } = grid;
  const w = cols * cellPx;
  const h = rows * cellPx;
  const rect = (x: number, y: number, rw: number, rh: number, fill: string) =>
    `<rect x="${x}" y="${y}" width="${rw}" height="${rh}" fill="${fill}"/>`;
  const rects = opts.perCell
    ? cells.map((c, i) => rect(i % cols, Math.floor(i / cols), 1, 1, c ?? 'transparent'))
    : mergeRects(grid).map((r) => rect(r.x, r.y, r.w, r.h, r.color));

  // Configuración usada: comentario XML (humano) + <desc> (texto) + <metadata>
  // con JSON (para reimportar y restaurar los ajustes).
  let comment = '';
  let desc = '';
  if (meta && meta.length) {
    const safe = meta.map((l) => l.replace(/--/g, '—')); // '--' rompe los comentarios XML
    comment = `<!--\n${safe.map((l) => `  ${l}`).join('\n')}\n-->\n`;
    desc = `  <desc>${xmlEscape(meta.join(' | '))}</desc>\n`;
  }
  const metadata = config
    ? `  <metadata id="dt-pixelart">${xmlEscape(JSON.stringify(config))}</metadata>\n`
    : '';

  return (
    comment +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" ` +
    `viewBox="0 0 ${cols} ${rows}" shape-rendering="crispEdges">\n` +
    metadata +
    desc +
    rects.join('\n') +
    `\n</svg>`
  );
}

export interface ImportedSVG {
  grid: PixelGrid;
  config: Record<string, unknown> | null;
}

/** Lo que hace falta de un SVG para armar la grilla (atributos sin interpretar). */
export interface RawSVG {
  viewBox: string | null;
  config: Record<string, unknown> | null; // JSON de <metadata id="dt-pixelart">
  rects: { x: string | null; y: string | null; width: string | null; height: string | null; fill: string | null }[];
  /** Hay trazados, imágenes, textos, etc. además de rects. */
  hasOtherShapes: boolean;
  hasTransforms: boolean;
}

export type SVGImportResult = ({ ok: true } & ImportedSVG) | { ok: false; error: string };

// fill → HEX, null si es transparente, undefined si no es un color plano legible
function parseFill(fill: string | null): Cell | undefined {
  const f = (fill ?? '').trim();
  if (!f) return '#000000'; // valor por defecto de SVG
  if (/^(transparent|none)$/i.test(f)) return null;
  if (/^#[0-9a-f]{6}$/i.test(f)) return f.toUpperCase();
  if (/^#[0-9a-f]{3}$/i.test(f)) return ('#' + [...f.slice(1)].map((c) => c + c).join('')).toUpperCase();
  const m = /^rgb\(\s*(\d+)\s*[, ]\s*(\d+)\s*[, ]\s*(\d+)\s*\)$/i.exec(f);
  if (m) return rgbToHex(Number(m[1]), Number(m[2]), Number(m[3])).toUpperCase();
  if (/^black$/i.test(f)) return '#000000';
  if (/^white$/i.test(f)) return '#FFFFFF';
  return undefined;
}

/**
 * Arma la grilla a partir de los datos crudos de un SVG, validando que sea una
 * grilla: sólo rects alineados a celdas enteras, dentro del lienzo y con tope
 * de tamaño. Puro.
 */
export function gridFromRawSVG(raw: RawSVG): SVGImportResult {
  const fail = (error: string): SVGImportResult => ({ ok: false, error });
  const { config } = raw;

  // tamaño de la grilla: el de la configuración, o el viewBox (en celdas)
  const vb = (raw.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
  const hasViewBox = vb.length === 4 && vb.every(Number.isFinite);
  const [ox, oy] = hasViewBox ? vb : [0, 0];
  let cols = hasViewBox ? vb[2] : 0;
  let rows = hasViewBox ? vb[3] : 0;
  if (config && typeof config.cols === 'number' && typeof config.rows === 'number') {
    cols = config.cols;
    rows = config.rows;
  }
  if (!cols || !rows) return fail('El SVG no indica el tamaño de la grilla (le falta el viewBox).');
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
    return fail('El SVG no es una grilla de píxeles: su tamaño no es un número entero de celdas.');
  }
  if (cols * rows > MAX_GRID_CELLS) {
    return fail(
      `La grilla del SVG es demasiado grande: ${cols} × ${rows} celdas ` +
        `(el máximo es ${MAX_GRID_CELLS.toLocaleString('es-AR')}).`,
    );
  }
  if (raw.hasOtherShapes || raw.hasTransforms) {
    return fail('El SVG no es una grilla de píxeles: tiene formas que no son cuadrados alineados a la grilla.');
  }
  if (!raw.rects.length && !config) return fail('El SVG no tiene ningún cuadrado para importar.');

  const cells: Cell[] = new Array(cols * rows).fill(null);
  for (const r of raw.rects) {
    const x = Number(r.x ?? 0) - ox;
    const y = Number(r.y ?? 0) - oy;
    const w = Number(r.width ?? 0);
    const h = Number(r.height ?? 0);
    if (![x, y, w, h].every(Number.isInteger) || w < 1 || h < 1) {
      return fail('El SVG no es una grilla de píxeles: hay cuadrados que no están alineados a celdas enteras.');
    }
    if (x < 0 || y < 0 || x + w > cols || y + h > rows) {
      return fail('El SVG no es una grilla de píxeles: hay cuadrados fuera del lienzo.');
    }
    const color = parseFill(r.fill);
    if (color === undefined) return fail(`El SVG usa un relleno que no es un color plano: "${r.fill}".`);
    for (let yy = y; yy < y + h; yy++) cells.fill(color, yy * cols + x, yy * cols + x + w);
  }
  return { ok: true, grid: { cols, rows, cells }, config };
}

/** Lee un SVG de grilla (propio, o ajeno pero alineado a celdas); si no sirve, explica por qué. */
export function parseGridSVG(text: string): SVGImportResult {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (doc.querySelector('parsererror') || svg.localName !== 'svg') {
    return { ok: false, error: 'El archivo no es un SVG válido.' };
  }

  let config: Record<string, unknown> | null = null;
  const metaText = doc.querySelector('metadata#dt-pixelart')?.textContent;
  if (metaText) {
    try {
      const parsed: unknown = JSON.parse(metaText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) config = parsed as Record<string, unknown>;
    } catch {
      /* metadata ilegible */
    }
  }

  // lo que está en <defs>, recortes, etc. no se dibuja
  const drawn = (sel: string) =>
    [...doc.querySelectorAll(sel)].filter((e) => !e.closest('defs, clipPath, mask, pattern, symbol, marker'));
  // el relleno puede venir del style o heredado de un grupo
  const fillOf = (el: Element): string | null => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const f = (e as SVGElement).style?.fill || e.getAttribute('fill');
      if (f) return f;
    }
    return null;
  };
  return gridFromRawSVG({
    viewBox: svg.getAttribute('viewBox'),
    config,
    rects: drawn('rect').map((r) => ({
      x: r.getAttribute('x'),
      y: r.getAttribute('y'),
      width: r.getAttribute('width'),
      height: r.getAttribute('height'),
      fill: fillOf(r),
    })),
    hasOtherShapes: drawn('path, circle, ellipse, line, polyline, polygon, image, text, use, foreignObject').length > 0,
    hasTransforms: drawn('[transform]').length > 0,
  });
}

/** Como `parseGridSVG`, pero devuelve null si el archivo no sirve. */
export function gridFromSVG(text: string): ImportedSVG | null {
  const res = parseGridSVG(text);
  return res.ok ? { grid: res.grid, config: res.config } : null;
}

/** Topes del canvas en los navegadores de escritorio (iOS admite bastante menos). */
export const MAX_PNG_SIDE = 16384;
export const MAX_PNG_AREA = 16384 * 16384;

/** Mayor tamaño de celda (px enteros) con el que la grilla entra en un canvas. */
export function maxPngScale(grid: { cols: number; rows: number }): number {
  const bySide = MAX_PNG_SIDE / Math.max(grid.cols, grid.rows);
  const byArea = Math.sqrt(MAX_PNG_AREA / (grid.cols * grid.rows));
  return Math.max(1, Math.floor(Math.min(bySide, byArea)));
}

export interface PngSize {
  scale: number; // px por celda, para pasarle a gridToPNG
  width: number; // px
  height: number;
  widthCm: number; // medida exacta a `dpi`
  heightCm: number;
  dpi: number; // DPI que hay que grabar en el archivo para que mida lo pedido
  limited: boolean; // la escala ideal no entraba en el canvas
}

/**
 * Tamaño de PNG para que la grilla mida `cm` de ancho (o de alto, con `side`).
 * Las celdas tienen que ser de px enteros, así que se toma la escala entera más
 * cercana a los `dpi` pedidos y se ajusta el DPI: la medida queda exacta.
 */
export function pngSizeFor(
  grid: { cols: number; rows: number },
  target: { cm: number; dpi: number; side?: 'width' | 'height' },
): PngSize {
  if (!(target.cm > 0) || !(target.dpi > 0)) throw new Error('La medida y los DPI tienen que ser mayores que cero.');
  const count = target.side === 'height' ? grid.rows : grid.cols;
  const inches = target.cm / 2.54;
  const ideal = Math.max(1, Math.round((inches * target.dpi) / count));
  const max = maxPngScale(grid);
  const scale = Math.min(ideal, max);
  const cmPerCell = target.cm / count;
  return {
    scale,
    width: grid.cols * scale,
    height: grid.rows * scale,
    widthCm: grid.cols * cmPerCell,
    heightCm: grid.rows * cmPerCell,
    dpi: (count * scale) / inches,
    limited: ideal > max,
  };
}

/**
 * Rasteriza la grilla a PNG con celdas nítidas de `cellPx` px. Si no entra en
 * un canvas usa el mayor tamaño que entre (`maxPngScale`: consultarlo antes para
 * avisar). Tira un Error si el navegador igual no puede generarlo.
 */
export function gridToPNG(grid: PixelGrid, cellPx: number): string {
  const px = Math.min(cellPx, maxPngScale(grid));
  const canvas = document.createElement('canvas');
  canvas.width = grid.cols * px;
  canvas.height = grid.rows * px;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    for (const r of mergeRects(grid)) {
      ctx.fillStyle = r.color;
      ctx.fillRect(r.x * px, r.y * px, r.w * px, r.h * px);
    }
  }
  const url = ctx ? canvas.toDataURL('image/png') : '';
  if (!url.startsWith('data:image/png')) {
    throw new Error(
      `El navegador no pudo generar un PNG de ${canvas.width} × ${canvas.height} px. Probá con celdas más chicas.`,
    );
  }
  return url;
}
