// Constructor de Fuentes: se sueltan los SVG (uno por letra), se mapean a caracteres por
// el nombre, se ve el resultado con la fuente real y se exporta un .otf. El estado y sus
// reglas están en fontsmodel.ts; el mapa de caracteres en fontsmap.ts y el panel en
// fontspanel.ts. El trabajo se guarda solo en localStorage, como proyecto .dtfont.
import { buildFont, fontFileName, type BuildResult } from './fontbuild.ts';
import { PROJECT_EXTENSION, parseFontProject, serializeFontProject } from './fontproject.ts';
import {
  SPACE, addComposed, defaultState, importGlyphs, inspectFont, missingInText, parseSession, stateFromProject,
  type FontState, type GlyphEntry,
} from './fontsmodel.ts';
import { EXAMPLE_FILES, EXAMPLE_SAMPLE } from './fontsexample.ts';
import { charName, createGlyphMap } from './fontsmap.ts';
import { createFontPanel } from './fontspanel.ts';
import { glyphTemplateSVG, recommendedFileName } from './glyphtemplate.ts';
import { button, rangeRow } from './ui/controls.ts';
import { alertDialog, confirmDialog } from './ui/dialog.ts';
import { el } from './ui/dom.ts';
import { downloadBlob, safeFileName } from './ui/download.ts';
import { createDropzone } from './ui/dropzone.ts';
import { mountShell } from './ui/shell.ts';
import { toast } from './ui/toast.ts';

const SESSION_KEY = 'dt-fonts-session';
const PREVIEW_FAMILY = 'DTFontPreview';
const WATERFALL = [96, 64, 48, 32, 24, 16, 12];

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const isProject = (f: File): boolean => f.name.toLowerCase().endsWith(PROJECT_EXTENSION);

export function mountFonts(app: HTMLElement): () => void {
  let alive = true;
  const session = readSession();
  const state: FontState = session?.state ?? defaultState();
  let insp = inspectFont(state);
  let selected: number | null = null;
  let waterfall = false;

  const shell = mountShell(app, {
    toolId: 'fonts',
    actions: [
      { id: 'add', label: 'Agregar SVG', icon: 'upload', onClick: () => pickFor(null) },
      { id: 'otf', label: 'Descargar .otf', icon: 'download', variant: 'primary', disabled: true, onClick: exportOtf },
    ],
  });

  // ---------- lienzo ----------
  const canvas = el('div', 'ui-canvas fn-canvas');
  // Carácter al que va lo próximo que se suelte o se elija; null = según el nombre.
  let target: number | null = null;
  const takeTarget = (): number | null => {
    const cp = target;
    target = null;
    return cp;
  };
  // Va antes que createDropzone: en la captura se anota sobre qué casillero se soltó.
  canvas.addEventListener('dragover', (ev) => map.markDrop(map.cellCode(ev.target)));
  canvas.addEventListener('dragleave', (ev) => {
    if (!canvas.contains(ev.relatedTarget as Node | null)) map.markDrop(null);
  });
  canvas.addEventListener('drop', (ev) => {
    target = map.cellCode(ev.target);
    map.markDrop(null);
  }, true);

  const drop = createDropzone({
    title: 'Soltá los SVG de tus letras',
    text: 'Un archivo por letra. El nombre dice cuál es: ñ.svg, a_mayus.svg, ampersand.svg.',
    buttonLabel: 'Elegir SVG',
    accept: `.svg,image/svg+xml,${PROJECT_EXTENSION}`,
    multiple: true,
    icon: 'toolFonts',
    target: canvas,
    onFiles: (files) => void addFiles(files, takeTarget()),
    onReject: () => {
      target = null;
      toast('Sólo se pueden cargar archivos SVG o proyectos .dtfont.', { kind: 'error' });
    },
  });
  drop.input.addEventListener('cancel', () => (target = null));
  const starters = el('div', 'ui-btn-row fn-starters');
  starters.append(
    button({ label: 'Probar con un ejemplo', variant: 'link', onClick: loadExample }),
    button({ label: 'Bajar plantilla', variant: 'link', onClick: () => downloadTemplate(null, Math.round(state.metrics.unitsPerEm * 0.6)) }),
    button({ label: 'Abrir proyecto', variant: 'link', onClick: () => projectInput.click() }),
  );
  drop.el.append(starters);

  const projectInput = el('input', 'ui-sr');
  projectInput.type = 'file';
  projectInput.tabIndex = -1;
  projectInput.setAttribute('aria-hidden', 'true');
  projectInput.addEventListener('change', () => {
    const file = projectInput.files?.[0];
    projectInput.value = '';
    if (file) void openProject(file);
  });

  const work = el('div', 'fn-work');
  const text = el('input', 'ui-input fn-text');
  text.type = 'text';
  text.spellcheck = false;
  text.placeholder = 'Escribí para probar la fuente';
  text.setAttribute('aria-label', 'Texto de prueba');
  text.addEventListener('input', () => {
    state.sample = text.value;
    renderSample();
    scheduleSave();
  });
  const size = rangeRow({
    label: 'Tamaño', value: state.sampleSize, min: 12, max: 240, format: (v) => `${v} px`,
    onChange: (v) => {
      state.sampleSize = v;
      renderSample();
      scheduleSave();
    },
  });
  size.classList.add('fn-size');
  const sizesBtn = button({
    label: 'Varios tamaños',
    onClick: () => {
      waterfall = !waterfall;
      renderSample();
    },
  });
  const previewBar = el('div', 'fn-preview-bar');
  previewBar.append(text, size, sizesBtn);
  const sample = el('div', 'fn-sample');
  sample.tabIndex = 0; // se puede recorrer con el teclado
  sample.setAttribute('role', 'region');
  sample.setAttribute('aria-label', 'Vista previa con tu fuente');
  const missing = el('div', 'fn-missing-list');
  const problem = el('p', 'ui-hint ui-hint--error fn-problem');
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  const preview = el('section', 'fn-preview');
  preview.append(previewBar, sample, missing, problem);

  const map = createGlyphMap({ onSelect: select, onCompose: () => compose([...insp.suggestions.keys()]) });
  work.append(preview, map.bar, map.el);
  canvas.append(drop.el, work);
  shell.stage.append(canvas, projectInput);

  // ---------- panel ----------
  let built: BuildResult | null = null;
  const panel = createFontPanel(shell.panel, {
    state,
    inspection: () => insp,
    selected: () => selected,
    build: () => built,
    changed,
    pickFor,
    assign: (g, cp) => void assign(g, cp),
    remove: (g) => edit(() => (state.glyphs = state.glyphs.filter((x) => x !== g)), `Quitaste ${charName(g.codepoint)}.`),
    keep: (g) =>
      edit(
        () => (state.glyphs = state.glyphs.filter((x) => x === g || x.codepoint !== g.codepoint)),
        `Quedó «${g.fileName}» para ${charName(g.codepoint)}.`,
      ),
    compose: (cp) => compose([cp]),
    template: downloadTemplate,
    saveProject,
    openProject: () => projectInput.click(),
    clear: () => void clearAll(),
  });

  function select(cp: number): void {
    selected = cp;
    map.setSelected(cp);
    panel.setTab('glyph');
    panel.showGlyph();
  }

  // ---------- cambios ----------
  let closeUndo: (() => void) | null = null;

  /** Cambió algo del estado. No rehace los campos del panel: puede ser uno el que cambió. */
  function changed(): void {
    // Deshacer vuelve a la foto anterior: con un cambio nuevo encima, lo pisaría.
    closeUndo?.();
    closeUndo = null;
    insp = inspectFont(state);
    renderGlyphs();
    panel.refresh();
    scheduleBuild();
    scheduleSave();
  }

  /** Cambio en la lista de letras, con aviso y "Deshacer". */
  function edit(fn: () => void, message?: string): void {
    const before = state.glyphs.map((g) => ({ ...g }));
    fn();
    changed();
    panel.showGlyph();
    if (!message) return;
    closeUndo = toast(message, {
      action: {
        label: 'Deshacer',
        onClick: () => {
          state.glyphs = before;
          changed();
          panel.showGlyph();
        },
      },
    });
  }

  function replaceState(next: FontState): void {
    Object.assign(state, next);
    selected = null;
    map.setSelected(null);
    syncPreviewFields();
    changed();
    panel.rebuild();
  }

  function syncPreviewFields(): void {
    text.value = state.sample;
    size.setValue(state.sampleSize);
  }

  function renderGlyphs(): void {
    const has = state.glyphs.length > 0;
    drop.el.hidden = has;
    work.hidden = !has;
    shell.action('otf').disabled = !insp.exported.length;
    map.update(insp);
    renderSample();
  }

  // ---------- entrada de archivos ----------
  function pickFor(cp: number | null): void {
    target = cp;
    drop.open();
  }

  async function addFiles(files: File[], cp: number | null): Promise<void> {
    const project = files.find(isProject);
    if (project) return openProject(project);
    const unreadable: string[] = [];
    const read = await Promise.all(
      files.map(async (f) => {
        try {
          return { name: f.name, text: await f.text() };
        } catch {
          unreadable.push(f.name);
          return null;
        }
      }),
    );
    if (!alive) return;
    const list = read.filter((f) => f !== null);
    // El casillero elegido vale para un archivo solo; con varios manda el nombre.
    const single = list.length === 1 ? cp : null;
    let summary: ReturnType<typeof importGlyphs> | null = null;
    const before = state.glyphs.map((g) => ({ ...g }));
    edit(() => (summary = importGlyphs(state, list, single)));
    const { added, replaced, unreadable: broken } = summary!;
    unreadable.push(...broken);

    const loaded: GlyphEntry[] = [...added, ...replaced];
    if (loaded.length === 1) select(loaded[0].codepoint);
    if (loaded.length) {
      const codes = new Set(loaded.map((g) => g.codepoint));
      const review = [...codes].filter(
        (c) => insp.byCode.get(c)!.length > 1 || insp.reports.get(insp.byCode.get(c)![0].id)!.level !== 'ok',
      ).length;
      const parts: string[] = [];
      if (added.length) parts.push(plural(added.length, 'letra agregada', 'letras agregadas'));
      if (replaced.length) parts.push(plural(replaced.length, 'reemplazada', 'reemplazadas'));
      if (review) parts.push(`${review} a revisar`);
      closeUndo = toast(`${parts.join(', ')}.`, {
        kind: review ? 'info' : 'ok',
        action: {
          label: 'Deshacer',
          onClick: () => {
            state.glyphs = before;
            changed();
            panel.showGlyph();
          },
        },
      });
    }
    if (unreadable.length) {
      const names = unreadable.slice(0, 8).join('\n') + (unreadable.length > 8 ? `\n…y ${unreadable.length - 8} más` : '');
      void alertDialog({
        title: unreadable.length === 1 ? 'No pude leer un archivo' : `No pude leer ${unreadable.length} archivos`,
        text: `Están dañados o no son SVG, y no se cargaron:\n${names}`,
        danger: true,
      });
    }
  }

  function loadExample(): void {
    state.sample = EXAMPLE_SAMPLE;
    syncPreviewFields();
    edit(() => {
      importGlyphs(state, EXAMPLE_FILES);
      addComposed(state, [...inspectFont(state).suggestions.values()]);
    });
  }

  function compose(codes: number[]): void {
    const list = codes.flatMap((cp) => insp.suggestions.get(cp) ?? []);
    if (!list.length) return;
    const names = list.map((s) => charName(s.codepoint)).join(' ');
    const check = list.some((s) => s.note) ? ' Revisá las que llevan «i»: no pude separarle el punto.' : '';
    edit(() => addComposed(state, list), `Armé ${names}.${check}`);
  }

  async function assign(g: GlyphEntry, cp: number): Promise<void> {
    const others = state.glyphs.filter((x) => x !== g && x.codepoint === cp);
    if (others.length) {
      const ok = await confirmDialog({
        title: `Ya hay un dibujo para «${charName(cp)}»`,
        text: `Si seguís, «${g.fileName}» reemplaza a «${others[others.length - 1].fileName}».`,
        okLabel: 'Reemplazar',
      });
      if (!alive) return;
      if (!ok || !state.glyphs.includes(g)) return panel.showGlyph();
    }
    const from = g.codepoint;
    if (selected === from) selected = cp;
    edit(() => {
      g.codepoint = cp;
      g.auto = false;
      state.glyphs = state.glyphs.filter((x) => !others.includes(x));
    }, others.length ? `«${g.fileName}» quedó para ${charName(cp)}.` : undefined);
    map.setSelected(selected);
  }

  async function clearAll(): Promise<void> {
    const ok = await confirmDialog({
      title: '¿Borrar todo?',
      text: 'Se borran los dibujos, los ajustes y los datos de la fuente. Si los querés conservar, guardá antes el proyecto.',
      okLabel: 'Borrar todo',
      danger: true,
    });
    if (ok && alive) replaceState(defaultState());
  }

  // ---------- proyecto y plantilla ----------
  function saveProject(): void {
    const name = safeFileName(`${state.family}-${state.style}`, 'mi-fuente');
    downloadBlob(new Blob([serializeFontProject(state)], { type: 'application/json' }), name + PROJECT_EXTENSION);
  }

  async function openProject(file: File): Promise<void> {
    let res: ReturnType<typeof parseFontProject>;
    try {
      res = parseFontProject(await file.text());
    } catch {
      res = { ok: false, error: 'No se pudo leer el archivo.' };
    }
    if (!alive) return;
    if (!res.ok) return alertDialog({ title: 'No se pudo abrir el proyecto', text: res.error, danger: true });
    if (state.glyphs.length) {
      const ok = await confirmDialog({
        title: '¿Abrir este proyecto?',
        text: `«${file.name}» reemplaza lo que tenés cargado ahora. Si no lo guardaste, se pierde.`,
        okLabel: 'Abrir',
        danger: true,
      });
      if (!ok || !alive) return;
    }
    replaceState(stateFromProject(res.project));
    if (res.warnings.length) {
      const extra = res.warnings.length > 8 ? `\n…y ${res.warnings.length - 8} más` : '';
      void alertDialog({ title: 'El proyecto se abrió con cambios', text: res.warnings.slice(0, 8).join('\n') + extra });
    } else toast(`Abriste ${state.family} ${state.style}.`, { kind: 'ok' });
  }

  function downloadTemplate(cp: number | null, width: number): void {
    try {
      const svg = glyphTemplateSVG(state.metrics, { width, label: cp == null ? undefined : charName(cp) });
      // Con el nombre recomendado, al subirla ya va a su casillero.
      downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), cp == null ? 'plantilla-letra.svg' : recommendedFileName(cp));
    } catch (err) {
      void alertDialog({ title: 'No se pudo armar la plantilla', text: (err as Error).message, danger: true });
    }
  }

  // ---------- construcción y vista previa ----------
  let buildTimer = 0;
  let buildSeq = 0; // sólo la última construcción llega a la pantalla
  let face: FontFace | null = null;

  function build(): BuildResult {
    return buildFont(insp.inputs, {
      familyName: state.family,
      styleName: state.style,
      metrics: state.metrics,
      metadata: state.metadata,
      spaceAdvance: state.spaceAdvance,
    });
  }

  function scheduleBuild(): void {
    clearTimeout(buildTimer);
    buildTimer = window.setTimeout(() => void rebuild(), 200);
  }

  function useFace(next: FontFace | null): void {
    if (next) document.fonts.add(next);
    if (face) document.fonts.delete(face);
    face = next;
    if (next) sample.style.setProperty('--fn-font', `"${next.family.replace(/["']/g, '')}"`);
    else sample.style.removeProperty('--fn-font');
  }

  function showProblem(message: string | null): void {
    problem.textContent = message ?? '';
    problem.hidden = !message;
  }

  async function rebuild(): Promise<void> {
    const seq = ++buildSeq;
    built = null;
    if (!insp.exported.length) {
      useFace(null);
      showProblem(state.glyphs.length ? 'Todavía no hay ninguna letra que se pueda exportar: tocá las marcadas para ver qué les falta.' : null);
      panel.refresh();
      return;
    }
    try {
      built = build();
    } catch (err) {
      showProblem(`No se pudo armar la fuente. ${(err as Error).message}`);
      panel.refresh();
      return;
    }
    panel.refresh();
    try {
      // Un nombre por construcción: con el mismo, el navegador puede mostrar la anterior.
      const next = new FontFace(`${PREVIEW_FAMILY}${seq}`, built.buffer);
      await next.load();
      if (seq !== buildSeq) return; // ya hay otra en camino, o se salió de la herramienta
      useFace(next);
      showProblem(null);
    } catch {
      if (seq === buildSeq) showProblem('El navegador no pudo mostrar la fuente. Revisá las letras marcadas antes de descargarla.');
    }
  }

  function renderSample(): void {
    const has = (ch: string): boolean => /\s/.test(ch) || insp.winner.has(ch.codePointAt(0)!);
    const line = (px: number): HTMLElement => {
      const row = el('div', 'fn-line');
      row.style.fontSize = `${px}px`;
      let run = '';
      for (const ch of state.sample || ' ') {
        if (has(ch)) {
          run += ch;
          continue;
        }
        row.append(run, el('span', 'fn-absent', ch));
        run = '';
      }
      row.append(run);
      return row;
    };
    sizesBtn.setAttribute('aria-pressed', String(waterfall));
    size.setDisabled(waterfall);
    sample.classList.toggle('is-waterfall', waterfall);
    sample.replaceChildren(
      ...(waterfall
        ? WATERFALL.map((px) => {
            const row = el('div', 'fn-step');
            row.append(el('span', 'fn-step-size', String(px)), line(px));
            return row;
          })
        : [line(state.sampleSize)]),
    );
    const absent = missingInText(state.sample, insp);
    missing.hidden = !absent.length;
    missing.replaceChildren(
      el('span', undefined, 'Faltan en este texto:'),
      ...absent.slice(0, 12).map((cp) => button({ label: charName(cp), size: 'sm', title: `Ver ${charName(cp)}`, onClick: () => select(cp) })),
      ...(absent.length > 12 ? [`y ${absent.length - 12} más`] : []),
    );
  }

  // ---------- exportar ----------
  function exportOtf(): void {
    let result: BuildResult;
    try {
      result = build();
    } catch (err) {
      void alertDialog({ title: 'No se pudo armar la fuente', text: (err as Error).message, danger: true });
      return;
    }
    downloadBlob(new Blob([result.buffer], { type: 'font/otf' }), fontFileName(state.family, state.style));

    const drawn = insp.winner.size - (insp.winner.has(SPACE) ? 1 : 0);
    const notes: string[] = [];
    if (result.spaceGenerated) notes.push('el espacio lo agregué yo');
    const empty = state.glyphs.length - insp.exported.length;
    if (empty) notes.push(plural(empty, 'dibujo quedó afuera por no tener relleno', 'dibujos quedaron afuera por no tener relleno'));
    if (result.replaced.length) notes.push(plural(result.replaced.length, 'repetido quedó afuera', 'repetidos quedaron afuera'));
    if (result.glyphWarnings.length) notes.push(plural(result.glyphWarnings.length, 'letra puede salir de otro tamaño', 'letras pueden salir de otro tamaño'));
    toast(`Fuente con ${plural(drawn, 'carácter', 'caracteres')}${notes.length ? `; ${notes.join('; ')}` : ''}.`, {
      kind: empty || result.replaced.length ? 'info' : 'ok',
      duration: 6000,
    });
  }

  // ---------- guardado ----------
  let saveTimer = 0;
  let warnedFull = false;
  function save(): void {
    clearTimeout(saveTimer);
    saveTimer = 0;
    try {
      localStorage.setItem(SESSION_KEY, serializeFontProject(state));
      warnedFull = false;
    } catch {
      if (warnedFull) return;
      warnedFull = true;
      toast('No entra en el guardado automático de este navegador. Guardá el proyecto en un archivo para no perderlo.', {
        kind: 'error',
        duration: 0,
        action: { label: 'Guardar proyecto', onClick: saveProject },
      });
    }
  }
  function scheduleSave(): void {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(save, 500);
  }
  const flushSave = (): void => {
    if (saveTimer) save();
  };
  window.addEventListener('pagehide', flushSave);

  // ---------- arranque ----------
  syncPreviewFields();
  renderGlyphs();
  panel.rebuild();
  void rebuild();
  if (session?.repaired) {
    toast(`${plural(session.repaired, 'dibujo tenía', 'dibujos tenían')} un código inválido: quedó en «Otros» para que le asignes su carácter.`);
  }

  return () => {
    alive = false;
    buildSeq++;
    clearTimeout(buildTimer);
    flushSave();
    window.removeEventListener('pagehide', flushSave);
    closeUndo?.();
    useFace(null);
    panel.destroy();
    drop.destroy();
    shell.destroy();
  };
}

function readSession(): ReturnType<typeof parseSession> {
  try {
    return parseSession(localStorage.getItem(SESSION_KEY));
  } catch {
    return null; // sin permiso para leer localStorage
  }
}
