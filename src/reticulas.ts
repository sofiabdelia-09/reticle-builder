import { buildControls, type FieldErrors } from './controls.ts';
import { describeGrid, pageDimsMM, validateGrid } from './grid.ts';
import type { GridPreset } from './gridpresets.ts';
import {
  applyPreset, cloneDoc, decodeDoc, defaultDoc, encodeDoc, parseJSON, serializeDoc, toConfig,
  type GridDoc,
} from './reticulasdoc.ts';
import { PRINT_DPI, pngSize, renderPDF, renderPNG } from './reticulasexport.ts';
import { createMenu, type MenuItem } from './reticulasmenu.ts';
import { buildExportSVG, buildPreview, sheetFrame, spotAt, type Spot } from './reticulaspages.ts';
import { createViewer } from './reticulasview.ts';
import { getRouteParams, setRouteParams } from './route.ts';
import { buildLayers } from './svg.ts';
import { fromMM, orientationApplies } from './types.ts';
import { alertDialog } from './ui/dialog.ts';
import { el } from './ui/dom.ts';
import { downloadBlob, safeFileName } from './ui/download.ts';
import { mountShell } from './ui/shell.ts';
import { toast } from './ui/toast.ts';

const STORAGE_KEY = 'dt-reticulas';
/** Parámetro del link compartido: `#/reticulas?g=…`. */
const LINK_PARAM = 'g';

function loadSaved(): GridDoc {
  try {
    return parseJSON(localStorage.getItem(STORAGE_KEY)) ?? defaultDoc();
  } catch {
    return defaultDoc(); // sin permiso para leer el almacenamiento
  }
}

// ------------------------------------------------------------- textos ----

function formatter(doc: GridDoc): { num: (mm: number) => string; size: (w: number, h: number) => string } {
  const digits = doc.unit === 'cm' || doc.unit === 'in' ? 2 : 1;
  const num = (mm: number): string => String(Number(fromMM(mm, doc.unit).toFixed(digits))).replace('.', ',');
  return { num, size: (w, h) => `${num(w)} × ${num(h)} ${doc.unit}` };
}

/** Pares [nombre, valor] para la barra de información. */
function infoOf(doc: GridDoc): Array<[string, string]> {
  const { size } = formatter(doc);
  const cfg = toConfig(doc);
  const d = describeGrid(cfg);
  const f = sheetFrame(cfg, doc.spread);
  const info: Array<[string, string]> = [['Página', size(d.pageW, d.pageH)]];
  if (doc.spread) info.push(['Pliego', size(f.trimW, f.trimH)]);
  if (f.pad > 0) info.push(['Archivo', size(f.w, f.h)]);
  if (d.valid) {
    const square = d.type === 'cuadricula';
    info.push([square ? 'Celda' : 'Módulo', size(d.moduleW, d.moduleH)]);
    info.push([square ? 'Celdas' : 'Grilla', `${d.columns} × ${d.rows}`]);
  }
  return info;
}

/** `reticula-A4-vertical-12x1`, `cuadricula-800x600px-10x10px`… sin extensión. */
function fileName(doc: GridDoc): string {
  const u = doc.unit;
  const num = (mm: number): number => Math.round(fromMM(mm, u) * 1000) / 1000;
  const { w, h } = pageDimsMM(toConfig(doc));
  const page =
    doc.pageSize === 'Personalizada'
      ? `${num(w)}x${num(h)}${u}`
      : doc.pageSize.replace('×', 'x') + (orientationApplies(doc.pageSize) ? `-${doc.orientation}` : '');
  const grid =
    doc.gridType === 'modular'
      ? `${doc.columns}x${doc.rows}`
      : `${num(doc.mm.cellWidth)}x${num(doc.mm.cellHeight)}${u}`;
  const kind = doc.gridType === 'modular' ? 'reticula' : 'cuadricula';
  return safeFileName(`${kind}-${page}-${grid}${doc.spread ? '-doble' : ''}`, 'reticula');
}

// --------------------------------------------------------------- vista ----

export function mountReticulas(app: HTMLElement): () => void {
  const linkText = getRouteParams().get(LINK_PARAM);
  const shared = linkText === null ? null : decodeDoc(linkText);
  const doc = shared ?? loadSaved();
  let alive = true;

  const shell = mountShell(app, {
    toolId: 'reticulas',
    leftPanel: 'Página y márgenes',
    actions: [
      { id: 'reset', label: 'Restablecer', icon: 'restart', variant: 'ghost', iconOnly: true, title: 'Volver a los valores iniciales', onClick: reset },
      { id: 'share', label: 'Copiar link', icon: 'link', title: 'Copiar un link que abre esta retícula', onClick: () => void share() },
      { id: 'export', label: 'Exportar', icon: 'download', variant: 'primary', onClick: () => menu.toggle() },
    ],
  });
  const exportBtn = shell.action('export');
  const menu = createMenu(exportBtn, 'Exportar', exportItems);

  const canvas = el('div', 'ui-canvas');
  const info = el('p', 'ui-hud ui-hud--bottom ui-hud--info rt-info');
  const viewer = createViewer({
    spotAt: (x, y) => spotAt(toConfig(doc, 'mm'), doc.spread, x, y),
    describe: describeSpot,
    bottomInset: () => info.offsetHeight + 12,
  });
  canvas.append(viewer.el, info);
  const canvasBar = el('div', 'rt-layers');
  shell.stage.append(canvasBar, canvas);

  // ---- guardado ----
  let saveTimer = 0;
  function save(): void {
    clearTimeout(saveTimer);
    saveTimer = 0;
    try {
      localStorage.setItem(STORAGE_KEY, serializeDoc(doc));
    } catch {
      /* sin lugar o sin permiso: se sigue sin guardar */
    }
    // Una retícula abierta por link no pisa la guardada hasta que se la toca.
    // Desde ahí manda lo guardado: con el link en la URL, recargar la desharía.
    if (alive) setRouteParams({ [LINK_PARAM]: null });
  }
  function scheduleSave(): void {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(save, 250);
  }
  const flushSave = (): void => {
    if (saveTimer) save();
  };
  window.addEventListener('pagehide', flushSave);

  // ---- render ----
  let exporting = false;
  let valid = true;

  function describeSpot(spot: Spot): string {
    const { num, size } = formatter(doc);
    const { w, h } = spot.rect;
    const text = spot.dims === 'both' ? size(w, h) : `${num(spot.dims === 'w' ? w : h)} ${doc.unit}`;
    return `${spot.label} · ${text}`;
  }

  function render(): void {
    const cfg = toConfig(doc);
    const report = validateGrid(cfg);
    valid = report.ok;
    const errors: FieldErrors = {};
    for (const e of report.errors) errors[e.field] ??= e.message;
    controls.refresh(errors);

    const items = infoOf(doc);
    info.replaceChildren(
      ...items.map(([name, value]) => {
        const item = el('span', undefined, `${name} `);
        item.append(el('b', undefined, value));
        return item;
      }),
    );
    const problem = report.errors[0]?.message;
    if (problem) info.append(el('span', 'rt-invalid', problem));
    else {
      const { warnings } = describeGrid(cfg);
      if (!buildLayers(cfg, true).layers.length) warnings.push('Todas las capas están ocultas: el archivo saldría vacío');
      for (const w of warnings) info.append(el('span', 'rt-warning', w));
    }

    const frame = sheetFrame(cfg, doc.spread);
    viewer.setContent(
      buildPreview(toConfig(doc, 'mm'), doc.spread),
      { x: -frame.pad, y: -frame.pad, w: frame.w, h: frame.h },
      doc.unit,
      `Vista previa. ${items.map(([n, v]) => `${n} ${v}`).join(', ')}. ${problem ?? ''}`.trim(),
    );
    updateExport();
  }

  function updateExport(): void {
    exportBtn.disabled = !valid || exporting;
    exportBtn.title = valid ? '' : 'Corregí la retícula para poder exportarla';
  }

  let closeUndo: (() => void) | null = null; // cierra el aviso con "Deshacer"
  function replaceDoc(next: GridDoc): void {
    // el panel tiene la referencia a `doc`: se pisa el contenido, no el objeto
    Object.assign(doc, cloneDoc(next));
    controls.sync();
    render();
    save();
  }
  function replaceWithUndo(next: GridDoc, message: string): void {
    const before = cloneDoc(doc);
    replaceDoc(next);
    closeUndo?.();
    closeUndo = toast(message, { action: { label: 'Deshacer', onClick: () => replaceDoc(before) } });
  }

  const controls = buildControls({ left: shell.left!.panel, right: shell.panel, canvasBar }, doc, {
    onChange: () => {
      render();
      scheduleSave();
    },
    onPreset: (preset: GridPreset) =>
      replaceWithUndo(applyPreset(doc, preset), `Plantilla “${preset.name}” aplicada.`),
  });
  shell.left!.onFold(controls.setFolded);
  render();

  function reset(): void {
    replaceWithUndo(defaultDoc(), 'Volviste a los valores iniciales.');
  }

  if (shared) {
    closeUndo = toast('Abriste una retícula compartida. Si la cambiás, reemplaza a la que tenías guardada.', {
      duration: 9000,
      action: { label: 'Volver a la mía', onClick: () => replaceDoc(loadSaved()) },
    });
  } else if (linkText !== null) {
    setRouteParams({ [LINK_PARAM]: null });
    toast('El link no trae una retícula válida.', { kind: 'error' });
  }

  // ---- compartir y exportar ----
  async function copy(text: string, done: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      toast(done, { kind: 'ok' });
    } catch {
      toast('El navegador no dejó copiar al portapapeles.', { kind: 'error' });
    }
  }

  function share(): Promise<void> {
    const url = `${location.href.split('#')[0]}#/reticulas?${LINK_PARAM}=${encodeDoc(doc)}`;
    return copy(url, 'Link copiado: abre esta misma retícula.');
  }

  function exportItems(): MenuItem[] {
    const cfg = toConfig(doc);
    const { size } = formatter(doc);
    const f = sheetFrame(cfg, doc.spread);
    const png = pngSize(cfg, doc.spread);
    const pixels = `${png.w} × ${png.h} px`;
    return [
      { icon: 'download', label: 'SVG', detail: `Vectorial, con capas · ${size(f.w, f.h)}`, onClick: exportSVG },
      { icon: 'image', label: 'PNG', detail: png.dpi ? `${pixels} · ${PRINT_DPI} DPI` : pixels, onClick: () => void exportPNG() },
      {
        icon: 'file',
        label: 'PDF',
        detail: doc.spread ? 'A tamaño real · un zip con las dos páginas' : `A tamaño real, con capas · ${size(f.w, f.h)}`,
        onClick: () => void exportPDF(),
      },
      {
        icon: 'copy',
        label: 'Copiar para Figma',
        detail: 'El SVG al portapapeles: se pega como vector',
        onClick: () => void copy(buildExportSVG(toConfig(doc), doc.spread), 'SVG copiado: pegalo en Figma.'),
      },
    ];
  }

  function exportSVG(): void {
    const svg = buildExportSVG(toConfig(doc), doc.spread);
    downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), `${fileName(doc)}.svg`);
  }

  async function exportPDF(): Promise<void> {
    try {
      const file = await renderPDF(toConfig(doc), doc.spread, fileName(doc));
      if (alive) downloadBlob(file.blob, file.name);
    } catch {
      if (alive) toast('No se pudo generar el PDF.', { kind: 'error' });
    }
  }

  async function exportPNG(): Promise<void> {
    const name = `${fileName(doc)}.png`; // de lo que hay ahora, aunque se siga editando
    exporting = true;
    exportBtn.setLabel('Exportando…');
    updateExport();
    try {
      const blob = await renderPNG(toConfig(doc), doc.spread, (done) => {
        if (!alive) throw new Error('cancelado'); // se fue a otra herramienta
        exportBtn.setLabel(`Exportando… ${Math.round(done * 100)}%`);
      });
      if (alive) downloadBlob(blob, name);
    } catch {
      if (!alive) return;
      void alertDialog({
        title: 'No se pudo generar el PNG',
        text: 'La página puede ser demasiado grande para este navegador. Probá con una más chica o exportá en SVG o PDF.',
        danger: true,
      });
    } finally {
      exporting = false;
      exportBtn.setLabel('Exportar');
      updateExport();
    }
  }

  return () => {
    alive = false; // antes de guardar: la URL ya es la de otra pantalla
    flushSave();
    window.removeEventListener('pagehide', flushSave);
    closeUndo?.();
    menu.destroy();
    controls.destroy();
    viewer.destroy();
    shell.destroy();
  };
}
