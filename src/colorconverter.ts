import { type CMYK, type HarmonyType, type RGB, formatHex, formatHsl, formatRgb, harmony, hexToRgb, isHex } from './color.ts';
import {
  type ColorModel,
  cmykText,
  colorKeys,
  confusedPairs,
  editCmyk,
  editHsl,
  editOklch,
  editText,
  modelFromRgb,
} from './colorconverter-model.ts';
import { type Tile, colorPlane, copyText, formatRow, keyedList, sampleImage, tile } from './colorconverter-dom.ts';
import { createPaletteDock } from './colorpalettedock.ts';
import { type ColorFormat, formatColor, nearestColorName, parseColor } from './colorparse.ts';
import { formatLab, formatOklch, harmonyOklch, inSrgbGamut, inkWarning, totalInk } from './colorspaces.ts';
import { type ColorVision, simulateColorVision } from './colorvision.ts';
import { type WcagLevel, adjustToContrast, bestTextColor, formatContrast, wcagLevels } from './contrast.ts';
import { sendToTool } from './handoff.ts';
import { type ExtractedColor, extractPalette } from './paletteextract.ts';
import { PALETTES_KEY, createPaletteStore } from './palettestore.ts';
import { getRouteParams, routePath, setRouteParams } from './route.ts';
import { toolHref } from './tools.ts';
import {
  type NumberField,
  button,
  colorRow,
  columns,
  group,
  hint,
  numberRow,
  rangeRow,
  segmented,
  swatch,
  tabs,
  textRow,
} from './ui/controls.ts';
import { el } from './ui/dom.ts';
import { createDropzone } from './ui/dropzone.ts';
import { mountShell } from './ui/shell.ts';
import { type ToastOptions, toast } from './ui/toast.ts';

/** Grupo de campos que se está editando: no se re-deriva (ver renderAll). */
type EditGroup = 'text' | 'rgb' | 'cmyk' | 'hsl' | 'oklch';
type TabId = 'armonias' | 'contraste' | 'imagen';
/** En qué formato se muestra el color en el campo grande. */
type ViewFormat = Exclude<ColorFormat, 'name'>;

const DEFAULT_HEX = '#1ABC9C';
const URL_DELAY = 300; // Safari corta si se reescribe la URL más de 100 veces en 30 s

const HARMONIES: { type: HarmonyType; label: string; count: number }[] = [
  { type: 'complementario', label: 'Complementario', count: 2 },
  { type: 'analogo', label: 'Análogo', count: 3 },
  { type: 'triada', label: 'Tríada', count: 3 },
  { type: 'split', label: 'Complementario dividido', count: 3 },
  { type: 'tetrada', label: 'Tétrada', count: 4 },
  { type: 'mono', label: 'Monocromático', count: 5 },
];

const VISIONS: { type: ColorVision; label: string }[] = [
  { type: 'protanopia', label: 'Protanopia (sin rojo)' },
  { type: 'deuteranopia', label: 'Deuteranopia (sin verde)' },
  { type: 'tritanopia', label: 'Tritanopia (sin azul)' },
];

interface EyeDropperApi {
  open(opts?: { signal?: AbortSignal }): Promise<{ sRGBHex: string }>;
}
type EyeDropperWindow = { EyeDropper?: new () => EyeDropperApi };

function initialColor(): RGB {
  const c = getRouteParams().get('c');
  return hexToRgb(c && isHex(c) ? c : DEFAULT_HEX);
}

export function mountColorConverter(app: HTMLElement): () => void {
  let model: ColorModel = modelFromRgb(initialColor());
  const store = createPaletteStore();
  const cleanups: Array<() => void> = [];
  let alive = true;

  const shell = mountShell(app, {
    toolId: 'color',
    actions: [
      { id: 'share', label: 'Copiar link', icon: 'link', variant: 'ghost', title: 'Copiar un link a este color', onClick: share },
      { id: 'pixel', label: 'Enviar a Pixel Art', icon: 'toolPixel', title: 'Abrir Pixel Art con esta paleta', onClick: () => void sendPalette() },
      { id: 'ase', label: 'Exportar .ase', icon: 'download', variant: 'primary', title: 'Descargar la paleta para Illustrator, Photoshop o InDesign', onClick: () => dock.exportAse() },
    ],
    leftPanel: 'Color actual',
  });

  const currentHex = (): string => formatHex(model.rgb);
  const paletteHexes = (): string[] => store.active().colors.map((c) => c.hex);

  function apply(next: ColorModel, skip?: EditGroup): void {
    model = next;
    renderAll(skip);
    scheduleUrl();
  }
  const loadHex = (hex: string): void => apply(modelFromRgb(hexToRgb(hex), model));

  // ============================================================ avisos ====

  // Un solo aviso a la vez: apilados tapan el color.
  let closeToast: (() => void) | null = null;
  function notify(text: string, opts?: ToastOptions): void {
    closeToast?.();
    closeToast = toast(text, opts);
  }
  cleanups.push(() => closeToast?.());

  // =================================================== lienzo: el color ====

  const TEXTS: Record<ViewFormat, () => string> = {
    hex: currentHex,
    rgb: () => formatRgb(model.rgb),
    cmyk: () => cmykText(model.cmyk),
    hsl: () => formatHsl(model.rgb),
    oklch: () => formatOklch(model.rgb),
    lab: () => formatLab(model.rgb),
  };
  let view: ViewFormat = 'hex';

  const textField = textRow({
    label: 'Escribí o pegá un color',
    value: '',
    placeholder: '#1ABC9C, rgb(), cmyk(), coral…',
    onChange: (text) => {
      const res = editText(model, text);
      note.hidden = !res || res.parsed.alpha >= 1;
      if (!res) return; // a medio escribir: el error aparece al salir o con Enter
      textField.setError(null);
      view = res.parsed.format === 'name' ? 'hex' : res.parsed.format;
      viewSeg.setValue(view);
      apply(res.model, 'text');
    },
  });
  const textInput = textField.control;
  textInput.autocomplete = 'off';
  textInput.setAttribute('autocapitalize', 'off');
  textInput.className = 'cc-code-input';
  const checkText = (): void => {
    const ok = parseColor(textInput.value) !== null;
    textField.setError(ok ? null : 'No reconozco ese color. Probá con #1ABC9C, rgb(26, 188, 156) o cmyk(86, 0, 17, 26).');
  };
  textInput.addEventListener('focus', () => textInput.select());
  textInput.addEventListener('change', checkText);
  textInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') renderAll(); // vuelve al color que se ve
    else if (ev.key === 'Enter') checkText();
    else return;
    textInput.select();
  });
  const note = hint('La transparencia no se conserva: acá se trabaja con colores opacos.');
  note.hidden = true;

  // El campo y sus botones van en una misma caja.
  const codeBox = el('div', 'cc-code');
  textInput.replaceWith(codeBox);
  codeBox.append(textInput, button({ label: 'Copiar el color', icon: 'copy', iconOnly: true, variant: 'ghost', onClick: () => void copyText(TEXTS[view]()) }));
  textField.append(note);
  textField.querySelector('.ui-label')!.append(el('span', 'cc-code-help', 'HEX, RGB, CMYK, HSL, OKLCH, Lab o un nombre, como “coral”'));
  const EyeDropper = (window as unknown as EyeDropperWindow).EyeDropper;
  if (EyeDropper) {
    const abort = new AbortController();
    cleanups.push(() => abort.abort());
    codeBox.append(
      button({
        label: 'Tomar un color de la pantalla',
        icon: 'pipette',
        iconOnly: true,
        variant: 'ghost',
        onClick: () => {
          new EyeDropper().open({ signal: abort.signal }).then(
            ({ sRGBHex }) => {
              const c = parseColor(sRGBHex);
              if (alive && c) apply(modelFromRgb(c.rgb, model));
            },
            () => undefined, // canceló
          );
        },
      }),
    );
  }

  const viewSeg = segmented<ViewFormat>({
    label: 'Pasarlo a',
    value: view,
    options: [
      { value: 'hex', label: 'HEX' },
      { value: 'rgb', label: 'RGB' },
      { value: 'cmyk', label: 'CMYK' },
      { value: 'hsl', label: 'HSL' },
      { value: 'oklch', label: 'OKLCH' },
      { value: 'lab', label: 'Lab' },
    ],
    onChange: (v) => {
      view = v;
      renderAll();
    },
  });
  viewSeg.classList.add('cc-view');

  // Como una muestra de catálogo: el color arriba, su código en la etiqueta.
  const hero = el('div', 'cc-hero');
  const heroName = el('strong', 'cc-hero-name');
  hero.append(heroName);
  const tag = el('div', 'cc-tag');
  tag.append(textField, viewSeg);
  const chip = el('div', 'cc-chip');
  chip.append(hero, tag);

  const dock = createPaletteDock({
    store,
    currentHex,
    onUse: loadHex,
    onChange: onPaletteChange,
    notify,
  });
  cleanups.push(dock.destroy);
  shell.stage.append(chip, dock.el);

  // ============================================= el color, para ajustar ====
  // Siempre a mano, sin salir de la pestaña abierta: panel izquierdo o, si no hay
  // lugar, arriba de las pestañas.

  const plane = colorPlane((s, l) => apply(editHsl(model, { s, l })));
  const sliders = {
    h: rangeRow({ label: 'Tono', value: 0, min: 0, max: 360, format: (v) => `${v}°`, onChange: (h) => apply(editHsl(model, { h })) }),
    s: rangeRow({ label: 'Saturación', value: 0, min: 0, max: 100, format: (v) => `${v} %`, onChange: (s) => apply(editHsl(model, { s })) }),
    l: rangeRow({ label: 'Luminosidad', value: 0, min: 0, max: 100, format: (v) => `${v} %`, onChange: (l) => apply(editHsl(model, { l })) }),
  };
  for (const row of Object.values(sliders)) row.classList.add('cc-range');

  function channel(label: string, name: string, max: number, onChange: (v: number) => void, step = 1): NumberField {
    const row = numberRow({ label, value: 0, min: 0, max, step, stack: true, onChange });
    row.control.setAttribute('aria-label', name);
    return row;
  }

  const setRgb = (patch: Partial<RGB>): void => apply(modelFromRgb({ ...model.rgb, ...patch }, model), 'rgb');
  const rgbRows = {
    r: channel('R', 'Rojo', 255, (r) => setRgb({ r })),
    g: channel('G', 'Verde', 255, (g) => setRgb({ g })),
    b: channel('B', 'Azul', 255, (b) => setRgb({ b })),
  };
  const setCmyk = (patch: Partial<CMYK>): void => apply(editCmyk(model, patch), 'cmyk');
  const cmykRows = {
    c: channel('C', 'Cian', 100, (c) => setCmyk({ c })),
    m: channel('M', 'Magenta', 100, (m) => setCmyk({ m })),
    y: channel('Y', 'Amarillo', 100, (y) => setCmyk({ y })),
    k: channel('K', 'Negro', 100, (k) => setCmyk({ k })),
  };
  const hslRows = {
    h: channel('H', 'Tono', 360, (h) => apply(editHsl(model, { h }), 'hsl')),
    s: channel('S', 'Saturación', 100, (s) => apply(editHsl(model, { s }), 'hsl')),
    l: channel('L', 'Luminosidad', 100, (l) => apply(editHsl(model, { l }), 'hsl')),
  };
  const oklchRows = {
    L: channel('L', 'Luminosidad percibida, en porcentaje', 100, (v) => apply(editOklch(model, { L: v / 100 }), 'oklch')),
    C: channel('C', 'Croma', 0.4, (C) => apply(editOklch(model, { C }), 'oklch'), 0.01),
    h: channel('H', 'Tono', 360, (h) => apply(editOklch(model, { h }), 'oklch')),
  };

  const inkInfo = hint('');
  const inkWarn = hint('', 'warn');
  const gamutWarn = hint('Ese color no entra en sRGB: se muestra el más parecido que sí entra.', 'warn');

  // Cada formato en un solo lugar: se lee, se copia y se edita.
  const formatRows: { set: () => void }[] = [];
  function format(label: string, text: () => string, rows: NumberField[] = [], ...extra: Node[]): HTMLElement {
    const box = el('div', 'cc-format-box');
    const row = formatRow(label);
    box.append(row);
    if (rows.length) {
      const fields = columns(...rows);
      fields.classList.add('cc-channels');
      fields.style.setProperty('--n', String(rows.length));
      box.append(fields);
    }
    box.append(...extra);
    formatRows.push({ set: () => row.setText(text()) });
    return box;
  }
  const cssText = (): string => formatColor(model.rgb, 'name');
  const cssBox = format('CSS', cssText);
  const values = group(
    'Valores',
    [
      format('HEX', TEXTS.hex),
      format('RGB', TEXTS.rgb, Object.values(rgbRows)),
      format('CMYK', TEXTS.cmyk, Object.values(cmykRows), inkWarn, inkInfo),
      format('HSL', TEXTS.hsl, Object.values(hslRows)),
      format('OKLCH', TEXTS.oklch, Object.values(oklchRows), gamutWarn),
      format('Lab', TEXTS.lab),
      cssBox,
    ],
    { collapsed: false },
  );
  const editor = el('div', 'cc-editor');
  editor.append(group('Ajustar el color', [plane, sliders.h, sliders.s, sliders.l]), values);

  // ================================================= pestaña: Armonías ====

  let perceptual = true;
  const harmonyColors = (type: HarmonyType): string[] => (perceptual ? harmonyOklch : harmony)(model.rgb, type);
  const harmonyTab = el('div');
  harmonyTab.append(
    group('Cálculo', [
      segmented({
        label: 'Cálculo de las armonías',
        hideLabel: true,
        value: 'oklch',
        options: [
          { value: 'oklch', label: 'Perceptual', title: 'Gira el tono en OKLCH' },
          { value: 'hsl', label: 'Clásico', title: 'Gira el tono en HSL' },
        ],
        hint: 'Perceptual mantiene pareja la luminosidad que ve el ojo; Clásico es la rueda HSL de siempre.',
        onChange: (v) => {
          perceptual = v === 'oklch';
          renderHarmonies();
        },
      }),
    ]),
  );
  // Las muestras se crean una vez y después sólo cambian de color.
  const harmonyTiles = HARMONIES.map(({ type, label, count }) => {
    const row = el('div', 'cc-tiles');
    const items = Array.from({ length: count }, (_, i) => tile('Usar', () => loadHex(harmonyColors(type)[i])));
    row.append(...items);
    const add = button({
      label: 'Agregar todos',
      size: 'sm',
      variant: 'ghost',
      onClick: () => dock.addMany(harmonyColors(type).map((hex) => ({ hex }))),
    });
    add.setAttribute('aria-label', `Agregar todos a la paleta: ${label}`);
    harmonyTab.append(group(label, [row], { actions: [add] }));
    return { type, items };
  });

  function renderHarmonies(): void {
    for (const { type, items } of harmonyTiles) {
      harmonyColors(type).forEach((hex, i) => items[i].setColor(hex));
    }
  }

  // ================================================ pestaña: Contraste ====

  let role: 'bg' | 'fg' = 'bg'; // qué es el color actual
  let other: RGB = bestTextColor(model.rgb);
  const setOther = (rgb: RGB): void => {
    other = rgb;
    otherRow.sync();
    renderContrast();
  };
  const otherRow = colorRow({
    label: 'El otro color',
    getColor: () => formatHex(other),
    onChange: (hex) => {
      other = hexToRgb(hex);
      renderContrast();
    },
  });
  cleanups.push(otherRow.destroy);

  const sample = el('div', 'cc-sample');
  sample.append(el('strong', undefined, 'Título grande'), el('span', undefined, 'Texto normal: así se lee un párrafo con estos dos colores.'));
  const ratioOut = el('strong', 'cc-ratio');
  const badge = (label: string): { row: HTMLElement; set: (l: WcagLevel) => void } => {
    const row = el('span', 'cc-badge');
    return {
      row,
      set(level) {
        row.textContent = `${label}: ${level ?? 'no cumple'}`;
        row.classList.toggle('is-ok', level !== null);
      },
    };
  };
  const normalBadge = badge('Texto normal');
  const largeBadge = badge('Texto grande');
  const result = el('div', 'cc-result');
  result.append(ratioOut, normalBadge.row, largeBadge.row);

  const adjustBtn = (target: number, label: string) =>
    button({
      label,
      title: `Cambia lo mínimo la luminosidad del color actual para llegar a ${String(target).replace('.', ',')}:1`,
      onClick: () => {
        const before = model;
        const res = adjustToContrast(model.rgb, other, target);
        apply(modelFromRgb(res.rgb, model));
        notify(
          res.reached
            ? `Color ajustado a ${currentHex()} (${formatContrast(res.ratio)}).`
            : `Con ese otro color no se llega. Lo máximo es ${formatContrast(res.ratio)}.`,
          { action: { label: 'Deshacer', onClick: () => apply(before) } },
        );
      },
    });
  const toAA = adjustBtn(4.5, 'Ajustar a AA');
  const toAAA = adjustBtn(7, 'Ajustar a AAA');

  const quick = el('div', 'ui-swatches');
  const bestBtn = button({ label: 'Mejor entre negro y blanco', size: 'sm', onClick: () => setOther(bestTextColor(model.rgb)) });
  const renderQuick = keyedList<HTMLButtonElement>(
    quick,
    (key) => {
      const hex = key.split('/')[0];
      return swatch({ color: hex, label: `Comparar con ${hex}`, onClick: () => setOther(hexToRgb(hex)) });
    },
    () => undefined,
  );

  const visionRows = VISIONS.map(({ type, label }) => {
    const bars = el('div', 'cc-vision');
    bars.setAttribute('aria-hidden', 'true');
    const text = el('p', 'ui-hint');
    const row = el('div', 'ui-field');
    row.append(el('span', 'ui-label', label), bars, text);
    return { type, bars, text, row };
  });

  const contrastTab = el('div');
  contrastTab.append(
    group('Contraste', [
      segmented({
        label: 'El color actual es',
        value: role,
        options: [
          { value: 'bg', label: 'El fondo' },
          { value: 'fg', label: 'El texto' },
        ],
        onChange: (v) => {
          role = v;
          renderContrast();
        },
      }),
      otherRow,
      quick,
      bestBtn,
      sample,
      result,
      columns(toAA, toAAA),
      hint('AA pide 4,5:1 para texto normal y 3:1 para texto grande (desde 24 px, o 19 px en negrita). AAA pide 7:1 y 4,5:1.'),
    ]),
    group('Daltonismo', [
      ...visionRows.map((v) => v.row),
      hint('Simulación aproximada de la paleta activa y el color actual. Si dos colores se confunden, sumá un texto o un ícono.'),
    ]),
  );

  function renderContrast(): void {
    const [fg, bg] = role === 'fg' ? [model.rgb, other] : [other, model.rgb];
    sample.style.color = formatHex(fg);
    sample.style.background = formatHex(bg);
    const res = wcagLevels(fg, bg);
    ratioOut.textContent = formatContrast(res.ratio);
    normalBadge.set(res.normal);
    largeBadge.set(res.large);
    toAA.disabled = res.ratio >= 4.5;
    toAAA.disabled = res.ratio >= 7;

    const hexes = [...new Set([currentHex(), ...paletteHexes()])];
    renderQuick(colorKeys([...new Set(['#FFFFFF', '#000000', ...paletteHexes()])].map((hex) => ({ hex }))));
    for (const { type, bars, text } of visionRows) {
      bars.replaceChildren(
        ...hexes.map((hex) => {
          const bar = el('span');
          bar.style.background = `linear-gradient(${hex} 50%, ${formatHex(simulateColorVision(hexToRgb(hex), type))} 50%)`;
          return bar;
        }),
      );
      const pairs = confusedPairs(hexes, type);
      const shown = pairs.slice(0, 3).map(([a, b]) => `${a} y ${b}`).join('; ');
      text.textContent = pairs.length
        ? `Se confunden ${shown}${pairs.length > 3 ? ` y ${pairs.length - 3} pares más` : ''}.`
        : hexes.length > 1
          ? 'Los colores se siguen distinguiendo.'
          : 'Arriba el original, abajo cómo se ve. Agregá colores a la paleta para compararlos.';
      text.classList.toggle('cc-alert', pairs.length > 0);
    }
  }

  // =================================================== pestaña: Imagen ====

  let pixels: Uint8ClampedArray | null = null;
  let extracted: ExtractedColor[] = [];
  let imageCount = 6;
  let imageSeq = 0;
  const thumb = el('div', 'cc-thumb-wrap');
  const extractedRow = el('div', 'cc-tiles');
  const renderExtracted = keyedList<HTMLElement & { use: Tile }>(
    extractedRow,
    (key) => {
      const use = tile('Usar', () => loadHex(key.split('/')[0]));
      const item = el('div', 'cc-item');
      item.append(use);
      return Object.assign(item, { use });
    },
    (item, i) => item.use.setColor(extracted[i].hex, `${Math.max(1, Math.round(extracted[i].share * 100))} % de la imagen`),
  );
  const extractNow = (): void => {
    extracted = pixels ? extractPalette(pixels, imageCount) : [];
    renderExtracted(colorKeys(extracted));
  };
  const imageResult = group('Colores de la imagen', [
    thumb,
    rangeRow({
      label: 'Cantidad de colores',
      value: imageCount,
      min: 2,
      max: 12,
      onChange: (v) => {
        if (v === imageCount) return;
        imageCount = v;
        extractNow();
      },
    }),
    extractedRow,
    columns(
      button({ label: 'Sumar a la paleta', onClick: () => dock.addMany(extracted) }),
      button({
        label: 'Paleta nueva',
        onClick: () => {
          dock.createFrom(imageName, extracted);
        },
      }),
    ),
  ]);
  imageResult.hidden = true;
  let imageName = 'Imagen';

  const drop = createDropzone({
    title: 'Soltá una imagen',
    text: 'Sacamos sus colores principales. No se sube a ningún lado.',
    buttonLabel: 'Elegir imagen',
    accept: 'image/*',
    icon: 'image',
    target: shell.root, // se puede soltar desde cualquier pestaña
    onFiles: ([file]) => void loadImage(file),
    onReject: () => notify('Ese archivo no es una imagen.', { kind: 'error' }),
  });
  cleanups.push(drop.destroy);

  async function loadImage(file: File): Promise<void> {
    const seq = ++imageSeq;
    try {
      const res = await sampleImage(file);
      if (!alive || seq !== imageSeq) return;
      if (!extractPalette(res.pixels, 1).length) {
        notify('La imagen es toda transparente: no tiene colores para sacar.', { kind: 'error' });
        return;
      }
      pixels = res.pixels;
      thumb.replaceChildren(res.canvas);
      imageName = file.name.replace(/\.[^.]+$/, '') || 'Imagen';
      imageResult.hidden = false;
      extractNow();
      showTab('imagen');
      shell.setSheetOpen(true);
    } catch {
      if (alive && seq === imageSeq) notify('El navegador no pudo abrir esa imagen. Probá con PNG o JPG.', { kind: 'error' });
    }
  }

  const imageTab = el('div');
  imageTab.append(group('Paleta desde una imagen', [drop.el]), imageResult);

  // ============================================================ paneles ====

  const panelTabs = tabs<TabId>({
    label: 'Qué hacer con el color',
    tabs: [
      { id: 'armonias', label: 'Armonías', content: harmonyTab },
      { id: 'contraste', label: 'Contraste', content: contrastTab },
      { id: 'imagen', label: 'Imagen', content: imageTab },
    ],
    onChange: (id) => {
      scrollToTabs(false);
      renderTab(id);
    },
  });
  panelTabs.classList.add('cc-tabs');
  shell.panel.append(panelTabs);

  /** Lleva las pestañas arriba de todo; sin `force`, sólo si ya se había bajado de ahí. */
  function scrollToTabs(force: boolean): void {
    const { panel } = shell;
    const top = panelTabs.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop;
    if (force || panel.scrollTop > top) panel.scrollTop = top;
  }
  function showTab(id: TabId): void {
    panelTabs.setActive(id);
    scrollToTabs(true);
    renderTab(id);
  }

  shell.left!.onFold((folded) => {
    if (folded) shell.panel.prepend(editor);
    else shell.left!.panel.append(editor);
    // Arriba de las pestañas ocupan mucho: arrancan plegados.
    if (values.body.hidden !== folded) values.querySelector<HTMLButtonElement>('.ui-group-toggle')!.click();
  });

  function onPaletteChange(): void {
    const empty = store.active().colors.length === 0;
    shell.action('pixel').disabled = empty;
    shell.action('ase').disabled = empty;
    renderHeroName(); // pudo cambiar el nombre de este color, o la paleta
    if (panelTabs.active() === 'contraste') renderContrast();
  }

  async function sendPalette(): Promise<void> {
    const btn = shell.action('pixel');
    btn.disabled = true;
    try {
      await sendToTool('pixel', { from: 'color', files: [], colors: paletteHexes() });
    } catch {
      if (!alive) return;
      btn.disabled = false;
      notify('No se pudo enviar la paleta.', { kind: 'error' });
    }
  }

  // ================================================================ URL ====

  let urlTimer = 0;
  function writeUrl(): void {
    clearTimeout(urlTimer);
    urlTimer = 0;
    if (routePath() !== '/color') return; // ya se está yendo a otra herramienta
    try {
      setRouteParams({ c: currentHex().slice(1) });
    } catch {
      /* el navegador limita cuántas veces se reescribe: queda para el próximo cambio */
    }
  }
  function scheduleUrl(): void {
    clearTimeout(urlTimer);
    urlTimer = window.setTimeout(writeUrl, URL_DELAY);
  }
  function share(): void {
    writeUrl();
    const url = new URL(location.href);
    url.hash = toolHref('color', { c: currentHex().slice(1) });
    void copyText(url.href, 'Link copiado: abre este mismo color.');
  }

  // ============================================================= render ====

  /** Las pestañas ocultas no se calculan mientras se arrastra un control. */
  function renderTab(id: TabId): void {
    if (id === 'armonias') renderHarmonies();
    else if (id === 'contraste') renderContrast();
  }

  // skip: grupo que se está editando; sus campos NO se reescriben (CMYK↔RGB no
  // es inyectivo, así que re-derivarlos pisaría lo que se está tipeando).
  /** El nombre grande: el que el usuario le puso a ese color en la paleta
   *  activa o, si no está ahí o no tiene nombre, el más parecido. */
  function renderHeroName(): void {
    const hex = currentHex().toLowerCase();
    const own = store.active().colors.find((c) => c.hex.toLowerCase() === hex && c.name);
    heroName.textContent = own?.name ?? nearestColorName(model.rgb);
  }

  function renderAll(skip?: EditGroup): void {
    const { rgb, hsl, cmyk, oklch } = model;
    const hex = currentHex();

    if (skip !== 'text') {
      textField.setValue(TEXTS[view]());
      textField.setError(null);
      note.hidden = true;
    }
    hero.style.setProperty('--c', hex);
    hero.style.color = formatHex(bestTextColor(rgb));
    renderHeroName();
    for (const row of formatRows) row.set();
    cssBox.hidden = cssText() === hex; // sólo si el color tiene nombre CSS exacto

    const h = Math.round(hsl.h);
    const s = Math.round(hsl.s);
    const l = Math.round(hsl.l);
    plane.set(h, s, l);
    sliders.h.setValue(h);
    sliders.s.setValue(s);
    sliders.l.setValue(l);
    const hues = [0, 60, 120, 180, 240, 300, 360].map((x) => `hsl(${x} ${s}% ${l}%)`).join(', ');
    sliders.h.style.setProperty('--grad', `linear-gradient(90deg, ${hues})`);
    sliders.s.style.setProperty('--grad', `linear-gradient(90deg, hsl(${h} 0% ${l}%), hsl(${h} 100% ${l}%))`);
    sliders.l.style.setProperty('--grad', `linear-gradient(90deg, #000, hsl(${h} ${s}% 50%), #fff)`);

    if (skip !== 'rgb') {
      rgbRows.r.setValue(rgb.r);
      rgbRows.g.setValue(rgb.g);
      rgbRows.b.setValue(rgb.b);
    }
    if (skip !== 'cmyk') {
      cmykRows.c.setValue(cmyk.c);
      cmykRows.m.setValue(cmyk.m);
      cmykRows.y.setValue(cmyk.y);
      cmykRows.k.setValue(cmyk.k);
    }
    if (skip !== 'hsl') {
      hslRows.h.setValue(h);
      hslRows.s.setValue(s);
      hslRows.l.setValue(l);
    }
    if (skip !== 'oklch') {
      oklchRows.L.setValue(Math.round(oklch.L * 1000) / 10);
      oklchRows.C.setValue(Math.round(oklch.C * 1000) / 1000);
      oklchRows.h.setValue(Math.round(oklch.h * 10) / 10);
    }

    inkInfo.textContent = `Tinta total: ${Math.round(totalInk(cmyk))} %. Es aproximado: una conversión matemática, sin el perfil de color de tu imprenta.`;
    const warning = inkWarning(cmyk);
    inkWarn.textContent = warning?.message ?? '';
    inkWarn.hidden = !warning;
    gamutWarn.hidden = inSrgbGamut(oklch);

    dock.markCurrent();
    renderTab(panelTabs.active());
  }

  // Otra pestaña del navegador cambió las paletas.
  const onStorage = (ev: StorageEvent): void => {
    if (ev.key !== PALETTES_KEY) return;
    store.reload();
    dock.render();
    onPaletteChange();
  };
  window.addEventListener('storage', onStorage);
  cleanups.push(() => window.removeEventListener('storage', onStorage));

  dock.render();
  dock.showActive();
  onPaletteChange();
  renderAll();
  scheduleUrl();

  return () => {
    alive = false;
    clearTimeout(urlTimer);
    cleanups.forEach((fn) => fn());
    shell.destroy();
  };
}
