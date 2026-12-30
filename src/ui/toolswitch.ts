import { TOOLS, TOOL_GROUPS, getTool, type ToolId } from '../tools.ts';
import { arrowIndex, el, uid } from './dom.ts';
import { iconEl } from './icons.ts';

export interface ToolSwitch {
  el: HTMLButtonElement;
  destroy: () => void;
}

/** Botón que despliega todas las herramientas. El menú se ancla a <body> para
 *  que no lo recorte la barra. En el celular el botón muestra el nombre corto. */
export function createToolSwitch(current: ToolId): ToolSwitch {
  const btn = el('button', 'sh-switch');
  btn.type = 'button';
  btn.title = 'Cambiar de herramienta';
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', `${getTool(current).shortName}: cambiar de herramienta`);
  btn.append(el('span', 'sh-switch-name', getTool(current).shortName), iconEl('chevronDown', 16));

  const menu = el('div', 'sh-menu');
  menu.id = uid('menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Herramientas');
  menu.hidden = true;
  btn.setAttribute('aria-controls', menu.id);

  const items: HTMLAnchorElement[] = [];
  for (const name of TOOL_GROUPS) {
    const g = el('div', 'sh-menu-group');
    g.setAttribute('role', 'group');
    const title = el('span', 'sh-menu-title', name);
    title.id = uid('menu');
    g.setAttribute('aria-labelledby', title.id);
    g.append(title);
    for (const t of TOOLS.filter((x) => x.group === name)) {
      const a = el('a', 'sh-menu-item');
      a.href = `#${t.route}`;
      a.tabIndex = -1;
      a.setAttribute('role', 'menuitem');
      a.append(iconEl(t.icon, 20), el('span', undefined, t.name));
      if (t.id === current) {
        a.setAttribute('aria-current', 'page');
        a.append(iconEl('check', 16));
      }
      a.addEventListener('click', (ev) => {
        // La actual no navega: remontaría la herramienta (o perdería la query).
        if (t.id === current) ev.preventDefault();
        close(t.id === current);
      });
      items.push(a);
      g.append(a);
    }
    menu.append(g);
  }

  const place = (): void => {
    const r = btn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.maxHeight = `${window.innerHeight - r.bottom - 14}px`;
  };
  const onOutside = (ev: PointerEvent): void => {
    const t = ev.target as Node;
    if (!menu.contains(t) && !btn.contains(t)) close(false);
  };
  const onResize = (): void => close(false);
  const open = (): void => {
    document.body.append(menu);
    menu.hidden = false;
    place();
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('resize', onResize);
    (items.find((a) => a.hasAttribute('aria-current')) ?? items[0]).focus();
  };
  const close = (refocus: boolean): void => {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.remove();
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', onResize);
    if (refocus) btn.focus();
  };

  btn.addEventListener('click', () => (menu.hidden ? open() : close(true)));
  btn.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' || !menu.hidden) return;
    ev.preventDefault();
    ev.stopPropagation();
    open();
  });
  menu.addEventListener('keydown', (ev) => {
    ev.stopPropagation(); // los atajos de la herramienta no corren con el menú abierto
    if (ev.key === 'Escape' || ev.key === 'Tab') {
      // Tab sigue desde el botón, como en cualquier menú.
      if (ev.key === 'Escape') ev.preventDefault();
      close(true);
      return;
    }
    if (ev.key === ' ') {
      ev.preventDefault();
      (document.activeElement as HTMLElement | null)?.click();
      return;
    }
    const next = arrowIndex(ev, items.indexOf(document.activeElement as HTMLAnchorElement), items.length);
    if (next < 0) return;
    ev.preventDefault();
    items[next].focus();
  });

  return { el: btn, destroy: () => close(false) };
}
