import {
  freeRects,
  pack,
  packWithin,
  rollLowerBound,
  type FreeRect,
  type PackItem,
  type PackOptions,
  type PackResult,
  type Placement,
  type Sheet,
} from './dtfpack.ts';
import { readPngDpi, setPngDpi } from './pngdpi.ts';
import { canStreamPng, encodePng } from './pngstream.ts';

// Optimizador DTF: se define la plancha, se cargan diseños PNG con su tamaño
// real y la cantidad de copias, y la herramienta los acomoda ocupando el menor
// espacio posible. Exporta cada plancha como PNG transparente a tamaño real.

const SETTINGS_KEY = 'dt-dtf-settings';
const PRINT_DPI = 300;
// Exportación. Por defecto sale a 300 DPI, lo que piden las imprentas: una
// mesa de 58 × 100 cm son 6850 × 11811 px, igual que un documento nuevo de
// esa medida en Photoshop. A 300 DPI un cm son 118,11 px, así que el ancho
// queda a un tercio de píxel de los 58 cm (57,997): es lo más cerca posible.
// La opción "Medida exacta" exporta a 120 px por cm (304,8 DPI), donde
// cualquier medida en milímetros cae en píxeles enteros.
const EXACT_PX_PER_CM = 120;
const CM_PER_IN = 2.54;
const EXPORT_MAX_DIM = 16000; // tope por lado de un canvas (px)
const EXPORT_MAX_AREA = 250e6; // tope de píxeles totales de un canvas
const TRIM_SCAN_PIXELS = 4e6; // resolución a la que se busca el borde transparente
const MAX_QTY = 999;
const FREE_MIN_SIDE = 3; // cm: huecos más angostos que esto no se muestran
const FREE_MAX = 8; // máximo de espacios libres que se marcan por plancha
const STRIP_ROWS = 512; // filas por franja al exportar por partes
const STREAM_MAX_WIDTH = 16000; // ancho máximo en px de una franja
const IMPROVE_DELAY_MS = 250; // espera sin cambios antes de la búsqueda intensiva
const IMPROVE_BUDGET_MS = 500; // tiempo máximo de búsqueda por cada metro a ganar

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Design {
  id: string;
  name: string;
  img: HTMLImageElement;
  url: string; // objectURL de la imagen (se libera al quitarla)
  full: Box; // la imagen entera, en px
  trim: Box; // caja del contenido no transparente, en px
  cmPerPx: number; // escala de impresión (2.54 / DPI efectivo)
  qty: number;
}

interface Settings {
  width: number; // cm
  auto: boolean; // rollo: el largo se ajusta al contenido
  height: number; // cm (cuando no es rollo)
  bill: boolean; // rollo: se cobra por tramos enteros (metros)
  billCm: number; // largo de cada tramo de cobro, en cm
  split: boolean; // cada tramo es una plancha aparte (las piezas no cruzan de un metro al otro)
  price: number; // precio por metro / tramo / plancha (0 = sin cargar)
  gapMm: number;
  marginMm: number;
  rotate: boolean;
  trim: boolean;
  light: boolean; // fondo claro en la vista previa
  showFree: boolean; // marcar los espacios en blanco con su tamaño
  exact: boolean; // exportar a 120 px/cm (medida exacta) en vez de 300 DPI
}

const DEFAULTS: Settings = {
  width: 58,
  auto: true,
  height: 100,
  bill: true,
  billCm: 100,
  split: false,
  price: 0,
  gapMm: 5,
  marginMm: 5,
  rotate: true,
  trim: true,
  light: true,
  showFree: true,
  exact: false,
};

const TEMPLATE = `
  <div class="tool-dtf">
    <header class="topbar">
      <div class="topbar-left">
        <a class="back-link" href="#/">← Inicio</a>
        <h1>Optimizador DTF</h1>
      </div>
      <div class="topbar-actions">
        <div class="export-actions" id="export-actions">
          <button id="dtf-export-parts" type="button" title="Un PNG por cada metro, a tamaño real exacto" hidden>Descargar por metro</button>
          <button id="dtf-export" type="button" class="primary" title="PNG transparente a tamaño real exacto">Exportar PNG</button>
        </div>
      </div>
    </header>
    <main class="layout">
      <section class="stage">
        <div id="dtf-stage" class="pa-stage pa-zoomed">
          <div class="pa-empty" id="dtf-empty">
            <p>Cargá tus diseños en PNG (o arrastralos acá) para armar la plancha.</p>
          </div>
          <div class="dtf-sheets" id="dtf-sheets" hidden></div>
        </div>
        <p id="dtf-info" class="info"></p>
      </section>
      <aside class="controls" id="dtf-controls"></aside>
    </main>
    <div id="mobile-actions-slot"></div>
  </div>`;

const round1 = (v: number): number => Math.round(v * 10) / 10;
const fmt = (v: number): string => String(round1(v));
const fmtEs = (v: number): string => fmt(v).replace('.', ',');

function loadSettings(): Settings {
  const s = { ...DEFAULTS };
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Record<string, unknown> | null;
    if (raw) {
      for (const k of ['width', 'height', 'billCm', 'price', 'gapMm', 'marginMm'] as const) {
        const v = raw[k];
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) s[k] = v;
      }
      for (const k of ['auto', 'bill', 'split', 'rotate', 'trim', 'light', 'showFree', 'exact'] as const) {
        if (typeof raw[k] === 'boolean') s[k] = raw[k] as boolean;
      }
      if (!(s.width > 0)) s.width = DEFAULTS.width;
      if (!(s.height > 0)) s.height = DEFAULTS.height;
      if (!(s.billCm > 0)) s.billCm = DEFAULTS.billCm;
    }
  } catch {
    /* configuración corrupta: se usan los valores por defecto */
  }
  return s;
}

// Caja del contenido visible (alfa > umbral). Se busca sobre una copia reducida
// si la imagen es muy grande, y se agranda un píxel de esa copia por las dudas.
function contentBox(img: HTMLImageElement, w: number, h: number): Box {
  const s = Math.min(1, Math.sqrt(TRIM_SCAN_PIXELS / (w * h)));
  const cw = Math.max(1, Math.round(w * s));
  const ch = Math.max(1, Math.round(h * s));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, cw, ch);
  const d = ctx.getImageData(0, 0, cw, ch).data;
  let minX = cw;
  let minY = ch;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (d[(y * cw + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w, h }; // toda transparente: no se recorta
  const pad = s < 1 ? 1 : 0;
  const x0 = Math.max(0, Math.floor((minX - pad) / s));
  const y0 = Math.max(0, Math.floor((minY - pad) / s));
  const x1 = Math.min(w, Math.ceil((maxX + 1 + pad) / s));
  const y1 = Math.min(h, Math.ceil((maxY + 1 + pad) / s));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

let idSeq = 0;

export function mountDtf(app: HTMLElement): () => void {
  app.innerHTML = TEMPLATE;

  const stage = app.querySelector<HTMLElement>('#dtf-stage')!;
  const empty = app.querySelector<HTMLElement>('#dtf-empty')!;
  const sheetsEl = app.querySelector<HTMLElement>('#dtf-sheets')!;
  const info = app.querySelector<HTMLElement>('#dtf-info')!;
  const controls = app.querySelector<HTMLElement>('#dtf-controls')!;
  const exportBtn = app.querySelector<HTMLButtonElement>('#dtf-export')!;
  const exportPartsBtn = app.querySelector<HTMLButtonElement>('#dtf-export-parts')!;

  const settings = loadSettings();
  const designs: Design[] = [];
  let result: PackResult = { sheets: [], unplaced: [] };
  let disposed = false;

  function saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* sin lugar en localStorage: no se guarda */
    }
  }

  // ---- geometría de un diseño ----
  const srcBox = (d: Design): Box => (settings.trim ? d.trim : d.full);
  const sizeCm = (d: Design): { w: number; h: number } => {
    const b = srcBox(d);
    return { w: b.w * d.cmPerPx, h: b.h * d.cmPerPx };
  };
  const dpiOf = (d: Design): number => CM_PER_IN / d.cmPerPx;

  // ====================== acomodo ======================
  let rafId = 0;
  function requestLayout(): void {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      layout();
    });
  }

  // ---- cobro por tramos (metros enteros) ----
  // rollo continuo cobrado por tramos
  const billing = (): boolean => settings.auto && settings.bill && !settings.split;
  // cada tramo es una plancha aparte: se acomoda como planchas de largo fijo
  const splitMode = (): boolean => settings.auto && settings.bill && settings.split;
  const unitWord = (n: number): string =>
    settings.billCm === 100 ? (n === 1 ? 'metro' : 'metros') : `tramo${n === 1 ? '' : 's'} de ${fmtEs(settings.billCm)} cm`;

  // Costo de lo armado según cómo se cobra: por tramo entero, por plancha de
  // largo fijo, o proporcional al largo (precio por metro) en rollo sin tramos.
  const priceLabel = (): string => {
    if (!settings.auto) return 'Precio por plancha';
    if (settings.bill && settings.billCm !== 100) return 'Precio por tramo';
    return 'Precio por metro';
  };
  function totalCost(): number | null {
    if (!(settings.price > 0) || !result.sheets.length) return null;
    if (splitMode() || !settings.auto) return result.sheets.length * settings.price;
    const used = result.sheets[0].height;
    return billing() ? billedUnits(used) * settings.price : (used / 100) * settings.price;
  }
  const money = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
  const fmtMoney = (v: number): string => `$ ${money.format(v)}`;
  let renderCost = (): void => {};
  // tramos que se cobran por un largo usado (mínimo uno)
  const billedUnits = (used: number): number => Math.max(1, Math.ceil((used - 1e-6) / settings.billCm));
  // largo de la plancha tal como se muestra y se exporta: con cobro por
  // tramos, el rollo se completa hasta el tramo entero (ese espacio ya se paga)
  const sheetLength = (sheet: Sheet): number =>
    billing() ? billedUnits(sheet.height) * settings.billCm : sheet.height;

  let improveTimer: number | null = null;
  let improving = false;

  function layout(): void {
    if (improveTimer != null) {
      clearTimeout(improveTimer);
      improveTimer = null;
    }
    improving = false;
    const items: PackItem[] = [];
    for (const d of designs) {
      const { w, h } = sizeCm(d);
      for (let i = 0; i < d.qty; i++) items.push({ id: d.id, w, h });
    }
    const opts: PackOptions = {
      width: settings.width,
      height: splitMode() ? settings.billCm : settings.auto ? null : settings.height,
      gap: settings.gapMm / 10,
      margin: settings.marginMm / 10,
      rotate: settings.rotate,
    };
    result = pack(items, opts);

    // Con cobro por metro, lo que importa es no pasar al metro siguiente. Si
    // el acomodo rápido usa más tramos que el mínimo teórico, se busca con
    // más esfuerzo (en diferido, para no trabar mientras se tipea) uno que
    // entre en un tramo menos.
    const sheet = result.sheets[0];
    if (billing() && sheet && !result.unplaced.length) {
      const minUnits = billedUnits(rollLowerBound(items, opts));
      if (billedUnits(sheet.height) > minUnits) {
        improving = true;
        improveTimer = window.setTimeout(() => {
          improveTimer = null;
          let units = billedUnits(result.sheets[0].height);
          while (units > minUnits) {
            const better = packWithin(items, opts, (units - 1) * settings.billCm, IMPROVE_BUDGET_MS);
            if (!better) break;
            result = better;
            units = billedUnits(better.sheets[0].height);
          }
          improving = false;
          renderSheets();
          renderSummary();
        }, IMPROVE_DELAY_MS);
      }
    }
    renderSheets();
    renderSummary();
  }

  // ====================== vista previa ======================
  const byId = (id: string): Design | undefined => designs.find((d) => d.id === id);

  // Dibuja una pieza en un contexto cuya unidad ya es `k` px por cm.
  function drawPlacement(ctx: CanvasRenderingContext2D, p: Placement, k: number): void {
    const d = byId(p.id);
    if (!d) return;
    const b = srcBox(d);
    // La caja se ajusta a píxeles enteros: así un diseño que va a su tamaño
    // original se copia píxel a píxel, sin el desenfoque de caer a mitad de
    // un píxel, y su medida impresa queda exacta (error < medio píxel).
    const x0 = Math.round(p.x * k);
    const y0 = Math.round(p.y * k);
    const pw = Math.max(1, Math.round(p.w * k));
    const ph = Math.max(1, Math.round(p.h * k));
    ctx.save();
    ctx.translate(x0 + pw / 2, y0 + ph / 2);
    // tamaño sin girar: si está girada, los lados de la caja van invertidos
    const w = p.rotated ? ph : pw;
    const h = p.rotated ? pw : ph;
    if (p.rotated) ctx.rotate(Math.PI / 2);
    ctx.drawImage(d.img, b.x, b.y, b.w, b.h, -w / 2, -h / 2, w, h);
    ctx.restore();
  }

  function renderSheets(): void {
    const has = result.sheets.length > 0;
    empty.hidden = designs.length > 0;
    sheetsEl.hidden = !has;
    sheetsEl.innerHTML = '';
    exportBtn.disabled = !has;
    renderExportButtons();
    renderExportHint();
    if (!has) {
      freeBySheet = [];
      renderFreeList();
      return;
    }

    freeBySheet = [];
    const availW = Math.max(120, stage.clientWidth - 32);
    const availH = Math.max(120, stage.clientHeight - 64);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const many = result.sheets.length > 1;

    result.sheets.forEach((sheet, i) => {
      const length = sheetLength(sheet);
      // entra entera si queda legible; si no, ocupa el ancho y se scrollea
      const fitAll = Math.min(availW / sheet.width, availH / length);
      const k = Math.max(fitAll, Math.min(availW / sheet.width, 7));
      const cssW = Math.round(sheet.width * k);
      const cssH = Math.round(length * k);

      const box = document.createElement('div');
      box.className = 'dtf-sheet';
      const label = document.createElement('p');
      label.className = 'dtf-sheet-label';
      label.textContent =
        (many || splitMode() ? `${splitMode() ? 'Metro' : 'Plancha'} ${i + 1} de ${result.sheets.length}  ·  ` : '') +
        `${fmtEs(sheet.width)} × ${fmtEs(length)} cm  ·  ${sheet.placements.length} pieza${sheet.placements.length === 1 ? '' : 's'}`;
      const canvas = document.createElement('canvas');
      canvas.className = 'dtf-canvas';
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = settings.light ? '#eef1ee' : '#161b18';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const kk = k * dpr;
      ctx.imageSmoothingQuality = 'high';
      for (const p of sheet.placements) drawPlacement(ctx, p, kk);
      // contorno de cada pieza: sólo guía visual, no se exporta
      ctx.strokeStyle = settings.light ? 'rgba(10, 60, 40, 0.28)' : 'rgba(51, 255, 136, 0.3)';
      ctx.lineWidth = 1;
      for (const p of sheet.placements) {
        ctx.strokeRect(Math.round(p.x * kk) + 0.5, Math.round(p.y * kk) + 0.5, Math.round(p.w * kk), Math.round(p.h * kk));
      }
      if (billing()) drawBillingGuides(ctx, sheet, length, kk, dpr);
      if (settings.showFree) {
        const free = freeRects(
          { width: sheet.width, height: length, placements: sheet.placements },
          settings.gapMm / 10,
          settings.marginMm / 10,
          FREE_MIN_SIDE,
          FREE_MAX,
        );
        drawFreeRects(ctx, free, kk, dpr);
        freeBySheet.push(free);
      }
      box.append(label, canvas);
      sheetsEl.appendChild(box);
    });
    renderFreeList();
  }

  // Espacios en blanco (sólo en la vista): cada uno con su número y, si entra,
  // su medida. Los números coinciden con la lista del panel.
  let freeBySheet: FreeRect[][] = [];
  let renderFreeList = (): void => {};

  function drawFreeRects(ctx: CanvasRenderingContext2D, free: FreeRect[], kk: number, dpr: number): void {
    const ink = settings.light ? '0, 110, 150' : '34, 211, 238';
    ctx.save();
    ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    free.forEach((f, i) => {
      const x = f.x * kk;
      const y = f.y * kk;
      const w = f.w * kk;
      const h = f.h * kk;
      ctx.fillStyle = `rgba(${ink}, 0.12)`;
      ctx.fillRect(x, y, w, h);
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.strokeStyle = `rgba(${ink}, 0.8)`;
      ctx.lineWidth = dpr;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      ctx.setLineDash([]);
      ctx.fillStyle = `rgba(${ink}, 1)`;
      const full = `${i + 1} · ${fmtEs(f.w)} × ${fmtEs(f.h)} cm`;
      const fitsText = (t: string): boolean => ctx.measureText(t).width + 8 * dpr <= w && 14 * dpr <= h;
      if (fitsText(full)) {
        ctx.fillText(full, x + w / 2, y + h / 2);
      } else if (h > w && ctx.measureText(full).width + 8 * dpr <= h && 14 * dpr <= w) {
        // hueco angosto y alto: el texto va girado
        ctx.save();
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate(Math.PI / 2);
        ctx.fillText(full, 0, 0);
        ctx.restore();
      } else if (fitsText(String(i + 1))) {
        ctx.fillText(String(i + 1), x + w / 2, y + h / 2);
      }
    });
    ctx.restore();
  }

  // Guías del cobro por tramos (sólo en la vista): una marca en cada metro,
  // y la zona libre al final del rollo, que ya está paga.
  function drawBillingGuides(
    ctx: CanvasRenderingContext2D,
    sheet: Sheet,
    length: number,
    kk: number,
    dpr: number,
  ): void {
    const w = sheet.width * kk;
    const ink = settings.light ? '10, 60, 40' : '51, 255, 136';
    ctx.save();
    ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
    ctx.textBaseline = 'bottom';
    const free = length - sheet.height;
    if (free > 0.05) {
      const y0 = sheet.height * kk;
      ctx.fillStyle = `rgba(${ink}, 0.07)`;
      ctx.fillRect(0, y0, w, length * kk - y0);
      ctx.setLineDash([6 * dpr, 5 * dpr]);
      ctx.strokeStyle = `rgba(${ink}, 0.55)`;
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(0, y0);
      ctx.lineTo(w, y0);
      ctx.stroke();
      ctx.setLineDash([]);
      if (!settings.showFree && free * kk > 18 * dpr) {
        ctx.fillStyle = `rgba(${ink}, 0.8)`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          `Libre: ${fmtEs(sheet.width)} × ${fmtEs(free)} cm (ya pago)`,
          w / 2,
          y0 + (free * kk) / 2,
        );
        ctx.textBaseline = 'bottom';
      }
    }
    // marcas de cada tramo
    ctx.textAlign = 'right';
    const units = Math.round(length / settings.billCm);
    for (let u = 1; u < units; u++) {
      const y = u * settings.billCm * kk;
      ctx.strokeStyle = `rgba(${ink}, 0.4)`;
      ctx.lineWidth = dpr;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
      ctx.fillStyle = `rgba(${ink}, 0.75)`;
      ctx.fillText(`${fmtEs((u * settings.billCm) / 100)} m`, w - 4 * dpr, y - 2 * dpr);
    }
    ctx.restore();
  }

  function renderSummary(): void {
    info.classList.remove('dtf-warn');
    if (!designs.length) {
      info.textContent = '';
      renderCost();
      return;
    }
    const pieces = result.sheets.reduce((n, s) => n + s.placements.length, 0);
    const usedArea = result.sheets.reduce((a, s) => a + s.placements.reduce((b, p) => b + p.w * p.h, 0), 0);
    const totalArea = result.sheets.reduce((a, s) => a + s.width * sheetLength(s), 0);
    const parts: string[] = [];
    let tip = '';
    if (billing() && result.sheets.length === 1) {
      const s = result.sheets[0];
      const units = billedUnits(s.height);
      const step = settings.billCm;
      parts.push(`Usás ${fmtEs(s.height)} cm de largo`);
      parts.push(`te cobran ${units} ${unitWord(units)}`);
      const free = units * step - s.height;
      const over = s.height - (units - 1) * step;
      if (improving) {
        tip = 'Buscando un acomodo que entre en un metro menos…';
      } else if (units > 1 && over <= step * 0.25) {
        tip = `Te pasás ${fmtEs(over)} cm: sacando o achicando alguna pieza pagás ${units - 1} en vez de ${units}.`;
      } else if (free >= 1) {
        tip = `Te sobran ${fmtEs(free)} cm de largo que ya pagás: podés sumar más copias.`;
      }
    } else if (splitMode() && result.sheets.length) {
      const n = result.sheets.length;
      parts.push(`${n} ${unitWord(n)} por separado`);
      // lo que queda libre al final del último tramo
      const last = result.sheets[n - 1];
      const top = last.placements.reduce((m, p) => Math.max(m, p.y + p.h), 0);
      const free = last.height - top - settings.marginMm / 10;
      if (free >= 1) {
        tip = `En el último ${settings.billCm === 100 ? 'metro' : 'tramo'} te sobran ${fmtEs(free)} cm de largo que ya pagás.`;
      }
    } else if (result.sheets.length === 1) {
      const s = result.sheets[0];
      parts.push(`Plancha ${fmtEs(s.width)} × ${fmtEs(s.height)} cm`);
    } else if (result.sheets.length > 1) {
      parts.push(`${result.sheets.length} planchas de ${fmtEs(settings.width)} × ${fmtEs(settings.height)} cm`);
    }
    parts.push(`${pieces} pieza${pieces === 1 ? '' : 's'}`);
    if (totalArea > 0) parts.push(`${Math.round((usedArea / totalArea) * 100)}% ocupado`);
    if (result.unplaced.length) {
      const n = result.unplaced.length;
      parts.push(`${n} pieza${n === 1 ? ' no entra' : 's no entran'} en la plancha`);
      info.classList.add('dtf-warn');
    }
    const cost = totalCost();
    if (cost != null) parts.push(`Total ${fmtMoney(cost)}`);
    info.textContent = parts.join('  ·  ') + (tip ? `  —  ${tip}` : '');
    renderCost();
    // marcar en la lista los diseños que no entran
    const bad = new Set(result.unplaced);
    controls.querySelectorAll<HTMLElement>('.dtf-design').forEach((el) => {
      el.classList.toggle('is-unplaced', bad.has(el.dataset.id ?? ''));
    });
  }

  // ====================== carga de diseños ======================
  function addFile(file: File): void {
    if (!file.type.startsWith('image/')) return;
    void file.arrayBuffer().then((buf) => {
      const dpi = readPngDpi(new Uint8Array(buf)) ?? PRINT_DPI;
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        if (disposed) {
          URL.revokeObjectURL(url);
          return;
        }
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        idSeq += 1;
        designs.push({
          id: `D${idSeq}`,
          name: file.name.replace(/\.[^.]+$/, '') || 'diseño',
          img,
          url,
          full: { x: 0, y: 0, w, h },
          trim: contentBox(img, w, h),
          cmPerPx: CM_PER_IN / dpi,
          qty: 1,
        });
        buildControls();
        requestLayout();
      };
      img.onerror = () => URL.revokeObjectURL(url);
      img.src = url;
    });
  }

  function removeDesign(id: string): void {
    const i = designs.findIndex((d) => d.id === id);
    if (i < 0) return;
    URL.revokeObjectURL(designs[i].url);
    designs.splice(i, 1);
    buildControls();
    requestLayout();
  }

  // ====================== panel de controles ======================
  // function (no const): se usan al armar el panel, antes de llegar a la parte
  // de exportación.
  let renderExportHint: () => void = () => {};
  function exportPxPerCm(): number {
    return settings.exact ? EXACT_PX_PER_CM : PRINT_DPI / CM_PER_IN;
  }
  function exportDpi(): number {
    return exportPxPerCm() * CM_PER_IN;
  }

  function group(title: string): HTMLElement {
    const section = document.createElement('div');
    section.className = 'control-group';
    const h = document.createElement('h2');
    h.textContent = title;
    section.appendChild(h);
    controls.appendChild(section);
    return section;
  }

  function hint(text: string): HTMLElement {
    const p = document.createElement('p');
    p.className = 'pa-hint';
    p.textContent = text;
    return p;
  }

  function labelRow(text: string): HTMLLabelElement {
    const row = document.createElement('label');
    row.className = 'control-row';
    const name = document.createElement('span');
    name.className = 'control-label';
    const t = document.createElement('span');
    t.textContent = text;
    name.appendChild(t);
    row.appendChild(name);
    return row;
  }

  function numberInput(value: number, min: number, max: number, onChange: (v: number) => void): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = 'any';
    input.inputMode = 'decimal';
    input.value = fmt(value);
    input.addEventListener('input', () => {
      const v = parseFloat(input.value.replace(',', '.'));
      if (!Number.isFinite(v) || v < min) return;
      onChange(Math.min(max, v));
    });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') input.blur();
    });
    return input;
  }

  function numberRow(text: string, value: number, min: number, max: number, onChange: (v: number) => void): HTMLElement {
    const row = labelRow(text);
    row.appendChild(numberInput(value, min, max, onChange));
    return row;
  }

  function toggleRow(text: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
    const row = labelRow(text);
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'toggle-input';
    input.checked = value;
    input.addEventListener('change', () => onChange(input.checked));
    row.appendChild(input);
    return row;
  }

  function changed(rebuild = false): void {
    saveSettings();
    if (rebuild) buildControls();
    requestLayout();
  }

  function buildControls(): void {
    controls.innerHTML = '';
    renderFreeList = () => {};

    // --- Plancha ---
    const gS = group('Plancha');
    gS.appendChild(
      numberRow('Ancho (cm)', settings.width, 1, 500, (v) => {
        settings.width = v;
        changed();
      }),
    );
    gS.appendChild(
      toggleRow('Largo automático (rollo)', settings.auto, (v) => {
        settings.auto = v;
        changed(true);
      }),
    );
    if (settings.auto) {
      gS.appendChild(
        toggleRow('Se cobra por tramo entero', settings.bill, (v) => {
          settings.bill = v;
          changed(true);
        }),
      );
      if (settings.bill) {
        gS.appendChild(
          numberRow('Tramo de cobro (cm)', settings.billCm, 1, 1000, (v) => {
            settings.billCm = v;
            changed();
          }),
        );
        gS.appendChild(
          toggleRow('Cada tramo por separado', settings.split, (v) => {
            settings.split = v;
            changed(true);
          }),
        );
        gS.appendChild(
          hint(
            settings.split
              ? 'Cada metro es una plancha aparte, con su propio archivo: ninguna pieza cruza de un metro al siguiente. Se usa la menor cantidad de metros posible.'
              : 'Se acomoda para usar la menor cantidad de metros enteros: 1,05 m se cobra como 2. La plancha se completa hasta el metro, y lo que sobra queda marcado como libre.',
          ),
        );
      } else {
        gS.appendChild(hint('El largo se ajusta solo al mínimo que ocupan los diseños.'));
      }
    } else {
      gS.appendChild(
        numberRow('Largo (cm)', settings.height, 1, 2000, (v) => {
          settings.height = v;
          changed();
        }),
      );
      gS.appendChild(hint('Si no entra todo en una plancha, se arman las que hagan falta.'));
    }

    // --- Costo ---
    const gC = group('Costo');
    gC.appendChild(
      numberRow(`${priceLabel()} ($)`, settings.price, 0, 1e9, (v) => {
        settings.price = v;
        saveSettings();
        renderSummary();
      }),
    );
    const priceInput = gC.querySelector<HTMLInputElement>('input')!;
    if (!(settings.price > 0)) priceInput.value = '';
    priceInput.placeholder = '0';
    // vaciar el campo = sin precio
    priceInput.addEventListener('input', () => {
      if (priceInput.value.trim() === '') {
        settings.price = 0;
        saveSettings();
        renderSummary();
      }
    });
    const total = document.createElement('p');
    total.className = 'dtf-total';
    const detail = hint('');
    gC.append(total, detail);
    renderCost = () => {
      const cost = totalCost();
      total.hidden = cost == null;
      if (cost == null) {
        detail.textContent = designs.length
          ? 'Cargá el precio para ver cuánto cuesta lo que armaste.'
          : 'Cargá el precio y tus diseños para ver el costo total.';
        return;
      }
      total.textContent = `Total: ${fmtMoney(cost)}`;
      const pieces = result.sheets.reduce((n, s) => n + s.placements.length, 0);
      let basis: string;
      if (splitMode() || !settings.auto) {
        const n = result.sheets.length;
        basis = settings.auto ? `${n} ${unitWord(n)}` : `${n} plancha${n === 1 ? '' : 's'}`;
      } else if (billing()) {
        const n = billedUnits(result.sheets[0].height);
        basis = `${n} ${unitWord(n)}`;
      } else {
        basis = `${fmtEs(result.sheets[0].height)} cm`;
      }
      detail.textContent =
        `${basis} × ${fmtMoney(settings.price)}` +
        (pieces > 0 ? `  ·  ${fmtMoney(cost / pieces)} por pieza en promedio` : '') +
        (result.unplaced.length ? '  ·  no incluye las piezas que no entran' : '');
    };
    renderCost();

    // --- Acomodo ---
    const gA = group('Acomodo');
    gA.appendChild(
      numberRow('Separación (mm)', settings.gapMm, 0, 100, (v) => {
        settings.gapMm = v;
        changed();
      }),
    );
    gA.appendChild(
      numberRow('Margen del borde (mm)', settings.marginMm, 0, 100, (v) => {
        settings.marginMm = v;
        changed();
      }),
    );
    gA.appendChild(
      toggleRow('Permitir girar 90°', settings.rotate, (v) => {
        settings.rotate = v;
        changed();
      }),
    );
    gA.appendChild(
      toggleRow('Recortar bordes transparentes', settings.trim, (v) => {
        settings.trim = v;
        changed(true); // cambian las medidas de cada diseño
      }),
    );
    gA.appendChild(
      toggleRow('Fondo claro en la vista', settings.light, (v) => {
        settings.light = v;
        saveSettings();
        renderSheets();
      }),
    );

    // --- Exportación ---
    const gE = group('Exportación');
    const exportHint = hint('');
    renderExportHint = (): void => {
      const k = exportPxPerCm();
      const w = Math.max(1, Math.round(settings.width * k));
      const unit = settings.auto ? settings.billCm : settings.height;
      const h = Math.max(1, Math.round(unit * k));
      exportHint.textContent = settings.exact
        ? `Cada mesa de ${fmtEs(settings.width)} × ${fmtEs(unit)} cm sale de ${w} × ${h} px a 304,8 DPI: la medida da justa, pero el archivo no dice 300 DPI.`
        : `Cada mesa de ${fmtEs(settings.width)} × ${fmtEs(unit)} cm sale de ${w} × ${h} px a 300 DPI, igual que un documento nuevo de esa medida en Photoshop.`;
    };
    gE.appendChild(
      toggleRow('Medida exacta (304,8 DPI)', settings.exact, (v) => {
        settings.exact = v;
        saveSettings();
        renderExportHint();
        renderExportButtons();
      }),
    );
    gE.appendChild(exportHint);
    renderExportHint();

    // --- Espacios libres ---
    const gF = group('Espacios libres');
    gF.appendChild(
      toggleRow('Mostrar espacios en blanco', settings.showFree, (v) => {
        settings.showFree = v;
        saveSettings();
        renderSheets();
      }),
    );
    const freeList = document.createElement('div');
    freeList.className = 'dtf-free-list';
    gF.appendChild(freeList);
    renderFreeList = () => {
      freeList.innerHTML = '';
      if (!settings.showFree) return;
      const total = freeBySheet.reduce((n, f) => n + f.length, 0);
      if (!result.sheets.length) return;
      if (!total) {
        freeList.appendChild(hint(`No quedan huecos de ${FREE_MIN_SIDE} cm o más de lado.`));
        return;
      }
      freeBySheet.forEach((free, si) => {
        if (!free.length) return;
        if (freeBySheet.length > 1) {
          const t = document.createElement('p');
          t.className = 'dtf-free-title';
          t.textContent = `${splitMode() ? 'Metro' : 'Plancha'} ${si + 1}`;
          freeList.appendChild(t);
        }
        free.forEach((f, i) => {
          const row = document.createElement('div');
          row.className = 'dtf-free-row';
          const n = document.createElement('span');
          n.className = 'dtf-free-n';
          n.textContent = String(i + 1);
          const size = document.createElement('span');
          size.textContent = `${fmtEs(f.w)} × ${fmtEs(f.h)} cm`;
          row.append(n, size);
          freeList.appendChild(row);
        });
      });
      freeList.appendChild(
        hint('Es el tamaño máximo de pieza que entra en cada hueco, ya descontando la separación y el margen.'),
      );
    };
    renderFreeList();

    // --- Diseños ---
    const gD = group('Diseños');
    const upload = document.createElement('label');
    upload.className = 'pa-upload import-label';
    upload.textContent = '+ Agregar PNG';
    const file = document.createElement('input');
    file.type = 'file';
    file.accept = 'image/png';
    file.multiple = true;
    file.hidden = true;
    file.addEventListener('change', () => {
      for (const f of Array.from(file.files ?? [])) addFile(f);
      file.value = '';
    });
    upload.appendChild(file);
    gD.appendChild(upload);
    if (!designs.length) {
      gD.appendChild(
        hint('Cada diseño entra a su tamaño real (según los DPI del archivo, o 300 si no los trae). Después ajustás la medida y cuántas copias necesitás.'),
      );
    }
    const list = document.createElement('div');
    list.className = 'mk-layers';
    for (const d of designs) list.appendChild(designCard(d));
    gD.appendChild(list);
  }

  function designCard(d: Design): HTMLElement {
    const card = document.createElement('div');
    card.className = 'mk-layer dtf-design';
    card.dataset.id = d.id;

    const head = document.createElement('div');
    head.className = 'mk-layer-head';
    const thumb = document.createElement('img');
    thumb.className = 'dtf-thumb';
    thumb.src = d.url;
    thumb.alt = '';
    const name = document.createElement('span');
    name.className = 'dtf-name';
    name.textContent = d.name;
    name.title = d.name;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'mk-icon mk-del';
    del.textContent = '✕';
    del.title = 'Quitar';
    del.addEventListener('click', () => removeDesign(d.id));
    head.append(thumb, name, del);

    const body = document.createElement('div');
    body.className = 'mk-layer-body';
    const fields = document.createElement('div');
    fields.className = 'dtf-fields';
    const field = (text: string, input: HTMLInputElement): HTMLLabelElement => {
      const l = document.createElement('label');
      l.className = 'control-row dtf-field';
      const t = document.createElement('span');
      t.className = 'control-label';
      t.textContent = text;
      l.append(t, input);
      return l;
    };

    const dpiHint = hint('');
    dpiHint.classList.add('mk-dpi');
    const renderDpi = (): void => {
      const dpi = dpiOf(d);
      const b = srcBox(d);
      const low = dpi < PRINT_DPI - 0.5;
      dpiHint.classList.toggle('is-warn', low);
      dpiHint.textContent =
        `${b.w} × ${b.h} px  ·  ${Math.round(dpi)} DPI a este tamaño` +
        (low ? `. Para imprimir nítido a ${PRINT_DPI} DPI necesitás un archivo más grande o achicar la medida.` : '');
    };

    // ancho y alto van siempre atados: un diseño para imprimir no se deforma
    const size = sizeCm(d);
    const wIn = numberInput(size.w, 0.1, 1000, (v) => {
      d.cmPerPx = v / srcBox(d).w;
      hIn.value = fmt(sizeCm(d).h);
      renderDpi();
      requestLayout();
    });
    const hIn = numberInput(size.h, 0.1, 1000, (v) => {
      d.cmPerPx = v / srcBox(d).h;
      wIn.value = fmt(sizeCm(d).w);
      renderDpi();
      requestLayout();
    });
    const qIn = numberInput(d.qty, 0, MAX_QTY, (v) => {
      d.qty = Math.round(v);
      requestLayout();
    });
    qIn.step = '1';
    qIn.inputMode = 'numeric';
    // al salir del campo se muestra el valor que realmente quedó
    wIn.addEventListener('blur', () => (wIn.value = fmt(sizeCm(d).w)));
    hIn.addEventListener('blur', () => (hIn.value = fmt(sizeCm(d).h)));
    qIn.addEventListener('blur', () => (qIn.value = String(d.qty)));

    fields.append(field('Ancho cm', wIn), field('Alto cm', hIn), field('Cantidad', qIn));
    renderDpi();
    body.append(fields, dpiHint);
    const unplaced = hint('No entra en la plancha: es más grande que el área útil.');
    unplaced.classList.add('dtf-unplaced-msg');
    body.appendChild(unplaced);

    card.append(head, body);
    return card;
  }

  buildControls();
  renderSheets();

  // ====================== drag & drop ======================
  stage.addEventListener('dragover', (e) => {
    e.preventDefault();
    stage.classList.add('is-dragover');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('is-dragover'));
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('is-dragover');
    for (const f of Array.from(e.dataTransfer?.files ?? [])) addFile(f);
  });

  // ====================== exportación ======================
  // Un archivo a exportar: una porción de lo armado, con sus piezas ya
  // llevadas a coordenadas de ese archivo.
  interface ExportJob {
    width: number; // cm
    length: number; // cm
    placements: Placement[];
    suffix: string; // se agrega al nombre del archivo
    // Para un tramo de un rollo continuo: dónde empieza dentro del rollo. Las
    // piezas quedan en coordenadas del rollo y el corte se hace en píxeles
    // sobre el archivo completo, así en la unión no se pierde ninguna fila
    // (como cada tramo se redondea hacia arriba, puede repetirse una).
    top?: number; // cm
  }

  // En cuántas partes se puede bajar lo armado (0 = sólo como un archivo):
  // las planchas o metros separados, o los tramos de un rollo continuo.
  function partCount(): number {
    if (result.sheets.length > 1) return result.sheets.length;
    if (billing() && result.sheets.length === 1) {
      const units = billedUnits(result.sheets[0].height);
      return units > 1 ? units : 0;
    }
    return 0;
  }
  const partWord = (): string => (settings.auto ? (settings.billCm === 100 ? 'metro' : 'tramo') : 'plancha');

  // Todo en un solo archivo: las planchas (o metros) van una debajo de otra.
  function joinedJob(): ExportJob {
    const placements: Placement[] = [];
    let offset = 0;
    for (const sheet of result.sheets) {
      for (const p of sheet.placements) placements.push({ ...p, y: p.y + offset });
      offset += sheetLength(sheet);
    }
    return { width: result.sheets[0].width, length: offset, placements, suffix: '' };
  }

  // Un archivo por parte. Con planchas o metros separados es cada plancha;
  // con rollo continuo se corta el rollo en cada tramo de cobro.
  function partJobs(): ExportJob[] {
    const word = partWord();
    if (result.sheets.length > 1) {
      return result.sheets.map((sheet, i) => ({
        width: sheet.width,
        length: sheetLength(sheet),
        placements: sheet.placements,
        suffix: `-${word}${i + 1}`,
      }));
    }
    const sheet = result.sheets[0];
    const step = settings.billCm;
    const jobs: ExportJob[] = [];
    for (let u = 0; u < partCount(); u++) {
      const top = u * step;
      jobs.push({
        width: sheet.width,
        length: step,
        placements: sheet.placements.filter((p) => p.y + p.h > top && p.y < top + step),
        suffix: `-${word}${u + 1}`,
        top,
      });
    }
    return jobs;
  }

  // Piezas de un rollo continuo que quedan partidas entre dos tramos.
  function crossingPieces(): number {
    if (result.sheets.length !== 1 || !billing()) return 0;
    const step = settings.billCm;
    return result.sheets[0].placements.filter(
      (p) => Math.floor((p.y + 1e-6) / step) !== Math.floor((p.y + p.h - 1e-6) / step),
    ).length;
  }

  function renderExportButtons(): void {
    const parts = partCount();
    exportPartsBtn.hidden = parts === 0;
    exportPartsBtn.disabled = parts === 0;
    if (parts > 0) {
      const total = result.sheets.reduce((a, s) => a + sheetLength(s), 0);
      exportPartsBtn.textContent = `Descargar por ${partWord()} (${parts})`;
      exportPartsBtn.title = `${parts} archivos PNG, uno por ${partWord()}, a ${fmtEs(exportDpi())} DPI y tamaño real`;
      exportBtn.textContent = 'Descargar todo junto';
      exportBtn.title = `Un solo PNG de ${fmtEs(result.sheets[0].width)} × ${fmtEs(total)} cm, a ${fmtEs(exportDpi())} DPI`;
    } else {
      exportBtn.textContent = 'Exportar PNG';
      exportBtn.title = `PNG transparente a ${fmtEs(exportDpi())} DPI, a tamaño real`;
    }
  }

  // Lado de un archivo en píxeles: el entero más cercano a la medida.
  const sizePx = (cm: number, k: number): number => Math.max(1, Math.round(cm * k));

  // Exporta por franjas con el codificador propio: sin tope de largo, siempre
  // a PRINT_DPI (salvo anchos enormes). Cada franja se dibuja en un canvas
  // chico desplazado, así nunca existe el lienzo completo en memoria.
  async function jobBlobStreamed(
    job: ExportJob,
    onProgress: (done: number) => void,
  ): Promise<{ blob: Blob; dpi: number } | null> {
    const full = exportPxPerCm();
    const k = Math.min(full, STREAM_MAX_WIDTH / job.width);
    const dpi = exportDpi() * (k / full);
    const W = sizePx(job.width, k);
    const topPx = Math.round((job.top ?? 0) * k);
    const H = sizePx(job.length, k);
    const strip = document.createElement('canvas');
    strip.width = W;
    strip.height = STRIP_ROWS;
    const ctx = strip.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingQuality = 'high';
    const blob = await encodePng(
      W,
      H,
      dpi,
      STRIP_ROWS,
      (y, h) => {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, W, STRIP_ROWS);
        const y0 = topPx + y;
        ctx.setTransform(1, 0, 0, 1, 0, -y0);
        for (const p of job.placements) {
          if ((p.y + p.h) * k < y0 - 1 || p.y * k > y0 + h + 1) continue; // fuera de la franja
          drawPlacement(ctx, p, k);
        }
        return ctx.getImageData(0, 0, W, h).data;
      },
      onProgress,
    );
    return { blob, dpi };
  }

  // Respaldo para navegadores sin CompressionStream: un canvas entero.
  function jobBlobCanvas(job: ExportJob): Promise<{ blob: Blob; dpi: number } | null> {
    // píxeles para PRINT_DPI; si no entra en un canvas se baja la resolución
    // (nunca el tamaño físico)
    const full = exportPxPerCm();
    const k = Math.min(
      full,
      EXPORT_MAX_DIM / Math.max(job.width, job.length),
      Math.sqrt(EXPORT_MAX_AREA / (job.width * job.length)),
    );
    const dpi = exportDpi() * (k / full);
    const out = document.createElement('canvas');
    const topPx = Math.round((job.top ?? 0) * k);
    out.width = sizePx(job.width, k);
    out.height = sizePx(job.length, k);
    const ctx = out.getContext('2d');
    if (!ctx) return Promise.resolve(null);
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(0, -topPx);
    for (const p of job.placements) drawPlacement(ctx, p, k);
    return new Promise((resolve) => {
      out.toBlob(async (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        const bytes = setPngDpi(new Uint8Array(await blob.arrayBuffer()), dpi);
        resolve({ blob: new Blob([bytes], { type: 'image/png' }), dpi });
      }, 'image/png');
    });
  }

  let exporting = false;
  async function exportJobs(jobs: ExportJob[], btn: HTMLButtonElement): Promise<void> {
    if (!jobs.length || exporting) return;
    exporting = true;
    exportBtn.disabled = true;
    exportPartsBtn.disabled = true;
    let lowDpi = 0;
    let failed = false;
    try {
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i];
        const prefix = jobs.length > 1 ? `${i + 1} de ${jobs.length}: ` : 'Exportando… ';
        btn.textContent = `${prefix}0%`;
        const res = canStreamPng
          ? await jobBlobStreamed(job, (done) => {
              btn.textContent = `${prefix}${Math.round(done * 100)}%`;
            })
          : await jobBlobCanvas(job);
        if (!res) {
          failed = true;
          break;
        }
        if (res.dpi < exportDpi() - 0.5) lowDpi = Math.round(res.dpi);
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement('a');
        a.download = `dtf-${fmtEs(job.width)}x${fmtEs(job.length)}cm-${Math.round(res.dpi)}dpi${job.suffix}.png`;
        a.href = url;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        // pausa entre descargas: los navegadores descartan clics encadenados
        if (i < jobs.length - 1) await new Promise((r) => setTimeout(r, 400));
      }
    } catch {
      failed = true;
    } finally {
      exporting = false;
      exportBtn.disabled = !result.sheets.length;
      renderExportButtons();
    }
    if (failed) {
      alert('No se pudo generar el PNG: es demasiado grande para este navegador. Probá bajarlo por partes.');
    } else if (lowDpi) {
      alert(
        `El archivo es demasiado grande para exportarlo a resolución completa en este navegador: salió al mismo tamaño pero a ${lowDpi} DPI. ` +
          `Bajándolo por partes se mantiene la resolución completa.`,
      );
    }
  }

  exportBtn.addEventListener('click', () => {
    if (result.sheets.length) void exportJobs([joinedJob()], exportBtn);
  });
  exportPartsBtn.addEventListener('click', () => {
    if (!partCount()) return;
    const cut = crossingPieces();
    if (
      cut > 0 &&
      !confirm(
        `${cut} pieza${cut === 1 ? ' queda cortada' : 's quedan cortadas'} entre dos ${partWord()}s al separar los archivos.\n\n` +
          `Para que ninguna cruce, cancelá y activá "Cada tramo por separado". ¿Descargar igual?`,
      )
    ) {
      return;
    }
    void exportJobs(partJobs(), exportPartsBtn);
  });

  // ====================== responsive / cleanup ======================
  const exportActions = app.querySelector<HTMLElement>('#export-actions')!;
  const topbarActions = app.querySelector<HTMLElement>('.topbar-actions')!;
  const mobileSlot = app.querySelector<HTMLElement>('#mobile-actions-slot')!;
  const mobileMq = window.matchMedia('(max-width: 760px)');
  function placeExportActions(): void {
    if (mobileMq.matches) mobileSlot.appendChild(exportActions);
    else topbarActions.appendChild(exportActions);
  }
  placeExportActions();
  mobileMq.addEventListener('change', placeExportActions);

  const onResize = () => renderSheets();
  window.addEventListener('resize', onResize);

  return () => {
    disposed = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (improveTimer != null) clearTimeout(improveTimer);
    window.removeEventListener('resize', onResize);
    mobileMq.removeEventListener('change', placeExportActions);
    for (const d of designs) URL.revokeObjectURL(d.url);
  };
}
