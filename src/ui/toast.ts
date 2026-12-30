import { el } from './dom.ts';
import { iconEl } from './icons.ts';

export interface ToastOptions {
  kind?: 'info' | 'ok' | 'error';
  /** ms a la vista; 0 = queda hasta que se cierre. Por defecto 3200 (6000 si es error o trae acción). */
  duration?: number;
  /** Botón del aviso (p. ej. "Deshacer"). */
  action?: { label: string; onClick: () => void };
}

// Dos regiones vivas fijas en la página: los lectores de pantalla sólo anuncian
// lo que se agrega a una región que ya existía.
let host: HTMLElement | null = null;
let polite: HTMLElement;
let urgent: HTMLElement;

function ensureHost(): void {
  if (host?.isConnected) return;
  host = el('div', 'ui-toasts');
  polite = el('div', 'ui-sr');
  polite.setAttribute('role', 'status');
  urgent = el('div', 'ui-sr');
  urgent.setAttribute('role', 'alert');
  document.body.append(host, polite, urgent);
}

/** Aviso breve abajo al centro. Devuelve una función que lo cierra. */
export function toast(text: string, opts: ToastOptions = {}): () => void {
  ensureHost();
  const kind = opts.kind ?? 'info';
  const box = el('div', `ui-toast ui-toast--${kind}`);
  if (kind !== 'info') box.append(iconEl(kind === 'ok' ? 'check' : 'warn', 16));
  box.append(el('span', undefined, text));

  let timer = 0;
  const close = (): void => {
    clearTimeout(timer);
    box.remove();
  };
  if (opts.action) {
    const { label, onClick } = opts.action;
    const b = el('button', 'ui-btn ui-btn--link', label);
    b.type = 'button';
    b.addEventListener('click', () => {
      close();
      onClick();
    });
    box.append(b);
  }
  while (host!.childElementCount >= 3) host!.firstElementChild!.remove();
  host!.append(box);
  const region = kind === 'error' ? urgent : polite;
  region.textContent = '';
  window.setTimeout(() => (region.textContent = text), 30);

  const duration = opts.duration ?? (kind === 'error' || opts.action ? 6000 : 3200);
  const arm = (): void => {
    clearTimeout(timer);
    if (duration > 0) timer = window.setTimeout(close, duration);
  };
  // Con el cursor o el foco encima no se va: da tiempo a leerlo y a usar la acción.
  box.addEventListener('pointerenter', () => clearTimeout(timer));
  box.addEventListener('pointerleave', arm);
  box.addEventListener('focusin', () => clearTimeout(timer));
  box.addEventListener('focusout', arm);
  arm();
  return close;
}
