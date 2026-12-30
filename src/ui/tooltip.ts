import { el, uid } from './dom.ts';

/** Globo de ayuda al pasar el cursor o enfocar. Devuelve una función que lo
 *  desconecta. Es un complemento: el botón igual necesita su nombre accesible. */
export function tooltip(target: HTMLElement, text: string): () => void {
  let tip: HTMLElement | null = null;
  const prevDescribed = target.getAttribute('aria-describedby');

  const hide = (): void => {
    if (!tip) return;
    tip.remove();
    tip = null;
    if (prevDescribed) target.setAttribute('aria-describedby', prevDescribed);
    else target.removeAttribute('aria-describedby');
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', hide, true);
    window.removeEventListener('hashchange', hide);
  };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') hide();
  };
  const show = (): void => {
    if (tip) return;
    tip = el('div', 'ui-tooltip', text);
    tip.id = uid('tip');
    tip.setAttribute('role', 'tooltip');
    document.body.append(tip);
    target.setAttribute('aria-describedby', prevDescribed ? `${prevDescribed} ${tip.id}` : tip.id);
    const r = target.getBoundingClientRect();
    const left = r.left + r.width / 2 - tip.offsetWidth / 2;
    tip.style.left = `${Math.max(8, Math.min(left, window.innerWidth - tip.offsetWidth - 8))}px`;
    const above = r.top - tip.offsetHeight - 8;
    tip.style.top = `${above >= 8 ? above : r.bottom + 8}px`;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('hashchange', hide);
  };

  target.addEventListener('pointerenter', show);
  target.addEventListener('pointerleave', hide);
  target.addEventListener('focus', show);
  target.addEventListener('blur', hide);
  return () => {
    hide();
    target.removeEventListener('pointerenter', show);
    target.removeEventListener('pointerleave', hide);
    target.removeEventListener('focus', show);
    target.removeEventListener('blur', hide);
  };
}
