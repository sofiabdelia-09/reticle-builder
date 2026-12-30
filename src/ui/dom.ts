/** Crea un elemento con clase y texto. `text` va como textContent (seguro). */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

let seq = 0;
/** Id único en la página, para enlazar label / aria-describedby / paneles. */
export function uid(prefix = 'ui'): string {
  return `${prefix}-${++seq}`;
}

/** Las flechas, Inicio y Fin mueven el foco entre los botones de una lista
 *  (pestañas, segmentados, menús). Devuelve el nuevo índice o -1. */
export function arrowIndex(ev: KeyboardEvent, current: number, count: number): number {
  if (!count) return -1;
  switch (ev.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return -1;
  }
}
