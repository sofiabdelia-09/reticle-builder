import { hexToRgb, rgbToHex } from './color.ts';

// Reducción de colores y búsqueda del color más cercano. Lógica pura (sin DOM).
// Los píxeles van en un arreglo plano RGB (3 valores 0..255 por píxel).

/** `rgb`: distancia euclídea en sRGB. `oklab`: distancia perceptual. */
export type ColorMetric = 'rgb' | 'oklab';

export type Vec3 = [number, number, number];

export const MIN_COLORS = 2;
export const MAX_COLORS = 32;

// ---------- OKLab (Björn Ottosson) ----------
const SRGB_TO_LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB 0..255 (se redondea al entero) → OKLab [L 0..1, a, b]. */
export function rgbToOklab(r: number, g: number, b: number): Vec3 {
  const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
  const lr = SRGB_TO_LINEAR[byte(r)];
  const lg = SRGB_TO_LINEAR[byte(g)];
  const lb = SRGB_TO_LINEAR[byte(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab → sRGB 0..255 (enteros, recortado al gamut). */
export function oklabToRgb(L: number, a: number, b: number): Vec3 {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const enc = (v: number) => {
    const c = Math.min(1, Math.max(0, v));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  return [
    enc(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    enc(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    enc(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function dist2(a: Vec3, b: Vec3): number {
  const d0 = a[0] - b[0];
  const d1 = a[1] - b[1];
  const d2 = a[2] - b[2];
  return d0 * d0 + d1 * d1 + d2 * d2;
}

// ---------- color más cercano ----------

/**
 * Prepara la paleta y devuelve una función (r, g, b) → índice del color más
 * cercano. Memoriza por color, así una grilla entera sale barata. En un empate
 * gana el último de la paleta (es lo que hizo siempre la herramienta).
 */
export function createMatcher(
  palette: string[],
  metric: ColorMetric = 'rgb',
): (r: number, g: number, b: number) => number {
  if (!palette.length) throw new Error('La paleta está vacía.');
  const toSpace = (r: number, g: number, b: number): Vec3 =>
    metric === 'oklab' ? rgbToOklab(r, g, b) : [r, g, b];
  const pal = palette.map((hex) => {
    const c = hexToRgb(hex);
    return toSpace(c.r, c.g, c.b);
  });
  const cache = new Map<number, number>();
  return (r, g, b) => {
    const cacheable = Number.isInteger(r) && Number.isInteger(g) && Number.isInteger(b);
    const key = (r << 16) | (g << 8) | b;
    if (cacheable) {
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
    }
    const p = toSpace(r, g, b);
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < pal.length; i++) {
      const d = dist2(p, pal[i]);
      if (d <= bestD) {
        best = i;
        bestD = d;
      }
    }
    if (cacheable) cache.set(key, best);
    return best;
  };
}

/** Color de `palette` más parecido a `hex`; por defecto con distancia perceptual. */
export function nearestInPalette(hex: string, palette: string[], metric: ColorMetric = 'oklab'): string {
  const { r, g, b } = hexToRgb(hex);
  return palette[createMatcher(palette, metric)(r, g, b)];
}

// ---------- reducción a N colores ----------

export interface QuantizeOpts {
  /** Colores que tienen que estar sí o sí; cuentan dentro de los N y van primeros. */
  fixed?: string[];
  /** Un valor por píxel: 0 = ignorar (transparente). */
  mask?: ArrayLike<number>;
}

export interface QuantizeResult {
  palette: string[]; // HEX en mayúsculas, sin repetidos
  indices: Int32Array; // por píxel: índice en `palette`, o -1 si estaba enmascarado
}

interface WeightedColor {
  lab: Vec3;
  rgb: Vec3;
  w: number;
}

// Con más colores distintos que esto, se agrupan en cubetas de 5 bits por canal
// para calcular la paleta (la asignación final usa siempre el color real).
const MAX_HISTOGRAM = 8192;
const KMEANS_ITERS = 16;

function weighted(entries: Map<number, number>): WeightedColor[] {
  const toItem = (r: number, g: number, b: number, w: number): WeightedColor => ({
    rgb: [r, g, b],
    lab: rgbToOklab(r, g, b),
    w,
  });
  // ordenar por color hace que el resultado no dependa del orden de los píxeles
  const keys = [...entries.keys()].sort((a, b) => a - b);
  if (keys.length <= MAX_HISTOGRAM) {
    return keys.map((k) => toItem(k >> 16, (k >> 8) & 255, k & 255, entries.get(k)!));
  }
  const buckets = new Map<number, [number, number, number, number]>();
  for (const k of keys) {
    const w = entries.get(k)!;
    const r = k >> 16;
    const g = (k >> 8) & 255;
    const b = k & 255;
    const id = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const s = buckets.get(id) ?? [0, 0, 0, 0];
    s[0] += r * w;
    s[1] += g * w;
    s[2] += b * w;
    s[3] += w;
    buckets.set(id, s);
  }
  return [...buckets.values()].map(([r, g, b, w]) =>
    toItem(Math.round(r / w), Math.round(g / w), Math.round(b / w), w),
  );
}

interface Box {
  items: WeightedColor[];
  mean: Vec3;
  axis: number; // eje de mayor dispersión
  error: number; // dispersión total ponderada
}

function makeBox(items: WeightedColor[]): Box {
  let w = 0;
  const mean: Vec3 = [0, 0, 0];
  for (const it of items) {
    w += it.w;
    for (let k = 0; k < 3; k++) mean[k] += it.lab[k] * it.w;
  }
  for (let k = 0; k < 3; k++) mean[k] /= w;
  const spread: Vec3 = [0, 0, 0];
  for (const it of items) {
    for (let k = 0; k < 3; k++) spread[k] += it.w * (it.lab[k] - mean[k]) ** 2;
  }
  let axis = 0;
  if (spread[1] > spread[axis]) axis = 1;
  if (spread[2] > spread[axis]) axis = 2;
  return { items, mean, axis, error: spread[0] + spread[1] + spread[2] };
}

function medianCut(items: WeightedColor[], n: number): Vec3[] {
  const boxes = [makeBox(items)];
  while (boxes.length < n) {
    let pick = -1;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].items.length < 2) continue;
      if (pick < 0 || boxes[i].error > boxes[pick].error) pick = i;
    }
    if (pick < 0) break;
    const { items: list, axis } = boxes[pick];
    const sorted = [...list].sort((a, b) => a.lab[axis] - b.lab[axis]);
    const half = sorted.reduce((s, it) => s + it.w, 0) / 2;
    let acc = 0;
    let cut = 0;
    while (cut < sorted.length - 1 && (cut === 0 || acc + sorted[cut].w / 2 < half)) acc += sorted[cut++].w;
    boxes.splice(pick, 1, makeBox(sorted.slice(0, cut)), makeBox(sorted.slice(cut)));
  }
  return boxes.map((b) => b.mean);
}

function nearestCenter(p: Vec3, centers: Vec3[]): { i: number; d: number } {
  let i = 0;
  let d = Infinity;
  for (let c = 0; c < centers.length; c++) {
    const dc = dist2(p, centers[c]);
    if (dc < d) {
      d = dc;
      i = c;
    }
  }
  return { i, d };
}

// Refina los centros en el lugar; los primeros `frozen` no se mueven.
function kmeans(items: WeightedColor[], centers: Vec3[], frozen: number): void {
  for (let iter = 0; iter < KMEANS_ITERS; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    let far = -1;
    let farErr = 0;
    items.forEach((it, idx) => {
      const { i, d } = nearestCenter(it.lab, centers);
      const s = sums[i];
      for (let k = 0; k < 3; k++) s[k] += it.lab[k] * it.w;
      s[3] += it.w;
      if (d * it.w > farErr) {
        farErr = d * it.w;
        far = idx;
      }
    });
    let moved = 0;
    for (let c = frozen; c < centers.length; c++) {
      const [x, y, z, w] = sums[c];
      let next: Vec3;
      if (w > 0) next = [x / w, y / w, z / w];
      else if (far >= 0) {
        // centro sin colores: se lo lleva al color peor representado
        next = [...items[far].lab];
        far = -1;
      } else continue;
      moved = Math.max(moved, dist2(next, centers[c]));
      centers[c] = next;
    }
    if (moved < 1e-9) break;
  }
}

/**
 * Reduce los píxeles a `n` colores (2..32): median cut para arrancar y k-means
 * para refinar, todo en OKLab. Determinista. Si la imagen ya tiene `n` colores
 * o menos, se devuelven tal cual, sin tocarlos. Si hay más `fixed` que `n`, la
 * paleta son los `fixed`.
 */
export function quantize(pixels: ArrayLike<number>, n: number, opts: QuantizeOpts = {}): QuantizeResult {
  const total = Math.floor(pixels.length / 3);
  const want = Math.min(MAX_COLORS, Math.max(MIN_COLORS, Math.round(n) || MIN_COLORS));
  const { mask } = opts;

  const fixed: string[] = [];
  for (const hex of opts.fixed ?? []) {
    const c = hexToRgb(hex);
    const norm = rgbToHex(c.r, c.g, c.b).toUpperCase();
    if (!fixed.includes(norm)) fixed.push(norm);
  }

  const counts = new Map<number, number>();
  for (let i = 0; i < total; i++) {
    if (mask && !mask[i]) continue;
    const key = (pixels[i * 3] << 16) | (pixels[i * 3 + 1] << 8) | pixels[i * 3 + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // los que coinciden con un color fijo ya están resueltos
  for (const hex of fixed) counts.delete(parseInt(hex.slice(1), 16));

  const palette = [...fixed];
  const free = Math.max(0, want - fixed.length);
  if (counts.size > 0 && free > 0) {
    if (counts.size <= free) {
      const byWeight = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
      for (const [k] of byWeight) palette.push(rgbToHex(k >> 16, (k >> 8) & 255, k & 255).toUpperCase());
    } else {
      const items = weighted(counts);
      const centers: Vec3[] = fixed.map((hex) => {
        const c = hexToRgb(hex);
        return rgbToOklab(c.r, c.g, c.b);
      });
      centers.push(...medianCut(items, free));
      kmeans(items, centers, fixed.length);
      for (const c of centers.slice(fixed.length)) {
        const hex = rgbToHex(...oklabToRgb(...c)).toUpperCase();
        if (!palette.includes(hex)) palette.push(hex);
      }
    }
  }

  const indices = new Int32Array(total).fill(-1);
  if (palette.length) {
    const match = createMatcher(palette, 'oklab');
    for (let i = 0; i < total; i++) {
      if (mask && !mask[i]) continue;
      indices[i] = match(pixels[i * 3], pixels[i * 3 + 1], pixels[i * 3 + 2]);
    }
  }
  return { palette, indices };
}
