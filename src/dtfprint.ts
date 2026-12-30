// Resumen imprimible del pedido: una hoja aparte que sólo existe mientras se
// imprime (ver `.dtf-print` en dtf.css).
import type { DesignCost } from './dtfcost.ts';
import { artOf, fmtEs, fmtMoney, sizeCm, summarize, totalCost, units } from './dtfmodel.ts';
import type { Design, Settings } from './dtfmodel.ts';
import type { PackResult } from './dtfpack.ts';
import { sheetCanvas } from './dtfpreview.ts';
import { dpiLevel } from './pngdpi.ts';
import { el } from './ui/dom.ts';

export interface PrintData {
  name: string;
  client: string;
  settings: Settings;
  designs: Design[];
  result: PackResult;
  costs: Map<string, DesignCost>;
}

let cleanup: (() => void) | null = null;

/** Saca la hoja de la página, si quedó alguna. */
export const clearPrint = (): void => cleanup?.();

export async function printSummary(d: PrintData): Promise<void> {
  clearPrint();
  const s = d.settings;
  const page = el('div', 'dtf-print');
  page.append(el('h1', undefined, d.name));
  const date = new Intl.DateTimeFormat('es-AR', { dateStyle: 'long' }).format(new Date());
  page.append(el('p', undefined, [d.client, date].filter(Boolean).join(' · ')));

  const total = totalCost(s, d.result);
  const sum = summarize(s, d.result);
  page.append(
    el('p', 'dtf-print-total', [sum?.headline, `${fmtEs(s.width)} cm de ancho`, total != null ? `Total ${fmtMoney(total)}` : ''].filter(Boolean).join(' · ')),
  );

  const withCost = d.costs.size > 0;
  const withSale = [...d.costs.values()].some((c) => c.salePrice != null);
  const table = el('table');
  const headRow = el('tr');
  for (const t of ['', 'Diseño', 'Medida', 'Copias', 'Resolución', ...(withCost ? ['Costo c/u'] : []), ...(withSale ? ['Venta c/u'] : [])]) {
    headRow.append(el('th', undefined, t));
  }
  const thead = el('thead');
  thead.append(headRow);
  const tbody = el('tbody');
  const unplaced = new Set(d.result.unplaced);
  const images: HTMLImageElement[] = [];
  for (const x of d.designs) {
    if (!x.qty) continue;
    const cm = sizeCm(x, s);
    const cost = d.costs.get(x.id);
    const img = el('img');
    img.src = x.url;
    img.alt = '';
    images.push(img);
    const tr = el('tr');
    const first = el('td');
    first.append(img);
    tr.append(
      first,
      el('td', undefined, unplaced.has(x.id) ? `${x.name} (no entra en la plancha)` : x.name),
      el('td', undefined, `${fmtEs(cm.w)} × ${fmtEs(cm.h)} cm`),
      el('td', undefined, String(x.qty)),
      el('td', undefined, `${dpiLevel(x.full.w, x.full.w * x.cmPerPx).dpi} DPI`),
    );
    if (withCost) tr.append(el('td', undefined, cost ? fmtMoney(cost.unitCost) : '—'));
    if (withSale) tr.append(el('td', undefined, cost?.salePrice != null ? fmtMoney(cost.salePrice) : '—'));
    tbody.append(tr);
  }
  table.append(thead, tbody);
  page.append(table);

  const art = artOf(d.designs, s);
  const sheets = el('div', 'dtf-print-sheets');
  d.result.sheets.forEach((sheet, i) => {
    const fig = el('figure');
    const canvas = sheetCanvas(sheet, { ...s, light: true, showFree: false }, art, [], 260 / sheet.width);
    fig.append(canvas);
    if (d.result.sheets.length > 1) fig.append(el('figcaption', undefined, `${i + 1} de ${units(s, d.result.sheets.length)}`));
    sheets.append(fig);
  });
  page.append(sheets);

  document.body.append(page);
  document.body.classList.add('dtf-printing');
  cleanup = () => {
    window.removeEventListener('afterprint', clearPrint);
    document.body.classList.remove('dtf-printing');
    page.remove();
    cleanup = null;
  };
  const mine = cleanup;
  await Promise.all(images.map((img) => img.decode().catch(() => undefined)));
  if (cleanup !== mine) return; // se salió de la herramienta mientras cargaban
  window.addEventListener('afterprint', clearPrint);
  window.print();
}
