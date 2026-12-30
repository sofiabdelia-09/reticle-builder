import { arrowIndex, el, uid } from './ui/dom.ts';
import { iconEl, type IconName } from './ui/icons.ts';

// Menú de acciones colgado de un botón de la barra. Se ancla a <body>, como el
// selector de herramientas, para que no lo recorte nada.

export interface MenuItem {
  icon: IconName;
  label: string;
  /** Segunda línea: qué se obtiene. */
  detail: string;
  onClick: () => void;
}

export interface Menu {
  toggle: () => void;
  destroy: () => void;
}

/** `items` se pide cada vez que se abre, para que los detalles estén al día. */
export function createMenu(btn: HTMLButtonElement, label: string, items: () => MenuItem[]): Menu {
  let menu: HTMLElement | null = null;
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');

  const onOutside = (ev: PointerEvent): void => {
    const t = ev.target as Node;
    if (!menu?.contains(t) && !btn.contains(t)) close(false);
  };
  const onResize = (): void => close(false);

  function close(refocus: boolean): void {
    if (!menu) return;
    menu.remove();
    menu = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', onResize);
    if (refocus) btn.focus();
  }

  function open(): void {
    const box = el('div', 'rt-menu');
    box.id = uid('menu');
    box.setAttribute('role', 'menu');
    box.setAttribute('aria-label', label);
    const buttons = items().map((it) => {
      const b = el('button', 'rt-menu-item');
      b.type = 'button';
      b.tabIndex = -1;
      b.setAttribute('role', 'menuitem');
      const text = el('span', 'rt-menu-text');
      text.append(el('b', undefined, it.label), el('small', undefined, it.detail));
      b.append(iconEl(it.icon, 20), text);
      b.addEventListener('click', () => {
        close(true);
        it.onClick();
      });
      return b;
    });
    box.append(...buttons);
    box.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape' || ev.key === 'Tab') {
        if (ev.key === 'Escape') ev.preventDefault();
        close(true);
        return;
      }
      const next = arrowIndex(ev, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length);
      if (next < 0) return;
      ev.preventDefault();
      buttons[next].focus();
    });
    document.body.append(box);
    menu = box;
    const r = btn.getBoundingClientRect();
    box.style.top = `${r.bottom + 6}px`;
    box.style.left = `${Math.max(8, r.right - box.offsetWidth)}px`;
    box.style.maxHeight = `${window.innerHeight - r.bottom - 14}px`;
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', onResize);
    buttons[0]?.focus();
  }

  return { toggle: () => (menu ? close(true) : open()), destroy: () => close(false) };
}
