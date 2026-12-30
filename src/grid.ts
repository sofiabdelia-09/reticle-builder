import { PAGE_SIZES_MM, fromMM, orientationApplies, toMM, type GridConfig } from './types.ts';

// Topes: evitan que un número tipeado de más genere un archivo que cuelgue la pestaña.
export const MAX_TRACKS = 1000; // columnas o filas
export const MAX_MODULES = 10000; // columnas × filas
export const MAX_CELLS_PER_AXIS = 2000; // cuadrícula
export const MAX_BASELINES = 2000;
export const MAX_BLEED_MM = 100;
const MIN_PAGE_MM = 0.1;
const MAX_PAGE_MM = 100_000;
const MIN_MODULE_MM = 0.01;
const EPS_MM = 1e-6;

const CROP_GAP_MM = 3; // separación mínima entre el corte y la marca
const CROP_LENGTH_MM = 5;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridGeometry {
  pageW: number; // mm
  pageH: number; // mm
  margin: Rect; // área de contenido (dentro de los márgenes), en mm
  modules: Rect[]; // cada módulo columna×fila, en mm
  columnGuides: number[]; // posiciones x de los bordes de columna (mm)
  rowGuides: number[]; // posiciones y de los bordes de fila (mm)
  valid: boolean; // false si los márgenes/medianiles no caben o se supera el tope de módulos
}

/** Medida ≥ 0 en mm; vacío, NaN, infinito o negativo cuentan como 0. */
function lengthMM(value: number, cfg: GridConfig): number {
  return Number.isFinite(value) ? Math.max(0, toMM(value, cfg.unit)) : 0;
}

function trackCount(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function clampPage(mm: number): number {
  return Math.min(MAX_PAGE_MM, Math.max(MIN_PAGE_MM, mm));
}

/** Dimensiones de página en mm, ya considerando orientación. Siempre finitas y > 0. */
export function pageDimsMM(cfg: GridConfig): { w: number; h: number } {
  if (cfg.pageSize === 'Personalizada') {
    // lo tipeado manda: la orientación no da vuelta ancho y alto
    return {
      w: clampPage(lengthMM(cfg.customW, cfg)),
      h: clampPage(lengthMM(cfg.customH, cfg)),
    };
  }
  const { w, h } = PAGE_SIZES_MM[cfg.pageSize];
  if (cfg.orientation === 'horizontal' && orientationApplies(cfg.pageSize)) {
    return { w: h, h: w };
  }
  return { w, h };
}

/** Área dentro de los márgenes, en mm. Si no caben, ancho o alto quedan en 0. */
function contentRect(cfg: GridConfig): Rect {
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const top = lengthMM(cfg.marginTop, cfg);
  const bottom = lengthMM(cfg.marginBottom, cfg);
  const inner = lengthMM(cfg.marginInner, cfg);
  const outer = lengthMM(cfg.marginOuter, cfg);

  // En página derecha el lomo (interno) queda a la izquierda; en izquierda, a la derecha.
  const left = cfg.side === 'derecha' ? inner : outer;
  const right = cfg.side === 'derecha' ? outer : inner;
  return {
    x: left,
    y: top,
    w: Math.max(0, pageW - left - right),
    h: Math.max(0, pageH - top - bottom),
  };
}

/** Área donde se dibuja la cuadrícula: el contenido o la hoja entera. */
function squareArea(cfg: GridConfig): Rect {
  if (cfg.gridUseMargins) return contentRect(cfg);
  const { w, h } = pageDimsMM(cfg);
  return { x: 0, y: 0, w, h };
}

/** Cuántas columnas (o filas) entran en `size` mm con ese medianil. */
function maxTracks(size: number, gutter: number): number {
  return Math.min(MAX_TRACKS, Math.floor((size + gutter) / (gutter + MIN_MODULE_MM)));
}

export function computeGrid(cfg: GridConfig): GridGeometry {
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const margin = contentRect(cfg);
  const gutterCol = lengthMM(cfg.gutterColumn, cfg);
  const gutterRow = lengthMM(cfg.gutterRow, cfg);
  const cols = trackCount(cfg.columns);
  const rows = trackCount(cfg.rows);

  const colW = (margin.w - (cols - 1) * gutterCol) / cols;
  const rowH = (margin.h - (rows - 1) * gutterRow) / rows;

  const valid =
    cols <= maxTracks(margin.w, gutterCol) &&
    rows <= maxTracks(margin.h, gutterRow) &&
    cols * rows <= MAX_MODULES;

  const modules: Rect[] = [];
  const columnGuides: number[] = [];
  const rowGuides: number[] = [];

  if (valid) {
    for (let c = 0; c < cols; c++) {
      const x = margin.x + c * (colW + gutterCol);
      columnGuides.push(x, x + colW);
      for (let r = 0; r < rows; r++) {
        const y = margin.y + r * (rowH + gutterRow);
        modules.push({ x, y, w: colW, h: rowH });
      }
    }
    for (let r = 0; r < rows; r++) {
      const y = margin.y + r * (rowH + gutterRow);
      rowGuides.push(y, y + rowH);
    }
  }

  return { pageW, pageH, margin, modules, columnGuides, rowGuides, valid };
}

export interface SquareGridGeometry {
  pageW: number;
  pageH: number;
  area: Rect; // zona donde se dibuja la cuadrícula (mm)
  vLines: number[]; // posiciones x de las líneas verticales (mm)
  hLines: number[]; // posiciones y de las líneas horizontales (mm)
  cellW: number; // tamaño de celda en mm
  cellH: number;
  valid: boolean;
}

/** Celdas enteras que entran en `size`. */
function fullCells(size: number, cell: number): number {
  return Math.floor((size + EPS_MM) / cell);
}

function cellsFit(size: number, cell: number): boolean {
  return cell > 0 && size > 0 && size / cell <= MAX_CELLS_PER_AXIS;
}

export function computeSquareGrid(cfg: GridConfig): SquareGridGeometry {
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const cellW = lengthMM(cfg.cellWidth, cfg);
  const cellH = lengthMM(cfg.cellHeight, cfg);
  const area = squareArea(cfg);
  const valid = cellsFit(area.w, cellW) && cellsFit(area.h, cellH);

  const vLines: number[] = [];
  const hLines: number[] = [];
  if (valid) {
    for (let i = 0; i <= fullCells(area.w, cellW); i++) vLines.push(area.x + i * cellW);
    for (let i = 0; i <= fullCells(area.h, cellH); i++) hLines.push(area.y + i * cellH);
  }

  return { pageW, pageH, area, vLines, hLines, cellW, cellH, valid };
}

export interface BaselineGeometry {
  area: Rect; // las líneas van de area.x a area.x + area.w
  lines: number[]; // posiciones y (mm)
}

/** Línea base dentro del área de contenido. Sin líneas si está apagada o es inválida. */
export function computeBaseline(cfg: GridConfig): BaselineGeometry {
  const area = cfg.gridType === 'cuadricula' ? squareArea(cfg) : contentRect(cfg);
  const lines: number[] = [];
  const b = cfg.baseline;
  if (!b?.enabled || !Number.isFinite(b.stepPt) || b.stepPt <= 0) return { area, lines };

  const step = toMM(b.stepPt, 'pt');
  const offset = Number.isFinite(b.offsetMM) ? Math.max(0, b.offsetMM) : 0;
  const room = area.h - offset;
  if (area.w <= 0 || room < 0 || room / step > MAX_BASELINES) return { area, lines };
  for (let i = 0; i <= fullCells(room, step); i++) lines.push(area.y + offset + i * step);
  return { area, lines };
}

export interface ExportFrame {
  w: number; // tamaño total del archivo en mm (hoja + sangrado + marcas)
  h: number;
  pad: number; // de cada borde del archivo al borde de la hoja
  bleed: number;
  cropMarks: Rect[]; // segmentos, relativos a la hoja (w o h en 0)
}

/** Tamaño real del archivo exportado. Sin sangrado ni marcas coincide con la hoja. */
export function exportFrameMM(cfg: GridConfig): ExportFrame {
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const raw = cfg.bleedMM ?? 0;
  const bleed = Number.isFinite(raw) ? Math.min(MAX_BLEED_MM, Math.max(0, raw)) : 0;
  const gap = Math.max(bleed, CROP_GAP_MM);
  const pad = cfg.cropMarks ? gap + CROP_LENGTH_MM : bleed;

  const cropMarks: Rect[] = [];
  if (cfg.cropMarks) {
    for (const x of [0, pageW]) {
      for (const y of [-pad, pageH + gap]) cropMarks.push({ x, y, w: 0, h: CROP_LENGTH_MM });
    }
    for (const y of [0, pageH]) {
      for (const x of [-pad, pageW + gap]) cropMarks.push({ x, y, w: CROP_LENGTH_MM, h: 0 });
    }
  }
  return { w: pageW + 2 * pad, h: pageH + 2 * pad, pad, bleed, cropMarks };
}

export interface GridError {
  field: string; // clave de GridConfig, o 'baseline.stepPt' / 'baseline.offsetMM'
  message: string;
}

/** Número para mostrar: coma decimal, hasta 2 decimales. */
function fmt(n: number): string {
  return String(Math.round(n * 100) / 100).replace('.', ',');
}

/**
 * Valida lo tipeado. Si `ok` es true, la geometría correspondiente al tipo de
 * grilla es válida; si es false conviene mostrar los mensajes y no exportar.
 */
export function validateGrid(cfg: GridConfig): { ok: boolean; errors: GridError[] } {
  const errors: GridError[] = [];
  const add = (field: string, message: string) => errors.push({ field, message });
  const has = (field: string) => errors.some((e) => e.field === field);

  const checkLength = (field: keyof GridConfig, positive = false) => {
    const v = cfg[field] as number;
    if (!Number.isFinite(v)) add(field, 'Ingresá un número');
    else if (positive && v <= 0) add(field, 'Tiene que ser mayor que 0');
    else if (v < 0) add(field, 'No puede ser negativo');
  };

  if (cfg.pageSize === 'Personalizada') {
    for (const field of ['customW', 'customH'] as const) {
      checkLength(field, true);
      if (has(field)) continue;
      const mm = toMM(cfg[field], cfg.unit);
      if (mm < MIN_PAGE_MM) add(field, 'La hoja es demasiado chica');
      if (mm > MAX_PAGE_MM) {
        add(field, `Máximo ${fmt(fromMM(MAX_PAGE_MM, cfg.unit))} ${cfg.unit}`);
      }
    }
  }

  const square = cfg.gridType === 'cuadricula';
  const area = square ? squareArea(cfg) : contentRect(cfg);

  if (!square || cfg.gridUseMargins) {
    for (const f of ['marginTop', 'marginBottom', 'marginInner', 'marginOuter'] as const) {
      checkLength(f);
    }
    // el error va en el mayor de los dos márgenes: es el que conviene achicar
    if (area.w < MIN_MODULE_MM) {
      add(
        lengthMM(cfg.marginOuter, cfg) > lengthMM(cfg.marginInner, cfg) ? 'marginOuter' : 'marginInner',
        'Los márgenes interno y externo ocupan todo el ancho de la hoja',
      );
    }
    if (area.h < MIN_MODULE_MM) {
      add(
        lengthMM(cfg.marginBottom, cfg) > lengthMM(cfg.marginTop, cfg) ? 'marginBottom' : 'marginTop',
        'Los márgenes superior e inferior ocupan todo el alto de la hoja',
      );
    }
  }

  if (square) {
    for (const [field, size] of [['cellWidth', area.w], ['cellHeight', area.h]] as const) {
      checkLength(field, true);
      if (!has(field) && size > 0 && !cellsFit(size, lengthMM(cfg[field], cfg))) {
        // redondeado hacia arriba, así el valor sugerido siempre entra
        const min = Math.ceil(fromMM(size / MAX_CELLS_PER_AXIS, cfg.unit) * 1000) / 1000;
        add(field, `Celda demasiado chica: mínimo ${String(min).replace('.', ',')} ${cfg.unit}`);
      }
    }
  } else {
    const cols = trackCount(cfg.columns);
    const rows = trackCount(cfg.rows);
    const axes = [
      { field: 'columns', gutterField: 'gutterColumn', size: area.w, n: cols, one: 'columna', many: 'columnas' },
      { field: 'rows', gutterField: 'gutterRow', size: area.h, n: rows, one: 'fila', many: 'filas' },
    ] as const;
    for (const a of axes) {
      checkLength(a.gutterField);
      const raw = cfg[a.field];
      if (!Number.isFinite(raw) || raw < 1) {
        add(a.field, `Tiene que haber al menos 1 ${a.one}`);
        continue;
      }
      if (a.size < MIN_MODULE_MM) continue; // ya lo explica el error de márgenes
      const max = maxTracks(a.size, lengthMM(cfg[a.gutterField], cfg));
      if (a.n > max) {
        add(
          a.field,
          max === MAX_TRACKS
            ? `Máximo ${max} ${a.many}`
            : `Máximo ${max} ${max === 1 ? a.one : a.many} con este medianil`,
        );
      }
    }
    if (!has('columns') && !has('rows') && cols * rows > MAX_MODULES) {
      add(
        'rows',
        `Máximo ${Math.floor(MAX_MODULES / cols)} filas con ${cols} columnas (tope de ${MAX_MODULES} módulos)`,
      );
    }
  }

  const b = cfg.baseline;
  if (b?.enabled) {
    const minStep = fromMM(area.h / MAX_BASELINES, 'pt');
    if (!Number.isFinite(b.stepPt) || b.stepPt <= 0) {
      add('baseline.stepPt', 'El interlineado tiene que ser mayor que 0');
    } else if (b.stepPt < minStep) {
      add('baseline.stepPt', `Interlineado demasiado chico: mínimo ${fmt(Math.ceil(minStep * 100) / 100)} pt`);
    }
    if (!Number.isFinite(b.offsetMM) || b.offsetMM < 0) {
      add('baseline.offsetMM', 'El desplazamiento tiene que ser 0 o más');
    } else if (b.offsetMM > area.h) {
      add('baseline.offsetMM', 'El desplazamiento deja la línea base fuera del área');
    }
  }

  if (cfg.bleedMM !== undefined) {
    if (!Number.isFinite(cfg.bleedMM) || cfg.bleedMM < 0) {
      add('bleedMM', 'El sangrado tiene que ser 0 o más');
    } else if (cfg.bleedMM > MAX_BLEED_MM) {
      add('bleedMM', `Sangrado máximo: ${MAX_BLEED_MM} mm`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export interface GridDescription {
  type: GridConfig['gridType'];
  valid: boolean;
  pageW: number; // todas las medidas en mm
  pageH: number;
  areaW: number; // área de contenido (o de cuadrícula)
  areaH: number;
  columns: number; // columnas/filas (o celdas) enteras que realmente se dibujan
  rows: number;
  moduleW: number; // módulo o celda
  moduleH: number;
  leftoverW: number; // franja que sobra a la derecha / abajo (0 en modular)
  leftoverH: number;
  cutCells: number; // celdas que quedan cortadas por esas franjas
  warnings: string[]; // avisos que no impiden exportar
}

/** Lo que realmente se dibuja, para la línea de información de la UI. */
export function describeGrid(cfg: GridConfig): GridDescription {
  const warnings: string[] = [];

  if (cfg.gridType === 'cuadricula') {
    const g = computeSquareGrid(cfg);
    const columns = Math.max(0, g.vLines.length - 1);
    const rows = Math.max(0, g.hLines.length - 1);
    const rest = (size: number, used: number) => (g.valid && size - used > EPS_MM ? size - used : 0);
    const leftoverW = rest(g.area.w, columns * g.cellW);
    const leftoverH = rest(g.area.h, rows * g.cellH);
    const total = (columns + (leftoverW > 0 ? 1 : 0)) * (rows + (leftoverH > 0 ? 1 : 0));
    const cutCells = g.valid ? total - columns * rows : 0;
    const show = (mm: number) => {
      const s = fmt(fromMM(mm, cfg.unit));
      return `${s === '0' ? 'menos de 0,01' : s} ${cfg.unit}`;
    };
    if (leftoverW > 0) warnings.push(`Sobran ${show(leftoverW)} a la derecha`);
    if (leftoverH > 0) warnings.push(`Sobran ${show(leftoverH)} abajo`);
    return {
      type: cfg.gridType, valid: g.valid, pageW: g.pageW, pageH: g.pageH,
      areaW: g.area.w, areaH: g.area.h, columns, rows, moduleW: g.cellW, moduleH: g.cellH,
      leftoverW, leftoverH, cutCells, warnings,
    };
  }

  const g = computeGrid(cfg);
  const columns = trackCount(cfg.columns);
  const rows = trackCount(cfg.rows);
  if (Number.isFinite(cfg.columns) && cfg.columns > 1 && cfg.columns !== columns) {
    warnings.push(`${fmt(cfg.columns)} columnas: se dibujan ${columns}`);
  }
  if (Number.isFinite(cfg.rows) && cfg.rows > 1 && cfg.rows !== rows) {
    warnings.push(`${fmt(cfg.rows)} filas: se dibujan ${rows}`);
  }
  return {
    type: cfg.gridType, valid: g.valid, pageW: g.pageW, pageH: g.pageH,
    areaW: g.margin.w, areaH: g.margin.h, columns, rows,
    moduleW: g.modules[0]?.w ?? 0, moduleH: g.modules[0]?.h ?? 0,
    leftoverW: 0, leftoverH: 0, cutCells: 0, warnings,
  };
}

export const MARGIN_RATIOS = ['2:3:4:6', 'van-de-graaf', 'aurea'] as const;
export type MarginRatio = (typeof MARGIN_RATIOS)[number];

export interface MarginsMM {
  top: number;
  bottom: number;
  inner: number;
  outer: number;
}

/**
 * Márgenes clásicos para una página en mm (como la devuelve `pageDimsMM`).
 * El resultado está en mm: convertir con `fromMM` antes de escribirlo en la config.
 */
export function marginsFromRatio(page: { w: number; h: number }, kind: MarginRatio): MarginsMM {
  const w = clampPage(Number.isFinite(page.w) ? page.w : 0);
  const h = clampPage(Number.isFinite(page.h) ? page.h : 0);
  switch (kind) {
    case '2:3:4:6': {
      // interno : superior : externo : inferior. En una página 2:3 coincide con
      // Van de Graaf; en las demás el mínimo asegura que entre en ambos sentidos.
      const u = Math.min(w / 18, h / 27);
      return { inner: 2 * u, top: 3 * u, outer: 4 * u, bottom: 6 * u };
    }
    case 'van-de-graaf':
      // novenos de la página: la caja mantiene la proporción de la hoja
      return { inner: w / 9, top: h / 9, outer: (2 * w) / 9, bottom: (2 * h) / 9 };
    case 'aurea': {
      // la caja mide página / φ, y lo que sobra se reparte también en sección áurea
      const major = 2 / (1 + Math.sqrt(5)); // 1/φ ≈ 0,618
      const minor = 1 - major;
      return {
        inner: w * minor * minor,
        outer: w * minor * major,
        top: h * minor * minor,
        bottom: h * minor * major,
      };
    }
  }
}

export interface SpreadPage {
  offsetX: number; // corrimiento de la página dentro del pliego (mm)
  grid: GridGeometry;
  square: SquareGridGeometry | null; // sólo en cuadrícula
}

export interface SpreadGeometry {
  w: number; // pliego completo, en mm
  h: number;
  left: SpreadPage;
  right: SpreadPage;
  valid: boolean;
}

/** Doble página: márgenes espejados, con el interno contra el lomo. Ignora `cfg.side`. */
export function computeSpread(cfg: GridConfig): SpreadGeometry {
  const { w, h } = pageDimsMM(cfg);
  const page = (side: GridConfig['side'], offsetX: number): SpreadPage => {
    const c = { ...cfg, side };
    return {
      offsetX,
      grid: computeGrid(c),
      square: cfg.gridType === 'cuadricula' ? computeSquareGrid(c) : null,
    };
  };
  const left = page('izquierda', 0);
  const right = page('derecha', w);
  const ok = (p: SpreadPage) => (p.square ?? p.grid).valid;
  return { w: 2 * w, h, left, right, valid: ok(left) && ok(right) };
}
