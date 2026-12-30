import { MAX_BLEED_MM, MAX_TRACKS, computeGrid, type MarginRatio } from './grid.ts';
import { GRID_PRESETS, MEASURE_KEYS, applyGridPreset, type GridPreset } from './gridpresets.ts';
import {
  PAGE_SIZE_IDS, UNITS, pageChanged, setMeasure, toConfig, toggleRatio,
  type GridDoc, type MeasureKey,
} from './reticulasdoc.ts';
import { buildLayers, type LayerId } from './svg.ts';
import { DEFAULT_CONFIG, fromMM, orientationApplies, toMM, type GridConfig } from './types.ts';
import {
  button,
  colorRow,
  columns,
  group,
  hint,
  numberRow,
  segmented,
  selectRow,
  tabs,
  toggleRow,
  type Choice,
} from './ui/controls.ts';
import { el } from './ui/dom.ts';

// Panel de las retículas. PANES lo describe y buildControls() lo construye con el
// kit. El estado (GridDoc) está en mm; acá se convierte a la unidad de trabajo al
// mostrar y de vuelta al leer lo tipeado.

type When = (doc: GridDoc) => boolean;
type KeysOf<T> = { [K in keyof GridDoc]-?: GridDoc[K] extends T ? K : never }[keyof GridDoc];

interface NumberDef {
  /** Clave con la que `validateGrid` nombra el campo. */
  field: string;
  label: string;
  min: number;
  max?: number;
  /** 'measure': en mm en el estado, en la unidad de trabajo en pantalla. */
  kind: 'measure' | 'integer' | 'pt';
  get: (doc: GridDoc) => number;
  set: (doc: GridDoc, v: number) => void;
  /** Es una medida de la página: de ella dependen otros campos. */
  changesPage?: boolean;
}

type ChoiceKey = 'unit' | 'pageSize' | 'orientation' | 'side' | 'gridType';

type Field = { showWhen?: When; disableWhen?: When } & (
  | { kind: 'numbers'; items: NumberDef[] } // van lado a lado
  | { kind: 'segmented' | 'select'; key: ChoiceKey; label: string; options: Choice<string>[]; hint?: string }
  | { kind: 'toggle'; label: string; hint?: string; get: When; set: (doc: GridDoc, v: boolean) => void }
  | {
      kind: 'layer';
      label: string;
      toggle?: { key: KeysOf<boolean>; showWhen?: When };
      color?: { key: 'moduleColor' | 'lineColor' | 'marginColor'; opacityKey: KeysOf<number> };
    }
  | { kind: 'hint'; text: string | ((doc: GridDoc) => string) }
  | { kind: 'presets' | 'ratios' }
);

interface GroupDef {
  title: string;
  fields: Field[];
  disableWhen?: When;
}

type PaneId = 'grilla' | 'pagina' | 'capas';

/** Mínimo de una medida que no puede ser cero (página, celda). */
const MIN_SIZE = 0.01;

const same = <T extends string>(values: readonly T[]): Choice<T>[] => values.map((v) => ({ value: v, label: v }));

const measure = (key: MeasureKey, label: string, min = 0): NumberDef => ({
  field: key, label, min, kind: 'measure', get: (d) => d.mm[key], set: (d, v) => setMeasure(d, key, v),
  changesPage: key === 'customW' || key === 'customH',
});
const count = (key: 'columns' | 'rows', label: string): NumberDef => ({
  field: key, label, min: 1, max: MAX_TRACKS, kind: 'integer', get: (d) => d[key], set: (d, v) => (d[key] = v),
});

const isCustom: When = (d) => d.pageSize === 'Personalizada';
const isModular: When = (d) => d.gridType === 'modular';
const isSquare: When = (d) => d.gridType === 'cuadricula';
const isScreenSize: When = (d) => d.pageSize.endsWith(' px') && d.unit !== 'px';
// los márgenes no aplican en una cuadrícula que no los usa
const noMargins: When = (d) => d.gridType === 'cuadricula' && !d.gridUseMargins;

const LAYER_NAMES: Record<LayerId, string> = {
  hoja: 'hoja',
  modulos: 'módulos',
  columnas: 'columnas',
  filas: 'filas',
  'linea-base': 'línea base',
  margenes: 'márgenes',
  'marcas-de-corte': 'marcas de corte',
};

function layersText(doc: GridDoc): string {
  const names = buildLayers(toConfig(doc), true).layers.map((l) => LAYER_NAMES[l.id]);
  return names.length
    ? `En el SVG y el PDF cada capa sale por separado: ${names.join(', ')}.`
    : 'No hay ninguna capa encendida: el archivo saldría vacío.';
}

const PANES: { id: PaneId; label: string; icon: 'toolReticulas' | 'file' | 'stack'; groups: GroupDef[] }[] = [
  {
    id: 'grilla',
    label: 'Grilla',
    icon: 'toolReticulas',
    groups: [
      { title: 'Plantillas', fields: [{ kind: 'presets' }] },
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
          { kind: 'numbers', showWhen: isModular, items: [count('columns', 'Columnas'), count('rows', 'Filas')] },
          {
            kind: 'numbers',
            showWhen: isModular,
            items: [measure('gutterColumn', 'Medianil col.'), measure('gutterRow', 'Medianil filas')],
          },
          {
            kind: 'numbers',
            showWhen: isSquare,
            items: [
              measure('cellWidth', 'Ancho de celda', MIN_SIZE),
              measure('cellHeight', 'Alto de celda', MIN_SIZE),
            ],
          },
          {
            kind: 'toggle',
            label: 'Usar márgenes',
            showWhen: isSquare,
            get: (d) => d.gridUseMargins,
            set: (d, v) => (d.gridUseMargins = v),
          },
        ],
      },
      {
        title: 'Márgenes',
        disableWhen: noMargins,
        fields: [
          { kind: 'numbers', items: [measure('marginTop', 'Superior'), measure('marginBottom', 'Inferior')] },
          { kind: 'numbers', items: [measure('marginInner', 'Interno'), measure('marginOuter', 'Externo')] },
          { kind: 'ratios' },
        ],
      },
      {
        title: 'Línea base',
        fields: [
          {
            kind: 'toggle',
            label: 'Mostrar línea base',
            get: (d) => d.baseline.enabled,
            set: (d, v) => (d.baseline.enabled = v),
          },
          {
            kind: 'numbers',
            showWhen: (d) => d.baseline.enabled,
            items: [
              {
                field: 'baseline.stepPt', label: 'Interlineado', min: 0.1, kind: 'pt',
                get: (d) => d.baseline.stepPt, set: (d, v) => (d.baseline.stepPt = v),
              },
              {
                field: 'baseline.offsetMM', label: 'Desplazamiento', min: 0, kind: 'measure',
                get: (d) => d.baseline.offsetMM, set: (d, v) => (d.baseline.offsetMM = v),
              },
            ],
          },
          {
            kind: 'hint',
            showWhen: (d) => d.baseline.enabled,
            text: 'Arranca en el margen superior, más el desplazamiento. Usa el color de las líneas.',
          },
        ],
      },
    ],
  },
  {
    id: 'pagina',
    label: 'Página',
    icon: 'file',
    groups: [
      {
        title: 'Documento',
        fields: [
          { kind: 'segmented', key: 'unit', label: 'Unidad', options: same(UNITS) },
          { kind: 'select', key: 'pageSize', label: 'Tamaño', options: same(PAGE_SIZE_IDS) },
          {
            kind: 'hint',
            showWhen: isScreenSize,
            text: 'Es un formato de pantalla: para que el PNG salga con esos píxeles exactos, elegí px como unidad.',
          },
          {
            kind: 'numbers',
            showWhen: isCustom,
            items: [measure('customW', 'Ancho', MIN_SIZE), measure('customH', 'Alto', MIN_SIZE)],
          },
          {
            kind: 'segmented',
            key: 'orientation',
            label: 'Orientación',
            disableWhen: (d) => !orientationApplies(d.pageSize),
            options: [
              { value: 'vertical', label: 'Vertical', icon: 'portrait' },
              { value: 'horizontal', label: 'Horizontal', icon: 'landscape' },
            ],
          },
          {
            kind: 'hint',
            showWhen: (d) => !orientationApplies(d.pageSize),
            text: 'La orientación ya la da el ancho por el alto de este tamaño.',
          },
        ],
      },
      {
        title: 'Páginas',
        fields: [
          {
            kind: 'toggle',
            label: 'Doble página',
            hint: 'Izquierda y derecha enfrentadas, con los márgenes espejados. SVG y PNG salen con las dos juntas; el PDF, con una por archivo.',
            get: (d) => d.spread,
            set: (d, v) => (d.spread = v),
          },
          {
            kind: 'segmented',
            key: 'side',
            label: 'Lado de página',
            showWhen: (d) => !d.spread,
            options: [
              { value: 'izquierda', label: 'Izquierda', title: 'Página izquierda: el lomo queda a la derecha' },
              { value: 'derecha', label: 'Derecha', title: 'Página derecha: el lomo queda a la izquierda' },
            ],
            hint: 'Define de qué lado va el margen interno (el lomo).',
          },
        ],
      },
      {
        title: 'Imprenta',
        fields: [
          {
            kind: 'numbers',
            items: [
              {
                field: 'bleedMM', label: 'Sangrado por lado', min: 0, kind: 'measure',
                get: (d) => d.bleedMM, set: (d, v) => (d.bleedMM = v),
              },
            ],
          },
          { kind: 'toggle', label: 'Marcas de corte', get: (d) => d.cropMarks, set: (d, v) => (d.cropMarks = v) },
          {
            kind: 'hint',
            text: `Se suman por afuera de la página, así que el archivo sale más grande. Lo habitual son 3 mm; el máximo, ${MAX_BLEED_MM} mm.`,
          },
        ],
      },
    ],
  },
  {
    id: 'capas',
    label: 'Capas',
    icon: 'stack',
    groups: [
      {
        title: 'Capas',
        fields: [
          { kind: 'layer', label: 'Fondo de hoja', toggle: { key: 'pageFill' } },
          {
            kind: 'layer',
            label: 'Módulos',
            showWhen: isModular,
            toggle: { key: 'showModules' },
            color: { key: 'moduleColor', opacityKey: 'moduleOpacity' },
          },
          {
            kind: 'layer',
            label: 'Líneas',
            // en una cuadrícula las líneas son la retícula: no se apagan
            toggle: { key: 'showLines', showWhen: isModular },
            color: { key: 'lineColor', opacityKey: 'lineOpacity' },
          },
          {
            kind: 'layer',
            label: 'Márgenes',
            disableWhen: noMargins,
            toggle: { key: 'showMargin' },
            color: { key: 'marginColor', opacityKey: 'marginOpacity' },
          },
          { kind: 'hint', text: layersText },
        ],
      },
    ],
  },
];

// ---------------------------------------------------------- plantillas ----

/** Miniatura de una plantilla: la hoja y sus módulos, sin medidas. */
function presetThumb(preset: GridPreset): string {
  const g = computeGrid({ ...DEFAULT_CONFIG, ...preset.config });
  const n = (v: number): string => v.toFixed(2);
  const modules = g.modules
    .map((m) => `<rect x="${n(m.x)}" y="${n(m.y)}" width="${n(m.w)}" height="${n(m.h)}"/>`)
    .join('');
  return (
    `<svg viewBox="0 0 ${n(g.pageW)} ${n(g.pageH)}" aria-hidden="true">` +
    `<rect class="rt-thumb-page" width="${n(g.pageW)}" height="${n(g.pageH)}"/>${modules}</svg>`
  );
}

const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;

/** Si la retícula es la que daría aplicar la plantilla de nuevo. */
function isPresetActive(cfg: GridConfig, preset: GridPreset): boolean {
  const next = applyGridPreset(cfg, preset);
  const measures: readonly string[] = MEASURE_KEYS;
  return (Object.keys(preset.config) as (keyof GridConfig)[]).every((key) =>
    measures.includes(key) ? close(next[key] as number, cfg[key] as number) : next[key] === cfg[key],
  );
}

const RATIOS: { id: MarginRatio; label: string; title: string }[] = [
  { id: '2:3:4:6', label: '2:3:4:6', title: 'Interno, superior, externo e inferior en proporción 2:3:4:6' },
  { id: 'van-de-graaf', label: 'Van de Graaf', title: 'Novenos de la página: la caja mantiene la proporción de la hoja' },
  { id: 'aurea', label: 'Áurea', title: 'La caja mide la página dividida por 1,618' },
];

// --------------------------------------------------------- construcción ----

/** Mensajes por campo, con las claves de `validateGrid`. */
export type FieldErrors = Record<string, string>;

export interface ControlsOptions {
  /** Algo cambió en `doc`. */
  onChange: () => void;
  onPreset: (preset: GridPreset) => void;
}

export interface GridControls {
  /** Refleja en el panel un `doc` cambiado desde afuera. */
  sync: () => void;
  /** Después de cada cambio: errores junto a su campo y lo que depende del resultado. */
  refresh: (errors: FieldErrors) => void;
  destroy: () => void;
}

export function buildControls(root: HTMLElement, doc: GridDoc, o: ControlsOptions): GridControls {
  // `syncers` pisa los valores de los campos: no corre mientras se tipea un número
  // (reescribirlo movería el cursor). `watchers` corre siempre.
  const syncers: Array<() => void> = [];
  const watchers: Array<(errors: FieldErrors) => void> = [];
  const disposers: Array<() => void> = [];

  /** `except`: el campo que se está tipeando. */
  const sync = (except?: () => void): void => syncers.forEach((s) => s !== except && s());
  /** Cambio que puede mostrar, ocultar o convertir otros campos. */
  const changed = (except?: () => void): void => {
    sync(except);
    o.onChange();
  };

  function buildNumber(d: NumberDef): HTMLElement {
    const isMeasure = d.kind === 'measure';
    const shown = (): number => (isMeasure ? fromMM(d.get(doc), doc.unit) : d.get(doc));
    const row = numberRow({
      label: d.label,
      value: shown(),
      min: d.min,
      max: d.max,
      integer: d.kind === 'integer',
      unit: d.kind === 'pt' ? 'pt' : undefined,
      step: d.kind === 'pt' ? 0.5 : undefined,
      stack: true,
      onChange: (v) => {
        d.set(doc, isMeasure ? toMM(v, doc.unit) : v);
        if (d.changesPage) {
          pageChanged(doc);
          changed(syncRow);
        } else {
          o.onChange();
        }
      },
    });
    const syncRow = (): void => {
      if (isMeasure) {
        row.setUnit(doc.unit);
        row.setStep(doc.unit === 'cm' || doc.unit === 'in' ? 0.1 : 1);
      }
      row.setValue(shown());
    };
    syncers.push(syncRow);
    watchers.push((errors) => row.setError(errors[d.field] ?? null));
    return row;
  }

  function buildToggle(label: string, get: When, set: (doc: GridDoc, v: boolean) => void, text?: string) {
    const row = toggleRow({
      label,
      hint: text,
      value: get(doc),
      onChange: (v) => {
        set(doc, v);
        changed();
      },
    });
    syncers.push(() => row.setValue(get(doc)));
    return row;
  }

  function buildLayer(f: Extract<Field, { kind: 'layer' }>): HTMLElement {
    const row = el('div', 'rt-layer');
    const { toggle, color } = f;
    if (color) {
      const c = colorRow({
        label: f.label,
        getColor: () => doc[color.key],
        getAlpha: () => doc[color.opacityKey],
        onChange: (hex, alpha) => {
          doc[color.opacityKey] = alpha;
          doc[color.key] = hex;
          o.onChange();
        },
      });
      syncers.push(c.sync);
      disposers.push(c.destroy);
      row.append(c);
    }
    if (toggle) {
      // con color, el nombre ya lo muestra esa fila: acá queda para lectores
      const t = buildToggle(color ? `Mostrar ${f.label.toLowerCase()}` : f.label, (d) => d[toggle.key], (d, v) => (d[toggle.key] = v));
      const { showWhen } = toggle;
      if (showWhen) syncers.push(() => (t.hidden = !showWhen(doc)));
      row.append(t);
    }
    return row;
  }

  function buildPresets(): HTMLElement {
    const grid = el('div', 'rt-presets');
    for (const preset of GRID_PRESETS) {
      const b = el('button', 'ui-card ui-card--action rt-preset');
      b.type = 'button';
      b.title = preset.description;
      const thumb = el('span', 'rt-thumb');
      thumb.innerHTML = presetThumb(preset);
      b.append(thumb, el('span', 'rt-preset-name', preset.name));
      b.addEventListener('click', () => o.onPreset(preset));
      watchers.push(() => {
        const active = isPresetActive(toConfig(doc), preset);
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      grid.append(b);
    }
    return grid;
  }

  function buildRatios(): HTMLElement {
    const box = el('div', 'rt-ratios');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Márgenes clásicos');
    const row = el('div', 'ui-btn-row');
    for (const r of RATIOS) {
      const b = button({
        label: r.label,
        title: r.title,
        size: 'sm',
        onClick: () => {
          toggleRatio(doc, r.id);
          changed();
        },
      });
      watchers.push(() => {
        const active = doc.ratio === r.id;
        b.setAttribute('aria-pressed', String(active));
        b.title = active ? `${r.title}. Tocalo de nuevo para volver a tus márgenes` : r.title;
      });
      row.append(b);
    }
    box.append(el('span', 'ui-label', 'Márgenes clásicos'), row);
    return box;
  }

  function build(f: Field): HTMLElement {
    switch (f.kind) {
      case 'numbers':
        return columns(...f.items.map(buildNumber));
      case 'toggle':
        return buildToggle(f.label, f.get, f.set, f.hint);
      case 'layer':
        return buildLayer(f);
      case 'presets':
        return buildPresets();
      case 'ratios':
        return buildRatios();
      case 'hint': {
        const { text } = f;
        if (typeof text === 'string') return hint(text);
        const p = hint('');
        watchers.push(() => (p.textContent = text(doc)));
        return p;
      }
      default: {
        const make = f.kind === 'select' ? selectRow : segmented;
        const row = make<string>({
          label: f.label,
          hint: f.hint,
          value: doc[f.key],
          options: f.options,
          onChange: (v) => {
            // las opciones de cada campo son exactamente los valores de su tipo
            doc[f.key] = v as never;
            if (f.key === 'pageSize' || f.key === 'orientation') pageChanged(doc);
            changed();
          },
        });
        const { disableWhen } = f;
        syncers.push(() => {
          row.setValue(doc[f.key]);
          if (disableWhen) row.setDisabled(disableWhen(doc));
        });
        return row;
      }
    }
  }

  function buildGroup(g: GroupDef): HTMLElement {
    const rows = g.fields.map((f) => {
      const row = build(f);
      const { showWhen, disableWhen } = f;
      if (showWhen) syncers.push(() => (row.hidden = !showWhen(doc)));
      if (disableWhen && f.kind === 'layer') {
        syncers.push(() => {
          row.classList.toggle('is-disabled', disableWhen(doc));
          row.inert = disableWhen(doc);
        });
      }
      return row;
    });
    const section = group(g.title, rows);
    const { disableWhen } = g;
    if (disableWhen) syncers.push(() => section.setDisabled(disableWhen(doc)));
    return section;
  }

  const fieldsOf = (groups: GroupDef[]): string[] =>
    groups.flatMap((g) => g.fields.flatMap((f) => (f.kind === 'numbers' ? f.items.map((i) => i.field) : [])));

  const panel = tabs<PaneId>({
    label: 'Ajustes de la retícula',
    tabs: PANES.map(({ id, label, icon, groups }) => {
      const content = el('div');
      content.append(...groups.map(buildGroup));
      return { id, label, icon, content };
    }),
  });
  // punto rojo en la pestaña que tiene un campo con error
  const tabButtons = panel.querySelectorAll('[role="tab"]');
  PANES.forEach((p, i) => {
    const own = fieldsOf(p.groups);
    watchers.push((errors) => tabButtons[i].classList.toggle('rt-has-error', own.some((k) => k in errors)));
  });
  root.replaceChildren(panel);
  sync();

  return {
    sync: () => sync(),
    refresh: (errors) => watchers.forEach((w) => w(errors)),
    destroy: () => disposers.forEach((d) => d()),
  };
}
