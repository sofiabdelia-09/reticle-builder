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
