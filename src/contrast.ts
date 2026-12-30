import { type RGB } from './color.ts';
import { oklchToRgb, rgbToLinear, rgbToOklch } from './colorspaces.ts';

/** Luminancia relativa WCAG 2.x, 0..1. */
export function relativeLuminance(rgb: RGB): number {
  const [r, g, b] = rgbToLinear(rgb);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Ratio de contraste WCAG 2.x, 1..21 (sin redondear). */
export function contrastRatio(a: RGB, b: RGB): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Trunca a dos decimales: 4,499 no debe mostrarse como un 4,5 que no cumple. */
export function formatContrast(ratio: number): string {
  return (Math.floor(ratio * 100 + 1e-6) / 100).toFixed(2).replace('.', ',') + ':1';
}

export type WcagLevel = 'AAA' | 'AA' | null;

export interface WcagResult {
  ratio: number;
  normal: WcagLevel; // AA 4,5 · AAA 7
  large: WcagLevel; // AA 3 · AAA 4,5 (≥ 24 px, o ≥ 18,66 px en negrita)
}

export function wcagLevels(fg: RGB, bg: RGB): WcagResult {
  const ratio = contrastRatio(fg, bg);
  const level = (aa: number, aaa: number): WcagLevel =>
    ratio >= aaa ? 'AAA' : ratio >= aa ? 'AA' : null;
  return { ratio, normal: level(4.5, 7), large: level(3, 4.5) };
}

const BLACK: RGB = { r: 0, g: 0, b: 0 };
const WHITE: RGB = { r: 255, g: 255, b: 255 };

/** Negro o blanco, el que más contraste con el fondo. */
export function bestTextColor(bg: RGB): RGB {
  return { ...(contrastRatio(BLACK, bg) >= contrastRatio(WHITE, bg) ? BLACK : WHITE) };
}

export interface ContrastAdjustment {
  rgb: RGB;
  ratio: number;
  reached: boolean; // false: ni en negro ni en blanco se llega a `target`
}

/**
 * Mueve la luminosidad de `fg` (OKLCH, mismo tono) lo mínimo necesario para
 * llegar a `target` contra `bg`. Prueba hacia los dos lados y se queda con el
 * más cercano. Recorre de a 0,001 y mide el color ya redondeado a 8 bits, así
 * lo que devuelve cumple de verdad.
 */
export function adjustToContrast(fg: RGB, bg: RGB, target: number): ContrastAdjustment {
  const current = contrastRatio(fg, bg);
  if (current >= target) return { rgb: { ...fg }, ratio: current, reached: true };
  const { L, C, h } = rgbToOklch(fg);
  for (let i = 1; i <= 1000; i++) {
    let best: ContrastAdjustment | null = null;
    for (const l of [L - i * 0.001, L + i * 0.001]) {
      if (l < -0.001 || l > 1.001) continue; // el paso que cruza el extremo da negro/blanco
      const rgb = oklchToRgb({ L: l, C, h });
      const ratio = contrastRatio(rgb, bg);
      if (ratio >= target && (!best || ratio > best.ratio)) best = { rgb, ratio, reached: true };
    }
    if (best) return best;
  }
  const rgb = bestTextColor(bg);
  return { rgb, ratio: contrastRatio(rgb, bg), reached: false };
}
