// Controles del panel, con las clases ui-. Cada función devuelve el elemento
// listo para `append()`, con métodos para actualizarlo desde afuera:
//
//   const ancho = numberRow({ label: 'Ancho', value: 58, min: 1, unit: 'cm', onChange: (v) => … });
//   panel.append(group('Plancha', [ancho]));
//   ancho.setValue(60);          // no dispara onChange
//   ancho.setError('No entra');  // aviso junto al campo
import { createColorPicker } from '../colorpicker.ts';
import { arrowIndex, el, uid } from './dom.ts';
import { iconEl, type IconName } from './icons.ts';

/** Fila con su control. Los `set*` nunca disparan `onChange`. */
export type Field<T, I extends HTMLElement = HTMLElement> = HTMLElement & {
  /** El control (input, select o el contenedor de botones). */
  readonly control: I;
  setValue(v: T): void;
  setDisabled(disabled: boolean): void;
  /** Mensaje de error junto al campo; `null` lo saca. */
  setError(message: string | null): void;
};

interface FieldBase {
  label: string;
  hint?: string;
  disabled?: boolean;
}

export interface Choice<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
  title?: string;
}

// ---------------------------------------------------------------- base ----

interface Built {
  row: HTMLElement;
  label: HTMLElement;
  labelText: HTMLElement;
  setError: (m: string | null) => void;
}

function buildRow(o: FieldBase, control: HTMLElement, slot: HTMLElement, cls: string, forId: boolean): Built {
  const row = el('div', `ui-field${cls}`);
  const label = el(forId ? 'label' : 'span', 'ui-label');
  const labelText = el('span', undefined, o.label);
  labelText.id = uid('lbl');
  label.append(labelText);
  if (forId) {
    control.id = uid('ctl');
    (label as HTMLLabelElement).htmlFor = control.id;
  }
  row.append(label, slot);

  const describedBy: string[] = [];
  if (o.hint) {
    const h = hint(o.hint);
    h.id = uid('hint');
    describedBy.push(h.id);
    row.append(h);
  }
  const err = el('p', 'ui-field-error');
  err.id = uid('err');
  err.setAttribute('role', 'alert');
  err.hidden = true;
  row.append(err);
  const describe = (ids: string[]): void => {
    if (ids.length) control.setAttribute('aria-describedby', ids.join(' '));
    else control.removeAttribute('aria-describedby');
  };
  describe(describedBy);

  return {
    row,
    label,
    labelText,
    setError(m) {
      if (err.hidden === !m && err.textContent === (m ?? '')) return;
      err.textContent = m ?? '';
      err.hidden = !m;
      if (m) control.setAttribute('aria-invalid', 'true');
      else control.removeAttribute('aria-invalid');
      describe(m ? [...describedBy, err.id] : describedBy);
    },
  };
}

function finishField<T, I extends HTMLElement>(
  b: Built,
  control: I,
  disabled: boolean | undefined,
  setValue: (v: T) => void,
  setControlDisabled: (d: boolean) => void,
  setError: (m: string | null) => void = b.setError,
): Field<T, I> {
  const setDisabled = (d: boolean): void => {
    b.row.classList.toggle('is-disabled', d);
    setControlDisabled(d);
  };
  if (disabled) setDisabled(true);
  return Object.assign(b.row, { control, setValue, setDisabled, setError });
}

// --------------------------------------------------------------- grupo ----

export interface GroupOptions {
  /** Si se define, el título pliega el grupo; `true` = arranca plegado. */
  collapsed?: boolean;
  /** Botones a la derecha del título. */
  actions?: Node[];
  onToggle?: (collapsed: boolean) => void;
}

export type Group = HTMLElement & {
  /** Contenedor de las filas: agregá acá lo que venga después. */
  readonly body: HTMLElement;
  /** Atenúa y desactiva todo el grupo. */
  setDisabled(disabled: boolean): void;
};

export function group(title: string, children: Node[] = [], opts: GroupOptions = {}): Group {
  const section = el('section', 'ui-group');
  const head = el('div', 'ui-group-head');
  const h = el('h2', 'ui-group-title');
  h.id = uid('grp');
  section.setAttribute('aria-labelledby', h.id);
  const body = el('div', 'ui-group-body');
  body.append(...children);

  if (opts.collapsed === undefined) {
    h.textContent = title;
  } else {
    body.id = uid('grp');
    const b = el('button', 'ui-group-toggle', title);
    b.type = 'button';
    b.setAttribute('aria-controls', body.id);
    b.append(iconEl('chevronDown', 14));
    const sync = (collapsed: boolean): void => {
      b.setAttribute('aria-expanded', String(!collapsed));
      body.hidden = collapsed;
    };
    b.addEventListener('click', () => {
      sync(!body.hidden);
      opts.onToggle?.(body.hidden);
    });
    sync(opts.collapsed);
    h.append(b);
  }
  head.append(h, ...(opts.actions ?? []));
  section.append(head, body);
  return Object.assign(section, {
    body,
    setDisabled(d: boolean) {
      section.classList.toggle('is-disabled', d);
      body.inert = d;
    },
  });
}

/** Texto de ayuda. `warn` y `error` lo muestran como aviso con marco. */
export function hint(text: string, kind: 'info' | 'warn' | 'error' = 'info'): HTMLParagraphElement {
  return el('p', kind === 'info' ? 'ui-hint' : `ui-hint ui-hint--${kind}`, text);
}

/** Campos lado a lado. */
export function columns(...children: Node[]): HTMLElement {
  const c = el('div', 'ui-cols');
  c.append(...children);
  return c;
}

// -------------------------------------------------------------- número ----

export interface NumberOptions extends FieldBase {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** Sólo enteros. */
  integer?: boolean;
  unit?: string;
  /** Etiqueta arriba en vez de a la izquierda (para usar en columns()). */
  stack?: boolean;
  /** Sólo se llama con números válidos dentro de [min, max]. */
  onChange: (v: number) => void;
}

export type NumberField = Field<number, HTMLInputElement> & {
  setUnit(unit: string): void;
  setStep(step: number): void;
};

const fmtNum = (n: number): string => String(Math.round(n * 1000) / 1000);
const showNum = (n: number): string => fmtNum(n).replace('.', ',');

/** Mientras se tipea, un valor fuera de rango muestra el error y no se emite;
 *  al salir del campo se ajusta al límite (o vuelve al último válido). */
export function numberRow(o: NumberOptions): NumberField {
  const input = el('input', 'ui-input');
  input.type = 'number';
  input.inputMode = o.integer ? 'numeric' : 'decimal';
  // El navegador cuenta los pasos desde `min`: con 0,01, subir desde 210 daría
  // 210,01. El límite igual se controla abajo.
  if (o.min !== undefined && Number.isInteger(o.min)) input.min = String(o.min);
  if (o.max !== undefined) input.max = String(o.max);
  input.step = String(o.step ?? (o.integer ? 1 : 'any'));
  input.value = fmtNum(o.value);
  const wrap = el('div', 'ui-input-wrap');
  const unit = el('span', 'ui-unit', o.unit ?? '');
  unit.hidden = !o.unit;
  wrap.classList.toggle('has-unit', !!o.unit);
  wrap.append(input, unit);

  const b = buildRow(o, input, wrap, o.stack ? '' : ' ui-field--inline', true);
  let last = o.value;
  let external: string | null = null;
  const rangeText = (): string => {
    if (o.min !== undefined && o.max !== undefined) return `Tiene que estar entre ${showNum(o.min)} y ${showNum(o.max)}.`;
    return o.min !== undefined ? `El mínimo es ${showNum(o.min)}.` : `El máximo es ${showNum(o.max!)}.`;
  };
  const problem = (): string | null => {
    if (input.value.trim() === '') return 'Escribí un número.';
    const v = Number(input.value);
    if (!Number.isFinite(v)) return 'Escribí un número.';
    if ((o.min !== undefined && v < o.min) || (o.max !== undefined && v > o.max)) return rangeText();
    if (o.integer && !Number.isInteger(v)) return 'Tiene que ser un número entero.';
    return null;
  };
  input.addEventListener('input', () => {
    const p = problem();
    b.setError(p ?? external);
    if (p) return;
    const v = Number(input.value);
    if (v === last) return;
    last = v;
    o.onChange(v);
  });
  input.addEventListener('change', () => {
    if (!problem()) return;
    let v = input.value.trim() === '' ? NaN : Number(input.value);
    if (Number.isFinite(v)) {
      if (o.integer) v = Math.round(v);
      v = Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, v));
    } else {
      v = last;
    }
    input.value = fmtNum(v);
    b.setError(external);
    if (v !== last) {
      last = v;
      o.onChange(v);
    }
  });

  const field = finishField<number, HTMLInputElement>(
    b,
    input,
    o.disabled,
    (v) => {
      last = v;
      // No pisar lo que se está escribiendo.
      if (document.activeElement !== input || Number(input.value) !== v) input.value = fmtNum(v);
      b.setError(external);
    },
    (d) => (input.disabled = d),
    (m) => {
      external = m;
      b.setError(problem() ?? m);
    },
  );
  return Object.assign(field, {
    setUnit(u: string) {
      unit.textContent = u;
      unit.hidden = !u;
      wrap.classList.toggle('has-unit', !!u);
    },
    setStep(s: number) {
      input.step = String(s);
    },
  });
}

// --------------------------------------------------------------- texto ----

export interface TextOptions extends FieldBase {
  value: string;
  placeholder?: string;
  maxLength?: number;
  onChange: (v: string) => void;
}

export function textRow(o: TextOptions): Field<string, HTMLInputElement> {
  const input = el('input', 'ui-input');
  input.type = 'text';
  input.value = o.value;
  input.spellcheck = false;
  if (o.placeholder) input.placeholder = o.placeholder;
  if (o.maxLength) input.maxLength = o.maxLength;
  input.addEventListener('input', () => o.onChange(input.value));
  const b = buildRow(o, input, input, '', true);
  return finishField(b, input, o.disabled, (v: string) => {
    if (input.value !== v) input.value = v;
  }, (d) => (input.disabled = d));
}

// -------------------------------------------------------------- select ----

export interface SelectOptions<T extends string> extends FieldBase {
  value: T;
  options: Choice<T>[];
  onChange: (v: T) => void;
}

export function selectRow<T extends string>(o: SelectOptions<T>): Field<T, HTMLSelectElement> {
  const select = el('select', 'ui-select');
  for (const c of o.options) {
    const op = el('option', undefined, c.label);
    op.value = c.value;
    select.append(op);
  }
  select.value = o.value;
  select.addEventListener('change', () => o.onChange(select.value as T));
  const b = buildRow(o, select, select, '', true);
  return finishField(b, select, o.disabled, (v: T) => (select.value = v), (d) => (select.disabled = d));
}

// -------------------------------------------------------- interruptor ----

export interface ToggleOptions extends FieldBase {
  value: boolean;
  onChange: (v: boolean) => void;
}

export function toggleRow(o: ToggleOptions): Field<boolean, HTMLInputElement> {
  const input = el('input', 'ui-toggle');
  input.type = 'checkbox';
  input.setAttribute('role', 'switch');
  input.checked = o.value;
  input.addEventListener('change', () => o.onChange(input.checked));
  const b = buildRow(o, input, input, ' ui-field--inline ui-field--toggle', true);
  return finishField(b, input, o.disabled, (v: boolean) => (input.checked = v), (d) => (input.disabled = d));
}

// -------------------------------------------------------------- slider ----

export interface RangeOptions extends FieldBase {
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Cómo se muestra el valor (por defecto, el número con coma decimal). */
  format?: (v: number) => string;
  /** `final` es false mientras se arrastra y true al soltar (una sola vez). */
  onChange: (v: number, final: boolean) => void;
}

export function rangeRow(o: RangeOptions): Field<number, HTMLInputElement> {
  const input = el('input', 'ui-range');
  input.type = 'range';
  input.min = String(o.min);
  input.max = String(o.max);
  input.step = String(o.step ?? 1);
  input.value = String(o.value);
  const b = buildRow(o, input, input, '', true);
  const out = el('span', 'ui-value');
  out.setAttribute('aria-hidden', 'true'); // ya lo dice aria-valuetext
  b.label.append(out);
  const paint = (): void => {
    const v = Number(input.value);
    const text = (o.format ?? showNum)(v);
    out.textContent = text;
    input.setAttribute('aria-valuetext', text);
    input.style.setProperty('--p', String((v - o.min) / (o.max - o.min || 1)));
  };
  input.addEventListener('input', () => {
    paint();
    o.onChange(Number(input.value), false);
  });
  input.addEventListener('change', () => o.onChange(Number(input.value), true));
  paint();
  return finishField(b, input, o.disabled, (v: number) => {
    input.value = String(v);
    paint();
  }, (d) => (input.disabled = d));
}

// ---------------------------------------------------------- segmentado ----

export interface SegmentedOptions<T extends string> extends FieldBase {
  value: T;
  /** 2 a 4 opciones cortas; para más, selectRow(). */
  options: Choice<T>[];
  /** Deja la etiqueta sólo para lectores de pantalla. */
  hideLabel?: boolean;
  onChange: (v: T) => void;
}

export function segmented<T extends string>(o: SegmentedOptions<T>): Field<T> {
  const seg = el('div', 'ui-seg');
  seg.setAttribute('role', 'radiogroup');
  let value = o.value;
  const btns = o.options.map((c) => {
    const b = el('button', 'ui-seg-btn');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    if (c.icon) b.append(iconEl(c.icon, 16));
    b.append(el('span', undefined, c.label));
    if (c.title) b.title = c.title;
    b.addEventListener('click', () => pick(c.value));
    seg.append(b);
    return b;
  });
  const sync = (): void => {
    const cur = o.options.findIndex((c) => c.value === value);
    btns.forEach((b, i) => {
      b.setAttribute('aria-checked', String(i === cur));
      b.tabIndex = i === Math.max(0, cur) ? 0 : -1; // una sola parada de Tab
    });
  };
  const pick = (v: T): void => {
    if (v === value) return;
    value = v;
    sync();
    o.onChange(v);
  };
  seg.addEventListener('keydown', (ev) => {
    const next = arrowIndex(ev, btns.indexOf(document.activeElement as HTMLButtonElement), btns.length);
    if (next < 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    btns[next].focus();
    pick(o.options[next].value);
  });
  sync();
  const b = buildRow(o, seg, seg, '', false);
  if (o.hideLabel) b.label.classList.add('ui-sr');
  seg.setAttribute('aria-labelledby', b.labelText.id);
  return finishField<T, HTMLElement>(b, seg, o.disabled, (v) => {
    value = v;
    sync();
  }, (d) => btns.forEach((x) => (x.disabled = d)));
}

// --------------------------------------------------------------- color ----

export interface ColorOptions extends FieldBase {
  /** Se leen cada vez que se abre el selector: la fuente es tu estado. */
  getColor: () => string;
  /** Si se define, el selector incluye opacidad (0 a 1). */
  getAlpha?: () => number;
  onChange: (hex: string, alpha: number) => void;
}

/** Fila con el selector de color. OJO: el popover vive en <body>; llamá a
 *  `destroy()` en la limpieza de la herramienta. */
export type ColorField = HTMLElement & { sync(): void; destroy(): void };

export function colorRow(o: ColorOptions): ColorField {
  const picker = createColorPicker({
    getColor: o.getColor,
    getAlpha: o.getAlpha ?? (() => 1),
    hasAlpha: !!o.getAlpha,
    onChange: o.onChange,
  });
  // Sin <label>: reenviaría el clic al botón y abriría y cerraría el selector.
  const b = buildRow(o, picker.swatch, picker.swatch, ' ui-field--inline', false);
  picker.swatch.setAttribute('aria-label', `${o.label}: elegir color`);
  return Object.assign(b.row, { sync: picker.sync, destroy: picker.destroy });
}

// ------------------------------------------------------------ pestañas ----

export interface TabDef<T extends string> {
  id: T;
  label: string;
  icon?: IconName;
  content: HTMLElement;
}

export interface TabsOptions<T extends string> {
  /** Nombre accesible de la lista de pestañas. */
  label: string;
  tabs: TabDef<T>[];
  active?: T;
  onChange?: (id: T) => void;
}

export type Tabs<T extends string> = HTMLElement & {
  readonly active: () => T;
  /** Cambia de pestaña sin disparar onChange. */
  setActive(id: T): void;
};

export function tabs<T extends string>(o: TabsOptions<T>): Tabs<T> {
  const root = el('div', 'ui-tabs');
  const list = el('div', 'ui-tablist');
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', o.label);
  root.append(list);
  let active = o.active ?? o.tabs[0].id;
  const items = o.tabs.map((t) => {
    const b = el('button', 'ui-tab');
    b.type = 'button';
    b.id = uid('tab');
    b.setAttribute('role', 'tab');
    if (t.icon) b.append(iconEl(t.icon));
    b.append(el('span', undefined, t.label));
    const pane = el('div', 'ui-tabpanel');
    pane.id = uid('pane');
    pane.setAttribute('role', 'tabpanel');
    pane.setAttribute('aria-labelledby', b.id);
    b.setAttribute('aria-controls', pane.id);
    pane.append(t.content);
    b.addEventListener('click', () => pick(t.id));
    list.append(b);
    root.append(pane);
    return { id: t.id, b, pane };
  });
  const setActive = (id: T): void => {
    active = id;
    for (const it of items) {
      const on = it.id === id;
      it.b.setAttribute('aria-selected', String(on));
      it.b.tabIndex = on ? 0 : -1;
      it.pane.hidden = !on;
    }
  };
  const pick = (id: T): void => {
    if (id === active) return;
    setActive(id);
    o.onChange?.(id);
  };
  list.addEventListener('keydown', (ev) => {
    const next = arrowIndex(ev, items.findIndex((it) => it.b === document.activeElement), items.length);
    if (next < 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    items[next].b.focus();
    pick(items[next].id);
  });
  setActive(active);
  return Object.assign(root, { active: () => active, setActive });
}

// ------------------------------------------- botón, muestra, progreso ----

export interface ButtonOptions {
  label: string;
  icon?: IconName;
  variant?: 'primary' | 'ghost' | 'danger' | 'link';
  size?: 'sm' | 'lg';
  /** Muestra sólo el ícono; `label` queda como nombre accesible y tooltip. */
  iconOnly?: boolean;
  title?: string;
  disabled?: boolean;
  onClick?: (ev: MouseEvent) => void;
}

export type Button = HTMLButtonElement & {
  /** Cambia el texto sin perder el ícono. */
  setLabel(text: string): void;
};

export function button(o: ButtonOptions): Button {
  const cls = ['ui-btn'];
  if (o.variant) cls.push(`ui-btn--${o.variant}`);
  if (o.size) cls.push(`ui-btn--${o.size}`);
  if (o.iconOnly) cls.push('ui-btn--icon');
  const b = el('button', cls.join(' '));
  b.type = 'button';
  if (o.icon) b.append(iconEl(o.icon));
  const text = el('span', o.iconOnly ? 'ui-sr' : 'ui-btn-label', o.label);
  b.append(text);
  const title = o.title ?? (o.iconOnly ? o.label : undefined);
  if (title) b.title = title;
  if (o.disabled) b.disabled = true;
  if (o.onClick) b.addEventListener('click', o.onClick);
  return Object.assign(b, {
    setLabel(t: string) {
      text.textContent = t;
    },
  });
}

/** Muestra de color redonda. `pressed` marca la elegida. */
export function swatch(o: { color: string; label?: string; pressed?: boolean; onClick?: () => void }): HTMLButtonElement {
  const b = el('button', 'ui-swatch');
  b.type = 'button';
  b.style.setProperty('--c', o.color);
  b.title = o.label ?? o.color;
  b.setAttribute('aria-label', o.label ?? o.color);
  if (o.pressed !== undefined) b.setAttribute('aria-pressed', String(o.pressed));
  if (o.onClick) b.addEventListener('click', o.onClick);
  return b;
}

export type Progress = HTMLElement & {
  /** `ratio` de 0 a 1; `null` = sin medida (barra que va y viene). */
  setProgress(ratio: number | null, text?: string): void;
};

export function progress(o: { label: string; onCancel?: () => void }): Progress {
  const root = el('div', 'ui-progress is-indeterminate');
  const text = el('span', 'ui-progress-text', o.label);
  const track = el('div', 'ui-progress-track');
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-label', o.label);
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.append(el('div', 'ui-progress-bar'));
  root.append(text, track);
  if (o.onCancel) root.append(button({ label: 'Cancelar', variant: 'link', onClick: o.onCancel }));
  return Object.assign(root, {
    setProgress(ratio: number | null, t?: string) {
      root.classList.toggle('is-indeterminate', ratio === null);
      if (ratio === null) track.removeAttribute('aria-valuenow');
      else {
        const p = Math.min(1, Math.max(0, ratio));
        root.style.setProperty('--p', String(p));
        track.setAttribute('aria-valuenow', String(Math.round(p * 100)));
      }
      if (t !== undefined) text.textContent = t;
    },
  });
}
