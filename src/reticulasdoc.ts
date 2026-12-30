import { MAX_BLEED_MM, MAX_TRACKS } from './grid.ts';
import { MEASURE_KEYS } from './gridpresets.ts';
import {
  DEFAULT_CONFIG, MM_PER_UNIT, PAGE_SIZES_MM, fromMM, toMM,
  type BaselineConfig, type GridConfig, type PageSizeId, type Unit,
} from './types.ts';

// Estado de la pantalla de Retículas. Las medidas viven en mm, sin redondear:
// la unidad de trabajo sólo se usa al mostrar, al leer lo tipeado y al exportar,
// así que cambiarla ida y vuelta no mueve nada. Que las medidas estén en `mm` y
// no sueltas hace que un GridDoc no se pueda pasar por error donde va un GridConfig.

export type MeasureKey = (typeof MEASURE_KEYS)[number];
type OptionalKey = 'baseline' | 'bleedMM' | 'cropMarks';

export interface GridDoc extends Omit<GridConfig, MeasureKey | OptionalKey> {
  mm: Record<MeasureKey, number>;
  baseline: BaselineConfig;
  bleedMM: number;
  cropMarks: boolean;
  /** Doble página: se ven y se exportan la izquierda y la derecha. */
  spread: boolean;
}

/** Versión del formato guardado. Los anteriores no la llevan: son un GridConfig
 *  plano, con las medidas en su `unit`. */
const VERSION = 2;
const MAX_MM = 100_000;

export const UNITS = Object.keys(MM_PER_UNIT) as Unit[];
export const PAGE_SIZE_IDS = [...Object.keys(PAGE_SIZES_MM), 'Personalizada'] as PageSizeId[];

/** Config para la lógica, con las medidas en `unit` (por defecto, la de trabajo). */
export function toConfig(doc: GridDoc, unit: Unit = doc.unit): GridConfig {
  const { mm, spread: _spread, ...rest } = doc;
  const cfg = { ...rest, unit, baseline: { ...doc.baseline } } as GridConfig;
  for (const key of MEASURE_KEYS) cfg[key] = fromMM(mm[key], unit);
  return cfg;
}

export function fromConfig(cfg: GridConfig, spread = false): GridDoc {
  const rest: Partial<GridConfig> = { ...cfg };
  const mm = {} as Record<MeasureKey, number>;
  for (const key of MEASURE_KEYS) {
    mm[key] = toMM(cfg[key], cfg.unit);
    delete rest[key];
  }
  return {
    ...(rest as Omit<GridConfig, MeasureKey>),
    mm,
    baseline: { enabled: false, stepPt: 12, offsetMM: 0, ...cfg.baseline },
    bleedMM: cfg.bleedMM ?? 0,
    cropMarks: cfg.cropMarks ?? false,
    spread,
  };
}

export const defaultDoc = (): GridDoc => fromConfig(DEFAULT_CONFIG);

export function cloneDoc(doc: GridDoc): GridDoc {
  return { ...doc, mm: { ...doc.mm }, baseline: { ...doc.baseline } };
}

// ------------------------------------------------------------- lectura ----

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

const CHOICES: Partial<Record<keyof GridDoc, readonly string[]>> = {
  unit: UNITS,
  pageSize: PAGE_SIZE_IDS,
  orientation: ['vertical', 'horizontal'],
  side: ['derecha', 'izquierda'],
  gridType: ['modular', 'cuadricula'],
};
const POSITIVE: ReadonlySet<string> = new Set<MeasureKey>(['customW', 'customH', 'cellWidth', 'cellHeight']);

const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/**
 * Lee algo guardado o llegado por link, validado campo por campo: lo que falte o
 * no sirva queda en su valor inicial. `null` si no es una retícula.
 */
export function parseDoc(raw: unknown): GridDoc | null {
  if (!isObject(raw)) return null;
  const doc = defaultDoc();
  const out = doc as unknown as Raw;

  for (const [key, initial] of Object.entries(out)) {
    const v = raw[key];
    if (typeof initial === 'boolean') {
      if (typeof v === 'boolean') out[key] = v;
    } else if (typeof initial === 'string') {
      const allowed = CHOICES[key as keyof GridDoc];
      if (typeof v === 'string' && (allowed ? allowed.includes(v) : /^#[0-9a-f]{6}$/i.test(v))) out[key] = v;
    }
  }
  for (const key of ['moduleOpacity', 'lineOpacity', 'marginOpacity'] as const) {
    if (inRange(raw[key], 0, 1)) doc[key] = raw[key];
  }
  for (const key of ['columns', 'rows'] as const) {
    if (inRange(raw[key], 1, MAX_TRACKS) && Number.isInteger(raw[key])) doc[key] = raw[key];
  }

  const legacy = raw.v !== VERSION;
  const measures = legacy ? raw : isObject(raw.mm) ? raw.mm : {};
  for (const key of MEASURE_KEYS) {
    const v = measures[key];
    if (typeof v !== 'number') continue;
    const mm = legacy ? toMM(v, doc.unit) : v;
    if (inRange(mm, 0, MAX_MM) && (mm > 0 || !POSITIVE.has(key))) doc.mm[key] = mm;
  }

  if (isObject(raw.baseline)) {
    const { enabled, stepPt, offsetMM } = raw.baseline;
    if (typeof enabled === 'boolean') doc.baseline.enabled = enabled;
    if (inRange(stepPt, 0, MAX_MM) && stepPt > 0) doc.baseline.stepPt = stepPt;
    if (inRange(offsetMM, 0, MAX_MM)) doc.baseline.offsetMM = offsetMM;
  }
  if (inRange(raw.bleedMM, 0, MAX_BLEED_MM)) doc.bleedMM = raw.bleedMM;
  return doc;
}

export const serializeDoc = (doc: GridDoc): string => JSON.stringify({ v: VERSION, ...doc });

export function parseJSON(text: string | null): GridDoc | null {
  if (!text) return null;
  try {
    return parseDoc(JSON.parse(text));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- link ----

const MAX_LINK = 4000;

/** Lo que cambia respecto de `base`, para que el link quede corto. */
function diff(value: Raw, base: Raw): Raw {
  const out: Raw = {};
  for (const [key, v] of Object.entries(value)) {
    const b = base[key];
    if (isObject(v) && isObject(b)) {
      const d = diff(v, b);
      if (Object.keys(d).length) out[key] = d;
    } else {
      // la millonésima de mm no se ve y hace el link mucho más largo
      const short = typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v;
      if (short !== b) out[key] = short;
    }
  }
  return out;
}

/** Retícula → texto apto para una URL (JSON en base64url). */
export function encodeDoc(doc: GridDoc): string {
  const json = JSON.stringify({ v: VERSION, ...diff(doc as unknown as Raw, defaultDoc() as unknown as Raw) });
  const bytes = new TextEncoder().encode(json);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeDoc(text: string): GridDoc | null {
  if (text.length > MAX_LINK) return null;
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return parseJSON(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return null;
  }
}
