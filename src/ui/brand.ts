import { el } from './dom.ts';

/** El isotipo (el mismo dibujo que el favicon), como string. */
export function brandMark(): string {
  return `<span class="sh-brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M5.5 5.5h13v13h-13z M12 5.5v13 M5.5 12h13"/></svg></span>`;
}

/** La marca de la barra: isotipo + "Design Toolbox", lleva al inicio. Es lo
 *  primero de la barra en todas las pantallas. `current` la marca como la
 *  página actual (en el inicio). */
export function createBrand(current = false): HTMLAnchorElement {
  const a = el('a', 'sh-brand');
  a.href = '#/';
  if (current) a.setAttribute('aria-current', 'page');
  else a.title = 'Ir al inicio';
  a.innerHTML = `${brandMark()}<span class="sh-brand-name">Design Toolbox</span>`;
  return a;
}
