// Tarjeta de un diseño en el panel del Optimizador DTF.
import type { DesignCost } from './dtfcost.ts';
import { MAX_QTY, fmtEs, fmtMoney, packOptions, round, sizeCm, srcBox } from './dtfmodel.ts';
import type { Design, Settings } from './dtfmodel.ts';
import { explainUnplaced } from './dtfpack.ts';
import { dpiLevel } from './pngdpi.ts';
import { button, numberRow } from './ui/controls.ts';
import { el } from './ui/dom.ts';

export interface CardHandlers {
  onChange: () => void; // cambió la medida o la cantidad
  onRemove: () => void;
  onMove: (step: -1 | 1) => void;
  onRemoveMargin: () => void; // "Sacar el margen"
}

export interface CardState {
  unplaced: boolean;
  cost: DesignCost | undefined;
  /** Con el orden de la lista activado: si es el primero o el último. */
  order: { first: boolean; last: boolean } | null;
}

export type Card = HTMLElement & {
  /** Vuelve a leer el diseño y los ajustes. */
  sync(state: CardState): void;
};

const LEVEL_TEXT = { bien: 'Se imprime nítido', justo: 'Resolución justa', mal: 'Se va a ver mal' } as const;

export function designCard(d: Design, settings: Settings, on: CardHandlers): Card {
  const card = el('article', 'ui-card dtf-design');
  card.setAttribute('aria-label', d.name);

  const thumb = el('img', 'dtf-thumb');
  thumb.src = d.url;
  thumb.alt = '';
  const name = el('span', 'dtf-name', d.name);
  name.title = d.name;
  const iconBtn = (label: string, icon: 'chevronDown' | 'trash', onClick: () => void): HTMLButtonElement =>
    button({ label, icon, iconOnly: true, variant: 'ghost', size: 'sm', onClick });
  const up = iconBtn(`Subir ${d.name} en la lista`, 'chevronDown', () => on.onMove(-1));
  up.classList.add('dtf-up');
  const down = iconBtn(`Bajar ${d.name} en la lista`, 'chevronDown', () => on.onMove(1));
  const head = el('div', 'dtf-design-head');
  head.append(thumb, name, up, down, iconBtn(`Quitar ${d.name}`, 'trash', on.onRemove));

  // ancho y alto van siempre atados: un diseño para imprimir no se deforma
  const size = sizeCm(d, settings);
  const resize = (cmPerPx: number): void => {
    d.cmPerPx = cmPerPx;
    on.onChange();
  };
  const width = numberRow({
    label: 'Ancho', value: round(size.w, 2), min: 0.1, max: 1000, unit: 'cm', stack: true,
    onChange: (v) => resize(v / srcBox(d, settings).w),
  });
  const height = numberRow({
    label: 'Alto', value: round(size.h, 2), min: 0.1, max: 1000, unit: 'cm', stack: true,
    onChange: (v) => resize(v / srcBox(d, settings).h),
  });
  const qty = numberRow({
    label: 'Copias', value: d.qty, min: 0, max: MAX_QTY, integer: true, stack: true,
    onChange: (v) => {
      d.qty = v;
      on.onChange();
    },
  });
  for (const f of [width, height, qty]) f.control.addEventListener('focus', () => f.control.select());
  const fields = el('div', 'dtf-fields');
  fields.append(width, height, qty);

  const quality = el('p', 'dtf-quality');
  const cost = el('p', 'dtf-cost');

  const reason = el('p');
  const shrink = button({ label: '', size: 'sm' });
  const noMargin = button({ label: 'Sacar el margen', size: 'sm', onClick: on.onRemoveMargin });
  let maxW = 0;
  shrink.addEventListener('click', () => resize(maxW / srcBox(d, settings).w));
  const fixes = el('div', 'ui-btn-row');
  fixes.append(shrink, noMargin);
  const problem = el('div', 'ui-hint ui-hint--error dtf-problem');
  problem.append(reason, fixes);

  card.append(head, fields, problem, quality, cost);

  return Object.assign(card, {
    sync(state: CardState): void {
      const box = srcBox(d, settings);
      const cm = sizeCm(d, settings);
      width.setValue(round(cm.w, 2));
      height.setValue(round(cm.h, 2));
      qty.setValue(d.qty);

      const q = dpiLevel(box.w, cm.w);
      quality.dataset.level = q.level;
      quality.textContent =
        `${LEVEL_TEXT[q.level]} · ${q.dpi} DPI` +
        (q.level === 'bien' ? '' : `. Nítido hasta ${fmtEs(q.maxCm)} × ${fmtEs(dpiLevel(box.h, cm.h).maxCm)} cm`);

      const why = state.unplaced ? explainUnplaced(cm, packOptions(settings)) : null;
      problem.hidden = !why;
      card.classList.toggle('is-unplaced', !!why);
      if (why) {
        reason.textContent = `No entra: ${why.reason}.`;
        maxW = why.maxW;
        shrink.hidden = !(why.maxW > 0 && why.maxH > 0);
        shrink.setLabel(`Achicar a ${fmtEs(why.maxW)} × ${fmtEs(why.maxH)} cm`);
        noMargin.hidden = !why.fitsWithoutMargin || !(settings.marginMm > 0);
      }

      const c = state.cost;
      cost.hidden = !c;
      if (c) {
        cost.textContent =
          `Cuesta ${fmtMoney(c.unitCost)} c/u` +
          (c.copies > 1 ? ` · ${fmtMoney(c.cost)} las ${c.copies}` : '') +
          (c.salePrice != null ? ` · Vendelo a ${fmtMoney(c.salePrice)}` : '');
      }

      up.hidden = down.hidden = !state.order;
      up.disabled = state.order?.first ?? true;
      down.disabled = state.order?.last ?? true;
    },
  });
}
