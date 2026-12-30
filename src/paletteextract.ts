import { type RGB, formatHex } from './color.ts';
import { type OKLab, oklabToRgb, rgbToOklab } from './colorspaces.ts';

export interface ExtractedColor {
  rgb: RGB;
  hex: string; // #RRGGBB
  share: number; // proporción de los píxeles opacos, 0..1
}

interface Bin {
  lab: OKLab;
  weight: number;
}

const ALPHA_MIN = 128; // por debajo, el píxel cuenta como transparente
const MAX_ITERATIONS = 24;

const dist2 = (p: OKLab, q: OKLab) => (p.L - q.L) ** 2 + (p.a - q.a) ** 2 + (p.b - q.b) ** 2;

function nearest(lab: OKLab, centers: OKLab[]): number {
  let best = 0;
  for (let i = 1; i < centers.length; i++) {
    if (dist2(lab, centers[i]) < dist2(lab, centers[best])) best = i;
  }
  return best;
}

/** Agrupa los píxeles por sus 5 bits altos y promedia cada grupo. */
function histogram(pixels: Uint8ClampedArray): Bin[] {
  const bins = new Map<number, [number, number, number, number]>();
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < ALPHA_MIN) continue;
    const key = ((pixels[i] >> 3) << 10) | ((pixels[i + 1] >> 3) << 5) | (pixels[i + 2] >> 3);
    let bin = bins.get(key);
    if (!bin) bins.set(key, (bin = [0, 0, 0, 0]));
    bin[0] += pixels[i];
    bin[1] += pixels[i + 1];
    bin[2] += pixels[i + 2];
    bin[3]++;
  }
  // orden por clave: el resultado no depende de la posición de los píxeles
  return [...bins.entries()]
    .sort((p, q) => p[0] - q[0])
    .map(([, [r, g, b, n]]) => ({ lab: rgbToOklab({ r: r / n, g: g / n, b: b / n }), weight: n }));
}

/**
 * Colores representativos de una imagen RGBA (`ImageData.data`), del más al
 * menos presente. k-means ponderado en OKLab con semillas elegidas sin azar:
 * la misma imagen da siempre la misma paleta. Puede devolver menos de `count`
 * si la imagen tiene menos colores.
 */
export function extractPalette(pixels: Uint8ClampedArray, count: number): ExtractedColor[] {
  const bins = histogram(pixels);
  const k = Math.min(Number.isFinite(count) ? Math.floor(count) : 0, bins.length);
  if (k < 1) return [];

  // semillas: el color más frecuente y después el que peor representado quede
  const centers: OKLab[] = [bins.reduce((m, b) => (b.weight > m.weight ? b : m)).lab];
  const gap = bins.map((b) => dist2(b.lab, centers[0]));
  while (centers.length < k) {
    let pick = 0;
    for (let i = 1; i < bins.length; i++) {
      if (bins[i].weight * gap[i] > bins[pick].weight * gap[pick]) pick = i;
    }
    const seed = bins[pick].lab;
    centers.push(seed);
    bins.forEach((b, i) => (gap[i] = Math.min(gap[i], dist2(b.lab, seed))));
  }

  const owner = new Array<number>(bins.length).fill(-1);
  const weights = new Array<number>(k).fill(0);
  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    let moved = false;
    bins.forEach((b, i) => {
      const c = nearest(b.lab, centers);
      if (c !== owner[i]) {
        owner[i] = c;
        moved = true;
      }
    });
    if (!moved) break;
    const sums = centers.map(() => ({ L: 0, a: 0, b: 0 }));
    weights.fill(0);
    bins.forEach(({ lab, weight }, i) => {
      const s = sums[owner[i]];
      s.L += lab.L * weight;
      s.a += lab.a * weight;
      s.b += lab.b * weight;
      weights[owner[i]] += weight;
    });
    sums.forEach((s, i) => {
      const w = weights[i];
      if (w > 0) centers[i] = { L: s.L / w, a: s.a / w, b: s.b / w };
    });
  }

  const total = weights.reduce((sum, w) => sum + w, 0);
  const byHex = new Map<string, ExtractedColor>();
  centers.forEach((lab, i) => {
    if (weights[i] === 0) return;
    const rgb = oklabToRgb(lab);
    const hex = formatHex(rgb);
    const share = weights[i] / total;
    const same = byHex.get(hex);
    if (same) same.share += share;
    else byHex.set(hex, { rgb, hex, share });
  });
  return [...byHex.values()].sort((p, q) => q.share - p.share || (p.hex < q.hex ? -1 : 1));
}
