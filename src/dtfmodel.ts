// Modelo del Optimizador DTF, sin DOM: ajustes, cómo se cobra, qué archivos se
// exportan y la foto del pedido que usa la exportación.
import { mirrorPlacements } from './dtfpack.ts';
import type { PackItem, PackOptions, PackResult, Placement, Sheet } from './dtfpack.ts';
import type { SavedSettings } from './dtfstore.ts';

export const PRINT_DPI = 300;
export const CM_PER_IN = 2.54;
// Exportación. Por defecto sale a 300 DPI, lo que piden las imprentas: una
// mesa de 58 × 100 cm son 6850 × 11811 px, igual que un documento nuevo de
// esa medida en Photoshop. A 300 DPI un cm son 118,11 px, así que el ancho
// queda a un tercio de píxel de los 58 cm (57,997): es lo más cerca posible.
// La opción "Medida exacta" exporta a 120 px por cm (304,8 DPI), donde
// cualquier medida en milímetros cae en píxeles enteros.
const EXACT_PX_PER_CM = 120;
export const MAX_QTY = 999;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Design {
  id: string;
  name: string;
  blob: Blob; // el archivo original: es lo que se guarda con el pedido
  img: HTMLImageElement;
  url: string; // objectURL de la imagen
  full: Box; // la imagen entera, en px
  trim: Box; // caja del contenido no transparente, en px
  cmPerPx: number; // escala de impresión (2.54 / DPI efectivo)
  qty: number;
}

export interface Settings {
  width: number; // cm
  auto: boolean; // rollo: el largo se ajusta al contenido
  height: number; // cm (cuando no es rollo)
  bill: boolean; // rollo: se cobra por tramos enteros (metros)
  billCm: number; // largo de cada tramo de cobro, en cm
  split: boolean; // cada tramo es una plancha aparte (las piezas no cruzan de un metro al otro)
  price: number; // precio por metro / tramo / plancha (0 = sin cargar)
  profit: number; // ganancia sobre el costo, en % (0 = no sugerir precio de venta)
  gapMm: number;
  marginMm: number;
  rotate: boolean;
  trim: boolean;
  groupCopies: boolean; // copias de un mismo diseño juntas
  keepOrder: boolean; // respetar el orden de la lista
  light: boolean; // fondo claro en la vista previa
  showFree: boolean; // marcar los espacios en blanco con su tamaño
  exact: boolean; // exportar a 120 px/cm (medida exacta) en vez de 300 DPI
  mirror: boolean; // exportar espejado
  zip: boolean; // "Descargar por metro" en un solo .zip
}

export const DEFAULTS: Settings = {
  width: 58,
  auto: true,
  height: 100,
  bill: true,
  billCm: 100,
  split: false,
  price: 0,
  profit: 0,
  gapMm: 5,
  marginMm: 5,
  rotate: true,
  trim: true,
  groupCopies: false,
  keepOrder: false,
  light: true,
  showFree: true,
  exact: false,
  mirror: false,
  zip: true,
};

// Valida campo por campo lo guardado (en localStorage o en un pedido): lo que
// falte o no sirva queda en su valor por defecto.
export function parseSettings(raw: unknown): Settings {
  const s = { ...DEFAULTS };
  if (typeof raw !== 'object' || raw === null) return s;
  const out = s as unknown as Record<string, number | boolean>;
  for (const [k, def] of Object.entries(DEFAULTS)) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof def === 'boolean') {
      if (typeof v === 'boolean') out[k] = v;
    } else if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      if (v > 0 || !['width', 'height', 'billCm'].includes(k)) out[k] = v;
    }
  }
  return s;
}

// ====================== textos ======================
export const round = (v: number, digits = 1): number => Math.round(v * 10 ** digits) / 10 ** digits;
export const fmtEs = (v: number): string => String(round(v)).replace('.', ',');
// con centavos sólo si los hay: "12.500", "1.485,70"
export const fmtNumber = (v: number): string =>
  v.toLocaleString('es-AR', { minimumFractionDigits: Number.isInteger(round(v, 2)) ? 0 : 2, maximumFractionDigits: 2 });
export const fmtMoney = (v: number): string => `$\u00a0${fmtNumber(v)}`;
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

// ====================== diseños ======================
export const srcBox = (d: Design, s: Settings): Box => (s.trim ? d.trim : d.full);

export function sizeCm(d: Design, s: Settings): { w: number; h: number } {
  const b = srcBox(d, s);
  return { w: b.w * d.cmPerPx, h: b.h * d.cmPerPx };
}

export function packItems(designs: Design[], s: Settings): PackItem[] {
  return designs.flatMap((d) => {
    const { w, h } = sizeCm(d, s);
    return Array.from({ length: d.qty }, () => ({ id: d.id, w, h }));
  });
}

// ====================== cobro ======================
export type BillMode = 'metro' | 'largo' | 'plancha';
export const billMode = (s: Settings): BillMode => (!s.auto ? 'plancha' : s.bill ? 'metro' : 'largo');

// rollo continuo cobrado por tramos enteros
export const isBilledRoll = (s: Settings): boolean => billMode(s) === 'metro' && !s.split;
// cada tramo es una plancha aparte: se acomoda como planchas de largo fijo
export const isSplit = (s: Settings): boolean => billMode(s) === 'metro' && s.split;

export function packOptions(s: Settings): PackOptions {
  return {
    width: s.width,
    height: isSplit(s) ? s.billCm : s.auto ? null : s.height,
    gap: s.gapMm / 10,
    margin: s.marginMm / 10,
    rotate: s.rotate,
    groupCopies: s.groupCopies,
    keepOrder: s.keepOrder,
  };
}

// tramos que se cobran por un largo usado (mínimo uno)
export const billedUnits = (s: Settings, used: number): number => Math.max(1, Math.ceil((used - 1e-6) / s.billCm));

// largo de la plancha tal como se muestra y se exporta: con cobro por tramos,
// el rollo se completa hasta el tramo entero (ese espacio ya se paga)
export const sheetLength = (s: Settings, sheet: Sheet): number =>
  isBilledRoll(s) ? billedUnits(s, sheet.height) * s.billCm : sheet.height;

export const partWord = (s: Settings): string => (!s.auto ? 'plancha' : s.billCm === 100 ? 'metro' : 'tramo');

export function units(s: Settings, n: number): string {
  if (!s.auto) return plural(n, 'plancha');
  return s.billCm === 100 ? plural(n, 'metro') : `${plural(n, 'tramo')} de ${fmtEs(s.billCm)} cm`;
}

export const priceLabel = (s: Settings): string =>
  `Precio por ${billMode(s) === 'metro' || billMode(s) === 'plancha' ? partWord(s) : 'metro'}`;

// Costo de lo armado: por tramo entero, por plancha, o proporcional al largo.
export function totalCost(s: Settings, result: PackResult): number | null {
  if (!(s.price > 0) || !result.sheets.length) return null;
  if (isSplit(s) || !s.auto) return result.sheets.length * s.price;
  const used = result.sheets[0].height;
  return isBilledRoll(s) ? billedUnits(s, used) * s.price : (used / 100) * s.price;
}

export interface Summary {
  headline: string; // "2 metros"
  tip: string; // "Te sobran 34 cm que ya pagás."
  stats: Array<[string, string]>; // para la barra del lienzo
}

export function summarize(s: Settings, result: PackResult): Summary | null {
  const { sheets } = result;
  if (!sheets.length) return null;
  const pieces = sheets.reduce((n, x) => n + x.placements.length, 0);
  const used = sheets.reduce((a, x) => a + x.placements.reduce((b, p) => b + p.w * p.h, 0), 0);
  const total = sheets.reduce((a, x) => a + x.width * sheetLength(s, x), 0);
  const stats: Summary['stats'] = [['Piezas', String(pieces)], ['Ocupado', `${Math.round((used / total) * 100)} %`]];
  let headline: string;
  let tip = '';
  if (isBilledRoll(s)) {
    const { height } = sheets[0];
    const n = billedUnits(s, height);
    const free = n * s.billCm - height;
    const over = height - (n - 1) * s.billCm;
    headline = units(s, n);
    stats.unshift(['Largo usado', `${fmtEs(height)} cm`]);
    if (n > 1 && over <= s.billCm * 0.25) {
      tip = `Te pasás ${fmtEs(over)} cm: sacando o achicando alguna pieza pagás ${n - 1} en vez de ${n}.`;
    } else if (free >= 1) {
      tip = `Te sobran ${fmtEs(free)} cm de largo que ya pagás.`;
    }
  } else if (s.auto && !isSplit(s)) {
    headline = `${fmtEs(sheets[0].height)} cm de largo`;
  } else {
    headline = units(s, sheets.length);
    const last = sheets[sheets.length - 1];
    const bottom = last.placements.reduce((m, p) => Math.max(m, p.y + p.h), 0);
    const free = last.height - bottom - s.marginMm / 10;
    if (free >= 1) {
      const where = s.auto ? `En el último ${partWord(s)}` : 'En la última plancha';
      tip = `${sheets.length > 1 ? `${where} te` : 'Te'} sobran ${fmtEs(free)} cm de largo que ya pagás.`;
    }
  }
  return { headline, tip, stats };
}

// ====================== conservar un acomodo ======================
// `pack` no siempre vuelve a encontrar un acomodo que salió de la búsqueda
// intensiva o de una sugerencia de relleno. Se guarda el último bueno, para que
// recargar la página o quitar una copia nunca haga pagar un metro más.
export interface KeptLayout {
  options: string; // con qué ajustes se hizo
  result: PackResult;
}

export const optionsKey = (s: Settings): string => JSON.stringify([packOptions(s), isBilledRoll(s) ? s.billCm : 0]);

const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;

// El acomodo guardado, sin las piezas que ya no están. Null si no alcanza (hay
// piezas nuevas o cambió una medida). `exact`: no hubo que sacar nada.
export function pruneLayout(kept: PackResult, items: PackItem[], margin: number, roll: boolean): { result: PackResult; exact: boolean } | null {
  const want = new Map<string, { w: number; h: number; n: number }>();
  for (const it of items) {
    const row = want.get(it.id);
    if (row) row.n++;
    else want.set(it.id, { w: it.w, h: it.h, n: 1 });
  }
  let exact = true;
  const sheets = kept.sheets.map((sheet) => {
    const placements: Placement[] = [];
    // de arriba hacia abajo: si sobran copias, se van las últimas
    for (const p of [...sheet.placements].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const row = want.get(p.id);
      const same = row && near(p.rotated ? p.h : p.w, row.w) && near(p.rotated ? p.w : p.h, row.h);
      if (same && row.n > 0) {
        row.n--;
        placements.push(p);
      } else {
        exact = false;
      }
    }
    const bottom = placements.reduce((m, p) => Math.max(m, p.y + p.h), 0);
    return { ...sheet, height: roll ? bottom + margin : sheet.height, placements };
  });
  // lo que falta sólo puede ser algo que tampoco entraba antes
  const never = new Set(kept.unplaced);
  const unplaced: string[] = [];
  for (const [id, { n }] of want) {
    if (n > 0 && !never.has(id)) return null;
    for (let i = 0; i < n; i++) unplaced.push(id);
  }
  if (unplaced.length !== kept.unplaced.length) exact = false;
  const result: PackResult = { sheets: sheets.filter((x) => x.placements.length), unplaced };
  if (exact && kept.orderCost) result.orderCost = kept.orderCost;
  return { result, exact };
}

// Cuánto se paga por un acomodo, para comparar: planchas o tramos, y con cobro
// por largo, el largo.
function price(s: Settings, r: PackResult): number {
  if (!r.sheets.length) return 0;
  if (isBilledRoll(s)) return billedUnits(s, r.sheets[0].height);
  return s.auto && !isSplit(s) ? r.sheets[0].height : r.sheets.length;
}

// Entre el acomodo nuevo y el guardado: el mismo pedido no se mueve; si cambió,
// el guardado sólo gana cuando sale más barato.
export function chooseLayout(s: Settings, items: PackItem[], fresh: PackResult, kept: KeptLayout | null): PackResult {
  if (!kept || kept.options !== optionsKey(s)) return fresh;
  const o = packOptions(s);
  const old = pruneLayout(kept.result, items, o.margin, o.height == null);
  if (!old || old.result.unplaced.length > fresh.unplaced.length) return fresh;
  if (!old.exact && s.keepOrder) return fresh;
  const diff = price(s, old.result) - price(s, fresh);
  if (old.exact) return diff <= 1e-6 ? kept.result : fresh;
  return diff < -1e-6 ? old.result : fresh;
}

// Lee un acomodo guardado con el pedido. Se desconfía: tiene que ser válido de
// verdad (dentro de la plancha y sin piezas encimadas) o se descarta.
export function parseKept(json: unknown): KeptLayout | null {
  if (typeof json !== 'string') return null;
  try {
    const kept = JSON.parse(json) as KeptLayout;
    const [o] = JSON.parse(kept.options) as [PackOptions];
    const { sheets, unplaced } = kept.result;
    const num = (...v: unknown[]): boolean => v.every((x) => typeof x === 'number' && Number.isFinite(x));
    if (!num(o.width, o.gap, o.margin) || !Array.isArray(unplaced) || !unplaced.every((id) => typeof id === 'string')) return null;
    for (const sheet of sheets) {
      const list = sheet.placements;
      if (!num(sheet.width, sheet.height) || !near(sheet.width, o.width) || (o.height != null && !near(sheet.height, o.height))) return null;
      for (const [i, p] of list.entries()) {
        if (typeof p.id !== 'string' || typeof p.rotated !== 'boolean' || !num(p.x, p.y, p.w, p.h) || p.w <= 0 || p.h <= 0) return null;
        const e = 1e-5;
        if (p.x < o.margin - e || p.y < o.margin - e) return null;
        if (p.x + p.w > sheet.width - o.margin + e || p.y + p.h > sheet.height - o.margin + e) return null;
        for (let j = 0; j < i; j++) {
          const q = list[j];
          const apart = Math.max(p.x - q.x - q.w, q.x - p.x - p.w, p.y - q.y - q.h, q.y - p.y - p.h);
          if (apart < o.gap - e) return null;
        }
      }
    }
    return { options: kept.options, result: { sheets, unplaced } };
  } catch {
    return null;
  }
}

// Los ajustes tal como van en un pedido guardado, con su acomodo.
export function toSaved(s: Settings, kept: KeptLayout | null): SavedSettings {
  return { ...s, ...(kept ? { layout: JSON.stringify(kept) } : {}) };
}

// ====================== foto para exportar ======================
export interface Art {
  img: HTMLImageElement;
  box: Box;
}

// Todo lo que necesita un archivo a exportar. Se toma al empezar y no comparte
// nada que la pantalla modifique: quitar un diseño o tocar un ajuste mientras
// se exporta no cambia el archivo.
export interface Snapshot {
  settings: Settings;
  result: PackResult;
  art: Map<string, Art>;
}

export const artOf = (designs: Design[], s: Settings): Map<string, Art> =>
  new Map(designs.map((d) => [d.id, { img: d.img, box: { ...srcBox(d, s) } }]));

export function takeSnapshot(designs: Design[], settings: Settings, result: PackResult): Snapshot {
  const snap: Snapshot = {
    settings: { ...settings },
    result: {
      sheets: result.sheets.map((s) => ({ ...s, placements: s.placements.map((p) => ({ ...p })) })),
      unplaced: [...result.unplaced],
    },
    art: artOf(designs, settings),
  };
  for (const s of snap.result.sheets) {
    // antes que entregar un archivo incompleto, no se exporta
    if (s.placements.some((p) => !snap.art.has(p.id))) throw new Error('Falta la imagen de una de las piezas.');
  }
  return snap;
}

// Un archivo a exportar: una porción de lo armado, con sus piezas ya llevadas
// a coordenadas de ese archivo.
export interface ExportJob {
  width: number; // cm
  length: number; // cm
  placements: Placement[];
  suffix: string; // se agrega al nombre del archivo
  // Para un tramo de un rollo continuo: dónde empieza dentro del rollo. Las
  // piezas quedan en coordenadas del rollo y el corte se hace en píxeles
  // sobre el archivo completo, así en la unión no se pierde ninguna fila
  // (como cada tramo se redondea hacia arriba, puede repetirse una).
  top?: number; // cm
}

const finish = (s: Settings, job: ExportJob): ExportJob =>
  s.mirror
    ? { ...job, placements: mirrorPlacements(job.placements, job.width), suffix: `${job.suffix}-espejado` }
    : job;

// En cuántas partes se puede bajar lo armado (0 = sólo como un archivo): las
// planchas o metros separados, o los tramos de un rollo continuo.
export function partCount(s: Settings, result: PackResult): number {
  if (result.sheets.length > 1) return result.sheets.length;
  if (!isBilledRoll(s) || !result.sheets.length) return 0;
  const n = billedUnits(s, result.sheets[0].height);
  return n > 1 ? n : 0;
}

// Todo en un solo archivo: las planchas (o metros) van una debajo de otra.
export function joinedJob({ settings: s, result }: Snapshot): ExportJob {
  const placements: Placement[] = [];
  let offset = 0;
  for (const sheet of result.sheets) {
    for (const p of sheet.placements) placements.push({ ...p, y: p.y + offset });
    offset += sheetLength(s, sheet);
  }
  return finish(s, { width: result.sheets[0].width, length: offset, placements, suffix: '' });
}

// Un archivo por parte. Con planchas o metros separados es cada plancha; con
// rollo continuo se corta el rollo en cada tramo de cobro.
export function partJobs({ settings: s, result }: Snapshot): ExportJob[] {
  const word = partWord(s);
  if (result.sheets.length > 1) {
    return result.sheets.map((sheet, i) =>
      finish(s, { width: sheet.width, length: sheetLength(s, sheet), placements: sheet.placements, suffix: `-${word}${i + 1}` }),
    );
  }
  const sheet = result.sheets[0];
  const step = s.billCm;
  return Array.from({ length: partCount(s, result) }, (_, u) => {
    const top = u * step;
    const placements = sheet.placements.filter((p) => p.y + p.h > top && p.y < top + step);
    return finish(s, { width: sheet.width, length: step, placements, suffix: `-${word}${u + 1}`, top });
  });
}

// Piezas de un rollo continuo que quedan partidas entre dos tramos.
export function crossingPieces(s: Settings, result: PackResult): number {
  if (result.sheets.length !== 1 || !isBilledRoll(s)) return 0;
  return result.sheets[0].placements.filter(
    (p) => Math.floor((p.y + 1e-6) / s.billCm) !== Math.floor((p.y + p.h - 1e-6) / s.billCm),
  ).length;
}

export const exportPxPerCm = (s: Settings): number => (s.exact ? EXACT_PX_PER_CM : PRINT_DPI / CM_PER_IN);
export const exportDpi = (s: Settings): number => exportPxPerCm(s) * CM_PER_IN;
// Lado de un archivo en píxeles: el entero más cercano a la medida.
export const sizePx = (cm: number, k: number): number => Math.max(1, Math.round(cm * k));
