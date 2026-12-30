import { pageDimsMM, validateGrid } from './grid.ts';
import { fromMM, toMM, type GridConfig } from './types.ts';

export interface GridPreset {
  id: string;
  name: string;
  description: string;
  /**
   * Incluye su `unit`: las medidas están en esa unidad. Para aplicarlo sin
   * cambiarle la unidad de trabajo al usuario, usar `applyGridPreset`.
   */
  config: Partial<GridConfig>;
}

/** Campos de GridConfig que son medidas en la unidad de trabajo. */
export const MEASURE_KEYS = [
  'customW', 'customH', 'gutterColumn', 'gutterRow', 'cellWidth', 'cellHeight',
  'marginTop', 'marginBottom', 'marginInner', 'marginOuter',
] as const satisfies readonly (keyof GridConfig)[];

function modular(
  columns: number,
  rows: number,
  gutter: number,
  [marginTop, marginBottom, marginInner, marginOuter]: [number, number, number, number],
  extra: Partial<GridConfig> = {},
): Partial<GridConfig> {
  return {
    unit: 'mm', gridType: 'modular', columns, rows, gutterColumn: gutter, gutterRow: gutter,
    marginTop, marginBottom, marginInner, marginOuter, ...extra,
  };
}

export const GRID_PRESETS: readonly GridPreset[] = [
  {
    id: 'manuscrito',
    name: 'Manuscrito',
    description: 'Una sola columna con márgenes amplios, para texto corrido: libros, ensayos, cartas.',
    config: modular(1, 1, 0, [30, 40, 25, 35]),
  },
  {
    id: 'dos-columnas',
    name: '2 columnas',
    description: 'Dos columnas iguales: informes, folletos, texto e imagen enfrentados.',
    config: modular(2, 1, 6, [20, 25, 20, 15]),
  },
  {
    id: 'tres-columnas',
    name: '3 columnas',
    description: 'Tres columnas para boletines y piezas con varios textos cortos.',
    config: modular(3, 1, 5, [20, 25, 20, 15]),
  },
  {
    id: 'modular-4x6',
    name: 'Modular 4×6',
    description: '24 módulos: buen punto de partida para combinar texto e imágenes.',
    config: modular(4, 6, 5, [20, 20, 20, 15]),
  },
  {
    id: 'modular-6x8',
    name: 'Modular 6×8',
    description: '48 módulos: más flexible, para catálogos y piezas con mucha información.',
    config: modular(6, 8, 4, [15, 20, 15, 15]),
  },
  {
    id: 'web-12',
    name: '12 columnas web',
    description: 'Pantalla de 1920 px con contenedor de 1200 px, columnas de 78 px y medianil de 24 px.',
    config: modular(12, 1, 24, [0, 0, 360, 360], { unit: 'px', pageSize: '1920×1080 px' }),
  },
  {
    id: 'revista',
    name: 'Revista',
    description: 'A4 vertical, 3 columnas por 4 filas, con más aire abajo y en el lomo.',
    config: modular(3, 4, 5, [15, 22, 20, 14], { pageSize: 'A4', orientation: 'vertical' }),
  },
  {
    id: 'afiche',
    name: 'Afiche',
    description: 'A2 vertical, 6×8 módulos con medianil ancho, para leer de lejos.',
    config: modular(6, 8, 10, [30, 30, 30, 30], { pageSize: 'A2', orientation: 'vertical' }),
  },
];

/**
 * Devuelve una config nueva con el preset aplicado, conservando la unidad de
 * trabajo (convierte las medidas). Si el preset no define la hoja y no entra en
 * la actual, achica márgenes y medianiles en proporción a una A4.
 */
export function applyGridPreset(cfg: GridConfig, preset: GridPreset): GridConfig {
  const { unit: presetUnit = cfg.unit, ...values } = preset.config;
  const next: GridConfig = { ...cfg, ...values };
  for (const key of MEASURE_KEYS) {
    const v = values[key];
    if (v !== undefined) next[key] = fromMM(toMM(v, presetUnit), cfg.unit);
  }
  if (!values.pageSize && !validateGrid(next).ok) {
    const { w, h } = pageDimsMM(next);
    const k = Math.min(1, w / 210, h / 297);
    for (const key of MEASURE_KEYS) if (values[key] !== undefined) next[key] *= k;
  }
  return next;
}
