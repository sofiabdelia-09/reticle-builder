import type { GridConfig, PageSizeId, Unit } from './types.ts';
import {
  colorRow,
  columns,
  group,
  numberRow,
  segmented,
  selectRow,
  toggleRow,
  type Choice,
  type Group,
} from './ui/controls.ts';

// Panel de las retículas: GROUPS lo describe y buildControls() lo construye con
// el kit. Las medidas están siempre en la unidad de trabajo (`cfg.unit`).

type When = (cfg: GridConfig) => boolean;
type KeysOf<T> = { [K in keyof GridConfig]-?: GridConfig[K] extends T ? K : never }[keyof GridConfig];

interface NumberDef {
  key: KeysOf<number>;
  label: string;
  min?: number;
  max?: number;
  /** Medida: lleva la unidad y admite decimales. Si no, es un entero. */
  measure?: boolean;
}

type Field = { showWhen?: When } & (
  | { kind: 'numbers'; items: NumberDef[] } // van lado a lado
  | {
      kind: 'segmented' | 'select';
      key: 'unit' | 'pageSize' | 'orientation' | 'side' | 'gridType';
      label: string;
      options: Choice<string>[];
      hint?: string;
    }
  | { kind: 'toggle'; key: KeysOf<boolean>; label: string }
  | { kind: 'color'; key: 'moduleColor' | 'lineColor' | 'marginColor'; label: string; opacityKey: KeysOf<number> }
);

interface GroupDef {
  title: string;
  fields: Field[];
  disableWhen?: When;
}

export const PAGE_SIZE_IDS: PageSizeId[] = ['A2', 'A3', 'A4', 'A5', 'A6', 'Carta', 'Legal', 'Tabloide', 'Personalizada'];
export const UNITS: Unit[] = ['mm', 'cm', 'px', 'pt', 'in'];
/** Mínimo de una medida que no puede ser cero (página, celda). */
const MIN_SIZE = 0.01;
const MAX_TRACKS = 200;

const same = <T extends string>(values: T[]): Choice<T>[] => values.map((v) => ({ value: v, label: v }));

const isCustom: When = (cfg) => cfg.pageSize === 'Personalizada';
const isModular: When = (cfg) => cfg.gridType === 'modular';
const isSquare: When = (cfg) => cfg.gridType === 'cuadricula';
// los márgenes no aplican en una cuadrícula que no los usa
const marginsDisabled: When = (cfg) => cfg.gridType === 'cuadricula' && !cfg.gridUseMargins;

const GROUPS: GroupDef[] = [
  {
    title: 'Documento',
    fields: [
      { kind: 'segmented', key: 'unit', label: 'Unidad', options: same(UNITS) },
      { kind: 'select', key: 'pageSize', label: 'Tamaño', options: same(PAGE_SIZE_IDS) },
      {
        kind: 'numbers',
        showWhen: isCustom,
        items: [
          { key: 'customW', label: 'Ancho', min: MIN_SIZE, measure: true },
          { key: 'customH', label: 'Alto', min: MIN_SIZE, measure: true },
        ],
      },
      {
        kind: 'segmented',
        key: 'orientation',
        label: 'Orientación',
        options: [
          { value: 'vertical', label: 'Vertical', icon: 'portrait' },
          { value: 'horizontal', label: 'Horizontal', icon: 'landscape' },
        ],
      },
      {
        kind: 'segmented',
        key: 'side',
        label: 'Lado de página',
        options: [
          { value: 'izquierda', label: 'Izquierda', title: 'Página izquierda: el lomo queda a la derecha' },
          { value: 'derecha', label: 'Derecha', title: 'Página derecha: el lomo queda a la izquierda' },
        ],
        hint: 'Define de qué lado va el margen interno (el lomo).',
      },
    ],
  },
  {
    title: 'Grilla',
    fields: [
      {
        kind: 'segmented',
        key: 'gridType',
        label: 'Tipo',
        options: [
          { value: 'modular', label: 'Modular', title: 'Columnas y filas con medianil' },
          { value: 'cuadricula', label: 'Cuadrícula', title: 'Celdas de tamaño fijo, sin separación' },
        ],
      },
      {
        kind: 'numbers',
        showWhen: isModular,
        items: [
          { key: 'columns', label: 'Columnas', min: 1, max: MAX_TRACKS },
          { key: 'rows', label: 'Filas', min: 1, max: MAX_TRACKS },
        ],
      },
      {
        kind: 'numbers',
        showWhen: isModular,
        items: [
          { key: 'gutterColumn', label: 'Medianil col.', min: 0, measure: true },
          { key: 'gutterRow', label: 'Medianil filas', min: 0, measure: true },
        ],
      },
      {
        kind: 'numbers',
        showWhen: isSquare,
        items: [
          { key: 'cellWidth', label: 'Ancho de celda', min: MIN_SIZE, measure: true },
          { key: 'cellHeight', label: 'Alto de celda', min: MIN_SIZE, measure: true },
        ],
      },
      { kind: 'toggle', key: 'gridUseMargins', label: 'Usar márgenes', showWhen: isSquare },
    ],
  },
  {
    title: 'Márgenes',
    disableWhen: marginsDisabled,
    fields: [
      {
        kind: 'numbers',
        items: [
          { key: 'marginTop', label: 'Superior', min: 0, measure: true },
          { key: 'marginBottom', label: 'Inferior', min: 0, measure: true },
        ],
      },
      {
        kind: 'numbers',
        items: [
          { key: 'marginInner', label: 'Interno', min: 0, measure: true },
          { key: 'marginOuter', label: 'Externo', min: 0, measure: true },
        ],
      },
    ],
  },
  {
    title: 'Visualización',
    fields: [
      { kind: 'toggle', key: 'pageFill', label: 'Fondo de hoja' },
      { kind: 'toggle', key: 'showModules', label: 'Módulos', showWhen: isModular },
      { kind: 'toggle', key: 'showLines', label: 'Líneas', showWhen: isModular },
      { kind: 'toggle', key: 'showMargin', label: 'Margen' },
    ],
  },
  {
    title: 'Colores',
    fields: [
      { kind: 'color', key: 'moduleColor', label: 'Módulos', opacityKey: 'moduleOpacity', showWhen: isModular },
      { kind: 'color', key: 'lineColor', label: 'Líneas', opacityKey: 'lineOpacity' },
      { kind: 'color', key: 'marginColor', label: 'Margen', opacityKey: 'marginOpacity' },
    ],
  },
];

export type FieldErrors = Partial<Record<keyof GridConfig, string>>;

export interface GridControls {
  /** Refleja el estado actual de `cfg` en el panel. */
  sync: () => void;
  /** Muestra cada mensaje junto a su campo y saca los que ya no están. */
  setErrors: (errors: FieldErrors) => void;
  destroy: () => void;
}

/** Construye el panel. `onChange` recibe la clave que cambió, para que quien
 *  llama reaccione a casos especiales (p. ej. convertir al cambiar de unidad). */
export function buildControls(
  root: HTMLElement,
  cfg: GridConfig,
  onChange: (changed: keyof GridConfig) => void,
): GridControls {
  const syncers: Array<() => void> = [];
  const disposers: Array<() => void> = [];
  const errorSetters = new Map<keyof GridConfig, (m: string | null) => void>();

  function set<K extends keyof GridConfig>(key: K, value: GridConfig[K]): void {
    cfg[key] = value;
    onChange(key);
  }

  function buildNumber(d: NumberDef): HTMLElement {
    const row = numberRow({
      label: d.label,
      value: cfg[d.key],
      min: d.min,
      max: d.max,
      integer: !d.measure,
      stack: true,
      onChange: (v) => set(d.key, v),
    });
    errorSetters.set(d.key, row.setError);
    syncers.push(() => {
      row.setValue(cfg[d.key]);
      if (d.measure) {
        row.setUnit(cfg.unit);
        row.setStep(cfg.unit === 'cm' || cfg.unit === 'in' ? 0.1 : 1);
      }
    });
    return row;
  }

  function build(f: Field): HTMLElement {
    switch (f.kind) {
      case 'numbers':
        return columns(...f.items.map(buildNumber));
      case 'toggle': {
        const row = toggleRow({ label: f.label, value: cfg[f.key], onChange: (v) => set(f.key, v) });
        syncers.push(() => row.setValue(cfg[f.key]));
        return row;
      }
      case 'color': {
        const row = colorRow({
          label: f.label,
          getColor: () => cfg[f.key],
          getAlpha: () => cfg[f.opacityKey],
          onChange: (hex, alpha) => {
            cfg[f.opacityKey] = alpha;
            set(f.key, hex);
          },
        });
        syncers.push(row.sync);
        disposers.push(row.destroy);
        return row;
      }
      default: {
        const make = f.kind === 'select' ? selectRow : segmented;
        const row = make<string>({
          label: f.label,
          hint: f.hint,
          value: cfg[f.key],
          options: f.options,
          // las opciones de cada campo son exactamente los valores de su tipo
          onChange: (v) => set(f.key, v as never),
        });
        syncers.push(() => row.setValue(cfg[f.key]));
        return row;
      }
    }
  }

  const sections: Group[] = GROUPS.map((g) => {
    const rows = g.fields.map((f) => {
      const row = build(f);
      const { showWhen } = f;
      if (showWhen) syncers.push(() => (row.hidden = !showWhen(cfg)));
      return row;
    });
    const section = group(g.title, rows);
    const { disableWhen } = g;
    if (disableWhen) syncers.push(() => section.setDisabled(disableWhen(cfg)));
    return section;
  });
  root.replaceChildren(...sections);

  const sync = (): void => syncers.forEach((s) => s());
  sync();
  return {
    sync,
    setErrors(errors) {
      errorSetters.forEach((setError, key) => setError(errors[key] ?? null));
    },
    destroy: () => disposers.forEach((d) => d()),
  };
}
