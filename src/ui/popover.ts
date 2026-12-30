import { arrowIndex, el, uid } from './dom.ts';
import { iconEl, type IconName } from './icons.ts';

// Cajita colgada de un botón: opciones o un menú corto. Se ancla a <body> para que
// no la recorte nada, y se abre hacia arriba si abajo no hay lugar. Hay una sola a la vez.

let current: { btn: HTMLElement; close: (refocus: boolean) => void } | null = null;

/** Cierra la que esté abierta. `refocus` devuelve el foco al botón que la abrió. */
export function closePopover(refocus = false): void {
  current?.close(refocus);
}

/** Abre (o cierra, si ya era la suya) la cajita de `btn`. Llamalo en su `click`. */
export function togglePopover(btn: HTMLElement, label: string, content: Node[]): void {
  const mine = current?.btn === btn;
  closePopover(mine);
  if (mine) return;

  const box = el('div', 'ui-popover');
  box.id = uid('pop');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', label);
  box.append(...content);

  const onOutside = (ev: PointerEvent): void => {
    const t = ev.target as Node;
    if (!box.contains(t) && !btn.contains(t)) close(false);
  };
  const dismiss = (): void => close(false);
  function close(refocus: boolean): void {
    if (current?.btn === btn) current = null;
    box.remove();
    btn.setAttribute('aria-expanded', 'false');
    btn.removeAttribute('aria-controls');
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', dismiss);
    window.removeEventListener('hashchange', dismiss);
    if (refocus && btn.isConnected) btn.focus();
  }
  const focusable = (): HTMLButtonElement[] => Array.from(box.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  box.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    const items = focusable();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const leaving = ev.key === 'Tab' && (ev.shiftKey ? at <= 0 : at === items.length - 1);
    if (ev.key === 'Escape' || leaving) {
      ev.preventDefault();
      close(true);
      return;
    }
    const next = arrowIndex(ev, at, items.length);
    if (next < 0) return;
    ev.preventDefault();
    items[next].focus();
  });

  document.body.append(box);
  const r = btn.getBoundingClientRect();
  const below = window.innerHeight - r.bottom - 14;
  const above = r.top - 14;
  const up = box.offsetHeight > below && above > below;
  box.style.maxHeight = `${up ? above : below}px`;
  if (up) box.style.bottom = `${window.innerHeight - r.top + 6}px`;
  else box.style.top = `${r.bottom + 6}px`;
  box.style.left = `${Math.max(8, Math.min(r.right - box.offsetWidth, window.innerWidth - box.offsetWidth - 8))}px`;
  btn.setAttribute('aria-expanded', 'true');
  btn.setAttribute('aria-controls', box.id);
  document.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('resize', dismiss);
  window.addEventListener('hashchange', dismiss);
  current = { btn, close };
  focusable()[0]?.focus({ preventScroll: true });
}

export interface PopoverItem {
  icon: IconName;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

/** Renglones de menú para `togglePopover`: al elegir uno, se cierra. */
export function popoverItems(items: PopoverItem[]): HTMLElement[] {
  return items.map((it) => {
    const b = el('button', `ui-popover-item${it.danger ? ' ui-popover-item--danger' : ''}`);
    b.type = 'button';
    b.disabled = it.disabled ?? false;
    b.append(iconEl(it.icon), el('span', undefined, it.label));
    b.addEventListener('click', () => {
      closePopover(true);
      it.onClick(); // después de devolver el foco: la acción puede llevarlo a otro lado
    });
    return b;
  });
}
