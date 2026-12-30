import { designCard } from './dtfcard.ts';
import type { Card } from './dtfcard.ts';
import { costByDesign } from './dtfcost.ts';
import { ExportCancelled, exportFiles } from './dtfexport.ts';
import { describeFill, suggestFill } from './dtffill.ts';
import type { FillSuggestion } from './dtffill.ts';
import { ACCEPT, readDesign } from './dtfload.ts';
import type { DesignSource } from './dtfload.ts';
import {
  MAX_QTY, artOf, billMode, billedUnits, chooseLayout, crossingPieces, exportDpi, fmtEs, fmtMoney, isBilledRoll,
  isSplit, joinedJob, optionsKey, packItems, packOptions, parseKept, parseSettings, partCount, partJobs, partWord,
  plural, sheetLength, summarize, takeSnapshot, toSaved, totalCost,
} from './dtfmodel.ts';
import type { Design, KeptLayout, Settings } from './dtfmodel.ts';
import { chooseOrder, missingText } from './dtforders.ts';
import { freeRects, pack, rollLowerBound } from './dtfpack.ts';
import type { FreeRect, PackItem, PackOptions, PackResult } from './dtfpack.ts';
import { sheetCanvas } from './dtfpreview.ts';
import { clearPrint, printSummary } from './dtfprint.ts';
import { FREE_MIN_SIDE, buildSettings } from './dtfsettings.ts';
import type { Change } from './dtfsettings.ts';
import { loadOrder, newId, saveOrder } from './dtfstore.ts';
import type { SavedOrder } from './dtfstore.ts';
import { packWithinAsync } from './dtfworker.ts';
import type { PackJob } from './dtfworker.ts';
import { stageHandoff, takeHandoff } from './handoff.ts';
import { getTool } from './tools.ts';
import { button, group, hint, progress, tabs, textRow } from './ui/controls.ts';
import { alertDialog, confirmDialog } from './ui/dialog.ts';
import { el } from './ui/dom.ts';
import { createDropzone } from './ui/dropzone.ts';
import { mountShell } from './ui/shell.ts';
import { toast } from './ui/toast.ts';
import type { ToastOptions } from './ui/toast.ts';

// Optimizador DTF: se define la plancha, se cargan diseños con su tamaño real y
// la cantidad de copias, y la herramienta los acomoda ocupando el menor espacio
// posible. Acá vive el estado y el ida y vuelta entre las partes: la cuenta está
// en dtfmodel/dtfpack/dtffill, el panel en dtfcard/dtfsettings y la salida en
// dtfexport/dtfprint.

const SETTINGS_KEY = 'dt-dtf-settings';
const CURRENT_KEY = 'dt-dtf-current'; // id del pedido abierto
const FREE_MAX = 8; // máximo de espacios libres que se marcan por plancha
const IMPROVE_DELAY_MS = 250; // espera sin cambios antes de la búsqueda intensiva
const IMPROVE_BUDGET_MS = 500; // tiempo máximo de búsqueda por cada metro a ganar
const SUGGEST_DELAY_MS = 600; // espera antes de buscar con qué llenar lo que sobra
const SUGGEST_BUDGET_MS = 200;
const SUGGEST_MAX = 3;
const SAVE_DELAY_MS = 1500; // guardar reescribe las imágenes: se espera una pausa
const KEPT_MAX = 6;

// El guardado puede seguir después de salir de la herramienta: al volver a
// entrar hay que esperarlo para no leer el pedido anterior.
let lastSave: Promise<unknown> = Promise.resolve();

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sin lugar o sin permiso: se sigue sin guardar */
  }
}

function loadSettings(): Settings {
  try {
    return parseSettings(JSON.parse(readStorage(SETTINGS_KEY) ?? 'null'));
  } catch {
    return parseSettings(null);
  }
}

const defaultName = (): string =>
  `Pedido ${new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'numeric' }).format(new Date())}`;

export function mountDtf(app: HTMLElement): () => void {
  const settings = loadSettings();
  const designs: Design[] = [];
  const cards = new Map<string, Card>();
  const urls = new Set<string>(); // se liberan al cambiar de pedido o salir: antes, "Deshacer" las necesita
  let order = { id: newId(), name: defaultName(), client: '' };
  let result: PackResult = { sheets: [], unplaced: [] };
  let disposed = false;
  let ready = false; // ya se recuperó el pedido guardado
  let locked = false; // exportando o cambiando de pedido

  // ====================== pantalla ======================
  const shell = mountShell(app, {
    toolId: 'dtf',
    actions: [
      { id: 'orders', label: 'Mis pedidos', icon: 'file', variant: 'ghost', disabled: true, onClick: () => void openOrders() },
      { id: 'parts', label: 'Descargar por metro', icon: 'stack', hidden: true, onClick: () => void runExport('parts') },
      { id: 'all', label: 'Exportar PNG', icon: 'download', variant: 'primary', disabled: true, onClick: () => void runExport('all') },
    ],
    onStageResize: () => renderSheets(),
  });

  const canvas = el('div', 'ui-canvas dtf-stage');
  const scroller = el('div', 'dtf-scroll');
  scroller.tabIndex = 0; // para recorrer un rollo largo con el teclado
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-label', 'Vista previa de la plancha');
  const sheetsEl = el('div', 'dtf-sheets');
  scroller.append(sheetsEl);
  const spinner = el('div', 'ui-spinner');
  spinner.setAttribute('role', 'status');
  spinner.setAttribute('aria-label', 'Abriendo tu pedido');
  const info = el('p', 'ui-hud ui-hud--bottom ui-hud--info');
  const drop = createDropzone({
    title: 'Arrastrá tus diseños',
    text: 'PNG con fondo transparente. Cada uno entra a su tamaño real; después elegís la medida y las copias.',
    buttonLabel: 'Elegir diseños',
    accept: ACCEPT,
    multiple: true,
    target: canvas,
    onFiles: (files) => {
      if (locked) notify('Esperá a que termine para agregar diseños.');
      else void addDesigns(files.map((f) => ({ name: f.name, blob: f })));
    },
    onReject: () => notify('Sólo se pueden cargar imágenes PNG, WebP o JPG.', { kind: 'error' }),
  });
  canvas.append(scroller, drop.el, spinner, info);
  shell.stage.append(canvas);

  // ---- resumen fijo ----
  const sum = el('section', 'dtf-sum');
  sum.setAttribute('aria-label', 'Resumen del pedido');
  const sumMain = el('p', 'dtf-sum-main');
  const sumTip = el('p', 'dtf-sum-tip');
  const sumPrice = button({
    label: 'Cargar el precio',
    variant: 'link',
    onClick: () => {
      pages.setActive('ajustes');
      shell.setSheetOpen(true);
      pane.focusPrice();
    },
  });
  sum.append(sumMain, sumPrice, sumTip);

  // ---- pestaña Diseños ----
  const addBtn = button({ label: 'Agregar diseños', icon: 'plus', size: 'lg', onClick: () => drop.open() });
  addBtn.classList.add('ui-btn--wide');
  const list = el('div', 'dtf-list');
  const fillBody = el('div', 'dtf-fill');
  const fillGroup = group('Llenar lo que ya pagaste', [fillBody]);
  fillGroup.hidden = true;
  const nameField = textRow({
    label: 'Nombre', value: order.name, maxLength: 80,
    onChange: (v) => {
      order.name = v.trim() || defaultName();
      touch();
    },
  });
  const clientField = textRow({
    label: 'Cliente', value: '', placeholder: 'Opcional', maxLength: 80,
    onChange: (v) => {
      order.client = v.trim();
      touch();
    },
  });
  const saveState = hint('');
  saveState.setAttribute('role', 'status');
  const printBtn = button({ label: 'Imprimir resumen', icon: 'file', size: 'sm', onClick: () => void print() });
  const newBtn = button({ label: 'Pedido nuevo', icon: 'plus', size: 'sm', onClick: () => void switchOrder({ action: 'new' }) });
  const orderButtons = el('div', 'ui-btn-row');
  orderButtons.append(printBtn, newBtn);
  const designsTab = el('div');
  designsTab.append(
    group('Diseños', [addBtn, list]),
    fillGroup,
    group('Pedido', [nameField, clientField, saveState, orderButtons]),
  );

  // ---- pestaña Ajustes ----
  const pane = buildSettings(settings, onSettings);
  const pages = tabs<'disenos' | 'ajustes'>({
    label: 'Secciones del panel',
    tabs: [
      { id: 'disenos', label: 'Diseños', icon: 'image', content: designsTab },
      { id: 'ajustes', label: 'Ajustes', icon: 'ruler', content: pane.el },
    ],
  });
  shell.panel.append(sum, pages);

  // Los avisos con "Deshacer" no pueden sobrevivir a la herramienta.
  const openToasts: Array<() => void> = [];
  function notify(text: string, opts?: ToastOptions): void {
    openToasts.push(toast(text, opts));
  }

  function onSettings(change: Change): void {
    writeStorage(SETTINGS_KEY, JSON.stringify(settings));
    touch();
    if (change === 'layout') requestLayout();
    else if (change === 'view') renderSheets();
    else renderAll();
  }

  // ====================== acomodo ======================
  let rafId = 0;
  let improveTimer = 0;
  let improveJob: PackJob | null = null;
  let improving: Promise<void> | null = null;
  let layoutSeq = 0;
  let wakeImprove: () => void = () => {};
  let suggestTimer = 0;
  let suggestPending = false; // le tocaba a las sugerencias, pero se estaba exportando
  // Acomodos ya logrados, del más viejo al más nuevo (ver `chooseLayout`).
  let kept: KeptLayout[] = [];
  const searched = new Set<string>(); // pedidos en los que ya se buscó un metro menos

  function requestLayout(): void {
    if (!rafId) rafId = requestAnimationFrame(layout);
  }

  function keep(res: PackResult): void {
    const options = optionsKey(settings);
    kept = [...kept.filter((k) => k.result !== res), { options, result: res }].slice(-KEPT_MAX);
  }

  function stopSearch(): void {
    layoutSeq++;
    clearTimeout(improveTimer);
    wakeImprove(); // el que espera a `improving` no queda colgado
    clearTimeout(suggestTimer);
    suggestPending = false;
    improveJob?.cancel();
    improveJob = null;
    improving = null;
  }

  function layout(): void {
    cancelAnimationFrame(rafId);
    rafId = 0;
    stopSearch();
    showSuggestions([]);
    const items = packItems(designs, settings);
    const opts = packOptions(settings);
    result = kept.reduce((best, k) => chooseLayout(settings, items, best, k), pack(items, opts));

    // Con cobro por metro, lo que importa es no pasar al metro siguiente. Si
    // el acomodo rápido usa más tramos que el mínimo teórico, se busca con
    // más esfuerzo (en un worker) uno que entre en un tramo menos.
    const used = result.sheets[0]?.height;
    const key = JSON.stringify([optionsKey(settings), settings.trim, designs.map((d) => [d.id, d.qty, d.cmPerPx])]);
    if (isBilledRoll(settings) && used !== undefined && !searched.has(key)) {
      const minUnits = billedUnits(settings, rollLowerBound(items, opts));
      if (billedUnits(settings, used) > minUnits) improving = improve(items, opts, minUnits, key);
    }
    if (!improving) settled();
    renderAll();
  }

  async function improve(items: PackItem[], opts: PackOptions, minUnits: number, key: string): Promise<void> {
    const seq = layoutSeq;
    await new Promise<void>((resolve) => {
      wakeImprove = resolve;
      improveTimer = window.setTimeout(resolve, locked ? 0 : IMPROVE_DELAY_MS);
    });
    try {
      for (let n = billedUnits(settings, result.sheets[0].height) - 1; seq === layoutSeq && n >= minUnits; ) {
        improveJob = packWithinAsync(items, opts, n * settings.billCm, IMPROVE_BUDGET_MS);
        const better = await improveJob.promise;
        if (seq !== layoutSeq || !better) break;
        result = better;
        n = billedUnits(settings, better.sheets[0].height) - 1;
      }
    } catch {
      /* falló la búsqueda: queda el acomodo rápido, que es válido */
    }
    if (seq !== layoutSeq) return; // cambió algo: ya hay otro acomodo en marcha
    improveJob = null;
    improving = null;
    searched.add(key);
    settled();
    renderAll();
  }

  // El acomodo ya no va a cambiar solo.
  function settled(): void {
    if (!result.sheets.length) return;
    keep(result);
    if (touched) markDirty(); // el pedido se guarda con este acomodo
    suggestTimer = window.setTimeout(suggest, SUGGEST_DELAY_MS);
  }

  function suggest(): void {
    suggestPending = locked;
    if (locked) return;
    const billCm = isBilledRoll(settings) ? settings.billCm : 0;
    showSuggestions(suggestFill(packItems(designs, settings), result, packOptions(settings), billCm, SUGGEST_BUDGET_MS));
  }

  // ====================== relleno ======================
  const nameOf = (id: string): string => designs.find((d) => d.id === id)?.name ?? 'diseño';

  function showSuggestions(found: FillSuggestion[]): void {
    const limit = {
      metro: `sin pasar al ${partWord(settings)} siguiente`,
      largo: 'sin usar más largo',
      plancha: 'sin sumar otra plancha',
    }[billMode(settings)];
    fillGroup.hidden = !found.length;
    fillBody.replaceChildren(
      ...found.slice(0, SUGGEST_MAX).map((s) => {
        const row = el('div', 'ui-card dtf-fill-row');
        const text = el('div');
        text.append(el('p', undefined, `${describeFill(s, nameOf, limit)}.`));
        if (s.moves) text.append(hint('Cambia de lugar piezas que ya están acomodadas.'));
        row.append(text, button({ label: 'Sumar', size: 'sm', onClick: () => applySuggestion(s) }));
        return row;
      }),
    );
  }

  function applySuggestion(s: FillSuggestion): void {
    const before = new Map(designs.map((d) => [d.id, d.qty]));
    for (const { id, count } of s.add) {
      const d = designs.find((x) => x.id === id);
      if (d) d.qty = Math.min(MAX_QTY, d.qty + count);
    }
    // el acomodo de la sugerencia entra seguro; uno nuevo podría no lograrlo
    keep(s.result);
    touch();
    layout();
    addBtn.focus(); // el botón "Sumar" ya no está
    notify(`Sumaste ${plural(s.add.reduce((n, a) => n + a.count, 0), 'copia')}.`, {
      kind: 'ok',
      action: {
        label: 'Deshacer',
        onClick: () => {
          if (disposed || locked) return;
          for (const { id } of s.add) {
            const d = designs.find((x) => x.id === id);
            if (d) d.qty = before.get(id) ?? d.qty;
          }
          touch();
          layout();
        },
      },
    });
  }

  // ====================== vista ======================
  let free: FreeRect[][] = [];

  function renderAll(): void {
    renderSheets();
    renderSummary();
    renderCards();
    renderActions();
  }

  function renderSheets(): void {
    const has = result.sheets.length > 0;
    drop.el.hidden = !ready || designs.length > 0;
    spinner.hidden = ready;
    scroller.hidden = !has;
    free = has && settings.showFree
      ? result.sheets.map((sheet) =>
          freeRects(
            { width: sheet.width, height: sheetLength(settings, sheet), placements: sheet.placements },
            settings.gapMm / 10, settings.marginMm / 10, FREE_MIN_SIDE, FREE_MAX,
          ),
        )
      : [];
    pane.update(result, free);

    const availW = Math.max(120, scroller.clientWidth - 32);
    const availH = Math.max(120, scroller.clientHeight - 96);
    const art = artOf(designs, settings);
    const many = result.sheets.length > 1;
    sheetsEl.replaceChildren(
      ...result.sheets.map((sheet, i) => {
        const length = sheetLength(settings, sheet);
        // entra entera si queda legible; si no, ocupa el ancho y se scrollea
        const fitAll = Math.min(availW / sheet.width, availH / length);
        const k = Math.max(fitAll, Math.min(availW / sheet.width, 7));
        const which = many || isSplit(settings) ? `${settings.auto ? 'Metro' : 'Plancha'} ${i + 1} de ${result.sheets.length} · ` : '';
        const label = `${which}${fmtEs(sheet.width)} × ${fmtEs(length)} cm · ${plural(sheet.placements.length, 'pieza')}`;
        const fig = el('figure', 'dtf-sheet');
        const view = sheetCanvas(sheet, settings, art, free[i] ?? [], k);
        view.setAttribute('role', 'img');
        view.setAttribute('aria-label', label);
        fig.append(el('figcaption', undefined, label), view);
        return fig;
      }),
    );
  }

  function renderSummary(): void {
    const s = summarize(settings, result);
    const cost = totalCost(settings, result);
    const bad = new Set(result.unplaced).size;
    sumMain.replaceChildren(el('strong', undefined, s?.headline ?? (designs.length ? 'Nada para acomodar' : 'Pedido vacío')));
    if (cost != null) sumMain.append(' ', el('strong', 'dtf-sum-cost', fmtMoney(cost)));
    sumPrice.hidden = !s || cost != null;
    sumTip.classList.toggle('is-error', bad > 0);
    if (bad) sumTip.textContent = `${plural(bad, 'diseño no entra', 'diseños no entran')} en la plancha: mirá el motivo en la lista.`;
    else if (improving) sumTip.textContent = `Buscando un acomodo que entre en un ${partWord(settings)} menos…`;
    else sumTip.textContent = s?.tip ?? 'Agregá tus diseños para ver cuánto ocupan.';

    const stats: Node[] = (s?.stats ?? []).map(([name, value]) => {
      const item = el('span', undefined, `${name} `);
      item.append(el('b', undefined, value));
      return item;
    });
    if (settings.mirror) stats.push(el('span', undefined, 'Se exporta espejado'));
    if (bad) stats.push(el('span', 'dtf-bad', `${plural(result.unplaced.length, 'pieza')} afuera`));
    info.replaceChildren(...stats);
    info.hidden = !stats.length || !designs.length;
  }

  function costs(): ReturnType<typeof costByDesign> {
    const total = totalCost(settings, result);
    if (total == null) return [];
    return costByDesign(total, result.sheets.flatMap((s) => s.placements), settings.profit > 0 ? settings.profit : null);
  }

  function renderCards(): void {
    const byId = new Map(costs().map((c) => [c.id, c]));
    const bad = new Set(result.unplaced);
    designs.forEach((d, i) => {
      cards.get(d.id)?.sync({
        unplaced: bad.has(d.id),
        cost: byId.get(d.id),
        order: settings.keepOrder && designs.length > 1 ? { first: i === 0, last: i === designs.length - 1 } : null,
      });
    });
  }

  function renderActions(): void {
    const all = shell.action('all');
    const partsBtn = shell.action('parts');
    const has = result.sheets.length > 0;
    const parts = partCount(settings, result);
    const dpi = fmtEs(exportDpi(settings));
    all.disabled = !has || locked;
    partsBtn.hidden = parts === 0;
    partsBtn.disabled = parts === 0 || locked;
    if (parts > 0) {
      const total = result.sheets.reduce((a, s) => a + sheetLength(settings, s), 0);
      partsBtn.setLabel(`Descargar por ${partWord(settings)} (${parts})`);
      partsBtn.title = `${parts} archivos PNG, uno por ${partWord(settings)}, a ${dpi} DPI y tamaño real${settings.zip ? ', en un .zip' : ''}`;
      all.setLabel('Descargar todo junto');
      all.title = `Un solo PNG de ${fmtEs(result.sheets[0].width)} × ${fmtEs(total)} cm, a ${dpi} DPI`;
    } else {
      all.setLabel('Exportar PNG');
      all.title = `PNG transparente a ${dpi} DPI, a tamaño real`;
    }
    shell.action('orders').disabled = !ready || locked;
    printBtn.disabled = !has;
    newBtn.disabled = !designs.length;
  }

  function setLocked(on: boolean): void {
    locked = on;
    shell.panel.inert = on;
    shell.panel.classList.toggle('dtf-locked', on);
    renderActions();
  }

  // ====================== diseños ======================
  function changedDesigns(): void {
    touch();
    requestLayout();
  }

  function renderList(): void {
    for (const id of cards.keys()) if (!designs.some((d) => d.id === id)) cards.delete(id);
    for (const d of designs) {
      if (cards.has(d.id)) continue;
      cards.set(
        d.id,
        designCard(d, settings, {
          onChange: changedDesigns,
          onRemove: () => removeDesign(d.id),
          onMove: (step) => moveDesign(d.id, step),
          onRemoveMargin: () => {
            settings.marginMm = 0;
            pane.sync();
            onSettings('layout');
          },
        }),
      );
    }
    list.replaceChildren(...designs.map((d) => cards.get(d.id)!));
  }

  // Cada tanda espera a la anterior (y a que se recupere el pedido guardado):
  // así los diseños quedan en el orden en que se cargaron.
  let loading: Promise<unknown> = Promise.resolve();
  let epoch = 0; // cambia con cada pedido: lo que se estaba cargando para otro se descarta

  function addDesigns(sources: DesignSource[]): Promise<void> {
    const early = !ready; // se soltaron archivos mientras se abría el pedido guardado
    let mine = epoch;
    const work = loading.then(async () => {
      if (early) mine = epoch;
      const failed: string[] = [];
      let added = 0;
      for (const src of sources) {
        if (disposed || mine !== epoch) return;
        try {
          const d = await readDesign(src);
          urls.add(d.url);
          if (disposed || mine !== epoch) {
            releaseUrl(d.url);
            return;
          }
          designs.push(d);
          added++;
          renderList();
          changedDesigns();
        } catch {
          failed.push(src.name);
        }
      }
      if (disposed || mine !== epoch) return;
      if (failed.length) notify(`No se pudo abrir ${failed.map((n) => `«${n}»`).join(', ')}.`, { kind: 'error' });
      else if (added && sources.some((s) => s.blob.type === 'image/jpeg')) {
        notify('Los JPG no tienen transparencia: se imprimen con su fondo.', { duration: 6000 });
      }
    });
    loading = work.catch(() => undefined);
    return work;
  }

  function releaseUrl(url: string): void {
    URL.revokeObjectURL(url);
    urls.delete(url);
  }

  function removeDesign(id: string): void {
    const i = designs.findIndex((d) => d.id === id);
    if (i < 0) return;
    const [d] = designs.splice(i, 1);
    const mine = epoch;
    renderList();
    changedDesigns();
    addBtn.focus();
    notify(`Quitaste «${d.name}».`, {
      action: {
        label: 'Deshacer',
        onClick: () => {
          if (disposed || mine !== epoch || designs.includes(d)) return;
          designs.splice(Math.min(i, designs.length), 0, d);
          renderList();
          changedDesigns();
        },
      },
    });
  }

  function moveDesign(id: string, step: -1 | 1): void {
    const i = designs.findIndex((d) => d.id === id);
    const j = i + step;
    if (i < 0 || j < 0 || j >= designs.length) return;
    const focused = document.activeElement as HTMLElement | null;
    [designs[i], designs[j]] = [designs[j], designs[i]];
    renderList();
    renderCards();
    focused?.focus(); // mover la tarjeta le saca el foco al botón
    changedDesigns();
  }

  // ====================== guardado ======================
  let touched = false; // hubo cambios desde que se abrió el pedido
  let dirty = false;
  let saved = false; // el pedido ya existe en la base
  let saveTimer = 0;
  let saving: Promise<void> | null = null;
  let warned = false;

  function touch(): void {
    touched = true;
    markDirty();
  }

  function markDirty(): void {
    dirty = true;
    clearTimeout(saveTimer);
    if (!ready) return; // se guarda al terminar de abrir
    if (designs.length || saved) saveState.textContent = 'Guardando…';
    saveTimer = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
  }

  /** Guarda lo pendiente. Devuelve si quedó todo guardado. */
  async function flush(): Promise<boolean> {
    clearTimeout(saveTimer);
    while (saving) await saving;
    if (!dirty || !ready) return true;
    if (!designs.length && !saved) {
      dirty = false;
      return true;
    }
    dirty = false;
    const options = optionsKey(settings);
    const last = kept.filter((k) => k.options === options && k.result === result).pop() ?? null;
    const data: SavedOrder = {
      id: order.id,
      name: order.name,
      ...(order.client ? { client: order.client } : {}),
      updatedAt: 0, // lo pone saveOrder
      settings: toSaved(settings, last),
      designs: designs.map((d) => ({
        id: d.id,
        name: d.name,
        blob: d.blob,
        cm: { w: d.full.w * d.cmPerPx, h: d.full.h * d.cmPerPx },
        qty: d.qty,
      })),
    };
    let ok = true;
    saving = saveOrder(data)
      .then(() => {
        saved = true;
        writeStorage(CURRENT_KEY, data.id);
        if (!dirty) saveState.textContent = 'Guardado en este navegador.';
      })
      .catch(() => {
        ok = false;
        dirty = true;
        saveState.textContent = 'No se pudo guardar: al salir se pierden los cambios.';
        if (!warned && !disposed) notify('No se pudo guardar el pedido. Puede que el navegador no tenga más lugar.', { kind: 'error' });
        warned = true;
      })
      .finally(() => (saving = null));
    await saving;
    return ok;
  }

  const onHide = (): void => {
    if (document.visibilityState === 'hidden' && dirty) void flush();
  };
  document.addEventListener('visibilitychange', onHide);

  // ====================== pedidos ======================
  /** Reemplaza lo que hay en pantalla. */
  async function showOrder(next: SavedOrder | null, useSettings: boolean): Promise<void> {
    epoch++;
    const mine = epoch;
    stopSearch();
    designs.length = 0;
    kept = [];
    for (const url of [...urls]) releaseUrl(url);
    order = next ? { id: next.id, name: next.name, client: next.client ?? '' } : { id: newId(), name: defaultName(), client: '' };
    saved = next !== null;
    dirty = false;
    touched = false;
    clearTimeout(saveTimer);
    writeStorage(CURRENT_KEY, next ? next.id : '');
    const lost: string[] = [];
    for (const d of next?.designs ?? []) {
      try {
        const design = await readDesign({ id: d.id, name: d.name, blob: d.blob, widthCm: d.cm.w, qty: d.qty });
        urls.add(design.url);
        if (disposed || mine !== epoch) {
          releaseUrl(design.url);
          return;
        }
        design.name = d.name; // ya venía sin la extensión
        designs.push(design);
      } catch {
        lost.push(d.name);
      }
    }
    if (disposed || mine !== epoch) return;
    if (next) {
      if (useSettings) {
        Object.assign(settings, parseSettings(next.settings));
        writeStorage(SETTINGS_KEY, JSON.stringify(settings));
        pane.sync();
      }
      const layoutKept = parseKept(next.settings.layout);
      if (layoutKept) kept = [layoutKept];
    }
    nameField.setValue(order.name);
    clientField.setValue(order.client);
    saveState.textContent = next ? 'Guardado en este navegador.' : 'Se guarda solo en este navegador cuando cargás un diseño.';
    renderList();
    layout();
    if (lost.length) void alertDialog({ title: 'Faltan diseños en este pedido', text: missingText(lost), danger: true });
  }

  async function openOrders(): Promise<void> {
    if (locked || !ready) return;
    await flush(); // que la lista muestre lo último
    if (disposed || locked) return;
    let deletedCurrent = false;
    const current = order.id;
    const choice = await chooseOrder(current, (id) => {
      if (id !== current) return;
      deletedCurrent = true;
      // que un guardado pendiente no lo vuelva a crear
      clearTimeout(saveTimer);
      dirty = touched = false;
    });
    if (disposed) return;
    if (deletedCurrent) {
      await showOrder(null, false);
      if (!choice || choice.action === 'new') return;
    }
    if (choice) await switchOrder(choice);
  }

  async function switchOrder(to: { action: 'open'; id: string } | { action: 'new' }): Promise<void> {
    if (locked || !ready) return;
    setLocked(true);
    try {
      await loading; // que no quede ningún diseño a medio cargar
      if (!(await flush()) && !disposed) {
        const leave = await confirmDialog({
          title: 'Este pedido no se pudo guardar',
          text: 'Si seguís, se pierden sus últimos cambios.',
          okLabel: 'Seguir igual',
          danger: true,
        });
        if (!leave) return;
      }
      if (disposed) return;
      if (to.action === 'new') {
        await showOrder(null, false);
        return;
      }
      const found = await loadOrder(to.id);
      if (disposed) return;
      if (!found) throw new Error('ya no existe');
      await showOrder(found.order, true);
      if (found.missing.length && !disposed) {
        void alertDialog({ title: 'Faltan diseños en este pedido', text: missingText(found.missing), danger: true });
      }
    } catch {
      if (!disposed) notify('No se pudo abrir ese pedido.', { kind: 'error' });
    } finally {
      if (!disposed) setLocked(false);
    }
  }

  async function start(): Promise<void> {
    await lastSave;
    const id = readStorage(CURRENT_KEY);
    if (id && !disposed) {
      try {
        const found = await loadOrder(id);
        if (disposed) return;
        if (found) {
          // los ajustes de localStorage son del mismo pedido, y más nuevos
          await showOrder(found.order, false);
          if (found.missing.length && !disposed) {
            void alertDialog({ title: 'Faltan diseños en este pedido', text: missingText(found.missing), danger: true });
          }
        }
      } catch {
        // no se pudo leer: se arranca con otro id, para no pisar el guardado
        notify('No se pudo recuperar tu último pedido.', { kind: 'error' });
      }
    }
    if (disposed) return;
    ready = true;
    if (!designs.length && !saved) saveState.textContent = 'Se guarda solo en este navegador cuando cargás un diseño.';
    renderAll();
    if (dirty) markDirty();
  }

  // ---- envíos de otras herramientas ----
  async function receive(): Promise<void> {
    if (disposed) return;
    const pkg = await takeHandoff('dtf');
    if (!pkg?.files.length) return;
    if (disposed) {
      await stageHandoff('dtf', pkg); // se salió justo: queda para la próxima
      return;
    }
    const before = designs.length;
    await addDesigns(pkg.files);
    const n = designs.length - before;
    if (!disposed && n > 0) {
      notify(`${n === 1 ? 'Llegó' : 'Llegaron'} ${plural(n, 'diseño')} de ${getTool(pkg.from).name}.`, { kind: 'ok' });
    }
  }

  // ====================== salida ======================
  async function print(): Promise<void> {
    await printSummary({
      name: order.name,
      client: order.client,
      settings,
      designs,
      result,
      costs: new Map(costs().map((c) => [c.id, c])),
    });
  }

  let abort: AbortController | null = null;

  async function runExport(kind: 'all' | 'parts'): Promise<void> {
    if (locked || !ready || !result.sheets.length) return;
    setLocked(true);
    const control = new AbortController();
    abort = control;
    const bar = progress({ label: 'Terminando de acomodar…', onCancel: () => control.abort() });
    bar.classList.add('dtf-progress');
    canvas.append(bar);
    try {
      // que no quede un cambio sin acomodar ni una búsqueda por la mitad
      if (rafId) layout();
      while (improving) await improving;
      if (control.signal.aborted) throw new ExportCancelled();

      // Desde acá todo sale de la foto: lo que pase en la pantalla no la toca.
      const snap = takeSnapshot(designs, settings, result);
      const word = partWord(snap.settings);
      const out = snap.result.unplaced.length;
      if (out) {
        bar.hidden = true;
        const go = await confirmDialog({
          title: `${plural(out, 'pieza no entra', 'piezas no entran')} en la plancha`,
          text: `El archivo va a salir sin ${out === 1 ? 'esa pieza' : 'esas piezas'}. En la lista de diseños está el motivo y cómo resolverlo.`,
          okLabel: 'Descargar igual',
        });
        if (!go) return;
      }
      const cut = kind === 'parts' ? crossingPieces(snap.settings, snap.result) : 0;
      if (cut) {
        bar.hidden = true;
        const go = await confirmDialog({
          title: `${plural(cut, 'pieza queda cortada', 'piezas quedan cortadas')} entre dos ${word}s`,
          text: 'Al separar los archivos, cada parte sale en un archivo distinto. Para que ninguna cruce, cancelá y activá "Cada tramo por separado" en Ajustes.',
          okLabel: 'Descargar igual',
        });
        if (!go) return;
      }
      if (control.signal.aborted) throw new ExportCancelled();
      bar.hidden = false;

      const jobs = kind === 'all' ? [joinedJob(snap)] : partJobs(snap);
      const done = await exportFiles(jobs, snap, {
        zip: snap.settings.zip,
        signal: control.signal,
        onProgress: (ratio, text) => bar.setProgress(ratio, text),
      });
      if (done.lowDpi) {
        void alertDialog({
          title: `El archivo salió a ${done.lowDpi} DPI`,
          text:
            'Es demasiado grande para exportarlo a resolución completa en este navegador. La medida impresa es la misma.' +
            (kind === 'all' && partCount(snap.settings, snap.result) ? ' Bajándolo por partes se mantiene la resolución completa.' : ''),
        });
      } else {
        notify(done.files === 1 ? 'Archivo descargado.' : `${done.files} archivos descargados.`, { kind: 'ok' });
      }
    } catch (err) {
      if (err instanceof ExportCancelled) {
        // sin `notify`: si se canceló por salir de la herramienta, tiene que verse igual
        toast(disposed ? 'La descarga se canceló porque saliste del optimizador.' : 'Descarga cancelada.');
      } else if (!disposed) {
        void alertDialog({
          title: 'No se pudo generar el archivo',
          text: `Puede ser demasiado grande para este navegador. ${kind === 'all' ? 'Probá bajarlo por partes.' : 'Probá apagar el .zip en Ajustes, para bajar los archivos de a uno.'}`,
          danger: true,
        });
      }
    } finally {
      abort = null;
      bar.remove();
      if (!disposed) {
        setLocked(false);
        if (suggestPending) suggest();
      }
    }
  }

  renderAll();
  loading = start();
  void loading.then(receive);

  return () => {
    disposed = true;
    abort?.abort();
    cancelAnimationFrame(rafId);
    stopSearch();
    lastSave = flush();
    document.removeEventListener('visibilitychange', onHide);
    for (const close of openToasts) close();
    clearPrint();
    drop.destroy();
    shell.destroy();
    for (const url of [...urls]) releaseUrl(url);
  };
}
