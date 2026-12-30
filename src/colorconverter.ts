import { buildAseGroupsBlob } from './ase.ts';
import { type CMYK, type HarmonyType, type RGB, formatHex, formatHsl, formatRgb, harmony, hexToRgb, isHex } from './color.ts';
import {
  type ColorModel,
  almostEqual,
  aseGroups,
  cmykText,
  colorKeys,
  confusedPairs,
  editCmyk,
  editHsl,
  editOklch,
  editText,
  modelFromRgb,
} from './colorconverter-model.ts';
import { type Tile, copyText, formatRow, keyedList, sampleImage, tile } from './colorconverter-dom.ts';
import { formatColor, nearestColorName, parseColor } from './colorparse.ts';
import { formatLab, formatOklch, harmonyOklch, inSrgbGamut, inkWarning, totalInk } from './colorspaces.ts';
import { type ColorVision, simulateColorVision } from './colorvision.ts';
import { type WcagLevel, adjustToContrast, bestTextColor, formatContrast, wcagLevels } from './contrast.ts';
import { sendToTool } from './handoff.ts';
import { paletteFileName, paletteToAse, paletteToCss, paletteToJson, paletteToSvg } from './paletteexport.ts';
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
import { downloadBlob } from './ui/download.ts';
import { createDropzone } from './ui/dropzone.ts';
import { iconEl } from './ui/icons.ts';
import { mountShell } from './ui/shell.ts';
import { type ToastOptions, toast } from './ui/toast.ts';

/** Grupo de campos que se está editando: no se re-deriva (ver renderAll). */
type EditGroup = 'text' | 'rgb' | 'cmyk' | 'hsl' | 'oklch';
type TabId = 'color' | 'armonias' | 'contraste' | 'imagen' | 'paleta';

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
      { id: 'ase', label: 'Exportar .ase', icon: 'download', variant: 'primary', title: 'Descargar la paleta para Illustrator, Photoshop o InDesign', onClick: exportAse },
    ],
  });

  const currentHex = (): string => formatHex(model.rgb);
  const paletteHexes = (): string[] => store.active().colors.map((c) => c.hex);

  function apply(next: ColorModel, skip?: EditGroup): void {
    model = next;
    renderAll(skip);
    scheduleUrl();
  }
  const loadHex = (hex: string): void => apply(modelFromRgb(hexToRgb(hex), model));

  // =================================================== lienzo: el color ====

  const textField = textRow({
    label: 'Pegá un color en cualquier formato',
    value: '',
    placeholder: '#1ABC9C, rgb(), hsl(), cmyk(), oklch(), coral…',
    onChange: (text) => {
      const res = editText(model, text);
      note.hidden = !res || res.parsed.alpha >= 1;
      if (!res) return; // a medio escribir: el error aparece al salir o con Enter
      textField.setError(null);
      apply(res.model, 'text');
    },
  });
  const textInput = textField.control;
  textInput.autocomplete = 'off';
  textInput.setAttribute('autocapitalize', 'off');
  textInput.classList.add('ui-mono');
  const checkText = (): void => {
    const ok = parseColor(textInput.value) !== null;
    textField.setError(ok ? null : 'No reconozco ese color. Probá con #1ABC9C, rgb(26, 188, 156) o cmyk(86, 0, 17, 26).');
  };
  textInput.addEventListener('focus', () => textInput.select());
  textInput.addEventListener('change', checkText);
  textInput.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    checkText();
    textInput.select();
  });
  const note = hint('La transparencia no se conserva: acá se trabaja con colores opacos.');
  note.hidden = true;
  textField.append(note);

  const entry = el('div', 'cc-entry');
  entry.append(textField);
  const EyeDropper = (window as unknown as EyeDropperWindow).EyeDropper;
  if (EyeDropper) {
    const abort = new AbortController();
    cleanups.push(() => abort.abort());
    entry.append(
      button({
        label: 'Tomar un color de la pantalla',
        icon: 'pipette',
        iconOnly: true,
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

  const hero = el('div', 'cc-hero');
  const heroName = el('span', 'cc-hero-name');
  const heroHex = el('strong', 'cc-hero-hex');
  hero.append(heroName, heroHex);

  const FORMATS: { label: string; text: () => string }[] = [
    { label: 'HEX', text: currentHex },
    { label: 'RGB', text: () => formatRgb(model.rgb) },
    { label: 'CMYK', text: () => cmykText(model.cmyk) },
    { label: 'HSL', text: () => formatHsl(model.rgb) },
    { label: 'OKLCH', text: () => formatOklch(model.rgb) },
    { label: 'Lab', text: () => formatLab(model.rgb) },
    { label: 'CSS', text: () => formatColor(model.rgb, 'name') },
  ];
  const formats = el('div', 'cc-formats');
  formats.setAttribute('role', 'group');
  formats.setAttribute('aria-label', 'Copiar el color');
  const formatRows = FORMATS.map((f) => {
    const row = formatRow(f.label);
    formats.append(row);
    return { row, text: f.text };
  });

  const work = el('div', 'cc-work');
  work.append(hero, formats);

  // ---- paleta activa, siempre a la vista ----
  const dock = el('section', 'cc-dock');
  dock.setAttribute('aria-label', 'Paleta activa');
  const paletteSelect = el('select', 'ui-select');
  paletteSelect.setAttribute('aria-label', 'Paleta activa');
  paletteSelect.addEventListener('change', () => {
    store.selectPalette(paletteSelect.value);
    renderPalette();
  });
  const newPalette = (): void => {
    store.createPalette(`Paleta ${store.state().palettes.length + 1}`);
    renderPalette();
  };
  const dockHead = el('div', 'cc-dock-head');
  dockHead.append(paletteSelect, button({ label: 'Nueva', icon: 'plus', title: 'Crear otra paleta', onClick: newPalette }));

  const addBtn = el('button', 'cc-tile cc-tile--add');
  addBtn.type = 'button';
  addBtn.setAttribute('aria-label', 'Agregar el color actual a la paleta');
  addBtn.title = 'Agregar el color actual a la paleta';
  const addFace = el('span', 'cc-tile-color');
  addFace.append(iconEl('plus'));
  addBtn.append(addFace, el('span', 'cc-tile-hex', 'Agregar'));
  addBtn.addEventListener('click', addCurrent);

  const tiles = el('div', 'cc-tiles');
  const dockEmpty = el('p', 'ui-hint', 'Todavía no hay colores en esta paleta.');
  const strip = el('div', 'cc-strip');
  strip.append(addBtn, tiles, dockEmpty);
  dock.append(dockHead, strip);
  shell.stage.append(entry, work, dock);

  type DockItem = HTMLElement & { use: Tile; del: HTMLButtonElement };
  const renderTiles = keyedList<DockItem>(
    tiles,
    () => {
      const item = el('div', 'cc-item');
      const at = (): number => Array.prototype.indexOf.call(tiles.children, item);
      const use = tile('Usar', () => loadHex(store.active().colors[at()].hex));
      // Hermano de la muestra, no hijo: Enter sobre el × no puede cargar el color.
      const del = button({ label: 'Quitar', icon: 'close', iconOnly: true, size: 'sm', onClick: () => removeColor(at(), 'dock') });
      del.classList.add('cc-item-del');
      item.append(use, del);
      return Object.assign(item, { use, del });
    },
    (item, i) => {
      const c = store.active().colors[i];
      item.use.setColor(c.hex, c.name);
      item.del.title = `Quitar ${c.hex}`;
      item.del.setAttribute('aria-label', `Quitar ${c.name ?? c.hex}`);
    },
  );

  // ==================================================== pestaña: Color ====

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
  function channels(...rows: NumberField[]): HTMLElement {
    const c = columns(...rows);
    c.classList.add('cc-channels');
    c.style.setProperty('--n', String(rows.length));
    return c;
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
    L: channel('L %', 'Luminosidad percibida, en porcentaje', 100, (v) => apply(editOklch(model, { L: v / 100 }), 'oklch')),
    C: channel('C', 'Croma', 0.4, (C) => apply(editOklch(model, { C }), 'oklch'), 0.01),
    h: channel('H', 'Tono', 360, (h) => apply(editOklch(model, { h }), 'oklch')),
  };

  const inkTotal = el('span', 'ui-value');
  const inkWarn = hint('', 'warn');
  const gamutWarn = hint('Ese color no entra en sRGB: se muestra el más parecido que sí entra.', 'warn');
  const colorTab = el('div');
  colorTab.append(
    group('Ajustar', [sliders.h, sliders.s, sliders.l]),
    group('RGB', [channels(rgbRows.r, rgbRows.g, rgbRows.b)]),
    group(
      'CMYK',
      [
        channels(cmykRows.c, cmykRows.m, cmykRows.y, cmykRows.k),
        inkWarn,
        hint('Es aproximado: una conversión matemática, sin el perfil de color de tu imprenta.'),
      ],
      { actions: [inkTotal] },
    ),
    group('HSL', [channels(hslRows.h, hslRows.s, hslRows.l)]),
    group('OKLCH', [channels(oklchRows.L, oklchRows.C, oklchRows.h), gamutWarn]),
  );

  // En el celular los valores para copiar pasan al panel: el lienzo es chico.
  const mobile = window.matchMedia('(max-width: 760px)');
  const placeFormats = (): void => {
    if (mobile.matches) colorTab.prepend(formats);
    else work.append(formats);
  };
  placeFormats();
  mobile.addEventListener('change', placeFormats);
  cleanups.push(() => mobile.removeEventListener('change', placeFormats));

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
    const row = el('div', 'cc-tiles cc-tiles--fit');
    const items = Array.from({ length: count }, (_, i) => tile('Usar', () => loadHex(harmonyColors(type)[i])));
    row.append(...items);
    const add = button({
      label: 'Agregar todos',
      size: 'sm',
      variant: 'ghost',
      onClick: () => addMany(harmonyColors(type).map((hex) => ({ hex }))),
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
        notifyUndo(
          res.reached
            ? `Color ajustado a ${currentHex()} (${formatContrast(res.ratio)}).`
            : `Con ese otro color no se llega. Lo máximo es ${formatContrast(res.ratio)}.`,
          () => apply(before),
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
  const extractedRow = el('div', 'cc-tiles cc-tiles--fit');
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
      button({ label: 'Sumar a la paleta', onClick: () => addMany(extracted) }),
      button({
        label: 'Paleta nueva',
        onClick: () => {
          store.createPalette(imageName, extracted);
          renderPalette();
          notify(`Creaste la paleta “${store.active().name}”.`, { kind: 'ok' });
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

  // =================================================== pestaña: Paleta ====

  const nameField = textRow({
    label: 'Nombre',
    value: '',
    maxLength: 60,
    onChange: (name) => {
      if (store.renamePalette(store.active().id, name)) renderPalette();
    },
  });
  nameField.control.addEventListener('change', () => nameField.setValue(store.active().name)); // vacío: vuelve el anterior

  const undoBtn = button({ label: 'Deshacer borrado', icon: 'undo', iconOnly: true, size: 'sm', variant: 'ghost', onClick: undoDelete });
  const paletteOps = el('div', 'ui-btn-row');
  paletteOps.append(
    button({
      label: 'Duplicar',
      icon: 'copy',
      onClick: () => {
        store.duplicatePalette(store.active().id);
        renderPalette();
      },
    }),
    button({
      label: 'Borrar',
      icon: 'trash',
      onClick: () => {
        const { id, name } = store.active();
        store.removePalette(id);
        renderPalette();
        notifyUndo(`Borraste la paleta “${name}”.`, undoDelete);
      },
    }),
  );

  type ColorItem = HTMLElement & { use: HTMLButtonElement; input: HTMLInputElement; up: HTMLButtonElement; down: HTMLButtonElement; del: HTMLButtonElement };
  const list = el('div', 'cc-list');
  const renderList = keyedList<ColorItem>(
    list,
    () => {
      const item = el('div', 'cc-list-row');
      const at = (): number => Array.prototype.indexOf.call(list.children, item);
      const use = swatch({ color: 'transparent', onClick: () => loadHex(store.active().colors[at()].hex) });
      const input = el('input', 'ui-input');
      input.type = 'text';
      input.maxLength = 60;
      input.addEventListener('input', () => {
        store.renameColor(at(), input.value);
        renderPalette();
      });
      const move = (d: number): void => {
        const from = at();
        if (store.moveColor(from, from + d)) renderPalette();
        // en la punta el botón usado se desactiva: el foco pasa al contrario
        const used = d < 0 ? up : down;
        if (used.disabled) (d < 0 ? down : up).focus();
      };
      const small = (label: string, icon: 'chevronDown' | 'close', onClick: () => void) =>
        button({ label, icon, iconOnly: true, size: 'sm', variant: 'ghost', onClick });
      const up = small('Subir', 'chevronDown', () => move(-1));
      up.classList.add('cc-up');
      const down = small('Bajar', 'chevronDown', () => move(1));
      const del = small('Quitar', 'close', () => removeColor(at(), 'list'));
      item.append(use, input, up, down, del);
      return Object.assign(item, { use, input, up, down, del });
    },
    (item, i) => {
      const { colors } = store.active();
      const { hex, name } = colors[i];
      item.use.style.setProperty('--c', hex);
      item.use.title = `Usar ${hex}`;
      item.use.setAttribute('aria-label', `Usar ${hex}`);
      item.input.placeholder = hex;
      item.input.setAttribute('aria-label', `Nombre de ${hex}`);
      if (document.activeElement !== item.input) item.input.value = name ?? '';
      item.up.disabled = i === 0;
      item.down.disabled = i === colors.length - 1;
      item.up.setAttribute('aria-label', `Subir ${name ?? hex}`);
      item.down.setAttribute('aria-label', `Bajar ${name ?? hex}`);
      item.del.setAttribute('aria-label', `Quitar ${name ?? hex}`);
    },
  );
  const listEmpty = hint('Agregá el color actual con “Agregar”, o sumá una armonía o los colores de una imagen.');

  const exportButtons: HTMLButtonElement[] = [];
  function exportRow(label: string, text: (() => string) | null, blob: (() => Blob) | null, ext: string): HTMLElement {
    const row = el('div', 'cc-export');
    row.append(el('span', 'cc-export-name', label));
    if (text) {
      const b = button({ label: 'Copiar', icon: 'copy', size: 'sm', onClick: () => void copyText(text(), `Paleta copiada como ${label}.`) });
      b.setAttribute('aria-label', `Copiar la paleta como ${label}`);
      exportButtons.push(b);
      row.append(b);
    }
    if (blob) {
      const b = button({
        label: 'Bajar',
        icon: 'download',
        size: 'sm',
        onClick: () => downloadBlob(blob(), paletteFileName(store.active(), ext)),
      });
      b.setAttribute('aria-label', `Bajar la paleta como ${label}`);
      exportButtons.push(b);
      row.append(b);
    }
    return row;
  }
  const file = (make: () => string, type: string) => (): Blob => new Blob([make()], { type });
  const css = (): string => paletteToCss(store.active());
  const json = (): string => paletteToJson(store.active());
  const svg = (): string => paletteToSvg(store.active());
  const allAse = button({
    label: 'Bajar todas las paletas en un .ase',
    icon: 'stack',
    onClick: () => downloadBlob(buildAseGroupsBlob(aseGroups(store.state().palettes)), 'paletas.ase'),
  });

  const paletteTab = el('div');
  paletteTab.append(
    group('Paleta', [nameField, paletteOps], { actions: [undoBtn] }),
    group('Colores', [listEmpty, list]),
    group('Exportar', [
      exportRow('HEX', () => paletteHexes().join('\n'), null, ''),
      exportRow('CSS', css, file(css, 'text/css'), 'css'),
      exportRow('JSON', json, file(json, 'application/json'), 'json'),
      exportRow('SVG', svg, file(svg, 'image/svg+xml'), 'svg'),
      exportRow('.ase (Adobe)', null, () => paletteToAse(store.active()), 'ase'),
      allAse,
      hint('Illustrator: panel Muestras, menú ☰, “Añadir biblioteca de muestras”, “Otra biblioteca”. Photoshop: panel Muestras, menú ☰, “Importar muestras”.'),
    ]),
  );

  const panelTabs = tabs<TabId>({
    label: 'Herramientas de color',
    tabs: [
      { id: 'color', label: 'Color', content: colorTab },
      { id: 'armonias', label: 'Armonías', content: harmonyTab },
      { id: 'contraste', label: 'Contraste', content: contrastTab },
      { id: 'imagen', label: 'Imagen', content: imageTab },
      { id: 'paleta', label: 'Paleta', content: paletteTab },
    ],
    onChange: (id) => {
      shell.panel.scrollTop = 0;
      renderTab(id);
    },
  });
  panelTabs.classList.add('cc-tabs');
  shell.panel.append(panelTabs);
  function showTab(id: TabId): void {
    panelTabs.setActive(id);
    shell.panel.scrollTop = 0;
    renderTab(id);
  }

  // ================================================= acciones de paleta ====

  // Un solo aviso a la vez: apilados tapan la paleta.
  let closeToast: (() => void) | null = null;
  function notify(text: string, opts?: ToastOptions): void {
    closeToast?.();
    closeToast = toast(text, opts);
  }
  function notifyUndo(text: string, undo: () => void): void {
    notify(text, { action: { label: 'Deshacer', onClick: undo } });
  }
  cleanups.push(() => closeToast?.());

  function undoDelete(): void {
    closeToast?.();
    if (!store.undoDelete()) return;
    renderPalette();
    if (document.activeElement === document.body) addBtn.focus();
  }

  function addCurrent(): void {
    const hex = currentHex();
    const twin = almostEqual(hex, paletteHexes());
    if (!store.addColor(hex)) {
      notify(`${hex} ya está en la paleta.`);
      return;
    }
    renderPalette();
    tiles.lastElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    notify(twin ? `Agregaste ${hex}. Es casi igual a ${twin}, que ya estaba.` : `Agregaste ${hex}.`, { kind: 'ok' });
  }

  function addMany(colors: readonly { hex: string }[]): void {
    const added = store.addColors(colors.map(({ hex }) => ({ hex })));
    renderPalette();
    if (!added) notify('Esos colores ya están en la paleta.');
    else notify(added === 1 ? 'Agregaste 1 color.' : `Agregaste ${added} colores.`, { kind: 'ok' });
  }

  function removeColor(index: number, from: 'dock' | 'list'): void {
    const color = store.active().colors[index];
    if (!color || !store.removeColor(index)) return;
    renderPalette();
    // el botón usado ya no está: el foco sigue en el vecino
    const next = Math.min(index, store.active().colors.length - 1);
    if (next < 0) addBtn.focus();
    else if (from === 'dock') (tiles.children[next] as DockItem).del.focus();
    else (list.children[next] as ColorItem).del.focus();
    notifyUndo(`Quitaste ${color.name ?? color.hex}.`, undoDelete);
  }

  function exportAse(): void {
    downloadBlob(paletteToAse(store.active()), paletteFileName(store.active(), 'ase'));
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

  let warnedUnsaved = false;
  function renderPalette(): void {
    const { palettes, activeId } = store.state();
    const active = store.active();
    paletteSelect.replaceChildren(
      ...palettes.map((p) => {
        const op = el('option', undefined, `${p.name} (${p.colors.length})`);
        op.value = p.id;
        return op;
      }),
    );
    paletteSelect.value = activeId;
    const keys = colorKeys(active.colors);
    renderTiles(keys);
    renderList(keys);
    const empty = active.colors.length === 0;
    dockEmpty.hidden = !empty;
    listEmpty.hidden = !empty;
    if (document.activeElement !== nameField.control) nameField.setValue(active.name);
    undoBtn.disabled = !store.canUndo();
    for (const b of [...exportButtons, shell.action('pixel'), shell.action('ase')]) b.disabled = empty;
    allAse.hidden = palettes.filter((p) => p.colors.length).length < 2;
    markCurrent();
    if (panelTabs.active() === 'contraste') renderContrast();
    if (!store.isSaved() && !warnedUnsaved) {
      warnedUnsaved = true;
      toast('El navegador no dejó guardar: las paletas se pierden al cerrar la página.', { kind: 'error' });
    }
  }

  function markCurrent(): void {
    const { colors } = store.active();
    const hex = currentHex();
    Array.from(tiles.children).forEach((item, i) => {
      (item as DockItem).use.setAttribute('aria-pressed', String(colors[i].hex === hex));
    });
  }

  /** Las pestañas ocultas no se calculan mientras se arrastra un control. */
  function renderTab(id: TabId): void {
    if (id === 'armonias') renderHarmonies();
    else if (id === 'contraste') renderContrast();
  }

  // skip: grupo que se está editando; sus campos NO se reescriben (CMYK↔RGB no
  // es inyectivo, así que re-derivarlos pisaría lo que se está tipeando).
  function renderAll(skip?: EditGroup): void {
    const { rgb, hsl, cmyk, oklch } = model;
    const hex = currentHex();

    if (skip !== 'text') {
      textField.setValue(hex);
      textField.setError(null);
      note.hidden = true;
    }
    hero.style.setProperty('--c', hex);
    hero.style.color = formatHex(bestTextColor(rgb));
    heroHex.textContent = hex;
    heroName.textContent = nearestColorName(rgb);
    for (const { row, text } of formatRows) row.setText(text());
    const cssRow = formatRows[formatRows.length - 1].row; // sólo si el color tiene nombre CSS exacto
    cssRow.hidden = formatColor(rgb, 'name') === hex;

    const h = Math.round(hsl.h);
    const s = Math.round(hsl.s);
    const l = Math.round(hsl.l);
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

    inkTotal.textContent = `Tinta ${Math.round(totalInk(cmyk))} %`;
    const warning = inkWarning(cmyk);
    inkWarn.textContent = warning?.message ?? '';
    inkWarn.hidden = !warning;
    gamutWarn.hidden = inSrgbGamut(oklch);

    markCurrent();
    renderTab(panelTabs.active());
  }

  // Otra pestaña del navegador cambió las paletas.
  const onStorage = (ev: StorageEvent): void => {
    if (ev.key !== PALETTES_KEY) return;
    store.reload();
    renderPalette();
  };
  window.addEventListener('storage', onStorage);
  cleanups.push(() => window.removeEventListener('storage', onStorage));

  renderPalette();
  renderAll();
  scheduleUrl();

  return () => {
    alive = false;
    clearTimeout(urlTimer);
    cleanups.forEach((fn) => fn());
    shell.destroy();
  };
}
