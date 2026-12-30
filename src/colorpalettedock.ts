// Paletas del Conversor de Color: todo en la franja de abajo del lienzo, al lado de
// los colores. Crear, nombrar, cambiar de paleta, duplicar, borrar, exportar, y
// agregar, nombrar, ordenar o quitar colores.
import { buildAseGroupsBlob } from './ase.ts';
import { formatHex, hexToRgb } from './color.ts';
import { almostEqual, aseGroups, colorKeys } from './colorconverter-model.ts';
import { copyText, flip, keyedList, nameInput, type NameInput } from './colorconverter-dom.ts';
import { bestTextColor } from './contrast.ts';
import { paletteFileName, paletteToAse, paletteToCss, paletteToJson, paletteToSvg } from './paletteexport.ts';
import type { PaletteStore } from './palettestore.ts';
import { button, hint } from './ui/controls.ts';
import { el } from './ui/dom.ts';
import { downloadBlob } from './ui/download.ts';
import { iconEl } from './ui/icons.ts';
import { closePopover, popoverItems, togglePopover } from './ui/popover.ts';
import type { ToastOptions } from './ui/toast.ts';

export interface PaletteDockHost {
  store: PaletteStore;
  currentHex: () => string;
  /** Tocaron una muestra: pasa a ser el color actual. */
  onUse: (hex: string) => void;
  /** Cambió algo de las paletas (también al cambiar de paleta). */
  onChange: () => void;
  notify: (text: string, opts?: ToastOptions) => void;
}

export interface PaletteDock {
  el: HTMLElement;
  /** Redibuja desde el store. */
  render: () => void;
  /** Cambió el color actual: marca su muestra y pinta el botón de agregar. */
  markCurrent: () => void;
  /** La paleta activa entra en la vista; llamalo con la pantalla ya armada. */
  showActive: () => void;
  addMany: (colors: readonly { hex: string }[]) => void;
  createFrom: (name: string, colors: readonly { hex: string }[]) => void;
  exportAse: () => void;
  destroy: () => void;
}

const NAME_MAX = 60;
const DRAG_START = 6; // px antes de tomar el gesto como arrastre
const STRIPE = 5; // colores que se ven en la pastilla de cada paleta

type PaletteItem = HTMLElement & { pick: HTMLButtonElement; stripe: HTMLElement; text: HTMLElement; name: NameInput };
type ColorItem = HTMLElement & { use: HTMLButtonElement; name: NameInput; hex: HTMLElement; del: HTMLButtonElement; more: HTMLButtonElement };

export function createPaletteDock(host: PaletteDockHost): PaletteDock {
  const { store, notify } = host;
  // Con mouse, agregar un color deja el cursor en su nombre; en táctil abriría el teclado.
  const mouse = window.matchMedia('(hover: hover) and (pointer: fine)');
  const colors = () => store.active().colors;
  const hexes = (): string[] => colors().map((c) => c.hex);

  const root = el('section', 'cc-dock');
  root.setAttribute('aria-label', 'Paletas');

  // ============================================================ paletas ====

  const palettes = el('div', 'cc-pals');
  palettes.setAttribute('role', 'group');
  palettes.setAttribute('aria-label', 'Tus paletas');
  const renderPalettes = keyedList<PaletteItem>(
    palettes,
    (id) => {
      const item = el('div', 'cc-pal');
      const stripe = el('span', 'cc-pal-stripe');
      const text = el('span', 'cc-pal-text');
      const pick = el('button', 'cc-pal-pick');
      pick.type = 'button';
      pick.append(stripe, text);
      pick.addEventListener('click', () => {
        if (id === store.state().activeId) return;
        store.selectPalette(id);
        changed();
      });
      const name = nameInput({
        label: 'Nombre de la paleta',
        maxLength: NAME_MAX,
        get: () => store.state().palettes.find((p) => p.id === id)?.name ?? '',
        save: (v) => {
          if (store.renamePalette(id, v)) changed();
        },
        done: () => addBtn.focus(),
      });
      const edit = button({ label: 'Cambiar el nombre de la paleta', icon: 'brush', iconOnly: true, size: 'sm', variant: 'ghost', onClick: name.edit });
      edit.classList.add('cc-pal-pencil');
      item.append(pick, name, edit);
      return Object.assign(item, { pick, stripe, text, name });
    },
    (item, i) => {
      const { palettes: all, activeId } = store.state();
      const p = all[i];
      const active = p.id === activeId;
      item.classList.toggle('is-active', active);
      item.pick.setAttribute('aria-pressed', String(active));
      const count = p.colors.length === 1 ? '1 color' : `${p.colors.length} colores`;
      item.pick.setAttribute('aria-label', `Paleta ${p.name}, ${count}`);
      item.pick.title = `${p.name}: ${count}`;
      item.text.textContent = p.name;
      item.stripe.replaceChildren(
        ...p.colors.slice(0, STRIPE).map(({ hex }) => {
          const dot = el('span');
          dot.style.background = hex;
          return dot;
        }),
      );
      item.name.sync();
    },
  );
  const activeItem = (): PaletteItem | undefined =>
    palettes.children[store.state().palettes.findIndex((p) => p.id === store.state().activeId)] as PaletteItem | undefined;
  const showActive = (): void => activeItem()?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const renamePalette = (): void => activeItem()?.name.edit();

  /** Nombre libre: "Paleta 2" puede existir aunque sólo quede esa. */
  function freeName(): string {
    const taken = new Set(store.state().palettes.map((p) => p.name));
    let n = taken.size + 1;
    while (taken.has(`Paleta ${n}`)) n++;
    return `Paleta ${n}`;
  }
  function create(): void {
    store.createPalette(freeName());
    changed();
    showActive();
    renamePalette(); // con el nombre propuesto seleccionado: se escribe encima
  }
  function duplicate(): void {
    store.duplicatePalette(store.active().id);
    changed();
    showActive();
    renamePalette();
  }
  function remove(): void {
    const { id, name } = store.active();
    store.removePalette(id);
    changed();
    showActive();
    notify(`Borraste la paleta “${name}”.`, { action: { label: 'Deshacer', onClick: undo } });
  }
  function undo(): void {
    if (!store.undoDelete()) return;
    changed();
    showActive();
    if (document.activeElement === document.body) addBtn.focus();
  }

  const newBtn = button({ label: 'Nueva paleta', icon: 'plus', title: 'Crear una paleta y ponerle nombre', onClick: create });
  newBtn.classList.add('cc-new');
  const undoBtn = button({ label: 'Deshacer el último borrado', icon: 'undo', iconOnly: true, variant: 'ghost', onClick: undo });
  const dupBtn = button({ label: 'Duplicar la paleta', icon: 'copy', iconOnly: true, variant: 'ghost', onClick: duplicate });
  const delBtn = button({ label: 'Borrar la paleta', icon: 'trash', iconOnly: true, variant: 'ghost', onClick: remove });
  const exportBtn = button({ label: 'Exportar', icon: 'download', title: 'Exportar la paleta: CSS, JSON, SVG o .ase', onClick: () => togglePopover(exportBtn, 'Exportar la paleta', exportContent()) });
  // En el celular reemplaza a los tres de arriba, que no entran.
  const moreBtn = button({
    label: 'Opciones de la paleta',
    icon: 'more',
    iconOnly: true,
    variant: 'ghost',
    onClick: () =>
      togglePopover(
        moreBtn,
        'Opciones de la paleta',
        popoverItems([
          { icon: 'brush', label: 'Cambiar el nombre', onClick: renamePalette },
          { icon: 'copy', label: 'Duplicar', onClick: duplicate },
          { icon: 'undo', label: 'Deshacer el último borrado', disabled: !store.canUndo(), onClick: undo },
          { icon: 'trash', label: 'Borrar la paleta', danger: true, onClick: remove },
        ]),
      ),
  });
  for (const b of [undoBtn, dupBtn, delBtn]) b.classList.add('cc-wide-only');
  moreBtn.classList.add('cc-narrow-only');
  for (const b of [exportBtn, moreBtn]) b.setAttribute('aria-haspopup', 'dialog');

  const switcher = el('div', 'cc-dock-switch');
  // La fila de paletas scrollea de costado, sin barra a la vista: con muchas hay
  // que poder recorrerla con la rueda del mouse y con las flechas de las puntas.
  const palsWrap = el('div', 'cc-pals-wrap');
  const scrollBtn = (dir: -1 | 1): HTMLButtonElement => {
    const b = el('button', `cc-pals-go cc-pals-go--${dir < 0 ? 'prev' : 'next'}`);
    b.type = 'button';
    b.hidden = true;
    b.setAttribute('aria-label', dir < 0 ? 'Ver las paletas anteriores' : 'Ver las paletas siguientes');
    b.append(iconEl(dir < 0 ? 'chevron' : 'chevronRight', 16));
    b.addEventListener('click', () => palettes.scrollBy({ left: dir * Math.max(160, palettes.clientWidth * 0.7), behavior: 'smooth' }));
    return b;
  };
  const prevBtn = scrollBtn(-1);
  const nextBtn = scrollBtn(1);
  const syncScroll = (): void => {
    const max = palettes.scrollWidth - palettes.clientWidth;
    prevBtn.hidden = palettes.scrollLeft <= 1;
    nextBtn.hidden = palettes.scrollLeft >= max - 1;
  };
  palettes.addEventListener('scroll', syncScroll, { passive: true });
  palettes.addEventListener(
    'wheel',
    (ev) => {
      // La rueda común (vertical) mueve la fila de costado.
      if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX) || palettes.scrollWidth <= palettes.clientWidth) return;
      ev.preventDefault();
      palettes.scrollLeft += ev.deltaY;
    },
    { passive: false },
  );
  const palsObserver = new ResizeObserver(syncScroll);
  palsObserver.observe(palettes);
  palsWrap.append(palettes, prevBtn, nextBtn);
  switcher.append(palsWrap, newBtn);
  const ops = el('div', 'cc-dock-ops');
  ops.append(undoBtn, dupBtn, delBtn, exportBtn, moreBtn);
  const head = el('div', 'cc-dock-head');
  head.append(switcher, ops);

  // ============================================================ colores ====

  const addBtn = el('button', 'cc-add');
  addBtn.type = 'button';
  addBtn.title = 'Agregar el color actual a la paleta';
  addBtn.setAttribute('aria-label', addBtn.title);
  const addFace = el('span', 'cc-add-face');
  addFace.append(iconEl('plus', 20));
  addBtn.append(addFace, el('span', 'cc-add-text', 'Agregar color'));
  addBtn.addEventListener('click', addCurrent);

  const swatches = el('div', 'cc-colors');
  const empty = el('p', 'ui-hint cc-dock-empty', 'Esta paleta está vacía. Sumá el color actual, una armonía o los colores de una imagen.');
  const strip = el('div', 'cc-strip');
  strip.append(addBtn, swatches, empty);
  root.append(head, strip);

  const renderColors = keyedList<ColorItem>(
    swatches,
    () => {
      const item = el('div', 'cc-color');
      const at = (): number => Array.prototype.indexOf.call(swatches.children, item);
      const use = el('button', 'cc-color-face');
      use.type = 'button';
      use.addEventListener('click', () => host.onUse(colors()[at()].hex));
      const name = nameInput({
        label: '',
        placeholder: 'Nombre',
        maxLength: NAME_MAX,
        get: () => colors()[at()]?.name ?? '',
        save: (v) => {
          if (store.renameColor(at(), v)) changed();
        },
        done: () => addBtn.focus(),
      });
      const move = (d: number): void => {
        const from = at();
        if (store.moveColor(from, from + d)) changed();
        item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      };
      const corner = (label: string, icon: 'more' | 'close', onClick: () => void) => {
        const b = button({ label, icon, iconOnly: true, size: 'sm', onClick });
        b.classList.add('cc-corner', `cc-corner--${icon}`);
        return b;
      };
      const more = corner('Opciones', 'more', () => {
        const i = at();
        const { hex } = colors()[i];
        togglePopover(
          more,
          'Opciones del color',
          popoverItems([
            { icon: 'brush', label: 'Cambiar el nombre', onClick: name.edit },
            { icon: 'copy', label: `Copiar ${hex}`, onClick: () => void copyText(hex) },
            { icon: 'chevron', label: 'Mover a la izquierda', disabled: i === 0, onClick: () => move(-1) },
            { icon: 'chevronRight', label: 'Mover a la derecha', disabled: i === colors().length - 1, onClick: () => move(1) },
            { icon: 'trash', label: 'Quitar de la paleta', danger: true, onClick: () => removeColor(at()) },
          ]),
        );
      });
      more.setAttribute('aria-haspopup', 'dialog');
      const del = corner('Quitar', 'close', () => removeColor(at()));
      const hex = el('span', 'cc-color-hex');
      enableDrag(item, use, at);
      item.append(use, more, del, name, hex);
      return Object.assign(item, { use, name, hex, del, more });
    },
    (item, i) => {
      const { hex, name } = colors()[i];
      const full = name ? `${name} (${hex})` : hex;
      item.style.setProperty('--c', hex);
      item.use.title = `Usar ${full}. Arrastrá para ordenar.`;
      item.use.setAttribute('aria-label', `Usar ${full}`);
      item.hex.textContent = hex;
      item.name.sync();
      item.name.control.title = name ?? '';
      item.name.control.setAttribute('aria-label', `Nombre de ${hex}`);
      item.del.setAttribute('aria-label', `Quitar ${name ?? hex}`);
      item.more.setAttribute('aria-label', `Opciones de ${name ?? hex}`);
    },
  );

  /** Ordenar arrastrando, con mouse (en táctil la franja se desplaza: está el menú).
   *  Se escucha en `window`: al cambiar de lugar el nodo perdería la captura. */
  function enableDrag(item: HTMLElement, handle: HTMLElement, at: () => number): void {
    let stop: (() => void) | null = null;
    let dragged = false;
    handle.addEventListener('pointerdown', (down) => {
      dragged = false;
      if (down.pointerType !== 'mouse' || down.button !== 0) return;
      stop?.();
      const onMove = (ev: PointerEvent): void => {
        if (!dragged && Math.hypot(ev.clientX - down.clientX, ev.clientY - down.clientY) < DRAG_START) return;
        dragged = true;
        item.classList.add('is-dragging');
        // Contra la posición final de cada muestra, no la de su animación.
        const box = swatches.getBoundingClientRect();
        const x = ev.clientX - box.left;
        const y = ev.clientY - box.top;
        const to = Array.from(swatches.children as HTMLCollectionOf<HTMLElement>).findIndex(
          (c) => x >= c.offsetLeft && x < c.offsetLeft + c.offsetWidth && y >= c.offsetTop && y < c.offsetTop + c.offsetHeight,
        );
        if (to >= 0 && to !== at() && store.moveColor(at(), to)) changed();
      };
      const end = (): void => {
        stop = null;
        item.classList.remove('is-dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
      };
      stop = end;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    });
    // Soltar después de arrastrar no es elegir el color.
    handle.addEventListener('click', (ev) => {
      if (dragged) ev.stopImmediatePropagation();
      dragged = false;
    }, true);
  }

  function addCurrent(): void {
    const hex = host.currentHex();
    const twin = almostEqual(hex, hexes());
    if (!store.addColor(hex)) {
      notify(`${hex} ya está en la paleta.`);
      return;
    }
    changed();
    const added = swatches.lastElementChild as ColorItem;
    added.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (mouse.matches) added.name.edit();
    if (twin) notify(`Agregaste ${hex}. Es casi igual a ${twin}, que ya estaba.`, { kind: 'ok' });
    else if (!mouse.matches) notify(`Agregaste ${hex}.`, { kind: 'ok' });
  }

  function removeColor(index: number): void {
    const color = colors()[index];
    if (!color || !store.removeColor(index)) return;
    changed();
    // el botón usado ya no está: el foco sigue en el vecino
    const next = swatches.children[Math.min(index, colors().length - 1)] as ColorItem | undefined;
    (next?.use ?? addBtn).focus();
    notify(`Quitaste ${color.name ?? color.hex}.`, { action: { label: 'Deshacer', onClick: undo } });
  }

  // =========================================================== exportar ====

  const text = (make: () => string, type: string) => (): Blob => new Blob([make()], { type });
  const css = (): string => paletteToCss(store.active());
  const json = (): string => paletteToJson(store.active());
  const svg = (): string => paletteToSvg(store.active());
  const ase = (): Blob => paletteToAse(store.active());
  const EXPORTS: { label: string; detail: string; copy?: () => string; blob?: () => Blob; ext: string }[] = [
    { label: '.ase', detail: 'Illustrator, Photoshop, InDesign', blob: ase, ext: 'ase' },
    { label: 'SVG', detail: 'Lámina con muestras y nombres', copy: svg, blob: text(svg, 'image/svg+xml'), ext: 'svg' },
    { label: 'CSS', detail: 'Variables con los nombres', copy: css, blob: text(css, 'text/css'), ext: 'css' },
    { label: 'JSON', detail: 'Nombre y HEX de cada color', copy: json, blob: text(json, 'application/json'), ext: 'json' },
    { label: 'HEX', detail: 'La lista, uno por renglón', copy: () => hexes().join('\n'), ext: '' },
  ];
  function exportAse(): void {
    downloadBlob(ase(), paletteFileName(store.active(), 'ase'));
  }
  function exportContent(): Node[] {
    const none = colors().length === 0;
    const rows = EXPORTS.map(({ label, detail, copy, blob, ext }) => {
      const row = el('div', 'cc-export');
      const name = el('span', 'cc-export-name');
      name.append(el('b', undefined, label), el('small', undefined, detail));
      row.append(name);
      if (copy) {
        const b = button({ label: `Copiar como ${label}`, icon: 'copy', iconOnly: true, disabled: none, onClick: () => void copyText(copy(), `Paleta copiada como ${label}.`) });
        row.append(b);
      }
      if (blob) {
        const b = button({ label: `Bajar como ${label}`, icon: 'download', iconOnly: true, disabled: none, onClick: () => downloadBlob(blob(), paletteFileName(store.active(), ext)) });
        row.append(b);
      }
      return row;
    });
    const title = el('p', 'cc-export-title', `Exportar “${store.active().name}”`);
    const out: Node[] = [title, ...rows];
    if (store.state().palettes.filter((p) => p.colors.length).length > 1) {
      const all = button({
        label: 'Todas las paletas en un .ase',
        icon: 'stack',
        onClick: () => downloadBlob(buildAseGroupsBlob(aseGroups(store.state().palettes)), 'paletas.ase'),
      });
      all.classList.add('ui-btn--wide');
      out.push(all);
    }
    out.push(hint('El .ase lleva los nombres de los colores y de la paleta. En Illustrator: panel Muestras, menú ☰, “Añadir biblioteca de muestras”, “Otra biblioteca”. En Photoshop: panel Muestras, menú ☰, “Importar muestras”.'));
    return out;
  }

  // ============================================================= render ====

  let warnedUnsaved = false;
  function render(): void {
    const { palettes: all } = store.state();
    renderPalettes(all.map((p) => p.id));
    syncScroll();
    flip(swatches, () => renderColors(colorKeys(colors())));
    const none = colors().length === 0;
    empty.hidden = !none;
    swatches.hidden = none;
    undoBtn.hidden = !store.canUndo();
    exportBtn.disabled = all.every((p) => p.colors.length === 0);
    markCurrent();
    if (!store.isSaved() && !warnedUnsaved) {
      warnedUnsaved = true;
      notify('El navegador no dejó guardar: las paletas se pierden al cerrar la página.', { kind: 'error' });
    }
  }
  function changed(): void {
    render();
    host.onChange();
  }
  function markCurrent(): void {
    const hex = host.currentHex();
    addFace.style.setProperty('--c', hex);
    addFace.style.color = formatHex(bestTextColor(hexToRgb(hex)));
    const list = colors();
    Array.from(swatches.children).forEach((item, i) => {
      (item as ColorItem).use.setAttribute('aria-pressed', String(list[i].hex === hex));
    });
  }

  return {
    el: root,
    render,
    markCurrent,
    showActive,
    exportAse,
    addMany(list) {
      const added = store.addColors(list.map(({ hex }) => ({ hex })));
      changed();
      if (!added) notify('Esos colores ya están en la paleta.');
      else notify(added === 1 ? 'Agregaste 1 color.' : `Agregaste ${added} colores.`, { kind: 'ok' });
    },
    createFrom(name, list) {
      store.createPalette(name, list);
      changed();
      showActive();
      notify(`Creaste la paleta “${store.active().name}”.`, { kind: 'ok' });
    },
    destroy: () => {
      palsObserver.disconnect();
      closePopover();
    },
  };
}
