import { TOOLS, TOOL_GROUPS, type ToolId } from '../tools.ts';
import { brandMark } from './brand.ts';
import { el } from './dom.ts';
import { iconEl, type IconName } from './icons.ts';

export interface Nav {
  /** Marca la pantalla actual; el indicador se desliza hasta ella. */
  setActive: (id: ToolId | null) => void;
}

/** Navegación lateral, fija en todas las pantallas. Vive fuera de #app: no se
 *  vuelve a montar al cambiar de ruta, así el indicador se anima de una a otra.
 *  En escritorio es un riel de íconos que se abre al pasar el mouse; en el
 *  celular, un botón flotante que despliega el menú a pantalla completa. */
export function mountNav(): Nav {
  const nav = el('nav', 'nv');
  nav.setAttribute('aria-label', 'Herramientas');

  const toggle = el('button', 'nv-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-label', 'Abrir el menú');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.innerHTML = brandMark();

  const panel = el('div', 'nv-panel');
  const brand = el('a', 'nv-brand');
  brand.href = '#/';
  brand.innerHTML = `${brandMark()}<span class="nv-label nv-brand-name">Design Toolbox</span>`;

  const list = el('div', 'nv-list');
  const indicator = el('span', 'nv-indicator');
  indicator.setAttribute('aria-hidden', 'true');
  list.append(indicator);

  const items = new Map<string, HTMLAnchorElement>();
  const add = (key: string, href: string, icon: IconName, label: string): void => {
    const a = el('a', 'nv-item');
    a.href = href;
    const tile = el('span', 'nv-icon');
    tile.append(iconEl(icon, 22));
    a.append(tile, el('span', 'nv-label', label));
    a.style.setProperty('--i', String(items.size));
    items.set(key, a);
    list.append(a);
  };

  add('home', '#/', 'home', 'Inicio');
  for (const group of TOOL_GROUPS) {
    list.append(el('span', 'nv-group', group));
    for (const t of TOOLS.filter((x) => x.group === group)) add(t.id, `#${t.route}`, t.icon, t.name);
  }

  const foot = el('p', 'nv-foot nv-label', 'Gratis · sin cuenta');
  panel.append(brand, list, foot);
  nav.append(toggle, panel);
  document.body.prepend(nav);

  const setOpen = (open: boolean): void => {
    nav.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Cerrar el menú' : 'Abrir el menú');
  };
  toggle.addEventListener('click', () => setOpen(!nav.classList.contains('is-open')));
  panel.addEventListener('click', (ev) => {
    if ((ev.target as HTMLElement).closest('a')) setOpen(false);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && nav.classList.contains('is-open')) setOpen(false);
  });

  let current: HTMLAnchorElement | null = null;
  const place = (): void => {
    if (!current) return;
    indicator.style.transform = `translateY(${current.offsetTop}px)`;
    indicator.style.height = `${current.offsetHeight}px`;
  };
  window.addEventListener('resize', place);

  return {
    setActive(id) {
      const next = items.get(id ?? 'home') ?? null;
      if (current) current.removeAttribute('aria-current');
      current = next;
      current?.setAttribute('aria-current', 'page');
      indicator.classList.toggle('is-on', !!current);
      place();
    },
  };
}
