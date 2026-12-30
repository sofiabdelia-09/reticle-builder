// Panel del Constructor de Fuentes: carácter elegido, datos de la fuente, espaciado y
// archivos. Escribe directo en el estado y avisa por `host.changed()`.
import {
  DEFAULT_SPACE_EM, describeMetrics, fontFileName, parseStyle, postScriptName,
  type BuildResult, type FontMetadata, type FontMetrics,
} from './fontbuild.ts';
import { SPACE, effectiveSpacing, type FontState, type GlyphEntry, type Inspection } from './fontsmodel.ts';
import { charName } from './fontsmap.ts';
import { codepointLabel, glyphNameFor, readCodepointInput } from './glyphmap.ts';
import { recommendedFileName } from './glyphtemplate.ts';
import { cmdsBounds, parsedToSVG } from './svgpath.ts';
import { button, columns, group, hint, numberRow, segmented, tabs, textRow, type NumberField } from './ui/controls.ts';
import { el, uid } from './ui/dom.ts';
import { toast } from './ui/toast.ts';

export type PanelTab = 'glyph' | 'font' | 'spacing' | 'files';

export interface PanelHost {
  state: FontState;
  inspection: () => Inspection;
  selected: () => number | null;
  /** Última fuente construida (puede ir un instante atrás de lo que se escribe). */
  build: () => BuildResult | null;
  /** Cambió un dato del estado: revisar, reconstruir y guardar. */
  changed: () => void;
  pickFor: (cp: number) => void;
  assign: (g: GlyphEntry, cp: number) => void;
  remove: (g: GlyphEntry) => void;
  /** Se queda con este dibujo y saca los otros del mismo carácter. */
  keep: (g: GlyphEntry) => void;
  compose: (cp: number) => void;
  template: (cp: number | null, width: number) => void;
  saveProject: () => void;
  openProject: () => void;
  clear: () => void;
}

export interface FontPanel {
  /** Rehace todo (al abrir un proyecto o borrar todo). */
  rebuild(): void;
  /** Rehace la pestaña del carácter elegido. */
  showGlyph(): void;
  /** Actualiza textos y dibujos sin tocar los campos. */
  refresh(): void;
  setTab(tab: PanelTab): void;
  destroy(): void;
}

const num = (v: number): string => String(Math.round(v * 100) / 100).replace('.', ',');

export function createFontPanel(root: HTMLElement, host: PanelHost): FontPanel {
  const { state } = host;
  let tab: PanelTab = 'font';
  let templateWidth: number | null = null; // null = 0,6 em
  let live: Array<() => void> = []; // textos de las pestañas fijas
  let liveGlyph: Array<() => void> = []; // los de la pestaña del carácter
  let setActive: (t: PanelTab) => void = () => {};
  const glyphPane = el('div', 'fn-pane');

  // Un campo que se confirma al perder el foco rehace el mapa: si el foco se perdió por
  // tocar un casillero, hay que esperar a que termine ese clic.
  let pressed = false;
  const onDown = (): void => void (pressed = true);
  const onUp = (): void => void (pressed = false);
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  function afterPointer(fn: () => void): void {
    if (!pressed) return fn();
    const run = (): void => {
      window.removeEventListener('pointerup', run);
      window.removeEventListener('pointercancel', run);
      window.setTimeout(fn);
    };
    window.addEventListener('pointerup', run);
    window.addEventListener('pointercancel', run);
  }

  // ---------- carácter ----------
  // El glifo tal como quedó en la fuente, con su caja de avance y las líneas de la fuente.
  function drawProof(box: HTMLElement, cp: number): void {
    const built = host.build();
    const insp = host.inspection();
    const entry = insp.winner.get(cp);
    const ch = String.fromCodePoint(cp);
    // La fuente construida puede no tener todavía una letra recién cargada.
    if (!built || !entry || !built.font.charToGlyphIndex(ch)) {
      const any = insp.byCode.get(cp)?.slice(-1)[0]?.parsed ?? insp.suggestions.get(cp)?.parsed;
      if (any?.cmds.length) box.innerHTML = parsedToSVG(any);
      else box.replaceChildren(el('span', 'fn-proof-char', cp === SPACE ? '␠' : charName(cp)));
      return;
    }
    const glyph = built.font.charToGlyph(ch);
    const adv = glyph.advanceWidth ?? 0;
    const { ascender, descender } = state.metrics;
    const d = glyph.path.commands
      .map((c) => {
        if (c.type === 'Z') return 'Z';
        if (c.type === 'C') return `C${c.x1} ${-c.y1} ${c.x2} ${-c.y2} ${c.x} ${-c.y}`;
        if (c.type === 'Q') return `Q${c.x1} ${-c.y1} ${c.x} ${-c.y}`;
        return `${c.type}${c.x} ${-c.y}`;
      })
      .join('');
    const m = describeMetrics(state.metrics, insp.inputs);
    const pad = (ascender - descender) * 0.08;
    const x0 = -pad;
    const x1 = Math.max(adv, 1) + pad;
    const line = (y: number, cls: string): string => `<path class="fn-guide ${cls}" d="M${x0} ${-y}H${x1}"/>`;
    const side = (x: number): string => `<path class="fn-guide is-side" d="M${x} ${-ascender}V${-descender}"/>`;
    box.innerHTML =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x0} ${-ascender - pad} ${x1 - x0} ${ascender - descender + 2 * pad}">` +
      line(ascender, 'is-edge') + line(m.capHeight.units, 'is-cap') + line(m.xHeight.units, 'is-x') +
      line(0, 'is-base') + line(descender, 'is-edge') + side(0) + side(adv) +
      `<path class="fn-ink" d="${d}"/></svg>`;
  }

  function glyphHead(cp: number, title: string, sub: string): HTMLElement {
    const box = el('div', 'fn-proof');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', `Vista de ${charName(cp)} con sus líneas de referencia`);
    liveGlyph.push(() => drawProof(box, cp));
    const text = el('div', 'fn-glyph-head');
    text.append(el('strong', undefined, title), el('span', undefined, sub));
    const wrap = el('div', 'fn-glyph-top');
    wrap.append(box, text);
    return wrap;
  }

  function codeRow(g: GlyphEntry): HTMLElement {
    const shown = (): string => {
      const label = codepointLabel(g.codepoint);
      return label.startsWith('·') || label.startsWith('␠') ? label.split(/\s+/)[1] : label.split(/\s+/)[0];
    };
    const row = textRow({
      label: 'Carácter',
      value: shown(),
      hint: 'Un carácter suelto (ñ) o su código (U+00F1).',
      maxLength: 12,
      onChange: () => row.setError(null),
    });
    row.control.classList.add('fn-code');
    row.control.addEventListener('focus', () => row.control.select());
    row.control.addEventListener('change', () => {
      const { codepoint, message } = readCodepointInput(row.control.value);
      if (codepoint == null) {
        row.setError(`${message} Sigue asignado a ${charName(g.codepoint)}.`);
        return;
      }
      if (codepoint === g.codepoint) row.setValue(shown());
      else afterPointer(() => host.assign(g, codepoint));
    });
    return row;
  }

  function adjustGroup(g: GlyphEntry): HTMLElement {
    const spacing = () => effectiveSpacing(g, state, host.inspection().layout);
    const start = spacing();
    const fields: Partial<Record<'left' | 'right', NumberField>> = {};
    const own = (): boolean => [g.leftBearing, g.rightBearing, g.scale, g.offsetY].some((v) => v != null);
    const reset = button({
      label: 'Quitar ajustes',
      variant: 'link',
      onClick: () => {
        g.leftBearing = g.rightBearing = g.scale = g.offsetY = undefined;
        host.changed();
        showGlyph();
      },
    });
    const info = hint('');
    liveGlyph.push(() => {
      const s = spacing();
      info.textContent = `Avance: ${s.advance} unidades. Los márgenes van del borde del dibujo al borde de la letra; los que no toques siguen el modo de la pestaña Espaciado.`;
      if (g.leftBearing == null) fields.left?.setValue(s.left);
      if (g.rightBearing == null) fields.right?.setValue(s.right);
      reset.hidden = !own();
    });
    const field = (label: string, value: number, min: number, max: number, set: (v: number) => void, unit?: string): NumberField =>
      numberRow({
        label, value, min, max, unit, stack: true, integer: !unit,
        onChange: (v) => {
          set(v);
          host.changed();
        },
      });
    fields.left = field('Margen izq.', start.left, -16384, 16384, (v) => (g.leftBearing = v));
    fields.right = field('Margen der.', start.right, -16384, 16384, (v) => (g.rightBearing = v));
    return group(
      'Ajustes de esta letra',
      [
        columns(fields.left, fields.right),
        columns(
          field('Escala', (g.scale ?? 1) * 100, 1, 10000, (v) => (g.scale = v === 100 ? undefined : v / 100), '%'),
          field('Subir / bajar', g.offsetY ?? 0, -16384, 16384, (v) => (g.offsetY = v || undefined)),
        ),
        info,
      ],
      { actions: [reset] },
    );
  }

  function duplicatesGroup(list: GlyphEntry[], winner: GlyphEntry | undefined): HTMLElement {
    const rows = list.map((g) => {
      const card = el('div', `ui-card fn-dup${g === winner ? ' is-active' : ''}`);
      const thumb = el('div', 'fn-dup-art');
      if (g.parsed?.cmds.length) thumb.innerHTML = parsedToSVG(g.parsed);
      const text = el('div', 'fn-dup-text');
      const file = el('span', undefined, g.fileName);
      file.title = g.fileName;
      text.append(file, el('small', undefined, g === winner ? 'Es el que va a la fuente' : 'Queda afuera'));
      card.append(thumb, text, button({ label: 'Usar este', size: 'sm', onClick: () => host.keep(g) }));
      return card;
    });
    return group('Dibujos repetidos', [
      hint(`Hay ${list.length} archivos para «${charName(list[0].codepoint)}» y la fuente lleva uno solo. Elegí cuál queda, o cambiale el carácter al otro.`, 'warn'),
      ...rows,
    ]);
  }

  function loadedPane(cp: number, g: GlyphEntry, list: GlyphEntry[]): Node[] {
    const insp = host.inspection();
    const report = insp.reports.get(g.id)!;
    const nodes: Node[] = [glyphHead(cp, charName(cp), `${codepointLabel(cp).split(/\s+/)[1]} · ${glyphNameFor(cp)}`)];
    if (list.length > 1) nodes.push(duplicatesGroup(list, insp.winner.get(cp)));

    const file = el('p', 'fn-file', g.fileName);
    file.title = g.fileName;
    const drawing = group('Dibujo', [file]);
    if (report.level === 'error') drawing.body.append(hint('Así no va a la fuente: no tiene ninguna forma con relleno.', 'error'));
    for (const text of report.issues) drawing.body.append(hint(text, report.level === 'error' ? 'error' : 'warn'));
    if (g.auto) drawing.body.append(hint('No reconocí el nombre del archivo, así que quedó en un código de uso privado. Si es una letra o un signo, escribilo acá abajo.'));
    const actions = el('div', 'ui-btn-row');
    actions.append(
      button({ label: 'Reemplazar', icon: 'upload', size: 'sm', onClick: () => host.pickFor(cp) }),
      button({ label: 'Quitar', icon: 'trash', size: 'sm', onClick: () => host.remove(g) }),
    );
    drawing.body.append(codeRow(g), actions);
    nodes.push(drawing);
    if (g.parsed && cmdsBounds(g.parsed.cmds)) nodes.push(adjustGroup(g));
    else if (report.level !== 'error') {
      const info = hint('');
      liveGlyph.push(() => (info.textContent = `Ancho: ${effectiveSpacing(g, state, host.inspection().layout).advance} unidades. Sale del ancho del lienzo del archivo.`));
      drawing.body.append(info);
    }
    return nodes;
  }

  function holePane(cp: number): Node[] {
    const suggestion = host.inspection().suggestions.get(cp);
    const nodes: Node[] = [glyphHead(cp, charName(cp), `${codepointLabel(cp).split(/\s+/)[1]} · sin dibujo`)];
    const upload = button({ label: 'Elegir SVG', icon: 'upload', variant: suggestion ? undefined : 'primary', onClick: () => host.pickFor(cp) });
    const row = el('div', 'ui-btn-row');
    if (suggestion) {
      const [base, mark] = suggestion.from.map(charName);
      nodes.push(hint(`Puedo armarla con la «${base}» y el acento «${mark}» que ya cargaste. Después la podés ajustar o reemplazar.`));
      if (suggestion.note) nodes.push(hint(suggestion.note, 'warn'));
      row.append(button({ label: 'Armar con acento', icon: 'plus', variant: 'primary', onClick: () => host.compose(cp) }));
    }
    row.append(upload, button({ label: 'Bajar plantilla', icon: 'download', onClick: () => host.template(cp, width()) }));
    nodes.push(row);
    const name = el('p', 'ui-hint');
    name.append('También podés soltar el SVG sobre el casillero, o nombrarlo ', el('code', undefined, recommendedFileName(cp)), ' y subirlo con los demás.');
    if (cp === SPACE) nodes.push(hint('El espacio se agrega solo aunque no lo dibujes; el ancho se cambia en Espaciado.'));
    nodes.push(name);
    return nodes;
  }

  function showGlyph(): void {
    const hadCode = glyphPane.contains(document.activeElement);
    liveGlyph = [];
    const cp = host.selected();
    const insp = host.inspection();
    const list = cp == null ? [] : insp.byCode.get(cp) ?? [];
    if (cp == null) glyphPane.replaceChildren(hint('Tocá un casillero del mapa para ver su dibujo, cambiarle el carácter o ajustar su espaciado.'));
    else if (!list.length) glyphPane.replaceChildren(...holePane(cp));
    else glyphPane.replaceChildren(...loadedPane(cp, insp.winner.get(cp) ?? list[list.length - 1], list));
    for (const f of liveGlyph) f();
    if (hadCode) glyphPane.querySelector<HTMLElement>('.fn-code, .ui-btn')?.focus({ preventScroll: true });
  }

  // ---------- fuente ----------
  function fontPane(): HTMLElement {
    const pane = el('div', 'fn-pane');
    const styles = el('datalist');
    styles.id = uid('styles');
    for (const s of ['Thin', 'Light', 'Regular', 'Medium', 'SemiBold', 'Bold', 'Black', 'Italic', 'Bold Italic']) {
      const op = el('option');
      op.value = s;
      styles.append(op);
    }
    const family = textRow({ label: 'Familia', value: state.family, maxLength: 80, onChange: (v) => edit(() => (state.family = v)) });
    const style = textRow({ label: 'Estilo', value: state.style, placeholder: 'Regular', maxLength: 40, onChange: (v) => edit(() => (state.style = v)) });
    style.control.setAttribute('list', styles.id);
    const info = hint('');
    live.push(() => {
      const s = parseStyle(state.style);
      info.textContent =
        `Peso ${s.weightClass}${s.italic ? ', itálica (declara −12° de inclinación; no inclina el dibujo)' : ''}. ` +
        `Nombre PostScript: ${postScriptName(state.family, state.style)}. Archivo: ${fontFileName(state.family, state.style)}.`;
    });
    pane.append(group('Nombre', [family, style, styles, info]));

    const metric = (key: 'unitsPerEm' | 'ascender' | 'descender', label: string, min: number, max: number): NumberField =>
      numberRow({ label, value: state.metrics[key], min, max, integer: true, onChange: (v) => edit(() => (state.metrics[key] = v)) });
    const lines = hint('');
    const warn = hint('', 'warn');
    live.push(() => {
      const d = describeMetrics(state.metrics, host.inspection().inputs);
      const pct = (v: number): string => `${num(v * 100)} %`;
      lines.textContent =
        `En tu lienzo, desde arriba: mayúsculas al ${pct(d.capHeight.fromTop)}${d.capHeight.measured ? ' (medido)' : ''}, ` +
        `altura x al ${pct(d.xHeight.fromTop)}${d.xHeight.measured ? ' (medida)' : ''}, línea de base al ${pct(d.baseline.fromTop)}.`;
      warn.textContent = d.warnings.join(' ');
      warn.hidden = !d.warnings.length;
    });
    pane.append(
      group('Métricas', [
        metric('ascender', 'Ascendente', 1, 16384),
        metric('descender', 'Descendente', -16384, 0),
        metric('unitsPerEm', 'Unidades por em', 16, 16384),
        warn,
        lines,
        hint('El borde de arriba del lienzo cae en el ascendente y el de abajo en el descendente. La escala es (ascendente − descendente) ÷ alto del lienzo.'),
      ]),
    );

    const meta = (key: keyof FontMetadata, label: string, placeholder = ''): HTMLElement =>
      textRow({
        label, placeholder, value: state.metadata[key] ?? '', maxLength: 1000,
        onChange: (v) => edit(() => {
          if (v.trim()) state.metadata[key] = v;
          else delete state.metadata[key];
        }),
      });
    pane.append(
      group('Autoría y licencia', [
        meta('author', 'Autor'), meta('authorURL', 'Sitio del autor', 'https://'),
        meta('license', 'Licencia', 'SIL Open Font License 1.1'), meta('licenseURL', 'Enlace a la licencia', 'https://'),
        meta('copyright', 'Copyright'), meta('version', 'Versión', '1.0'), meta('description', 'Descripción'),
      ], { collapsed: true }),
    );
    return pane;
  }

  // ---------- espaciado ----------
  function spacingPane(): HTMLElement {
    const pane = el('div', 'fn-pane');
    const m = state.metrics;
    const side = numberRow({
      label: 'Margen a cada lado', value: m.sidebearing, min: 0, max: 16384, integer: true,
      onChange: (v) => edit(() => (m.sidebearing = v)),
    });
    const modeHint = hint('');
    live.push(() => {
      side.hidden = m.advanceMode !== 'content';
      modeHint.textContent =
        m.advanceMode === 'canvas'
          ? 'Cada letra ocupa el ancho de su lienzo: el aire a los costados es el que dejaste al dibujar.'
          : 'Cada letra ocupa el ancho de su dibujo más el mismo margen a cada lado. Sirve si exportaste recortado al dibujo.';
    });
    pane.append(
      group('Ancho de las letras', [
        segmented<FontMetrics['advanceMode']>({
          label: 'Se toma de', value: m.advanceMode,
          options: [{ value: 'canvas', label: 'El lienzo' }, { value: 'content', label: 'El dibujo' }],
          onChange: (v) => edit(() => (m.advanceMode = v)),
        }),
        side,
        modeHint,
      ]),
    );

    const auto = (): number => Math.round(m.unitsPerEm * DEFAULT_SPACE_EM);
    const space = numberRow({
      label: 'Ancho del espacio', value: state.spaceAdvance ?? auto(), min: 0, max: 16384, integer: true,
      onChange: (v) => edit(() => (state.spaceAdvance = v === auto() ? undefined : v)),
    });
    const spaceHint = hint('');
    live.push(() => {
      const own = host.inspection().winner.get(SPACE);
      const fixed = !!own && own.parsed!.hasViewBox !== false;
      space.setDisabled(fixed);
      if (state.spaceAdvance === undefined) space.setValue(auto());
      spaceHint.textContent = fixed
        ? `Lo define «${own.fileName}» con el ancho de su lienzo.`
        : host.build()?.spaceGenerated === false
          ? 'Tu archivo del espacio no tiene medidas: se usa este ancho.'
          : 'No hace falta dibujarlo: la fuente siempre sale con un espacio de este ancho.';
    });
    pane.append(group('Espacio entre palabras', [space, spaceHint]));

    const scaleHint = hint('');
    live.push(() => {
      const h = host.inspection().layout.commonHeight;
      scaleHint.textContent =
        m.scaleMode === 'common'
          ? `Todas usan la escala del lienzo más repetido${h ? ` (${num(h)} de alto)` : ''}. Los lienzos más bajos se apoyan en la línea de base y los más altos cuelgan del ascendente.`
          : 'Cada lienzo se estira al alto de la fuente. Si alguno tiene otro alto, esa letra sale más grande o más chica que el resto.';
    });
    pane.append(
      group('Tamaño', [
        segmented<'canvas' | 'common'>({
          label: 'Escala', value: m.scaleMode ?? 'canvas',
          options: [{ value: 'canvas', label: 'Por lienzo' }, { value: 'common', label: 'Una para todas' }],
          onChange: (v) => edit(() => (m.scaleMode = v)),
        }),
        scaleHint,
      ]),
    );
    return pane;
  }

  // ---------- archivos ----------
  const width = (): number => templateWidth ?? Math.round(state.metrics.unitsPerEm * 0.6);

  function filesPane(): HTMLElement {
    const pane = el('div', 'fn-pane');
    const names = hint('');
    names.append(
      'El nombre del archivo dice qué letra es: ', el('code', undefined, 'ñ.svg'), ', ', el('code', undefined, 'ntilde.svg'), ', ',
      el('code', undefined, 'a_mayus.svg'), ', ', el('code', undefined, 'ampersand.svg'), ' o ', el('code', undefined, 'uni00E9.svg'),
      '. Lo que no se reconoce va a un código de uso privado y se puede cambiar.',
    );
    pane.append(
      group('Cómo preparar los SVG', [
        names,
        hint('Un archivo por letra, todos con el mismo alto de lienzo, y las formas con relleno. Los trazos sin expandir no se convierten: pasalos a contorno antes de exportar.'),
      ]),
    );

    const w = numberRow({ label: 'Ancho del lienzo', value: width(), min: 1, max: 16384, integer: true, onChange: (v) => (templateWidth = v) });
    live.push(() => {
      if (templateWidth === null) w.setValue(width());
    });
    const templateRow = el('div', 'ui-btn-row');
    templateRow.append(
      button({ label: 'Bajar plantilla', icon: 'download', onClick: () => host.template(null, width()) }),
      button({
        label: 'Copiar lo que falta', icon: 'copy',
        onClick: () => {
          const list = host.inspection().missing.map((cp) => `${charName(cp)}\t${recommendedFileName(cp)}`).join('\n');
          if (!list) toast('No falta ninguno de los caracteres sugeridos.', { kind: 'ok' });
          else if (!navigator.clipboard) toast('Este navegador no deja copiar desde acá.', { kind: 'error' });
          else {
            navigator.clipboard.writeText(list).then(
              () => toast('Copié la lista con los nombres de archivo.', { kind: 'ok' }),
              () => toast('No se pudo copiar la lista.', { kind: 'error' }),
            );
          }
        },
      }),
    );
    pane.append(
      group('Plantilla para dibujar', [
        w, templateRow,
        hint('Un SVG con las líneas de tu fuente marcadas. Podés dejar las guías en el archivo: no pasan a la letra. Para una letra en particular, tocá su casillero.'),
      ]),
    );

    const projectRow = el('div', 'ui-btn-row');
    projectRow.append(
      button({ label: 'Guardar proyecto', icon: 'file', onClick: host.saveProject }),
      button({ label: 'Abrir', icon: 'upload', onClick: host.openProject }),
    );
    const clear = button({ label: 'Borrar todo', icon: 'trash', variant: 'danger', size: 'sm', onClick: host.clear });
    live.push(() => (clear.disabled = !state.glyphs.length));
    pane.append(
      group('Proyecto', [
        projectRow,
        hint('El archivo .dtfont lleva los dibujos, los ajustes y los datos de la fuente. En este navegador el trabajo se guarda solo.'),
        clear,
      ]),
    );
    return pane;
  }

  // ---------- armado ----------
  function edit(fn: () => void): void {
    fn();
    host.changed();
  }

  function refresh(): void {
    for (const f of live) f();
    for (const f of liveGlyph) f();
  }

  function rebuild(): void {
    live = [];
    const t = tabs<PanelTab>({
      label: 'Ajustes de la fuente',
      active: tab,
      tabs: [
        { id: 'glyph', label: 'Letra', icon: 'toolFonts', content: glyphPane },
        { id: 'font', label: 'Fuente', icon: 'info', content: fontPane() },
        { id: 'spacing', label: 'Espaciado', icon: 'ruler', content: spacingPane() },
        { id: 'files', label: 'Archivos', icon: 'file', content: filesPane() },
      ],
      onChange: (id) => (tab = id),
    });
    setActive = t.setActive;
    root.replaceChildren(t);
    showGlyph();
    refresh();
  }

  return {
    rebuild,
    showGlyph,
    refresh,
    setTab(id) {
      tab = id;
      setActive(id);
    },
    destroy() {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
    },
  };
}
