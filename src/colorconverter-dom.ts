// Piezas de interfaz propias del Conversor de Color.
import { el } from './ui/dom.ts';
import { iconEl } from './ui/icons.ts';
import { toast } from './ui/toast.ts';

/** Lista que conserva sus nodos entre renders (y con ellos el foco y lo que se
 *  está escribiendo): sólo crea lo nuevo, saca lo que falta y reordena. */
export function keyedList<T extends HTMLElement>(
  host: HTMLElement,
  create: (key: string) => T,
  update: (item: T, index: number) => void,
): (keys: readonly string[]) => void {
  const items = new Map<string, T>();
  return (keys) => {
    const focused = document.activeElement as HTMLElement | null;
    const wanted = new Set(keys);
    for (const [key, item] of items) {
      if (wanted.has(key)) continue;
      item.remove();
      items.delete(key);
    }
    keys.forEach((key, i) => {
      let item = items.get(key);
      if (!item) items.set(key, (item = create(key)));
      if (host.children[i] !== item) host.insertBefore(item, host.children[i] ?? null);
      update(item, i);
    });
    // mover un nodo le saca el foco
    if (focused && focused !== document.activeElement && host.contains(focused)) focused.focus();
  };
}

const MOVE_MS = 220;

/** Corre `update` y anima lo que cambió: lo que se movió se desliza, lo nuevo aparece. */
export function flip(host: HTMLElement, update: () => void): void {
  const children = (): HTMLElement[] => Array.from(host.children) as HTMLElement[];
  const before = new Map(children().map((c) => [c, [c.offsetLeft, c.offsetTop]]));
  update();
  if (!host.isConnected || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const easing = 'cubic-bezier(0.2, 0.7, 0.2, 1)';
  let fresh = 0;
  for (const c of children()) {
    const old = before.get(c);
    if (!old) {
      c.animate([{ opacity: 0, transform: 'scale(0.8)' }, { opacity: 1, transform: 'none' }], {
        duration: MOVE_MS,
        delay: Math.min(fresh++, 10) * 20,
        easing,
        fill: 'backwards',
      });
      continue;
    }
    const dx = old[0] - c.offsetLeft;
    const dy = old[1] - c.offsetTop;
    if (dx || dy) c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing });
  }
}

export interface NameInputOptions {
  label: string;
  placeholder?: string;
  maxLength: number;
  get: () => string;
  /** En cada tecla; puede rechazar el valor (al salir vuelve a `get()`). */
  save: (v: string) => void;
  /** Terminó con Enter o Escape: adónde va el foco. */
  done: () => void;
}

export type NameInput = HTMLElement & {
  readonly control: HTMLInputElement;
  /** Foco con todo seleccionado, listo para escribir encima. */
  edit: () => void;
  /** Trae el valor guardado, salvo que se esté escribiendo. */
  sync: () => void;
};

/** Nombre que se edita en el lugar. Enter confirma, Escape vuelve al que estaba. */
export function nameInput(o: NameInputOptions): NameInput {
  const wrap = el('span', 'cc-name'); // la copia del texto en ::after le da el ancho
  const input = el('input', 'cc-name-input');
  input.type = 'text';
  input.size = 1;
  input.maxLength = o.maxLength;
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (o.label) input.setAttribute('aria-label', o.label);
  if (o.placeholder) input.placeholder = o.placeholder;
  const fit = (): void => {
    wrap.dataset.value = input.value || (o.placeholder ?? '');
  };
  const load = (): void => {
    input.value = o.get();
    fit();
  };
  let initial = '';
  input.addEventListener('focus', () => (initial = o.get()));
  input.addEventListener('input', () => {
    fit();
    o.save(input.value);
  });
  input.addEventListener('blur', load);
  input.addEventListener('keydown', (ev) => {
    if (ev.isComposing || (ev.key !== 'Enter' && ev.key !== 'Escape')) return;
    ev.preventDefault();
    if (ev.key === 'Escape') o.save(initial);
    input.blur();
    o.done();
  });
  wrap.append(input);
  return Object.assign(wrap, {
    control: input,
    edit() {
      input.focus();
      input.select();
    },
    sync() {
      if (document.activeElement !== input) load();
    },
  });
}

export type ColorPlane = HTMLElement & { set(h: number, s: number, l: number): void };

/** Plano de saturación (horizontal) y luminosidad (vertical) del tono actual. Es para
 *  el puntero: con el teclado están los sliders, que hacen lo mismo. */
export function colorPlane(onPick: (s: number, l: number) => void): ColorPlane {
  const box = el('div', 'cc-plane');
  box.setAttribute('aria-hidden', 'true');
  const dot = el('span', 'cc-plane-dot');
  box.append(dot);
  const pick = (ev: PointerEvent): void => {
    const r = box.getBoundingClientRect();
    const at = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 100);
    onPick(at((ev.clientX - r.left) / r.width), 100 - at((ev.clientY - r.top) / r.height));
  };
  box.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    box.setPointerCapture(ev.pointerId);
    pick(ev);
  });
  box.addEventListener('pointermove', (ev) => {
    if (box.hasPointerCapture(ev.pointerId)) pick(ev);
  });
  return Object.assign(box, {
    set(h: number, s: number, l: number) {
      box.style.setProperty('--h', String(h));
      dot.style.left = `${s}%`;
      dot.style.top = `${100 - l}%`;
    },
  });
}

export type Tile = HTMLButtonElement & { setColor(hex: string, name?: string): void };

/** Muestra con su HEX debajo. `verb` completa el nombre accesible ("Usar #1ABC9C"). */
export function tile(verb: string, onClick: () => void): Tile {
  const b = el('button', 'cc-tile');
  b.type = 'button';
  const label = el('span', 'cc-tile-hex');
  b.append(el('span', 'cc-tile-color'), label);
  b.addEventListener('click', onClick);
  return Object.assign(b, {
    setColor(hex: string, name?: string) {
      b.style.setProperty('--c', hex);
      label.textContent = hex.slice(1);
      const full = name ? `${name} (${hex})` : hex;
      b.title = full;
      b.setAttribute('aria-label', `${verb} ${full}`);
    },
  });
}

export type FormatRow = HTMLButtonElement & { setText(text: string): void };

/** Renglón "RGB  rgb(26, 188, 156)" que se copia al tocarlo. */
export function formatRow(label: string): FormatRow {
  const b = el('button', 'cc-format');
  b.type = 'button';
  const value = el('span', 'cc-format-value');
  b.append(el('span', 'cc-format-name', label), value, iconEl('copy', 16));
  b.addEventListener('click', () => void copyText(value.textContent ?? ''));
  return Object.assign(b, {
    setText(text: string) {
      value.textContent = text;
      b.title = text;
      b.setAttribute('aria-label', `Copiar ${label}: ${text}`);
    },
  });
}

/** El portapapeles moderno no existe por http en la red local (probar en el celular). */
function legacyCopy(text: string): boolean {
  const opener = document.activeElement as HTMLElement | null;
  const area = el('textarea', 'ui-sr');
  area.value = text;
  area.readOnly = true;
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    /* queda en false */
  }
  area.remove();
  opener?.focus({ preventScroll: true });
  return ok;
}

let closeCopied: (() => void) | null = null; // copiar seguido no apila avisos

export async function copyText(text: string, message = `Copiado: ${text}`): Promise<void> {
  let ok = true;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    ok = legacyCopy(text);
  }
  closeCopied?.();
  closeCopied = toast(ok ? message : 'El navegador no dejó copiar. Seleccioná el texto a mano.', {
    kind: ok ? 'ok' : 'error',
  });
}

const SAMPLE_SIDE = 220;

/** Achica la imagen a un lienzo chico: alcanza para sacar sus colores. */
export async function sampleImage(file: Blob): Promise<{ canvas: HTMLCanvasElement; pixels: Uint8ClampedArray }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // un SVG sin medidas informa 0
    const w = img.naturalWidth || SAMPLE_SIDE;
    const h = img.naturalHeight || SAMPLE_SIDE;
    const k = Math.min(1, SAMPLE_SIDE / Math.max(w, h));
    const canvas = el('canvas', 'cc-thumb');
    canvas.width = Math.max(1, Math.round(w * k));
    canvas.height = Math.max(1, Math.round(h * k));
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { canvas, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
  } finally {
    URL.revokeObjectURL(url);
  }
}
