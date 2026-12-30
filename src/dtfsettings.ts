// Pestaña "Ajustes" del Optimizador DTF. Modifica el objeto `settings` que
// recibe y avisa qué hay que rehacer.
import { parsePrice } from './dtfcost.ts';
import { billMode, exportPxPerCm, fmtEs, fmtMoney, fmtNumber, partWord, plural, priceLabel, sizePx } from './dtfmodel.ts';
import type { BillMode, Settings } from './dtfmodel.ts';
import type { FreeRect, PackResult } from './dtfpack.ts';
import { deletePreset, loadPresets, savePreset } from './dtfstore.ts';
import type { PrinterPreset } from './dtfstore.ts';
import { button, columns, group, hint, numberRow, segmented, selectRow, textRow, toggleRow } from './ui/controls.ts';
import { confirmDialog, openDialog } from './ui/dialog.ts';
import { el } from './ui/dom.ts';
import { toast } from './ui/toast.ts';

export const FREE_MIN_SIDE = 3; // cm: huecos más angostos que esto no se muestran

/** Qué cambió: el acomodo, sólo la vista, sólo el costo o sólo lo exportado. */
export type Change = 'layout' | 'view' | 'cost' | 'export';

export interface SettingsPane {
  el: HTMLElement;
  /** Vuelve a leer `settings` (al abrir un pedido, por ejemplo). */
  sync(): void;
  /** Datos que dependen de lo armado. */
  update(result: PackResult, free: FreeRect[][]): void;
  focusPrice(): void;
}

type PieceOrder = 'libre' | 'juntas' | 'lista';

const BILL_HINTS: Record<BillMode, string> = {
  metro: 'Se usa la menor cantidad de metros enteros: 1,05 m se cobra como 2.',
  largo: 'El rollo se corta justo donde terminan los diseños.',
  plancha: 'Si no entra todo en una plancha, se arman las que hagan falta.',
};

function relabel(field: HTMLElement, text: string): void {
  const label = field.querySelector('.ui-label > span');
  if (label) label.textContent = text;
}

export function buildSettings(s: Settings, onChange: (c: Change) => void): SettingsPane {
  const num = (label: string, key: 'width' | 'height' | 'billCm' | 'gapMm' | 'marginMm', min: number, max: number, unit: string, stack = false) =>
    numberRow({
      label, value: s[key], min, max, unit, stack,
      onChange: (v) => {
        s[key] = v;
        changed('layout');
      },
    });
  const toggle = (label: string, key: 'split' | 'rotate' | 'trim' | 'light' | 'showFree' | 'exact' | 'mirror' | 'zip', change: Change, help?: string) =>
    toggleRow({
      label, value: s[key], hint: help,
      onChange: (v) => {
        s[key] = v;
        changed(change);
      },
    });
  function changed(c: Change): void {
    syncDerived();
    onChange(c);
  }

  // ---- imprenta ----
  const presetSlot = el('div', 'dtf-presets');
  const width = num('Ancho de la plancha', 'width', 1, 500, 'cm');
  const matches = (p: PrinterPreset): boolean =>
    billMode(s) === 'metro' && p.width === s.width && p.billCm === s.billCm && p.marginMm === s.marginMm && p.gapMm === s.gapMm && p.price === s.price;

  function renderPresets(): void {
    const list = loadPresets();
    const active = list.find(matches);
    const actions = el('div', 'ui-btn-row');
    const save = button({ label: 'Guardar estos datos', size: 'sm', onClick: () => void askSave(active?.name ?? '') });
    save.disabled = billMode(s) !== 'metro' || !!active;
    if (billMode(s) !== 'metro') save.title = 'Se guarda el precio por metro: elegí "Por metro" abajo.';
    actions.append(save);
    if (active) {
      actions.append(button({ label: 'Borrar', size: 'sm', variant: 'ghost', icon: 'trash', onClick: () => void askDelete(active.name) }));
    }
    if (!list.length) {
      presetSlot.replaceChildren(hint('Guardá el ancho, el tramo, el margen y el precio de tu imprenta para no volver a cargarlos.'), actions);
      return;
    }
    const select = selectRow({
      label: 'Imprenta',
      value: active?.name ?? '',
      options: [{ value: '', label: 'Sin guardar' }, ...list.map((p) => ({ value: p.name, label: p.name }))],
      onChange: (name) => {
        const p = list.find((x) => x.name === name);
        if (!p) {
          renderPresets(); // "Sin guardar" no se puede elegir
          return;
        }
        Object.assign(s, { auto: true, bill: true, width: p.width, billCm: p.billCm, marginMm: p.marginMm, gapMm: p.gapMm, price: p.price });
        sync();
        presetSlot.querySelector('select')?.focus(); // sync() volvió a armar la lista
        onChange('layout');
      },
    });
    presetSlot.replaceChildren(select, actions);
  }

  async function askSave(suggested: string): Promise<void> {
    let name = suggested;
    const field = textRow({ label: 'Nombre de la imprenta', value: name, maxLength: 60, onChange: (v) => (name = v) });
    const body = el('div', 'dtf-dialog');
    body.append(field, hint(`${fmtEs(s.width)} cm de ancho, tramos de ${fmtEs(s.billCm)} cm${s.price > 0 ? `, ${fmtMoney(s.price)}` : ', sin precio'}. Si ya existe una con ese nombre, se reemplaza.`));
    field.control.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') body.closest('dialog')?.querySelector<HTMLButtonElement>('.ui-btn--primary')?.click();
    });
    const ok = await openDialog({
      title: 'Guardar imprenta',
      body,
      dismiss: false,
      buttons: [{ label: 'Cancelar', value: false }, { label: 'Guardar', value: true, variant: 'primary' }],
    });
    if (!ok) return;
    name = name.trim();
    if (!name) {
      toast('Ponele un nombre a la imprenta para guardarla.', { kind: 'error' });
      return;
    }
    const saved = savePreset({ name, width: s.width, billCm: s.billCm, marginMm: s.marginMm, gapMm: s.gapMm, price: s.price });
    toast(saved ? `Guardaste «${name}».` : 'Este navegador no dejó guardar la imprenta.', { kind: saved ? 'ok' : 'error' });
    renderPresets();
  }

  async function askDelete(name: string): Promise<void> {
    const ok = await confirmDialog({
      title: `¿Borrar «${name}»?`,
      text: 'Se borran los datos guardados de esta imprenta. Los ajustes actuales no cambian.',
      okLabel: 'Borrar',
      danger: true,
    });
    if (!ok) return;
    if (!deletePreset(name)) toast('No se pudo borrar la imprenta.', { kind: 'error' });
    renderPresets();
  }

  // ---- cobro ----
  const mode = segmented<BillMode>({
    label: '¿Cómo te cobran?',
    hideLabel: true,
    value: billMode(s),
    options: [
      { value: 'metro', label: 'Por metro', title: 'Rollo que se cobra por metros enteros' },
      { value: 'largo', label: 'Por largo', title: 'Rollo que se cobra por lo que usás' },
      { value: 'plancha', label: 'Por plancha', title: 'Planchas de un largo fijo' },
    ],
    onChange: (m) => {
      s.auto = m !== 'plancha';
      if (s.auto) s.bill = m === 'metro';
      changed('layout');
    },
  });
  const modeHint = hint('');
  const billCm = num('Tramo de cobro', 'billCm', 1, 1000, 'cm');
  const split = toggle('Cada tramo por separado', 'split', 'layout', 'Ninguna pieza cruza de un metro al siguiente.');
  const height = num('Largo de la plancha', 'height', 1, 2000, 'cm');
  const price = textRow({
    label: priceLabel(s),
    value: '',
    placeholder: 'Por ejemplo, 12.500',
    maxLength: 20,
    onChange: (text) => {
      const v = text.trim() ? parsePrice(text) : 0;
      price.setError(v == null ? 'No se entiende el precio. Probá con 12.500 o 12500,50.' : null);
      if (v == null || v === s.price) return;
      s.price = v;
      changed('cost');
    },
  });
  price.control.inputMode = 'decimal';
  const showPrice = (): void => {
    price.setValue(s.price > 0 ? fmtNumber(s.price) : '');
    price.setError(null);
  };
  price.control.addEventListener('change', () => {
    if (!price.control.hasAttribute('aria-invalid')) showPrice();
  });
  const profit = numberRow({
    label: 'Ganancia', value: s.profit, min: 0, max: 10000, unit: '%',
    hint: 'Con 100 % vendés al doble del costo. En 0 no se sugiere precio.',
    onChange: (v) => {
      s.profit = v;
      changed('cost');
    },
  });

  // ---- acomodo ----
  const gap = num('Separación', 'gapMm', 0, 100, 'mm', true);
  const margin = num('Margen del borde', 'marginMm', 0, 100, 'mm', true);
  const pieceOrder = (): PieceOrder => (s.keepOrder ? 'lista' : s.groupCopies ? 'juntas' : 'libre');
  const order = segmented<PieceOrder>({
    label: 'Orden de las piezas',
    value: pieceOrder(),
    options: [
      { value: 'libre', label: 'Ahorrar', title: 'El acomodo que menos ocupa' },
      { value: 'juntas', label: 'Agrupar', title: 'Las copias de un mismo diseño juntas' },
      { value: 'lista', label: 'Como la lista', title: 'En el orden de la lista de diseños' },
    ],
    onChange: (v) => {
      s.groupCopies = v === 'juntas';
      s.keepOrder = v === 'lista';
      changed('layout');
    },
  });
  const orderHint = hint('');
  const rotate = toggle('Permitir girar 90°', 'rotate', 'layout');
  const trim = toggle('Recortar bordes transparentes', 'trim', 'layout');

  // ---- exportación ----
  const exact = toggle('Medida exacta (304,8 DPI)', 'exact', 'export');
  const exportHint = hint('');
  const zip = toggle('Los metros en un solo .zip', 'zip', 'export', 'Apagado, se descarga un PNG por vez.');
  const mirror = toggle('Espejar', 'mirror', 'export', 'Da vuelta el archivo, para sublimación. La vista previa no cambia.');

  // ---- vista ----
  const light = toggle('Fondo claro', 'light', 'view');
  const showFree = toggle('Marcar espacios libres', 'showFree', 'view');
  const freeList = el('div', 'dtf-free');

  const root = el('div');
  root.append(
    group('Imprenta', [presetSlot, width]),
    group('¿Cómo te cobran?', [mode, modeHint, billCm, split, height, price, profit]),
    group('Acomodo', [columns(gap, margin), order, orderHint, rotate, trim]),
    group('Exportación', [exact, exportHint, zip, mirror]),
    group('Vista previa', [light, showFree, freeList]),
  );

  // Lo que se calcula a partir de los ajustes: textos y qué campos se ven.
  function syncDerived(): void {
    const m = billMode(s);
    modeHint.textContent = BILL_HINTS[m];
    billCm.hidden = split.hidden = m !== 'metro';
    height.hidden = m !== 'plancha';
    relabel(price, `${priceLabel(s)} ($)`);
    const word = partWord(s);
    relabel(zip, `${word === 'plancha' ? 'Las planchas' : `Los ${word}s`} en un solo .zip`);
    const k = exportPxPerCm(s);
    const unit = s.auto ? s.billCm : s.height;
    const table = `Cada mesa de ${fmtEs(s.width)} × ${fmtEs(unit)} cm sale de ${sizePx(s.width, k)} × ${sizePx(unit, k)} px`;
    exportHint.textContent = s.exact
      ? `${table} a 304,8 DPI: la medida da justa, pero el archivo no dice 300 DPI.`
      : `${table} a 300 DPI, igual que un documento nuevo de esa medida en Photoshop.`;
    renderPresets();
  }

  function sync(): void {
    width.setValue(s.width);
    mode.setValue(billMode(s));
    billCm.setValue(s.billCm);
    height.setValue(s.height);
    showPrice();
    profit.setValue(s.profit);
    gap.setValue(s.gapMm);
    margin.setValue(s.marginMm);
    order.setValue(pieceOrder());
    for (const [field, key] of [[split, 'split'], [rotate, 'rotate'], [trim, 'trim'], [exact, 'exact'], [zip, 'zip'], [mirror, 'mirror'], [light, 'light'], [showFree, 'showFree']] as const) {
      field.setValue(s[key]);
    }
    syncDerived();
  }
  sync();

  return {
    el: root,
    sync,
    update(result, free) {
      const cost = result.orderCost;
      orderHint.hidden = !cost || (cost.extraSheets === 0 && cost.extraLength < 0.05);
      if (cost) {
        orderHint.textContent = cost.extraSheets
          ? `Así usás ${plural(cost.extraSheets, partWord(s))} más que con "Ahorrar".`
          : `Así ocupa ${fmtEs(cost.extraLength)} cm más de largo que con "Ahorrar".`;
      }

      const rows: Node[] = [];
      const total = free.reduce((n, f) => n + f.length, 0);
      if (s.showFree && result.sheets.length) {
        free.forEach((list, i) => {
          if (!list.length) return;
          if (free.length > 1) rows.push(el('p', 'dtf-free-title', `${s.auto ? 'Metro' : 'Plancha'} ${i + 1}`));
          const ol = el('ol');
          for (const f of list) ol.append(el('li', undefined, `${fmtEs(f.w)} × ${fmtEs(f.h)} cm`));
          rows.push(ol);
        });
        rows.push(
          hint(
            total
              ? 'Es la pieza más grande que entra en cada hueco, ya descontando la separación y el margen.'
              : `No quedan huecos de ${FREE_MIN_SIDE} cm o más de lado.`,
          ),
        );
      }
      freeList.replaceChildren(...rows);
    },
    focusPrice() {
      price.scrollIntoView({ block: 'center' });
      price.control.focus();
    },
  };
}
