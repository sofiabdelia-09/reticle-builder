// Constructor de Fuentes: arrastrás muchos SVGs (un glifo por archivo), la tool
// los mapea a caracteres por el nombre, previsualiza con la fuente real y exporta
// un .otf. El trabajo se autoguarda en localStorage.
import { parseSVG, type ParsedSVG } from './svgpath.ts';
import { baseName, guessCodepoint, codepointLabel, parseCodepointInput } from './glyphmap.ts';
import { buildFont, computeAdvance, DEFAULT_METRICS, type FontMetrics, type GlyphInput } from './fontbuild.ts';

const SESSION_KEY = 'dt-fonts-session';
const PREVIEW_FAMILY = 'DTFontPreview';
const PUA_START = 0xe000;

interface GlyphEntry {
  id: number;
  fileName: string;
  svgText: string;
  parsed: ParsedSVG | null;
  codepoint: number;
  auto: boolean; // codepoint asignado automáticamente (uso privado)
}

interface State {
  family: string;
  style: string;
  metrics: FontMetrics;
  glyphs: GlyphEntry[];
  sample: string;
  sampleSize: number;
}

const TEMPLATE = `
  <div class="tool-fonts">
    <header class="topbar">
      <div class="topbar-left">
        <a class="back-link" href="#/">← Inicio</a>
        <h1>Constructor de Fuentes</h1>
      </div>
      <div class="topbar-actions">
        <div class="export-actions" id="export-actions">
          <button id="add-svgs" type="button">Agregar SVGs</button>
          <button id="export-otf" type="button" class="primary">Descargar .otf</button>
        </div>
      </div>
    </header>
    <main class="layout">
      <section class="stage" id="fn-stage">
        <div class="fn-empty" id="fn-empty">
          <p>Arrastrá acá los SVGs de tus glifos (uno por archivo) o usá «Agregar SVGs».</p>
          <p class="fn-empty-sub">El nombre del archivo define el carácter: <code>A.svg</code>, <code>ampersand.svg</code>, <code>uni00E9.svg</code>. Los que no se reconozcan van al área de uso privado.</p>
        </div>
        <div class="fn-preview" id="fn-preview" hidden>
          <div class="fn-sample" id="fn-sample"></div>
          <p class="fn-build-msg" id="fn-build-msg"></p>
          <div class="fn-grid" id="fn-grid"></div>
        </div>
      </section>
      <aside class="controls" id="fn-controls"></aside>
    </main>
    <div id="mobile-actions-slot"></div>
  </div>`;

export function mountFonts(app: HTMLElement): () => void {
  app.innerHTML = TEMPLATE;

  const stage = app.querySelector<HTMLElement>('#fn-stage')!;
  const empty = app.querySelector<HTMLElement>('#fn-empty')!;
  const preview = app.querySelector<HTMLElement>('#fn-preview')!;
  const sampleEl = app.querySelector<HTMLElement>('#fn-sample')!;
  const buildMsg = app.querySelector<HTMLElement>('#fn-build-msg')!;
  const grid = app.querySelector<HTMLElement>('#fn-grid')!;
  const controls = app.querySelector<HTMLElement>('#fn-controls')!;

  const state: State = loadSession() ?? {
    family: 'Mi Fuente',
    style: 'Regular',
    metrics: { ...DEFAULT_METRICS },
    glyphs: [],
    sample: 'Hola 123',
    sampleSize: 96,
  };

  let nextId = state.glyphs.reduce((mx, g) => Math.max(mx, g.id), 0) + 1;
  let currentFace: FontFace | null = null;
  let buildTimer: number | null = null;

  // ---------- autosave ----------
  let saveTimer: number | null = null;
  function scheduleSave(): void {
    if (saveTimer != null) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveSession, 500);
  }
  function saveSession(): void {
    if (saveTimer != null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const payload = {
      v: 1,
      family: state.family,
      style: state.style,
      metrics: state.metrics,
      sample: state.sample,
      sampleSize: state.sampleSize,
      // el parsed se recalcula al cargar: guardamos sólo el SVG crudo
      glyphs: state.glyphs.map((g) => ({
        id: g.id,
        fileName: g.fileName,
        svgText: g.svgText,
        codepoint: g.codepoint,
        auto: g.auto,
      })),
    };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(payload));
    } catch {
      /* sin espacio: no se pudo guardar */
    }
  }

  // ---------- alta de glifos ----------
  // Primer codepoint libre en el área de uso privado.
  function nextFreePUA(): number {
    const used = new Set(state.glyphs.map((g) => g.codepoint));
    let cp = PUA_START;
    while (used.has(cp)) cp++;
    return cp;
  }

  function addSVG(fileName: string, svgText: string): void {
    const parsed = parseSVG(svgText);
    let codepoint = guessCodepoint(fileName);
    const auto = codepoint == null;
    if (auto) codepoint = nextFreePUA();
    // evitar pisar un codepoint ya presente (al reconocido lo dejamos; avisará el build)
    state.glyphs.push({ id: nextId++, fileName, svgText, parsed, codepoint: codepoint!, auto });
  }

  function addFiles(files: FileList | File[]): void {
    const list = Array.from(files).filter(
      (f) => f.type === 'image/svg+xml' || f.name.toLowerCase().endsWith('.svg'),
    );
    if (!list.length) return;
    let pending = list.length;
    for (const f of list) {
      const reader = new FileReader();
      reader.onload = () => {
        addSVG(f.name, String(reader.result));
        if (--pending === 0) {
          // ordenar por codepoint para una grilla prolija
          state.glyphs.sort((a, b) => a.codepoint - b.codepoint);
          refresh();
          scheduleSave();
        }
      };
      reader.readAsText(f);
    }
  }

  function removeGlyph(id: number): void {
    state.glyphs = state.glyphs.filter((g) => g.id !== id);
    refresh();
    scheduleSave();
  }

  // ---------- construcción + preview ----------
  function validGlyphs(): GlyphInput[] {
    return state.glyphs
      .filter((g) => g.parsed && g.parsed.cmds.length)
      .map((g) => ({ codepoint: g.codepoint, name: baseName(g.fileName), parsed: g.parsed! }));
  }

  function scheduleBuild(): void {
    if (buildTimer != null) clearTimeout(buildTimer);
    buildTimer = window.setTimeout(rebuild, 200);
  }

  async function rebuild(): Promise<void> {
    const glyphs = validGlyphs();
    if (!glyphs.length) {
      sampleEl.style.fontFamily = '';
      buildMsg.textContent = '';
      return;
    }
    let result: ReturnType<typeof buildFont>;
    try {
      result = buildFont(glyphs, {
        familyName: state.family,
        styleName: state.style,
        metrics: state.metrics,
      });
    } catch (err) {
      buildMsg.textContent = `No se pudo construir la fuente: ${(err as Error).message}`;
      buildMsg.className = 'fn-build-msg is-error';
      return;
    }
    const msgs = [`${glyphs.length} glifo${glyphs.length === 1 ? '' : 's'} en la fuente.`, ...result.warnings];
    buildMsg.textContent = msgs.join('  ·  ');
    buildMsg.className = 'fn-build-msg';

    // cargar la fuente para previsualizar con el texto de muestra
    try {
      if (currentFace) document.fonts.delete(currentFace);
      const face = new FontFace(PREVIEW_FAMILY, result.buffer);
      await face.load();
      document.fonts.add(face);
      currentFace = face;
      sampleEl.style.fontFamily = `${PREVIEW_FAMILY}, sans-serif`;
    } catch {
      // si el navegador rechaza la fuente, al menos queda la grilla de glifos
    }
  }

  // ---------- render ----------
  function refresh(): void {
    const has = state.glyphs.length > 0;
    empty.hidden = has;
    preview.hidden = !has;
    renderSample();
    renderGrid();
    scheduleBuild();
  }

  function renderSample(): void {
    sampleEl.textContent = state.sample || ' ';
    sampleEl.style.fontSize = `${state.sampleSize}px`;
  }

  function renderGrid(): void {
    grid.innerHTML = '';
    for (const g of state.glyphs) {
      const card = document.createElement('div');
      card.className = 'fn-card';
      if (!g.parsed) card.classList.add('is-bad');

      // miniatura: el SVG original tal cual
      const thumb = document.createElement('div');
      thumb.className = 'fn-thumb';
      if (g.parsed && g.parsed.cmds.length) {
        const img = document.createElement('img');
        img.src = `data:image/svg+xml;utf8,${encodeURIComponent(g.svgText)}`;
        img.alt = g.fileName;
        thumb.appendChild(img);
      } else {
        thumb.textContent = '⚠';
      }
      card.appendChild(thumb);

      const fname = document.createElement('div');
      fname.className = 'fn-fname';
      fname.textContent = g.fileName;
      fname.title = g.fileName;
      card.appendChild(fname);

      // input editable del codepoint
      const cpInput = document.createElement('input');
      cpInput.className = 'fn-cp';
      cpInput.value = codepointLabel(g.codepoint);
      cpInput.title = g.auto ? 'Codepoint automático (uso privado). Editable.' : 'Carácter asignado. Editable.';
      cpInput.addEventListener('focus', () => {
        cpInput.value = String.fromCodePoint(g.codepoint);
        cpInput.select();
      });
      cpInput.addEventListener('blur', () => {
        const cp = parseCodepointInput(cpInput.value);
        if (cp != null) {
          g.codepoint = cp;
          g.auto = false;
        }
        cpInput.value = codepointLabel(g.codepoint);
        scheduleBuild();
        scheduleSave();
      });
      cpInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') cpInput.blur();
      });
      card.appendChild(cpInput);

      const meta = document.createElement('div');
      meta.className = 'fn-meta';
      if (g.parsed && g.parsed.cmds.length) {
        meta.textContent = `avance ${computeAdvance(g.parsed, state.metrics)}`;
      } else {
        meta.textContent = g.parsed ? 'sin contornos' : 'SVG ilegible';
      }
      card.appendChild(meta);

      if (g.parsed && g.parsed.warnings.length) {
        const warn = document.createElement('div');
        warn.className = 'fn-warn';
        warn.textContent = g.parsed.warnings.join(' ');
        warn.title = warn.textContent;
        card.appendChild(warn);
      }

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'fn-del';
      del.textContent = '×';
      del.title = 'Quitar';
      del.addEventListener('click', () => removeGlyph(g.id));
      card.appendChild(del);

      grid.appendChild(card);
    }
  }

  // ---------- panel de controles ----------
  function buildControls(): void {
    controls.innerHTML = '';

    const gFont = group('Fuente');
    gFont.appendChild(
      textRow('Familia', state.family, (v) => {
        state.family = v;
        scheduleBuild();
        scheduleSave();
      }),
    );
    gFont.appendChild(
      textRow('Estilo', state.style, (v) => {
        state.style = v;
        scheduleBuild();
        scheduleSave();
      }),
    );

    const gMetrics = group('Métricas (em y baseline)');
    gMetrics.appendChild(
      numberRow('Unidades por em', state.metrics.unitsPerEm, 16, 16384, (v) => {
        state.metrics.unitsPerEm = v;
        onMetricsChange();
      }),
    );
    gMetrics.appendChild(
      numberRow('Ascendente (tope del lienzo)', state.metrics.ascender, 0, 16384, (v) => {
        state.metrics.ascender = v;
        onMetricsChange();
      }),
    );
    gMetrics.appendChild(
      numberRow('Descendente (piso, negativo)', state.metrics.descender, -16384, 0, (v) => {
        state.metrics.descender = v;
        onMetricsChange();
      }),
    );
    const mHint = document.createElement('p');
    mHint.className = 'fn-hint';
    mHint.textContent =
      'El viewBox de cada SVG se mapea al em: su borde superior cae en el ascendente y el inferior en el descendente. La baseline queda a ascendente/em del tope. Con 1000/800/−200 la baseline está al 80% del lienzo.';
    gMetrics.appendChild(mHint);

    const gAdv = group('Avance (espaciado)');
    gAdv.appendChild(
      selectRow(
        'Modo de avance',
        state.metrics.advanceMode,
        [
          { value: 'canvas', label: 'Ancho del lienzo (viewBox)' },
          { value: 'content', label: 'Ancho del dibujo + margen' },
        ],
        (v) => {
          state.metrics.advanceMode = v as FontMetrics['advanceMode'];
          buildControls();
          onMetricsChange();
        },
      ),
    );
    if (state.metrics.advanceMode === 'content') {
      gAdv.appendChild(
        numberRow('Margen lateral (sidebearing)', state.metrics.sidebearing, 0, 2000, (v) => {
          state.metrics.sidebearing = v;
          onMetricsChange();
        }),
      );
    }
    const aHint = document.createElement('p');
    aHint.className = 'fn-hint';
    aHint.textContent =
      state.metrics.advanceMode === 'canvas'
        ? 'El avance de cada glifo = ancho de su lienzo. Controlás el espaciado dibujando cada glifo en su caja de avance.'
        : 'El avance se ajusta al dibujo + un margen igual a cada lado. Útil para íconos/ornamentos sin caja fija.';
    gAdv.appendChild(aHint);

    const gSample = group('Muestra');
    gSample.appendChild(
      textRow('Texto de prueba', state.sample, (v) => {
        state.sample = v;
        renderSample();
        scheduleSave();
      }),
    );
    gSample.appendChild(
      rangeRow('Tamaño', state.sampleSize, 24, 240, 1, (v) => {
        state.sampleSize = v;
        renderSample();
        scheduleSave();
      }),
    );
  }

  function onMetricsChange(): void {
    renderGrid(); // los avances mostrados dependen de las métricas
    scheduleBuild();
    scheduleSave();
  }

  // ---------- fábricas de filas (reusan las clases del panel) ----------
  function group(title: string): HTMLElement {
    const section = document.createElement('div');
    section.className = 'control-group';
    const h = document.createElement('h2');
    h.textContent = title;
    section.appendChild(h);
    controls.appendChild(section);
    return section;
  }
  function labelRow(text: string, stack = false): [HTMLElement, HTMLElement] {
    const row = document.createElement('label');
    row.className = stack ? 'control-row control-row--stack' : 'control-row';
    const name = document.createElement('span');
    name.className = 'control-label';
    const t = document.createElement('span');
    t.textContent = text;
    name.appendChild(t);
    row.appendChild(name);
    return [row, name];
  }
  function textRow(text: string, value: string, onChange: (v: string) => void): HTMLElement {
    const [row] = labelRow(text, true);
    const input = document.createElement('input');
    input.type = 'text';
    input.value = value;
    input.addEventListener('input', () => onChange(input.value));
    row.appendChild(input);
    return row;
  }
  function numberRow(text: string, value: number, min: number, max: number, onChange: (v: number) => void): HTMLElement {
    const [row] = labelRow(text);
    const input = document.createElement('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.value = String(value);
    input.addEventListener('input', () => {
      const v = Math.round(Number(input.value));
      if (!Number.isNaN(v) && v >= min && v <= max) onChange(v);
    });
    row.appendChild(input);
    return row;
  }
  function rangeRow(text: string, value: number, min: number, max: number, step: number, onChange: (v: number) => void): HTMLElement {
    const [row, name] = labelRow(text, true);
    const badge = document.createElement('span');
    badge.className = 'pa-value';
    badge.textContent = String(value);
    name.appendChild(badge);
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'pa-range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      badge.textContent = String(v);
      onChange(v);
    });
    row.appendChild(input);
    return row;
  }
  function selectRow(text: string, value: string, options: { value: string; label: string }[], onChange: (v: string) => void): HTMLElement {
    const [row] = labelRow(text, true);
    const select = document.createElement('select');
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }
    select.value = value;
    select.addEventListener('change', () => onChange(select.value));
    row.appendChild(select);
    return row;
  }

  // ---------- entrada de archivos ----------
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.svg,image/svg+xml';
  fileInput.multiple = true;
  fileInput.hidden = true;
  app.appendChild(fileInput);
  fileInput.addEventListener('change', () => {
    if (fileInput.files) addFiles(fileInput.files);
    fileInput.value = '';
  });
  app.querySelector<HTMLButtonElement>('#add-svgs')!.addEventListener('click', () => fileInput.click());

  stage.addEventListener('dragover', (e) => {
    e.preventDefault();
    stage.classList.add('is-dragover');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('is-dragover'));
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('is-dragover');
    if (e.dataTransfer?.files) addFiles(e.dataTransfer.files);
  });

  // ---------- exportar ----------
  app.querySelector<HTMLButtonElement>('#export-otf')!.addEventListener('click', () => {
    const glyphs = validGlyphs();
    if (!glyphs.length) {
      alert('Agregá al menos un SVG con contornos.');
      return;
    }
    const { buffer } = buildFont(glyphs, {
      familyName: state.family,
      styleName: state.style,
      metrics: state.metrics,
    });
    const safe = (state.family || 'MiFuente').replace(/[^\w.-]+/g, '-');
    download(new Blob([buffer], { type: 'font/otf' }), `${safe}.otf`);
  });

  // ---------- responsive / layout ----------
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

  buildControls();
  refresh();

  return () => {
    saveSession();
    if (currentFace) document.fonts.delete(currentFace);
    if (buildTimer != null) clearTimeout(buildTimer);
    mobileMq.removeEventListener('change', placeExportActions);
  };

  // ---------- sesión ----------
  function loadSession(): State | null {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      if (!o || !Array.isArray(o.glyphs)) return null;
      const metrics: FontMetrics = { ...DEFAULT_METRICS, ...(o.metrics || {}) };
      const glyphs: GlyphEntry[] = o.glyphs.map((g: Record<string, unknown>) => ({
        id: Number(g.id) || 0,
        fileName: String(g.fileName || ''),
        svgText: String(g.svgText || ''),
        parsed: parseSVG(String(g.svgText || '')),
        codepoint: Number(g.codepoint) || PUA_START,
        auto: Boolean(g.auto),
      }));
      return {
        family: String(o.family || 'Mi Fuente'),
        style: String(o.style || 'Regular'),
        metrics,
        glyphs,
        sample: String(o.sample ?? 'Hola 123'),
        sampleSize: Number(o.sampleSize) || 96,
      };
    } catch {
      return null;
    }
  }
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.download = filename;
  a.href = url;
  a.click();
  URL.revokeObjectURL(url);
}
