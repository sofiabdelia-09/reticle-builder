// Estado del Conversor de Color, sin DOM. El color canónico es `rgb`; los demás
// espacios guardan lo que el RGB no puede representar (el tono de un gris, un
// CMYK con mucho negro, un croma fuera de sRGB). Por eso al editar un grupo sus
// valores quedan como se tipearon y sólo se re-derivan los otros.
import type { AseGroup } from './ase.ts';
import {
  type CMYK,
  type HslState,
  type RGB,
  cmykToRgb,
  hexToRgb,
  hslStateFromRgb,
  rgbFromHslState,
  rgbToCmyk,
  sanitizeCmyk,
  sanitizeRgb,
} from './color.ts';
import { type ParsedColor, parseColor } from './colorparse.ts';
import { type OKLCH, deltaE, oklchToRgb, rgbToOklch } from './colorspaces.ts';
import { type ColorVision, simulateColorVision } from './colorvision.ts';
import { uniqueNames } from './paletteexport.ts';
import type { Palette } from './palettestore.ts';

export interface ColorModel {
  readonly rgb: RGB;
  readonly hsl: HslState;
  readonly cmyk: CMYK;
  readonly oklch: OKLCH;
}

export const sameRgb = (a: RGB, b: RGB): boolean => a.r === b.r && a.g === b.g && a.b === b.b;

/** En enteros: es lo que muestran los campos, y lo que se ve es lo que se usa. */
function roundedCmyk(rgb: RGB): CMYK {
  const { c, m, y, k } = rgbToCmyk(rgb.r, rgb.g, rgb.b);
  return { c: Math.round(c), m: Math.round(m), y: Math.round(y), k: Math.round(k) };
}

function oklchFrom(rgb: RGB, prev?: OKLCH): OKLCH {
  if (prev && sameRgb(oklchToRgb(prev), rgb)) return prev;
  const next = rgbToOklch(rgb);
  return next.C === 0 && prev ? { ...next, h: prev.h } : next;
}

export function modelFromRgb(input: RGB, prev?: ColorModel): ColorModel {
  const c = sanitizeRgb(input);
  const rgb = { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) };
  if (prev && sameRgb(prev.rgb, rgb)) return prev;
  return {
    rgb,
    hsl: hslStateFromRgb(rgb, prev?.hsl),
    cmyk: roundedCmyk(rgb),
    oklch: oklchFrom(rgb, prev?.oklch),
  };
}

export function editHsl(m: ColorModel, patch: Partial<HslState>): ColorModel {
  const hsl = { ...m.hsl, ...patch };
  return { ...modelFromRgb(rgbFromHslState(hsl), m), hsl };
}

export function editCmyk(m: ColorModel, patch: Partial<CMYK>): ColorModel {
  const cmyk = sanitizeCmyk({ ...m.cmyk, ...patch });
  return { ...modelFromRgb(cmykToRgb(cmyk.c, cmyk.m, cmyk.y, cmyk.k), m), cmyk };
}

export function editOklch(m: ColorModel, patch: Partial<OKLCH>): ColorModel {
  const oklch = { ...m.oklch, ...patch };
  return { ...modelFromRgb(oklchToRgb(oklch), m), oklch };
}

/** Tintas de un `cmyk()` escrito: el RGB de `parseColor` ya no las conserva. */
function cmykFromText(text: string, rgb: RGB): CMYK | null {
  const values = [...text.matchAll(/([+-]?(?:\d+\.?\d*|\.\d+))\s*(%?)/g)].slice(0, 4);
  if (values.length < 4) return null;
  const unit = /^\s*device-cmyk/i.test(text) ? 100 : 1;
  const [c, m, y, k] = values.map((v) => Number(v[1]) * (v[2] ? 1 : unit));
  const cmyk = sanitizeCmyk({ c, m, y, k });
  return sameRgb(cmykToRgb(cmyk.c, cmyk.m, cmyk.y, cmyk.k), rgb) ? cmyk : null;
}

/** Aplica un color pegado o escrito en cualquier formato; `null` si no se entiende. */
export function editText(m: ColorModel, text: string): { model: ColorModel; parsed: ParsedColor } | null {
  const parsed = parseColor(text);
  if (!parsed) return null;
  const cmyk = parsed.format === 'cmyk' ? cmykFromText(text, parsed.rgb) : null;
  return { parsed, model: cmyk ? editCmyk(m, cmyk) : modelFromRgb(parsed.rgb, m) };
}

/** `cmyk(…)` con las tintas del modelo, que pueden no ser las que saldrían del RGB. */
export function cmykText({ c, m, y, k }: CMYK): string {
  return `cmyk(${[c, m, y, k].map((v) => `${Math.round(v * 10) / 10}%`).join(', ')})`;
}

// ---------- Paletas ----------
const ALMOST_EQUAL = 0.02;

/** Color de la lista casi indistinguible de `hex` (sin contar el mismo HEX). */
export function almostEqual(hex: string, colors: readonly string[]): string | null {
  const rgb = hexToRgb(hex);
  return colors.find((c) => c !== hex && deltaE(hexToRgb(c), rgb) < ALMOST_EQUAL) ?? null;
}

/** Pares que se distinguen bien con visión típica y casi nada con `type`. */
export function confusedPairs(colors: readonly string[], type: ColorVision): Array<[string, string]> {
  const items = colors.map((hex) => {
    const rgb = hexToRgb(hex);
    return { hex, rgb, seen: simulateColorVision(rgb, type) };
  });
  const out: Array<[string, string]> = [];
  items.forEach((a, i) => {
    for (const b of items.slice(i + 1)) {
      if (deltaE(a.rgb, b.rgb) >= 0.1 && deltaE(a.seen, b.seen) < 0.05) out.push([a.hex, b.hex]);
    }
  });
  return out;
}

/** Todas las paletas con colores, como grupos de un `.ase`. Illustrator identifica
 *  las muestras por nombre, así que no se repiten ni entre grupos; al desempatar no
 *  se toca un nombre que ya era único ("Rojo 2" sigue siendo "Rojo 2"). */
export function aseGroups(palettes: readonly Palette[]): AseGroup[] {
  const used = palettes.filter((p) => p.colors.length > 0);
  const names = uniqueNames(used.flatMap((p) => p.colors.map((c) => c.name ?? c.hex)), ' ');
  let i = 0;
  return used.map((p) => ({ name: p.name, colors: p.colors.map(({ hex }) => ({ hex, name: names[i++] })) }));
}

/** Clave estable por color para listas del DOM; admite HEX repetidos. */
export function colorKeys(colors: readonly { hex: string }[]): string[] {
  const seen = new Map<string, number>();
  return colors.map(({ hex }) => {
    const n = (seen.get(hex) ?? 0) + 1;
    seen.set(hex, n);
    return `${hex}/${n}`;
  });
}
