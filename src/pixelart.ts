// Generador de Pixel Art: pantalla. El documento y la sesión están en
// pixelartdoc.ts, el lienzo en pixelartview.ts y el panel en pixelartpanel.ts.
import { createColorPicker } from './colorpicker.ts';
import { sendToTool, takeHandoff } from './handoff.ts';
import {
  DEFAULT_PREFS,
  DEFAULT_SETTINGS,
  cleanColors,
  clearEdits,
  composeDoc,
  cropOp,
  editDoc,
  frameDoc,
  guessEdits,
  legacySession,
  lostEdits,
  quantizeOpts,
  readPrefs,
  readSettings,
  rebuildDoc,
  samplesFromGrid,
  sessionFromJSON,
  sessionToJSON,
  type FrameOp,
  type PixelDoc,
  type Prefs,
  type Settings,
} from './pixelartdoc.ts';
import { constrain, drawPoints, drawShape, fillAt, isShape, type DrawOpts, type Tool } from './pixelartdraw.ts';
import { exportPlan, pngBlob, pxText, svgText, type ExportPlan } from './pixelartexport.ts';
import { iconButton } from './pixelarticons.ts';
import { createPixelPanel } from './pixelartpanel.ts';
import { createPixelView } from './pixelartview.ts';
import {
  cornerColor,
  distinctColors,
  parseGridSVG,
  quantizeSamples,
  sampleImage,
  type ImportedSVG,
  type PixelGrid,
  type SampledGrid,
} from './pixelize.ts';
import { interpolateStroke, replaceColor, type MirrorAxis, type Point } from './pixeltools.ts';
import { PALETTES } from './palettes.ts';
import { getTool } from './tools.ts';
import { alertDialog, confirmDialog } from './ui/dialog.ts';
import { el } from './ui/dom.ts';
import { downloadBlob } from './ui/download.ts';
import { createDropzone } from './ui/dropzone.ts';
import { mountShell } from './ui/shell.ts';
import { toast } from './ui/toast.ts';

const CUSTOM_KEY = 'dt-pixelart-palette';
const CONVERTER_KEY = 'dt-palette'; // paleta activa del Conversor de Color
const SESSION_KEY = 'dt-pixelart-session';
const IMAGE_KEY = 'dt-pixelart-image'; // aparte: pesa mucho y cambia poco
const MAX_SAVED_SIDE = 1200; // el pixelado tampoco mira más resolución que esta
const MAX_HISTORY = 50;

// --------------------------------------------------------- almacenamiento ----

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false; // sin lugar o sin permiso
  }
}

function parseJson(text: string | null): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

const loadColors = (key: string): string[] => cleanColors(parseJson(readStored(key)));

// --------------------------------------------------------------- imágenes ----

/** null si el navegador no puede abrirla. */
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? img : null);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function shrink(img: HTMLImageElement): HTMLCanvasElement {
  const r = Math.min(1, MAX_SAVED_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * r));
  c.height = Math.max(1, Math.round(img.naturalHeight * r));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** La imagen original con el mismo encuadre que el dibujo, para comparar. */
function framedOriginal(img: HTMLImageElement, ops: FrameOp[]): HTMLCanvasElement {
  return ops.reduce((src, op) => {
    const { width: w, height: h } = src;
    const c = document.createElement('canvas');
    c.width = op.t === 'crop' ? Math.max(1, Math.round(op.w * w)) : w;
    c.height = op.t === 'crop' ? Math.max(1, Math.round(op.h * h)) : h;
    const ctx = c.getContext('2d')!;
    if (op.t === 'crop') ctx.drawImage(src, -op.x * w, -op.y * h);
    else if (op.t === 'flip') {
      if (op.axis === 'x') ctx.setTransform(-1, 0, 0, 1, w, 0);
      else ctx.setTransform(1, 0, 0, -1, 0, h);
      ctx.drawImage(src, 0, 0);
    } else {
      const wrap = (v: number, n: number): number => (((v * n) % n) + n) % n;
      const [x, y] = [wrap(op.dx, w), wrap(op.dy, h)];
      for (const ox of [x, x - w]) for (const oy of [y, y - h]) ctx.drawImage(src, ox, oy);
    }
    return c;
  }, shrink(img));
}

// --------------------------------------------------------------- pantalla ----

const TOOLS: Array<{ id: Tool; icon: Parameters<typeof iconButton>[0]; label: string; key: string }> = [
  { id: 'brush', icon: 'brush', label: 'Pincel', key: 'B' },
  { id: 'eraser', icon: 'eraser', label: 'Goma', key: 'E' },
  { id: 'bucket', icon: 'bucket', label: 'Balde', key: 'G' },
  { id: 'picker', icon: 'pipette', label: 'Cuentagotas', key: 'I' },
  { id: 'line', icon: 'line', label: 'Línea', key: 'L' },
  { id: 'rect', icon: 'rect', label: 'Rectángulo', key: 'R' },
  { id: 'ellipse', icon: 'ellipse', label: 'Elipse', key: 'O' },
  { id: 'hand', icon: 'hand', label: 'Mover la vista', key: 'H' },
];

export function mountPixelArt(app: HTMLElement): () => void {
  let alive = true;

  // Los avisos con acción tocan el estado: se cierran al salir de la pantalla.
  const closers: Array<() => void> = [];
  const offer = (text: string, label: string, onClick: () => void, kind?: 'ok'): void =>
    void closers.push(toast(text, { kind, action: { label, onClick } }));

  // ---- estado ----
  let settings: Settings = { ...DEFAULT_SETTINGS, customPalette: loadColors(CUSTOM_KEY) };
  let prefs: Prefs = { ...DEFAULT_PREFS };
  let doc: PixelDoc | null = null;
  let img: HTMLImageElement | null = null;
  let imageId: string | null = null;
  let source: PixelGrid | null = null; // grilla de partida cuando no hay imagen
  let tool: Tool = 'brush';
  let isolate: string | null = null;
  let comparing = false;
  let spaceDown = false;

  const shell = mountShell(app, {
    toolId: 'pixel',
    actions: [
      { id: 'png', label: 'Exportar PNG', icon: 'image', disabled: true, onClick: exportPNG },
      { id: 'svg', label: 'Exportar SVG', icon: 'download', variant: 'primary', disabled: true, onClick: exportSVG },
    ],
    onStageResize: () => view.layout(),
  });
  shell.stage.classList.add('px-stage');

  // ================================================== lienzo y controles ====
  const frame = el('div', 'ui-canvas');
  const drop = createDropzone({
    title: 'Convertí una imagen en pixel art',
    text: 'Arrastrala acá o elegila. También podés reabrir un SVG exportado. Nada se sube: todo queda en tu computadora.',
    buttonLabel: 'Elegir imagen',
    accept: 'image/*,.svg',
    target: frame,
    onFiles: ([file]) => void openFile(file),
    onReject: () => toast('Ese archivo no es una imagen.', { kind: 'error' }),
  });

  const svgInput = el('input', 'ui-sr');
  svgInput.type = 'file';
  svgInput.accept = '.svg,image/svg+xml';
  svgInput.tabIndex = -1;
  svgInput.setAttribute('aria-hidden', 'true');
  svgInput.addEventListener('change', () => {
    const file = svgInput.files?.[0];
    svgInput.value = '';
    if (file) void openFile(file, true);
  });

  const isPhone = window.matchMedia('(max-width: 760px)');
  const view = createPixelView({
    insets: () =>
      isPhone.matches
        ? { top: history.offsetHeight + 20, right: 8, bottom: 8, left: 8 }
        : { top: history.offsetHeight + 24, right: 24, bottom: info.offsetHeight + 28, left: tools.offsetWidth + 28 },
    panning: () => tool === 'hand' || spaceDown,
    onStart: startStroke,
    onMove: moveStroke,
    onEnd: endStroke,
    onCancel: cancelStroke,
    onZoom: (z) => fitBtn.setLabel(`${Math.round(z * 100)}%`),
  });

  // ---- barra de dibujo ----
  const tools = el('div', 'ui-hud px-tools');
  tools.setAttribute('role', 'toolbar');
  tools.setAttribute('aria-label', 'Herramientas de dibujo');
  const brushPicker = createColorPicker({
    getColor: () => prefs.brush,
    getAlpha: () => 1,
    hasAlpha: false,
    onChange: (hex) => {
      shownBrush = hex.toUpperCase();
      setPrefs({ brush: shownBrush });
    },
  });
  let shownBrush = prefs.brush;
  brushPicker.swatch.title = 'Color del pincel';
  brushPicker.swatch.setAttribute('aria-label', 'Color del pincel');
  const toolBtns = TOOLS.map((t) => ({ id: t.id, b: iconButton(t.icon, t.label, () => setTool(t.id), t.key) }));
  const mirrorBtn = iconButton('symmetryX', 'Dibujar en espejo', () => setPrefs({ symmetryX: !prefs.symmetryX }), 'M');
  tools.append(brushPicker.swatch, ...toolBtns.map((t) => t.b), el('span', 'px-sep'), mirrorBtn);

  // ---- historial y vista ----
  const history = el('div', 'ui-hud ui-hud--tl');
  const undoBtn = iconButton('undo', 'Deshacer', undo, 'Ctrl+Z');
  const redoBtn = iconButton('redo', 'Rehacer', redo, 'Ctrl+Shift+Z');
  history.append(undoBtn, redoBtn);

  const viewHud = el('div', 'ui-hud ui-hud--tr');
  const zoomOut = iconButton('minus', 'Alejar', () => view.zoomBy(1 / 1.4), '-');
  const zoomIn = iconButton('plus', 'Acercar', () => view.zoomBy(1.4), '+');
  zoomOut.classList.add('px-zoom-step');
  zoomIn.classList.add('px-zoom-step');
  const fitBtn = iconButton('fit', '100%', () => view.fit());
  fitBtn.className = 'ui-btn ui-btn--ghost px-zoom-value';
  fitBtn.querySelector('svg')!.remove();
  fitBtn.querySelector('span')!.className = 'ui-btn-label';
  fitBtn.title = 'Ver la imagen entera (0)';
  const linesBtn = iconButton('grid', 'Mostrar la grilla', () => setPrefs({ showGrid: !prefs.showGrid }), 'Q');
  const compareBtn = iconButton('eye', 'Ver la imagen original', () => setComparing(!comparing), 'C');
  viewHud.append(zoomOut, fitBtn, zoomIn, linesBtn, compareBtn);

  const info = el('p', 'ui-hud ui-hud--bottom ui-hud--info px-info');
  frame.append(view.el, drop.el, history, viewHud, info);
  shell.stage.append(frame, tools, svgInput);

  const panel = createPixelPanel({
    settings: () => settings,
    prefs: () => prefs,
    doc: () => doc,
    hasImage: () => !!img,
    isolate: () => isolate,
    converterPalette: () => loadColors(CONVERTER_KEY),
    activePalette: () => paletteOf(settings),
    change,
    setPrefs,
    setIsolate(hex) {
      isolate = hex;
      refresh();
    },
    openImage: () => drop.open(),
    openSVG: () => svgInput.click(),
    cornerBackground() {
      if (img) change({ bgColor: cornerColor(img), removeBg: true });
    },
    replaceIsolated(to) {
      if (!doc || !isolate) return;
      const from = isolate;
      if (to === 'brush') isolate = prefs.brush;
      commit(replaceColor(doc.grid, from, to === 'brush' ? prefs.brush : null));
    },
    frame: applyFrame,
    shift(dx, dy) {
      if (doc) applyFrame({ t: 'shift', dx: dx / doc.grid.cols, dy: dy / doc.grid.rows });
    },
    crop() {
      const op = doc && cropOp(doc.grid);
      if (op) applyFrame(op);
      else toast('No hay bordes transparentes para recortar.');
    },
    discardEdits() {
      if (!doc?.edits.size) return;
      pushHistory();
      doc = clearEdits(doc);
      refresh();
      offer('Se descartaron los retoques.', 'Deshacer', undo);
    },
    exportPNG,
    exportSVG,
    copyPNG: () => void copyPNG(),
    sendToDtf: () => void sendToDtf(),
  });
  shell.panel.append(panel.el);

  // ============================================================= dibujo ====
  function paletteOf(s: Settings): string[] | null {
    const list =
      s.paletteId === 'custom'
        ? s.customPalette
        : s.paletteId === 'cc'
          ? loadColors(CONVERTER_KEY)
          : (PALETTES.find((p) => p.id === s.paletteId)?.colors ?? []);
    return list.length ? list : null;
  }

  // El muestreo de la imagen es lo caro: si sólo cambian los colores se reusa.
  let samples: { from: unknown; key: string; data: SampledGrid } | null = null;
  function pixelate(s: Settings): PixelGrid {
    const from = img ?? source!;
    const key = img
      ? [s.cols, s.alphaThreshold, ...(s.removeBg ? [s.bgColor, s.bgTolerance, s.bgMode] : [])].join('|')
      : '';
    if (!samples || samples.from !== from || samples.key !== key) {
      const data = img
        ? sampleImage(img, s.cols, {
            alphaThreshold: s.alphaThreshold,
            bg: s.removeBg ? s.bgColor : null,
            bgTolerance: s.bgTolerance,
            bgMode: s.bgMode,
          })
        : samplesFromGrid(source!);
      samples = { from, key, data };
    }
    return quantizeSamples(samples.data, quantizeOpts(s, paletteOf(s)));
  }

  /** Pone la pantalla al día con el documento. */
  function refresh(): void {
    stroke = null;
    const has = !!doc;
    drop.el.hidden = has;
    for (const e of [view.el, history, viewHud, info, tools]) e.hidden = !has;
    shell.action('png').disabled = !has;
    shell.action('svg').disabled = !has;
    if (doc) {
      if (isolate && !doc.grid.cells.includes(isolate)) isolate = null;
      view.draw(doc.grid, isolate);
      const { cols, rows } = doc.grid;
      const items: Array<[string, string | number]> = [
        ['Grilla', `${cols} × ${rows}`],
        ['Colores', distinctColors(doc.grid).length],
      ];
      if (doc.edits.size) items.push(['Retoques', doc.edits.size]);
      info.replaceChildren(
        ...items.map(([name, value]) => {
          const item = el('span', undefined, `${name} `);
          item.append(el('b', undefined, String(value)));
          return item;
        }),
      );
      view.layout();
    }
    undoBtn.disabled = !undoStack.length;
    redoBtn.disabled = !redoStack.length;
    if (comparing) showOriginal();
    syncControls();
    scheduleSave();
  }

  function syncControls(): void {
    for (const t of toolBtns) t.b.setAttribute('aria-pressed', String(t.id === tool));
    mirrorBtn.setAttribute('aria-pressed', String(prefs.symmetryX));
    linesBtn.setAttribute('aria-pressed', String(prefs.showGrid));
    compareBtn.setAttribute('aria-pressed', String(comparing));
    compareBtn.disabled = !img;
    if (shownBrush !== prefs.brush) {
      shownBrush = prefs.brush;
      brushPicker.sync();
    }
    view.setGridLines(prefs.showGrid);
    view.setCursorSize(tool === 'brush' || tool === 'eraser' || tool === 'line' ? prefs.brushSize : 1);
    view.el.classList.toggle('is-hand', tool === 'hand' || spaceDown);
    panel.sync();
  }

  function setTool(t: Tool): void {
    tool = t;
    syncControls();
  }

  function setPrefs(patch: Partial<Prefs>): void {
    prefs = { ...prefs, ...patch };
    if (patch.brush && tool === 'eraser') tool = 'brush'; // elegir un color es querer pintar
    syncControls();
    scheduleSave();
  }

  let framed: { img: HTMLImageElement; ops: FrameOp[]; canvas: HTMLCanvasElement } | null = null;
  function showOriginal(): void {
    if (!comparing || !img || !doc) {
      view.setOverlay(null);
      return;
    }
    if (framed?.img !== img || framed.ops !== doc.ops) framed = { img, ops: doc.ops, canvas: framedOriginal(img, doc.ops) };
    view.setOverlay(framed.canvas);
  }
  function setComparing(on: boolean): void {
    comparing = on && !!img;
    showOriginal();
    syncControls();
  }

  // ========================================================== historial ====
  let undoStack: PixelDoc[] = [];
  let redoStack: PixelDoc[] = [];

  function pushHistory(): void {
    if (!doc) return;
    undoStack.push(doc);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
  }

  function travel(from: PixelDoc[], to: PixelDoc[]): void {
    if (!doc || stroke || !from.length) return;
    gesture = null;
    to.push(doc);
    doc = from.pop()!;
    useSettings(doc.settings);
    refresh();
  }
  function undo(): void {
    travel(undoStack, redoStack);
  }
  function redo(): void {
    travel(redoStack, undoStack);
  }

  function useSettings(next: Settings): void {
    if (next.customPalette.join() !== settings.customPalette.join()) store(CUSTOM_KEY, JSON.stringify(next.customPalette));
    settings = next;
  }

  // ============================================================ ajustes ====
  let gesture: string | null = null; // arrastre en curso: una sola entrada de historial
  let resized = false; // cambió la resolución y falta avisar de los retoques

  function change(patch: Partial<Settings>, key?: string, final = false): void {
    const next = { ...settings, ...patch };
    const changed = (Object.keys(patch) as Array<keyof Settings>).some((k) => String(next[k]) !== String(settings[k]));
    if (changed) {
      if (!key || gesture !== key) pushHistory();
      gesture = key ?? null;
      if (next.cols !== settings.cols) resized = true;
      useSettings(next);
      if (doc) doc = rebuildDoc(doc, settings, pixelate(settings));
      const pal = 'paletteId' in patch ? paletteOf(settings) : null;
      if (pal && !pal.includes(prefs.brush)) prefs = { ...prefs, brush: pal[0] };
      refresh();
    }
    if (final || !key) endGesture();
  }

  function endGesture(): void {
    gesture = null;
    if (!resized) return;
    resized = false;
    const lost = doc ? lostEdits(doc) : 0;
    if (!lost) return;
    offer(
      `${lost === 1 ? '1 retoque no entró' : `${lost} retoques no entraron`} en esta resolución. Si la volvés a subir, ${lost === 1 ? 'reaparece' : 'reaparecen'}.`,
      'Deshacer',
      undo,
    );
  }
  // El selector de color no avisa cuándo se soltó.
  const endPicker = (): void => {
    if (gesture === 'picker') endGesture();
  };
  window.addEventListener('pointerup', endPicker);
  window.addEventListener('keyup', endPicker);

  function applyFrame(op: FrameOp): void {
    if (!doc) return;
    pushHistory();
    doc = frameDoc(doc, op);
    refresh();
  }

  // ============================================================ trazos ====
  interface Stroke {
    tool: Tool;
    start: Point;
    last: Point;
    now: PixelGrid;
  }
  let stroke: Stroke | null = null;

  const cellOf = (p: Point): Point => ({ x: Math.floor(p.x), y: Math.floor(p.y) });

  function drawOpts(t: Tool): DrawOpts {
    const axes: MirrorAxis[] = [];
    if (prefs.symmetryX) axes.push('x');
    if (prefs.symmetryY) axes.push('y');
    return { color: t === 'eraser' ? null : prefs.brush, size: prefs.brushSize, axes, mask: isolate };
  }

  function commit(after: PixelGrid): void {
    if (!doc) return;
    const next = editDoc(doc, after);
    if (next !== doc) {
      pushHistory();
      doc = next;
    }
    refresh();
  }

  function pickAt(at: Point): void {
    if (!doc) return;
    const { x, y } = cellOf(at);
    if (x < 0 || y < 0 || x >= doc.grid.cols || y >= doc.grid.rows) return;
    const hex = doc.grid.cells[y * doc.grid.cols + x];
    if (hex && hex !== prefs.brush) setPrefs({ brush: hex });
  }

  function startStroke(at: Point, ev: PointerEvent): void {
    if (!doc) return;
    if (comparing) setComparing(false);
    stroke = { tool: ev.altKey ? 'picker' : tool, start: at, last: at, now: doc.grid };
    moveStroke(at, ev);
  }

  function moveStroke(at: Point, ev: PointerEvent): void {
    if (!stroke || !doc) return;
    const t = stroke.tool;
    if (t === 'picker') pickAt(at);
    else if (t === 'brush' || t === 'eraser') {
      stroke.now = drawPoints(stroke.now, interpolateStroke(stroke.last, at), drawOpts(t));
    } else if (isShape(t)) {
      const a = cellOf(stroke.start);
      const b = ev.shiftKey ? constrain(t, a, cellOf(at)) : cellOf(at);
      stroke.now = drawShape(doc.grid, t, a, b, drawOpts(t), prefs.fillShapes);
    }
    stroke.last = at;
    if (stroke.now !== doc.grid) view.draw(stroke.now, isolate);
  }

  function endStroke(): void {
    if (!stroke || !doc) return;
    const { tool: t, start, now } = stroke;
    stroke = null;
    if (t === 'picker') {
      if (tool === 'picker') setTool('brush');
    } else if (t === 'bucket') {
      // Al soltar, no al apoyar: así un pellizco no pinta nada.
      commit(fillAt(doc.grid, cellOf(start), drawOpts(t), prefs.contiguous));
    } else commit(now);
  }

  function cancelStroke(): void {
    stroke = null;
    if (doc) view.draw(doc.grid, isolate);
  }

  // =========================================================== archivos ====
  let loadSeq = 0; // si se abre otro archivo mientras uno carga, gana el último

  function open(next: { doc: PixelDoc; img: HTMLImageElement | null; source: PixelGrid | null }): void {
    ({ doc, img, source } = next);
    useSettings(next.doc.settings);
    undoStack = [];
    redoStack = [];
    gesture = null;
    isolate = null;
    comparing = false;
    view.setOverlay(null);
    refresh();
    view.fit();
  }

  /** Pregunta antes de pisar trabajo que no se puede recuperar. */
  async function mayReplace(): Promise<boolean> {
    const edits = doc?.edits.size ?? 0;
    if (!doc || (!edits && img)) return true;
    return confirmDialog({
      title: '¿Reemplazar el dibujo?',
      text: edits
        ? `Se ${edits === 1 ? 'pierde 1 retoque' : `pierden ${edits} retoques`} a mano. No se puede deshacer.`
        : 'El dibujo importado se pierde si no lo exportaste. No se puede deshacer.',
      okLabel: 'Reemplazar',
      danger: true,
    });
  }

  async function openFile(file: File, onlyGrid = false): Promise<void> {
    const seq = ++loadSeq;
    const current = (): boolean => alive && seq === loadSeq;
    if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
      const text = await file.text().catch(() => '');
      if (!current()) return;
      const res = parseGridSVG(text);
      if (res.ok) {
        if ((await mayReplace()) && current()) importGrid(res);
        return;
      }
      if (onlyGrid) {
        void alertDialog({ title: 'No se pudo importar el SVG', text: res.error, danger: true });
        return;
      }
      // Un SVG cualquiera también sirve como imagen de partida.
      const asImage = await confirmDialog({
        title: 'Este SVG no es una grilla',
        text: `${res.error}\n\n¿Querés pixelarlo como si fuera una imagen?`,
        okLabel: 'Pixelar',
      });
      if (!asImage || !current()) return;
    }
    const url = URL.createObjectURL(file);
    const image = await loadImage(url);
    if (current() && !image) {
      void alertDialog({
        title: 'No se pudo abrir la imagen',
        text: 'El navegador no reconoce este formato o el archivo está dañado. Probá con un PNG o un JPG.',
        danger: true,
      });
    }
    if (image && current() && (await mayReplace()) && current()) openImage(image);
    URL.revokeObjectURL(url);
  }

  function openImage(image: HTMLImageElement): void {
    img = image;
    source = null;
    const s = { ...settings, bgColor: cornerColor(image) };
    open({ doc: composeDoc(s, pixelate(s), []), img: image, source: null });
    storeImage(image);
  }

  function importGrid({ grid, config }: ImportedSVG): void {
    const mine = settings.customPalette;
    // Los SVG viejos no guardan la métrica: comparaban en RGB.
    const s = config ? readSettings(config, { ...DEFAULT_SETTINGS, customPalette: mine, metric: 'rgb' }) : settings;
    if (config) prefs = readPrefs(config, prefs);
    dropStoredImage();
    imageId = null;
    open({ doc: composeDoc(s, grid, []), img: null, source: grid });
    if (mine.length && s.customPalette.join() !== mine.join()) {
      offer('El SVG trajo su propia paleta personalizada.', 'Recuperar la mía', () => change({ customPalette: mine }));
    }
  }

  // ============================================================= sesión ====
  let saveTimer = 0;
  function scheduleSave(): void {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(save, 500);
  }
  function save(): void {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!doc) return;
    const write = (): boolean => store(SESSION_KEY, JSON.stringify(sessionToJSON({ doc: doc!, prefs, source, imageId })));
    if (write() || !imageId) return;
    // No hay lugar para todo: el dibujo importa más que la imagen.
    dropStoredImage();
    imageId = null;
    write();
  }
  function dropStoredImage(): void {
    try {
      localStorage.removeItem(IMAGE_KEY);
    } catch {
      /* almacenamiento no disponible */
    }
  }
  const flushSave = (): void => {
    if (saveTimer) save();
  };
  window.addEventListener('pagehide', flushSave);

  /** Guarda una copia reducida, que alcanza para volver a pixelar. */
  function storeImage(image: HTMLImageElement): void {
    dropStoredImage();
    imageId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    save(); // antes que la imagen: el dibujo es lo que no se puede perder
    if (store(IMAGE_KEY, `${imageId}\n${shrink(image).toDataURL('image/png')}`)) return;
    imageId = null;
    save();
    toast('La imagen es muy pesada para guardarla. Si recargás, conservás el dibujo pero no vas a poder cambiarle la resolución.', {
      duration: 8000,
    });
  }

  function storedImage(id: string | null): Promise<HTMLImageElement | null> {
    const saved = id ? readStored(IMAGE_KEY) : null;
    return saved?.startsWith(`${id}\ndata:image/`) ? loadImage(saved.slice(id!.length + 1)) : Promise.resolve(null);
  }

  async function restore(): Promise<void> {
    const seq = loadSeq;
    const raw = parseJson(readStored(SESSION_KEY));
    const customPalette = settings.customPalette;
    const saved = sessionFromJSON(raw);
    if (saved) {
      const image = await storedImage(saved.imageId);
      if (!alive || seq !== loadSeq) return;
      prefs = saved.prefs;
      imageId = image ? saved.imageId : null;
      const next = { ...saved.doc, settings: { ...saved.doc.settings, customPalette } };
      if (image) open({ doc: next, img: image, source: null });
      else if (saved.source) open({ doc: next, img: null, source: saved.source });
      // Sin imagen, el punto de partida es la grilla ya encuadrada.
      else open({ doc: { ...next, ops: [] }, img: null, source: next.base });
      return;
    }

    const old = legacySession(raw);
    if (!old) return;
    const image = old.img ? await loadImage(old.img) : null;
    if (!alive || seq !== loadSeq) return;
    prefs = old.prefs;
    const s = { ...old.settings, customPalette };
    img = image;
    if (!image) {
      open({ doc: composeDoc(s, old.grid, []), img: null, source: old.grid });
      return;
    }
    const base = pixelate(s);
    if (base.cols === old.grid.cols && base.rows === old.grid.rows) {
      open({ doc: composeDoc(s, base, [], { cols: base.cols, rows: base.rows, edits: guessEdits(base, old.grid) }), img: image, source: null });
      storeImage(image);
    } else {
      // No coincide con la imagen: vale el dibujo guardado.
      open({ doc: composeDoc(s, old.grid, []), img: null, source: old.grid });
    }
  }

  async function receive(): Promise<void> {
    const pack = await takeHandoff('pixel');
    const colors = cleanColors(pack?.colors);
    if (!alive || !pack || !colors.length) return;
    const { customPalette, paletteId } = settings;
    change({ customPalette: colors, paletteId: 'custom' });
    offer(
      `${colors.length === 1 ? 'Llegó 1 color' : `Llegaron ${colors.length} colores`} de ${getTool(pack.from).name}. ${colors.length === 1 ? 'Es' : 'Son'} tu paleta personalizada.`,
      'Deshacer',
      () => change({ customPalette, paletteId }),
      'ok',
    );
  }

  // ======================================================== exportación ====
  const fileName = (ext: string): string => `pixel-art-${doc!.grid.cols}x${doc!.grid.rows}.${ext}`;

  /** Genera el PNG con las opciones del panel, o avisa por qué no se pudo. */
  function makePNG(): { blob: Blob; plan: ExportPlan } | null {
    if (!doc) return null;
    const plan = exportPlan(doc.grid, prefs);
    try {
      const blob = pngBlob(doc.grid, plan, prefs.pngBg ? prefs.pngBgColor : null);
      if (plan.limited) {
        toast(`El tamaño pedido supera el máximo del navegador: el PNG sale de ${pxText(plan)}.`, { duration: 7000 });
      }
      return { blob, plan };
    } catch (e) {
      void alertDialog({ title: 'No se pudo generar el PNG', text: (e as Error).message, danger: true });
      return null;
    }
  }

  function exportPNG(): void {
    const png = makePNG();
    if (png) downloadBlob(png.blob, fileName('png'));
  }

  function exportSVG(): void {
    if (doc) downloadBlob(new Blob([svgText(doc.grid, settings, prefs)], { type: 'image/svg+xml' }), fileName('svg'));
  }

  async function copyPNG(): Promise<void> {
    const png = makePNG();
    if (!png) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png.blob })]);
      toast('PNG copiado.', { kind: 'ok' });
    } catch {
      toast('El navegador no dejó copiar la imagen. Descargala en su lugar.', { kind: 'error' });
    }
  }

  async function sendToDtf(): Promise<void> {
    const png = makePNG();
    if (!png) return;
    const { widthCm, heightCm } = png.plan;
    await sendToTool('dtf', { from: 'pixel', files: [{ name: fileName('png'), blob: png.blob, widthCm, heightCm }] });
  }

  // ============================================================ teclado ====
  const typing = (t: EventTarget | null): boolean =>
    t instanceof HTMLElement &&
    (t.matches('textarea, select') || (t instanceof HTMLInputElement && !['range', 'checkbox'].includes(t.type)));

  function setSpace(down: boolean): void {
    if (spaceDown === down) return;
    spaceDown = down;
    view.el.classList.toggle('is-hand', tool === 'hand' || down);
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (!doc || typing(ev.target)) return;
    const key = ev.key.toLowerCase();
    if (ev.ctrlKey || ev.metaKey) {
      if (key === 'z') (ev.shiftKey ? redo : undo)();
      else if (key === 'y') redo();
      else return;
      ev.preventDefault();
      return;
    }
    if (ev.altKey) return;
    if (key === ' ') {
      // Con el foco en un botón, la barra lo apretaría: sobre el lienzo mueve la vista.
      if (!view.hovering() && !spaceDown) return;
      ev.preventDefault();
      setSpace(true);
      return;
    }
    const t = TOOLS.find((x) => x.key.toLowerCase() === key);
    if (t) setTool(t.id);
    else if (key === 'm') setPrefs({ symmetryX: !prefs.symmetryX });
    else if (key === 'q') setPrefs({ showGrid: !prefs.showGrid });
    else if (key === 'c') setComparing(!comparing);
    else if (key === '+' || key === '=') view.zoomBy(1.4);
    else if (key === '-') view.zoomBy(1 / 1.4);
    else if (key === '0') view.fit();
  };
  const onKeyUp = (ev: KeyboardEvent): void => {
    if (ev.key !== ' ' || !spaceDown) return;
    ev.preventDefault();
    setSpace(false);
  };
  const onBlur = (): void => setSpace(false);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // ============================================================= inicio ====
  refresh();
  void restore().then(() => (alive ? receive() : undefined));

  return () => {
    alive = false;
    closers.forEach((close) => close());
    flushSave();
    clearTimeout(saveTimer);
    window.removeEventListener('pagehide', flushSave);
    window.removeEventListener('pointerup', endPicker);
    window.removeEventListener('keyup', endPicker);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    brushPicker.destroy();
    panel.destroy();
    view.destroy();
    drop.destroy();
    shell.destroy();
  };
}
