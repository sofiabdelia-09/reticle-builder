export type Unit = 'mm' | 'cm' | 'px' | 'pt' | 'in';
export type PageSizeId =
  | 'A0' | 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6' | 'B5'
  | 'Carta' | 'Legal' | 'Tabloide'
  | 'Tarjeta 90×50 mm' | '1080×1350 px' | '1080×1920 px' | '1920×1080 px'
  | 'Personalizada';
export type Orientation = 'vertical' | 'horizontal';
export type PageSide = 'derecha' | 'izquierda';

export interface BaselineConfig {
  enabled: boolean;
  stepPt: number; // interlineado, en puntos
  offsetMM: number; // distancia desde el margen superior a la primera línea, en mm
}

export interface GridConfig {
  unit: Unit;
  pageSize: PageSizeId;
  orientation: Orientation;
  customW: number; // en la unidad de trabajo
  customH: number;

  side: PageSide; // de qué lado queda el margen interno (lomo)

  gridType: 'modular' | 'cuadricula';

  // grilla modular / de columnas
  columns: number;
  rows: number;
  gutterColumn: number; // medianil entre columnas, en la unidad de trabajo
  gutterRow: number; // medianil entre filas, en la unidad de trabajo

  // cuadrícula
  cellWidth: number; // tamaño de celda (ancho), en la unidad de trabajo
  cellHeight: number; // tamaño de celda (alto)
  gridUseMargins: boolean; // si la cuadrícula respeta los márgenes o cubre toda la hoja

  marginTop: number;
  marginBottom: number;
  marginInner: number; // interno (lomo)
  marginOuter: number; // externo

  // capas de visualización
  pageFill: boolean; // fondo blanco de la hoja (off = transparente)
  showModules: boolean; // módulos rellenos
  showLines: boolean; // líneas guía de columnas/filas
  showMargin: boolean; // zona de margen coloreada

  moduleColor: string;
  moduleOpacity: number; // 0..1
  lineColor: string;
  lineOpacity: number;
  marginColor: string;
  marginOpacity: number;

  // opcionales: sin definir = apagados
  baseline?: BaselineConfig;
  bleedMM?: number; // sangrado por lado, siempre en mm; sólo en exportación
  cropMarks?: boolean; // marcas de corte; sólo en exportación
}

// milímetros por unidad (px y pt asumen 96 / 72 dpi)
export const MM_PER_UNIT: Record<Unit, number> = {
  mm: 1,
  cm: 10,
  in: 25.4,
  pt: 25.4 / 72,
  px: 25.4 / 96,
};

/**
 * Conversión entre unidades, sin redondeo intermedio.
 *
 * El estado de la UI debería guardarse en mm y usar `fromMM` sólo para mostrar
 * (redondeando el texto, no el valor) y `toMM` al leer lo que se tipea. Si se
 * guarda el valor ya convertido y redondeado, cada cambio de unidad pierde
 * precisión: 20 mm → 0,787 in → 19,99 mm.
 */
export function toMM(value: number, unit: Unit): number {
  return value * MM_PER_UNIT[unit];
}

export function fromMM(mm: number, unit: Unit): number {
  return mm / MM_PER_UNIT[unit];
}

// tamaños en mm, en orientación vertical (portrait), salvo los de
// FIXED_ORIENTATION, que van tal como dice su nombre
export const PAGE_SIZES_MM: Record<Exclude<PageSizeId, 'Personalizada'>, { w: number; h: number }> = {
  A0: { w: 841, h: 1189 },
  A1: { w: 594, h: 841 },
  A2: { w: 420, h: 594 },
  A3: { w: 297, h: 420 },
  A4: { w: 210, h: 297 },
  A5: { w: 148, h: 210 },
  A6: { w: 105, h: 148 },
  B5: { w: 176, h: 250 },
  Carta: { w: 215.9, h: 279.4 },
  Legal: { w: 215.9, h: 355.6 },
  Tabloide: { w: 279.4, h: 431.8 },
  'Tarjeta 90×50 mm': { w: 90, h: 50 },
  '1080×1350 px': { w: toMM(1080, 'px'), h: toMM(1350, 'px') },
  '1080×1920 px': { w: toMM(1080, 'px'), h: toMM(1920, 'px') },
  '1920×1080 px': { w: toMM(1920, 'px'), h: toMM(1080, 'px') },
};

/** Formatos cuyo nombre ya dice ancho × alto: la orientación no los da vuelta. */
const FIXED_ORIENTATION: ReadonlySet<PageSizeId> = new Set<PageSizeId>([
  'Tarjeta 90×50 mm', '1080×1350 px', '1080×1920 px', '1920×1080 px', 'Personalizada',
]);

/** Si el selector de orientación tiene efecto con este formato. */
export function orientationApplies(pageSize: PageSizeId): boolean {
  return !FIXED_ORIENTATION.has(pageSize);
}

export const DEFAULT_CONFIG: GridConfig = {
  unit: 'mm',
  pageSize: 'A4',
  orientation: 'vertical',
  customW: 210,
  customH: 297,

  side: 'derecha',

  gridType: 'modular',

  columns: 12,
  rows: 1,
  gutterColumn: 5,
  gutterRow: 5,

  cellWidth: 10,
  cellHeight: 10,
  gridUseMargins: false,

  marginTop: 20,
  marginBottom: 20,
  marginInner: 20,
  marginOuter: 15,

  pageFill: true,
  showModules: true,
  showLines: false,
  showMargin: true,

  moduleColor: '#007aff',
  moduleOpacity: 0.25,
  lineColor: '#00b3c4',
  lineOpacity: 1,
  marginColor: '#e5006d',
  marginOpacity: 1,
};
