import { hexToRgb } from './color.ts';
import { createMatcher, type ColorMetric } from './pixelquant.ts';
import type { SampledGrid } from './pixelize.ts';

// Tramado (dithering) sobre los colores ya muestreados, uno por celda, antes de
// ajustarlos a la paleta. Lógica pura.

export type DitherMode = 'bayer4' | 'bayer8' | 'floyd';

export interface DitherOpts {
  mode: DitherMode;
  strength: number; // 0..1 (0 = igual que sin tramado)
}

/** Matriz de Bayer de n×n (n potencia de 2), valores 0..n²-1, por filas. */
export function bayerMatrix(n: number): number[] {
  if (n === 1) return [0];
  const h = n / 2;
  const prev = bayerMatrix(h);
  const out = new Array<number>(n * n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < h; x++) {
      const v = prev[y * h + x] * 4;
      out[y * n + x] = v;
      out[y * n + x + h] = v + 2;
      out[(y + h) * n + x] = v + 3;
      out[(y + h) * n + x + h] = v + 1;
    }
  }
  return out;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v || 0));
const clampByte = (v: number) => Math.min(255, Math.max(0, v));

// Amplitud del tramado ordenado: la separación típica por canal entre un color
// de la paleta y su vecino. Paletas densas necesitan poco; blanco/negro, todo.
function paletteSpread(palette: string[]): number {
  if (palette.length < 2) return 0;
  const pal = palette.map(hexToRgb);
  let sum = 0;
  for (let i = 0; i < pal.length; i++) {
    let best = Infinity;
    for (let j = 0; j < pal.length; j++) {
      if (i === j) continue;
      best = Math.min(best, Math.hypot(pal[i].r - pal[j].r, pal[i].g - pal[j].g, pal[i].b - pal[j].b));
    }
    sum += best;
  }
  return sum / pal.length / Math.sqrt(3);
}

function bayer(
  s: SampledGrid,
  palette: string[],
  size: number,
  strength: number,
  match: (r: number, g: number, b: number) => number,
): Int32Array {
  const m = bayerMatrix(size);
  const amp = paletteSpread(palette) * strength;
  const out = new Int32Array(s.cols * s.rows).fill(-1);
  for (let y = 0; y < s.rows; y++) {
    for (let x = 0; x < s.cols; x++) {
      const i = y * s.cols + x;
      if (!s.filled[i]) continue;
      const t = (m[(y % size) * size + (x % size)] + 0.5) / (size * size) - 0.5;
      const ch = (k: number) => Math.round(clampByte(s.rgb[i * 3 + k] + t * amp));
      out[i] = match(ch(0), ch(1), ch(2));
    }
  }
  return out;
}

// Difusión de error en zigzag. Las celdas transparentes ni reciben ni pasan error.
function floyd(
  s: SampledGrid,
  palette: string[],
  strength: number,
  match: (r: number, g: number, b: number) => number,
): Int32Array {
  const { cols, rows } = s;
  const pal = palette.map(hexToRgb);
  const buf = Float32Array.from(s.rgb);
  const out = new Int32Array(cols * rows).fill(-1);
  for (let y = 0; y < rows; y++) {
    const dir = y % 2 ? -1 : 1;
    for (let n = 0; n < cols; n++) {
      const x = dir > 0 ? n : cols - 1 - n;
      const i = y * cols + x;
      if (!s.filled[i]) continue;
      const r = Math.round(clampByte(buf[i * 3]));
      const g = Math.round(clampByte(buf[i * 3 + 1]));
      const b = Math.round(clampByte(buf[i * 3 + 2]));
      const idx = match(r, g, b);
      out[i] = idx;
      const c = pal[idx];
      const err = [(r - c.r) * strength, (g - c.g) * strength, (b - c.b) * strength];
      const spread = (dx: number, dy: number, w: number) => {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || xx >= cols || yy >= rows) return;
        const j = yy * cols + xx;
        if (!s.filled[j]) return;
        for (let k = 0; k < 3; k++) buf[j * 3 + k] += err[k] * w;
      };
      spread(dir, 0, 7 / 16);
      spread(-dir, 1, 3 / 16);
      spread(0, 1, 5 / 16);
      spread(dir, 1, 1 / 16);
    }
  }
  return out;
}

/** Ajusta los colores a la paleta con tramado. Devuelve un índice por celda (-1 = transparente). */
export function ditherToPalette(
  samples: SampledGrid,
  palette: string[],
  opts: DitherOpts,
  metric: ColorMetric = 'rgb',
): Int32Array {
  const strength = clamp01(opts.strength);
  const match = createMatcher(palette, metric);
  if (opts.mode === 'floyd') return floyd(samples, palette, strength, match);
  return bayer(samples, palette, opts.mode === 'bayer8' ? 8 : 4, strength, match);
}
