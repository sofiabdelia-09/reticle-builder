// Panel del Generador de Pixel Art: cuatro pestañas armadas con el kit. Lee el
// estado por la API que le pasan y avisa los cambios; no guarda nada propio.
import { PALETTES } from './palettes.ts';
import type { FrameOp, PixelDoc, Prefs, Settings } from './pixelartdoc.ts';
import { MAX_BRUSH, MAX_CELL_PX, MAX_COLS, MIN_COLS, parseHexList } from './pixelartdoc.ts';
import { cmText, exportPlan, PRINT_DPI, pxText } from './pixelartexport.ts';
import { iconButton } from './pixelarticons.ts';
import { distinctColors, type PixelGrid } from './pixelize.ts';
import { MAX_COLORS, MIN_COLORS } from './pixelquant.ts';
import {
  button,
  colorRow,
  columns,
  group,
  hint,
  numberRow,
  rangeRow,
  segmented,
  selectRow,
  swatch,
  tabs,
  toggleRow,
  type ColorField,
} from './ui/controls.ts';
import { el, uid } from './ui/dom.ts';

/** Colores que se listan en "Editar por color": sin reducir puede haber miles. */
const MAX_LISTED = 64;

export interface PanelApi {
  settings(): Settings;
  prefs(): Prefs;
  doc(): PixelDoc | null;
  hasImage(): boolean;
  isolate(): string | null;
  converterPalette(): string[];
  /** Colores de la paleta elegida, o null si no hay. */
  activePalette(): string[] | null;
  /** `gesture`: los cambios seguidos con la misma clave son una sola entrada del
   *  historial, hasta que llega `final` o se suelta el puntero. */
  change(patch: Partial<Settings>, gesture?: string, final?: boolean): void;
  setPrefs(patch: Partial<Prefs>): void;
  setIsolate(hex: string | null): void;
  openImage(): void;
  openSVG(): void;
  cornerBackground(): void;
  replaceIsolated(to: 'brush' | 'erase'): void;
  frame(op: FrameOp): void;
  shift(dx: number, dy: number): void;
  crop(): void;
  discardEdits(): void;
  exportPNG(): void;
  exportSVG(): void;
  copyPNG(): void;
  sendToDtf(): void;
}

export interface PixelPanel {
  el: HTMLElement;
  sync(): void;
  destroy(): void;
}

const percent = (v: number): string => `${v}%`;

/** Lista de muestras que sólo se rearma si cambian los colores (no pierde el foco). */
function swatchList(label: string, onPick: (hex: string) => void) {
  const root = el('div', 'ui-swatches px-swatches');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', label);
  let key = '';
  let items: HTMLButtonElement[] = [];
  return {
    root,
    update(colors: { hex: string; label?: string }[], pressed: string | null): void {
      const next = colors.map((c) => c.hex).join();
      if (next !== key) {
        key = next;
        items = colors.map((c) => swatch({ color: c.hex, pressed: false, onClick: () => onPick(c.hex) }));
        root.replaceChildren(...items);
      }
      colors.forEach((c, i) => {
        items[i].title = c.label ?? c.hex;
        items[i].setAttribute('aria-label', c.label ?? c.hex);
        items[i].setAttribute('aria-pressed', String(c.hex === pressed));
      });
      root.hidden = !colors.length;
    },
  };
}

export function createPixelPanel(api: PanelApi): PixelPanel {
  const syncers: Array<() => void> = [];
  const colorFields: ColorField[] = [];
  const onSync = (fn: () => void): void => void syncers.push(fn);

  // ---- atajos para enlazar un control con su ajuste ----
  const color = (label: string, get: () => string, set: (hex: string) => void): ColorField => {
    let shown = get();
    const row = colorRow({
      label,
      getColor: get,
      onChange: (hex) => {
        shown = hex.toUpperCase();
        set(shown);
      },
    });
    colorFields.push(row);
    onSync(() => {
      // Sincronizar mientras se arrastra le haría perder el tono en los grises.
      if (get() === shown) return;
      shown = get();
      row.sync();
    });
    return row;
  };
  type Keys<T, V> = { [K in keyof T]-?: T[K] extends V ? K : never }[keyof T];
  const settingRange = (key: Keys<Settings, number>, label: string, min: number, max: number, hintText?: string, pct = false) => {
    const k = pct ? 100 : 1;
    const row = rangeRow({
      label,
      hint: hintText,
      min,
      max,
      value: Math.round(api.settings()[key] * k),
      format: pct ? percent : undefined,
      onChange: (v, final) => api.change({ [key]: v / k }, key, final),
    });
    onSync(() => row.setValue(Math.round(api.settings()[key] * k)));
    return row;
  };
  const settingToggle = (key: Keys<Settings, boolean>, label: string, hintText?: string) => {
    const row = toggleRow({ label, hint: hintText, value: api.settings()[key], onChange: (v) => api.change({ [key]: v }) });
    onSync(() => row.setValue(api.settings()[key]));
    return row;
  };
  const prefToggle = (key: Keys<Prefs, boolean>, label: string, hintText?: string) => {
    const row = toggleRow({ label, hint: hintText, value: api.prefs()[key], onChange: (v) => api.setPrefs({ [key]: v }) });
    onSync(() => row.setValue(api.prefs()[key]));
    return row;
  };

  // =========================================================== Imagen ====
  const openBtn = button({ label: 'Elegir imagen', icon: 'upload', onClick: api.openImage });
  const importBtn = button({
    label: 'Importar SVG',
    icon: 'file',
    title: 'Reabrir un SVG exportado, con su grilla y sus ajustes',
    onClick: api.openSVG,
  });
  const files = el('div', 'ui-btn-row');
  files.append(openBtn, importBtn);
  const noImage = hint('Este dibujo no tiene imagen de origen: podés cambiarle los colores, pero no la resolución ni el fondo.');

  const cols = settingRange('cols', 'Resolución (celdas de ancho)', MIN_COLS, MAX_COLS);
  const alpha = settingRange('alphaThreshold', 'Recorte de transparencia', 0, 100, 'Más alto = menos borde semitransparente, sin el halo gris de los PNG.', true);
  const keep = hint('Los retoques a mano se conservan al cambiar estos ajustes.');

  const removeBg = settingToggle('removeBg', 'Quitar fondo liso');
  const bgMode = segmented({
    label: 'Dónde',
    value: api.settings().bgMode,
    options: [
      { value: 'edges', label: 'Sólo alrededor', title: 'Respeta ese color adentro del dibujo' },
      { value: 'global', label: 'En toda la imagen' },
    ],
    onChange: (v) => api.change({ bgMode: v }),
  });
  onSync(() => bgMode.setValue(api.settings().bgMode));
  const bgColor = color('Color de fondo', () => api.settings().bgColor, (hex) => api.change({ bgColor: hex }, 'picker'));
  const bgTolerance = settingRange('bgTolerance', 'Tolerancia', 0, 100, undefined, true);
  const corner = button({ label: 'Tomar color de la esquina', icon: 'pipette', onClick: api.cornerBackground });
  const pixelGroup = group('Pixelado', [cols, alpha, keep]);
  const bgGroup = group('Fondo', [removeBg, bgMode, bgColor, bgTolerance, corner]);
  onSync(() => {
    const [has, doc, s] = [api.hasImage(), api.doc(), api.settings()];
    openBtn.setLabel(has ? 'Cambiar imagen' : 'Elegir imagen');
    noImage.hidden = has || !doc;
    pixelGroup.setDisabled(!has && !!doc);
    bgGroup.setDisabled(!has && !!doc);
    corner.disabled = !has;
    for (const f of [bgMode, bgColor, bgTolerance]) f.hidden = !s.removeBg;
  });

  // ========================================================== Colores ====
  const strip = (colors: string[]): HTMLElement => {
    const s = el('span', 'px-strip');
    s.append(
      ...colors.slice(0, 32).map((c) => {
        const i = el('span');
        i.style.background = c;
        return i;
      }),
    );
    return s;
  };
  const cards = el('div', 'px-palettes');
  cards.setAttribute('role', 'group');
  cards.setAttribute('aria-label', 'Paleta');
  const paletteCard = (id: string, title: string, colors: () => string[], note: string): HTMLElement => {
    const b = el('button', 'ui-card ui-card--action px-palette');
    b.type = 'button';
    b.append(el('span', 'px-palette-name', title));
    let slot: HTMLElement = el('span');
    b.append(slot);
    let key: string | null = null;
    b.addEventListener('click', () => api.change({ paletteId: id }));
    onSync(() => {
      const on = api.settings().paletteId === id;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
      const list = colors();
      if (list.join() === key) return;
      key = list.join();
      const next = list.length ? strip(list) : el('span', 'px-palette-note', note);
      slot.replaceWith(next);
      slot = next;
      b.title = list.length ? `${title}: ${list.length} colores` : title;
    });
    return b;
  };
  cards.append(
    paletteCard('original', 'Original', () => [], 'Sin paleta'),
    paletteCard('custom', 'Personalizada', () => api.settings().customPalette, 'Armala abajo'),
    paletteCard('cc', 'Del Conversor', api.converterPalette, 'Está vacía'),
    ...PALETTES.map((p) => paletteCard(p.id, p.title, () => p.colors, '')),
  );

  // ---- reducir a N colores (sin paleta) ----
  const reduce = settingToggle('reduce', 'Reducir colores', 'Elige solo los que mejor representan la imagen.');
  const maxColors = settingRange('maxColors', 'Cantidad de colores', MIN_COLORS, MAX_COLORS);
  const fixedList = swatchList('Colores fijos: tocá uno para soltarlo', (hex) =>
    api.change({ fixedColors: api.settings().fixedColors.filter((c) => c !== hex) }),
  );
  const fixBtn = button({
    label: 'Fijar el color del pincel',
    icon: 'lock',
    size: 'sm',
    title: 'Ese color queda siempre entre los elegidos',
    onClick: () => api.change({ fixedColors: [...api.settings().fixedColors, api.prefs().brush] }),
  });
  const fixedHint = hint('Colores fijos: siempre están entre los elegidos. Tocá uno para soltarlo.');
  const reduceGroup = group('Cantidad', [reduce, maxColors, fixBtn, fixedHint, fixedList.root]);

  // ---- paleta personalizada ----
  const setCustom = (list: string[]): void => api.change({ customPalette: list });
  const customList = swatchList('Paleta personalizada', (hex) => api.setPrefs({ brush: hex }));
  const customColor = color('Color', () => api.prefs().brush, (hex) => api.setPrefs({ brush: hex }));
  const addBtn = button({
    label: 'Agregar',
    icon: 'plus',
    size: 'sm',
    onClick: () => setCustom([...api.settings().customPalette, api.prefs().brush]),
  });
  const removeBtn = button({
    label: 'Quitar',
    icon: 'minus',
    size: 'sm',
    title: 'Quitar de la paleta el color elegido',
    onClick: () => setCustom(api.settings().customPalette.filter((c) => c !== api.prefs().brush)),
  });
  const clearBtn = button({ label: 'Vaciar', icon: 'trash', size: 'sm', onClick: () => setCustom([]) });
  const customRow = el('div', 'ui-btn-row');
  customRow.append(addBtn, removeBtn, clearBtn);

  const pasteField = el('div', 'ui-field');
  const pasteLabel = el('label', 'ui-label', 'Pegar una lista de HEX');
  const paste = el('textarea', 'ui-textarea ui-mono');
  paste.id = uid('ctl');
  pasteLabel.htmlFor = paste.id;
  paste.placeholder = '#1ABC9C\n#E74C3C';
  paste.spellcheck = false;
  paste.rows = 3;
  const pasteError = el('p', 'ui-field-error', 'No hay ningún HEX válido (por ejemplo, #1ABC9C).');
  pasteError.setAttribute('role', 'alert');
  pasteError.hidden = true;
  paste.addEventListener('input', () => (pasteError.hidden = true));
  pasteField.append(pasteLabel, paste, pasteError);
  const pasteBtn = button({
    label: 'Usar la lista',
    size: 'sm',
    onClick: () => {
      const list = parseHexList(paste.value);
      pasteError.hidden = list.length > 0;
      if (!list.length) return;
      paste.value = '';
      setCustom(list);
      api.setPrefs({ brush: list[0] });
    },
  });
  const fromConverter = button({
    label: 'Sumar los del Conversor',
    size: 'sm',
    onClick: () => setCustom([...new Set([...api.settings().customPalette, ...api.converterPalette()])]),
  });
  const pasteRow = el('div', 'ui-btn-row');
  pasteRow.append(pasteBtn, fromConverter);
  const customGroup = group('Paleta personalizada', [customList.root, customColor, customRow, pasteField, pasteRow]);

  // ---- ajuste fino ----
  const grayscale = settingToggle('grayscale', 'Escala de grises');
  const metric = segmented({
    label: 'Parecido entre colores',
    value: api.settings().metric,
    options: [
      { value: 'oklab', label: 'Como el ojo', title: 'Distancia perceptual (OKLab)' },
      { value: 'rgb', label: 'RGB', title: 'Distancia numérica, la de antes' },
    ],
    onChange: (v) => api.change({ metric: v }),
  });
  onSync(() => metric.setValue(api.settings().metric));
  const dither = selectRow({
    label: 'Tramado',
    value: api.settings().dither,
    options: [
      { value: 'none', label: 'Sin tramado' },
      { value: 'bayer4', label: 'Trama fina (Bayer 4 × 4)' },
      { value: 'bayer8', label: 'Trama suave (Bayer 8 × 8)' },
      { value: 'floyd', label: 'Difuso (Floyd–Steinberg)' },
    ],
    onChange: (v) => api.change({ dither: v }),
  });
  onSync(() => dither.setValue(api.settings().dither));
  const ditherStrength = settingRange('ditherStrength', 'Intensidad del tramado', 0, 100, undefined, true);
  const ditherHint = hint('El tramado mezcla celdas para simular tonos que la paleta no tiene. Necesita una paleta o reducir los colores.');
  const fineGroup = group('Ajuste', [grayscale, metric, dither, ditherStrength, ditherHint]);

  onSync(() => {
    const s = api.settings();
    const pal = api.activePalette();
    const limited = !!pal || s.reduce;
    const { brush } = api.prefs();
    reduceGroup.hidden = !!pal;
    maxColors.hidden = !s.reduce;
    fixBtn.hidden = !s.reduce;
    fixBtn.disabled = s.fixedColors.includes(brush) || s.fixedColors.length >= s.maxColors;
    fixedHint.hidden = !s.reduce || !s.fixedColors.length;
    fixedList.update(s.reduce ? s.fixedColors.map((hex) => ({ hex, label: `Soltar ${hex}` })) : [], null);
    customGroup.hidden = s.paletteId !== 'custom';
    customList.update(s.customPalette.map((hex) => ({ hex })), brush);
    addBtn.disabled = s.customPalette.includes(brush);
    removeBtn.disabled = !s.customPalette.includes(brush);
    clearBtn.disabled = !s.customPalette.length;
    fromConverter.disabled = !api.converterPalette().length;
    metric.hidden = !limited;
    dither.setDisabled(!limited);
    ditherStrength.hidden = !limited || s.dither === 'none';
    ditherHint.hidden = limited;
  });

  // ========================================================== Dibujar ====
  const brushColor = color('Color', () => api.prefs().brush, (hex) => api.setPrefs({ brush: hex }));
  const brushList = swatchList('Colores para pintar', (hex) => api.setPrefs({ brush: hex }));
  const brushSize = rangeRow({
    label: 'Tamaño del pincel',
    min: 1,
    max: MAX_BRUSH,
    value: api.prefs().brushSize,
    format: (v) => (v === 1 ? '1 celda' : `${v} celdas`),
    onChange: (v) => api.setPrefs({ brushSize: v }),
  });
  onSync(() => brushSize.setValue(api.prefs().brushSize));
  const symX = prefToggle('symmetryX', 'Espejo izquierda y derecha');
  const symY = prefToggle('symmetryY', 'Espejo arriba y abajo');
  const fillShapes = prefToggle('fillShapes', 'Formas rellenas');
  const contiguous = prefToggle('contiguous', 'Balde sólo en la zona conectada');

  const layersHint = hint('Elegí un color para aislarlo: el resto se atenúa y sólo se pinta sobre ese color.');
  const layers = swatchList('Colores del dibujo', (hex) => api.setIsolate(api.isolate() === hex ? null : hex));
  const layersMore = hint('');
  const isoRow = el('div', 'ui-btn-row');
  isoRow.append(
    button({ label: 'Cambiar por el del pincel', icon: 'brush', size: 'sm', onClick: () => api.replaceIsolated('brush') }),
    button({ label: 'Borrar este color', icon: 'eraser', size: 'sm', onClick: () => api.replaceIsolated('erase') }),
    button({ label: 'Ver todos', icon: 'eye', size: 'sm', onClick: () => api.setIsolate(null) }),
  );
  const layersGroup = group('Editar por color', [layersHint, layers.root, layersMore, isoRow]);

  const arrow = (label: string, dx: number, dy: number, cls: string) => {
    const b = button({ label, icon: 'chevron', iconOnly: true, onClick: () => api.shift(dx, dy) });
    b.classList.add(cls);
    return b;
  };
  const frameRow = el('div', 'ui-btn-row');
  frameRow.append(
    iconButton('symmetryX', 'Reflejar horizontalmente', () => api.frame({ t: 'flip', axis: 'x' })),
    iconButton('flipY', 'Reflejar verticalmente', () => api.frame({ t: 'flip', axis: 'y' })),
    arrow('Correr a la izquierda', -1, 0, 'px-left'),
    arrow('Correr hacia arriba', 0, -1, 'px-up'),
    arrow('Correr hacia abajo', 0, 1, 'px-down'),
    arrow('Correr a la derecha', 1, 0, 'px-right'),
  );
  const cropBtn = button({ label: 'Recortar al dibujo', icon: 'fit', title: 'Saca los bordes transparentes', onClick: api.crop });
  const frameGroup = group('Encuadre', [frameRow, cropBtn]);

  const discard = button({ label: 'Descartar retoques', icon: 'restart', onClick: api.discardEdits });
  const discardGroup = group('Retoques', [discard]);

  let counted: PixelGrid | null = null;
  let colors: ReturnType<typeof distinctColors> = [];
  onSync(() => {
    const doc = api.doc();
    const { brush } = api.prefs();
    const isolated = api.isolate();
    if (doc && doc.grid !== counted) colors = distinctColors(doc.grid);
    counted = doc?.grid ?? null;
    const pal = api.activePalette() ?? colors.slice(0, 24).map((c) => c.hex);
    brushList.update(pal.map((hex) => ({ hex })), brush);

    const listed = colors.slice(0, MAX_LISTED);
    // el aislado se muestra siempre, aunque no esté entre los más usados
    const extra = colors.find((c) => c.hex === isolated);
    if (extra && !listed.includes(extra)) listed.push(extra);
    layers.update(
      listed.map((c) => ({ hex: c.hex, label: `${c.hex} · ${c.count} ${c.count === 1 ? 'celda' : 'celdas'}` })),
      isolated,
    );
    const rest = colors.length - listed.length;
    layersMore.textContent = `Hay ${rest} colores más. Para verlos todos, elegí una paleta o reducí la cantidad en Colores.`;
    layersMore.hidden = rest <= 0;
    isoRow.hidden = !isolated;
    layersGroup.setDisabled(!doc);
    frameGroup.setDisabled(!doc);
    const n = doc?.edits.size ?? 0;
    discard.setLabel(n ? `Descartar retoques (${n})` : 'Descartar retoques');
    discard.disabled = !n;
  });

  // ========================================================= Exportar ====
  const sizeMode = segmented({
    label: 'Tamaño',
    value: api.prefs().sizeMode,
    options: [
      { value: 'px', label: 'En píxeles' },
      { value: 'cm', label: 'En centímetros' },
    ],
    onChange: (v) => api.setPrefs({ sizeMode: v }),
  });
  const cellPx = numberRow({
    label: 'Lado de cada celda',
    unit: 'px',
    min: 1,
    max: MAX_CELL_PX,
    integer: true,
    value: api.prefs().cellPx,
    onChange: (v) => api.setPrefs({ cellPx: v }),
  });
  const cm = numberRow({
    label: 'Medida',
    unit: 'cm',
    min: 0.5,
    max: 500,
    step: 0.5,
    stack: true,
    value: api.prefs().cm,
    onChange: (v) => api.setPrefs({ cm: v }),
  });
  const cmSide = segmented({
    label: 'Es el',
    value: api.prefs().cmSide,
    options: [
      { value: 'width', label: 'Ancho' },
      { value: 'height', label: 'Alto' },
    ],
    onChange: (v) => api.setPrefs({ cmSide: v }),
  });
  const cmRow = columns(cm, cmSide);
  const result = el('p', 'px-result');
  const limited = hint('', 'warn');
  const sizeGroup = group('Tamaño final', [sizeMode, cellPx, cmRow, result, limited]);

  const pngBg = prefToggle('pngBg', 'Rellenar lo transparente');
  const pngBgColor = color('Color de relleno', () => api.prefs().pngBgColor, (hex) => api.setPrefs({ pngBgColor: hex }));
  const pngRow = el('div', 'ui-btn-row');
  pngRow.append(
    button({ label: 'Descargar PNG', icon: 'image', onClick: api.exportPNG }),
    button({ label: 'Copiar', icon: 'copy', title: 'Copiar el PNG al portapapeles', onClick: api.copyPNG }),
  );
  const pngGroup = group('PNG', [pngBg, pngBgColor, pngRow]);

  const perCell = prefToggle('perCell', 'Un cuadrado por celda', 'Más pesado. Apagado, une las zonas del mismo color.');
  const svgGroup = group('SVG', [perCell, button({ label: 'Descargar SVG', icon: 'download', onClick: api.exportSVG })]);

  const dtfHint = hint('');
  const dtfGroup = group('Imprimir en DTF', [dtfHint, button({ label: 'Enviar a DTF', icon: 'toolDtf', onClick: api.sendToDtf })]);
  const exportEmpty = hint('Elegí una imagen para poder exportar.');

  onSync(() => {
    const doc = api.doc();
    const p = api.prefs();
    sizeMode.setValue(p.sizeMode);
    cellPx.setValue(p.cellPx);
    cm.setValue(p.cm);
    cmSide.setValue(p.cmSide);
    cellPx.hidden = p.sizeMode !== 'px';
    cmRow.hidden = p.sizeMode !== 'cm';
    pngBgColor.hidden = !p.pngBg;
    exportEmpty.hidden = !!doc;
    for (const g of [pngGroup, svgGroup, dtfGroup]) g.setDisabled(!doc);
    result.hidden = !doc;
    limited.hidden = true;
    if (!doc) {
      dtfHint.textContent = 'Lleva el dibujo a la plancha con su medida.';
      return;
    }
    const plan = exportPlan(doc.grid, p);
    result.replaceChildren(
      el('b', undefined, pxText(plan)),
      p.sizeMode === 'cm' ? ` · ${cmText(plan)} a ${Math.round(plan.dpi)} DPI` : ` · ${cmText(plan)} impreso a ${PRINT_DPI} DPI`,
    );
    limited.hidden = !plan.limited;
    limited.textContent =
      p.sizeMode === 'cm'
        ? `El navegador no puede generar un PNG tan grande a ${PRINT_DPI} DPI: sale con la misma medida a ${Math.round(plan.dpi)} DPI. El SVG no tiene límite.`
        : `El navegador no puede generar un PNG tan grande: sale con celdas de ${plan.scale} px. El SVG no tiene límite.`;
    dtfHint.textContent = `Va a la plancha con ${cmText(plan)}.`;
  });

  // ========================================================== armado ====
  const pane = (...children: Node[]): HTMLElement => {
    const d = el('div');
    d.append(...children);
    return d;
  };
  const root = tabs({
    label: 'Ajustes del pixel art',
    tabs: [
      { id: 'image', label: 'Imagen', icon: 'image', content: pane(group('Archivo', [files, noImage]), pixelGroup, bgGroup) },
      { id: 'color', label: 'Colores', icon: 'toolColor', content: pane(group('Paleta', [cards]), customGroup, reduceGroup, fineGroup) },
      {
        id: 'draw',
        label: 'Dibujar',
        icon: 'brush',
        content: pane(
          group('Pincel', [brushColor, brushList.root, brushSize, symX, symY, fillShapes, contiguous]),
          layersGroup,
          frameGroup,
          discardGroup,
        ),
      },
      { id: 'export', label: 'Exportar', icon: 'download', content: pane(exportEmpty, sizeGroup, pngGroup, svgGroup, dtfGroup) },
    ],
  });

  return {
    el: root,
    sync: () => syncers.forEach((s) => s()),
    destroy: () => colorFields.forEach((c) => c.destroy()),
  };
}
