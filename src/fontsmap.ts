// Mapa de caracteres: un casillero por carácter, con los dibujos cargados y los huecos
// que faltan para una fuente en español.
import type { Inspection } from './fontsmodel.ts';
import { SPACE } from './fontsmodel.ts';
import { codepointLabel } from './glyphmap.ts';
import { RECOMMENDED_GLYPHS } from './glyphtemplate.ts';
import { parsedToSVG } from './svgpath.ts';
import { button, segmented } from './ui/controls.ts';
import { arrowIndex, el } from './ui/dom.ts';
import { iconEl } from './ui/icons.ts';

type Filter = 'all' | 'loaded' | 'missing' | 'review';

export interface GlyphMap {
  /** Barra con el resumen y el filtro. */
  bar: HTMLElement;
  el: HTMLElement;
  update(insp: Inspection): void;
  setSelected(cp: number | null): void;
  /** Código del casillero que contiene a `node` (para soltar archivos encima). */
  cellCode(node: EventTarget | null): number | null;
  markDrop(cp: number | null): void;
}

/** "A", "ñ"… o "U+E000" si no tiene dibujo propio. */
export function charName(cp: number): string {
  if (cp === SPACE) return 'espacio';
  const [ch, code] = codepointLabel(cp).split(/\s+/);
  return ch === '·' ? code : ch;
}

export function createGlyphMap(o: { onSelect: (cp: number) => void; onCompose: () => void }): GlyphMap {
  const root = el('div', 'fn-map');
  const summary = el('p', 'fn-summary');
  summary.setAttribute('role', 'status');
  let filter: Filter = 'all';
  let insp: Inspection | null = null;
  let selected: number | null = null;
  let cells = new Map<number, HTMLButtonElement>();

  const filterRow = segmented<Filter>({
    label: 'Qué caracteres mostrar',
    hideLabel: true,
    value: filter,
    options: [
      { value: 'all', label: 'Todos' },
      { value: 'loaded', label: 'Cargados' },
      { value: 'missing', label: 'Faltan' },
      { value: 'review', label: 'A revisar' },
    ],
    onChange: (v) => {
      filter = v;
      render();
    },
  });
  const bar = el('div', 'fn-map-bar');
  bar.append(summary, filterRow);

  function cell(cp: number, i: Inspection): { node: HTMLButtonElement; state: Filter } {
    const list = i.byCode.get(cp) ?? [];
    const shown = i.winner.get(cp) ?? list[list.length - 1];
    const suggestion = i.suggestions.get(cp);
    const name = charName(cp);
    const b = el('button', 'fn-cell');
    b.type = 'button';
    b.dataset.cp = String(cp);
    const art = el('span', 'fn-cell-art');
    const tag = el('span', 'fn-cell-name', name);
    b.append(art, tag);

    let note: string;
    let state: Filter = 'loaded';
    if (shown) {
      const level = list.length > 1 ? 'warn' : i.reports.get(shown.id)!.level;
      if (shown.parsed?.cmds.length) art.innerHTML = parsedToSVG(shown.parsed); // sólo números: es seguro
      else if (cp === SPACE && level !== 'error') art.textContent = '␠';
      else art.append(iconEl('warn', 22));
      note = list.length > 1 ? `${list.length} dibujos repetidos` : level === 'ok' ? 'listo' : level === 'warn' ? 'a revisar' : 'no va a la fuente';
      if (level !== 'ok') {
        state = 'review';
        b.classList.add(`is-${level}`);
        const badge = el('span', 'fn-cell-badge');
        if (list.length > 1) badge.textContent = `×${list.length}`;
        else badge.append(iconEl('warn', 13));
        b.append(badge);
      }
    } else if (cp === SPACE) {
      b.classList.add('is-hole');
      art.textContent = '␠';
      note = 'se genera solo';
    } else {
      state = 'missing';
      b.classList.add('is-hole');
      if (suggestion) {
        b.classList.add('is-suggested');
        art.innerHTML = parsedToSVG(suggestion.parsed);
        const badge = el('span', 'fn-cell-badge');
        badge.append(iconEl('plus', 13));
        b.append(badge);
        note = 'falta; se puede armar con lo cargado';
      } else {
        art.textContent = String.fromCodePoint(cp);
        note = 'falta';
      }
    }
    b.setAttribute('aria-label', `${name}: ${note}`);
    b.title = `${name}: ${note}`;
    return { node: b, state };
  }

  function render(): void {
    if (!insp) return;
    const i = insp;
    const hadFocus = root.contains(document.activeElement);
    const scroll = root.scrollTop;
    const outer = root.parentElement?.scrollTop ?? 0;
    cells = new Map();
    const known = new Set<number>();
    const nodes: HTMLElement[] = [];

    const section = (title: string, codes: number[], extra?: HTMLElement): void => {
      const grid = el('div', 'fn-cells');
      let loaded = 0;
      for (const cp of codes) {
        const { node, state } = cell(cp, i);
        if (i.byCode.has(cp) || cp === SPACE) loaded++;
        const show =
          filter === 'all' || filter === state || (filter === 'loaded' && state === 'review');
        if (!show) continue;
        cells.set(cp, node);
        grid.append(node);
      }
      if (!grid.childElementCount) return;
      const head = el('div', 'fn-section-head');
      head.append(el('h2', undefined, title), el('span', 'fn-section-count', `${loaded} de ${codes.length}`));
      if (extra) head.append(extra);
      nodes.push(head, grid);
    };

    for (const s of RECOMMENDED_GLYPHS) {
      const codes = s.glyphs.map((g) => g.codepoint);
      for (const cp of codes) known.add(cp);
      const n = i.suggestions.size;
      const compose =
        s.id === 'spanish' && n
          ? button({ label: n === 1 ? 'Armar 1 con acento' : `Armar ${n} con acento`, icon: 'plus', size: 'sm', onClick: o.onCompose })
          : undefined;
      section(s.title, codes, compose);
    }
    const others = [...i.byCode.keys()].filter((cp) => !known.has(cp)).sort((a, b) => a - b);
    if (others.length) section('Otros', others);
    if (!nodes.length) {
      nodes.push(el('p', 'fn-none', filter === 'review' ? 'No hay nada para revisar.' : filter === 'missing' ? 'No falta ninguno de los caracteres sugeridos.' : 'Todavía no hay dibujos.'));
    }
    root.replaceChildren(...nodes);
    root.scrollTop = scroll;
    if (root.parentElement) root.parentElement.scrollTop = outer;
    mark();
    if (hadFocus) root.querySelector<HTMLElement>('.fn-cell[tabindex="0"]')?.focus({ preventScroll: true });
  }

  // Una sola parada de Tab: adentro se recorre con las flechas.
  function mark(): void {
    const stop = selected != null && cells.has(selected) ? selected : cells.keys().next().value;
    for (const [cp, b] of cells) {
      b.setAttribute('aria-pressed', String(cp === selected));
      b.tabIndex = cp === stop ? 0 : -1;
    }
  }

  const cellCode = (node: EventTarget | null): number | null => {
    const b = node instanceof Element ? node.closest<HTMLElement>('.fn-cell') : null;
    return b && root.contains(b) ? Number(b.dataset.cp) : null;
  };

  root.addEventListener('click', (ev) => {
    const cp = cellCode(ev.target);
    if (cp != null) o.onSelect(cp);
  });
  root.addEventListener('keydown', (ev) => {
    const list = [...cells.values()];
    const cur = list.indexOf(document.activeElement as HTMLButtonElement);
    if (cur < 0) return;
    let next = arrowIndex(ev, cur, list.length);
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      // El casillero más cercano de la fila de arriba o de abajo.
      const from = list[cur].getBoundingClientRect();
      const down = ev.key === 'ArrowDown';
      let best = Infinity;
      next = cur;
      list.forEach((b, k) => {
        const r = b.getBoundingClientRect();
        const dy = down ? r.top - from.top : from.top - r.top;
        const d = dy * 100 + Math.abs(r.left - from.left);
        if (dy > 1 && d < best) {
          best = d;
          next = k;
        }
      });
    }
    if (next < 0) return;
    ev.preventDefault();
    list[cur].tabIndex = -1;
    list[next].tabIndex = 0;
    list[next].focus();
  });

  let dropCell: HTMLElement | undefined;
  return {
    bar,
    el: root,
    update(i) {
      insp = i;
      const parts = [`${i.ready} ${i.ready === 1 ? 'lista' : 'listas'}`];
      if (i.review) parts.push(`${i.review} a revisar`);
      if (i.missing.length) parts.push(`faltan ${i.missing.length} de las sugeridas`);
      const text = parts.join(' · ');
      if (summary.textContent !== text) summary.textContent = text;
      render();
    },
    setSelected(cp) {
      selected = cp;
      mark();
    },
    cellCode,
    markDrop(cp) {
      const next = cp == null ? undefined : cells.get(cp);
      if (next === dropCell) return;
      dropCell?.classList.remove('is-drop');
      next?.classList.add('is-drop');
      dropCell = next;
    },
  };
}
