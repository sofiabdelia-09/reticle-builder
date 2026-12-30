import type { Unit } from './types.ts';
import { fromMM, toMM } from './types.ts';

// Qué pasa con los márgenes y los medianiles cuando cambia la página.
//
// REGLA: acompañan a la página. Los seis se multiplican por un mismo número, el
// que hay entre el "tamaño" de las dos páginas (la raíz de su superficie). De A4
// a A5 o a A6 la retícula es la misma, más chica; al girar la hoja las medidas no
// cambian, porque la superficie es la misma; y lo que era igual (cuatro márgenes
// de 30, los dos medianiles) sigue siendo igual.
//
// - Si la página nueva tiene otra forma, los márgenes de un eje (o los medianiles)
//   podrían comerse el lugar: no pasan del 40 % de su espacio, salvo que ya
//   ocuparan más.
// - Se redondean a un paso cómodo de la unidad de trabajo (9,98 mm → 10 mm).
// - Se calcula siempre desde la página donde se definieron (`LayoutBase`: la de
//   la plantilla o la de la última medida tipeada), no desde la anterior. Por eso
//   volver a esa página devuelve las medidas exactas, y pasar por otras (o por los
//   tamaños intermedios mientras se tipea una personalizada) no deja rastro.
// - No cambian: columnas y filas, el tamaño de celda de la cuadrícula, el
//   interlineado ni el sangrado, que son medidas con sentido propio.

export const LAYOUT_KEYS = [
  'marginTop', 'marginBottom', 'marginInner', 'marginOuter', 'gutterColumn', 'gutterRow',
] as const;
export type LayoutKey = (typeof LAYOUT_KEYS)[number];
export type Layout = Record<LayoutKey, number>;

/** Márgenes y medianiles, con la página para la que se pensaron. Todo en mm. */
export interface LayoutBase {
  w: number;
  h: number;
  mm: Layout;
}

const MAX_SHARE = 0.4;

/** Pasos de redondeo, del más grueso al más fino. */
const STEPS: Record<Unit, readonly number[]> = {
  mm: [0.5, 0.1, 0.01],
  cm: [0.05, 0.01, 0.001],
  in: [0.05, 0.01, 0.001],
  pt: [1, 0.5, 0.1, 0.01],
  px: [1, 0.5, 0.1, 0.01],
};

function tidy(mm: number, unit: Unit): number {
  const v = fromMM(mm, unit);
  const step = STEPS[unit].find((s) => s <= v / 10);
  return step ? toMM(Math.round(v / step) * step, unit) : mm;
}

/** Márgenes y medianiles de `base` para otra página (ver la regla, arriba). */
export function fitLayout(
  base: LayoutBase,
  page: { w: number; h: number },
  tracks: { columns: number; rows: number },
  unit: Unit,
): Layout {
  const same = Math.abs(page.w - base.w) < 1e-6 && Math.abs(page.h - base.h) < 1e-6;
  if (same) return { ...base.mm };
  const k = Math.sqrt((page.w * page.h) / (base.w * base.h));

  /** Factor de algo que ocupaba `used` de `before` y ahora tiene `now`. */
  const factor = (used: number, before: number, now: number): number => {
    if (used <= 0 || before <= 0) return k;
    return Math.min(k, (Math.max(MAX_SHARE, used / before) * now) / used);
  };
  const { marginTop: top, marginBottom: bottom, marginInner: inner, marginOuter: outer, gutterColumn, gutterRow } = base.mm;
  const fx = factor(inner + outer, base.w, page.w);
  const fy = factor(top + bottom, base.h, page.h);
  const gutters = (one: number, n: number, before: number, now: number): number =>
    one * factor(one * (n - 1), before, now);

  const out: Layout = {
    marginTop: top * fy,
    marginBottom: bottom * fy,
    marginInner: inner * fx,
    marginOuter: outer * fx,
    gutterColumn: gutters(gutterColumn, tracks.columns, base.w - inner - outer, page.w - (inner + outer) * fx),
    gutterRow: gutters(gutterRow, tracks.rows, base.h - top - bottom, page.h - (top + bottom) * fy),
  };
  // la misma superficie (girar la hoja) y nada recortado: los valores exactos
  for (const key of LAYOUT_KEYS) {
    out[key] = Math.abs(out[key] - base.mm[key]) < 1e-6 ? base.mm[key] : tidy(out[key], unit);
  }
  return out;
}
