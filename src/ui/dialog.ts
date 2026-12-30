import { el, uid } from './dom.ts';
import { iconEl, type IconName } from './icons.ts';

export interface DialogButton<T> {
  label: string;
  value: T;
  variant?: 'primary' | 'danger';
  /** Recibe el foco al abrir (por defecto, el primero). */
  focus?: boolean;
}

export interface DialogOptions<T> {
  title: string;
  /** Texto (respeta los saltos de línea) o contenido propio. */
  body: string | Node;
  buttons: DialogButton<T>[];
  /** Valor al cerrar con Escape, tocando afuera o cambiando de ruta. */
  dismiss: T;
  icon?: IconName;
  danger?: boolean;
}

/** Diálogo modal sobre <dialog>: lo de atrás queda inerte, Tab no se escapa y
 *  al cerrar el foco vuelve a donde estaba. */
export function openDialog<T>(opts: DialogOptions<T>): Promise<T> {
  return new Promise((resolve) => {
    const opener = document.activeElement as HTMLElement | null;
    const dlg = el('dialog', 'ui-dialog');
    const card = el('div', 'ui-dialog-body');
    const title = el('h2', undefined, opts.title);
    title.id = uid('dlg');
    dlg.setAttribute('aria-labelledby', title.id);
    if (opts.icon) {
      const ic = el('div', `ui-dialog-icon${opts.danger ? ' ui-dialog-icon--danger' : ''}`);
      ic.append(iconEl(opts.icon, 20));
      card.append(ic);
    }
    card.append(title);
    if (typeof opts.body === 'string') {
      const p = el('p', undefined, opts.body);
      p.id = uid('dlg');
      dlg.setAttribute('aria-describedby', p.id);
      card.append(p);
    } else {
      card.append(opts.body);
    }

    let done = false;
    const finish = (value: T): void => {
      if (done) return;
      done = true;
      window.removeEventListener('hashchange', onRoute);
      dlg.close();
      dlg.remove();
      if (opener?.isConnected) opener.focus();
      resolve(value);
    };
    const onRoute = (): void => finish(opts.dismiss);

    const actions = el('div', 'ui-dialog-actions');
    let first: HTMLButtonElement | null = null;
    for (const b of opts.buttons) {
      const btn = el('button', `ui-btn${b.variant ? ` ui-btn--${b.variant}` : ''}`, b.label);
      btn.type = 'button';
      btn.addEventListener('click', () => finish(b.value));
      if (!first || b.focus) first = btn;
      actions.append(btn);
    }
    card.append(actions);
    dlg.append(card);

    dlg.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      finish(opts.dismiss);
    });
    dlg.addEventListener('pointerdown', (ev) => {
      if (ev.target === dlg) finish(opts.dismiss); // el fondo oscuro es el propio <dialog>
    });
    dlg.addEventListener('keydown', (ev) => {
      ev.stopPropagation(); // los atajos de la herramienta no corren con el diálogo abierto
      if (ev.key !== 'Tab') return;
      const items = Array.from(
        dlg.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
      ).filter((e) => !(e as HTMLButtonElement).disabled && e.getClientRects().length > 0);
      if (!items.length) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      if (ev.shiftKey ? i <= 0 : i === items.length - 1) {
        ev.preventDefault();
        items[ev.shiftKey ? items.length - 1 : 0].focus();
      }
    });
    window.addEventListener('hashchange', onRoute);

    document.body.append(dlg);
    dlg.showModal();
    first?.focus();
  });
}

export interface ConfirmOptions {
  title: string;
  text: string;
  okLabel?: string;
  cancelLabel?: string;
  /** Acción destructiva: botón rojo, ícono de alerta y foco en "Cancelar". */
  danger?: boolean;
}

/** Reemplaza a `confirm()`. Resuelve `true` sólo si se acepta. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return openDialog<boolean>({
    title: opts.title,
    body: opts.text,
    icon: opts.danger ? 'warn' : 'help',
    danger: opts.danger,
    dismiss: false,
    buttons: [
      { label: opts.cancelLabel ?? 'Cancelar', value: false, focus: opts.danger },
      { label: opts.okLabel ?? 'Aceptar', value: true, variant: opts.danger ? 'danger' : 'primary', focus: !opts.danger },
    ],
  });
}

export interface AlertOptions {
  title: string;
  text: string;
  okLabel?: string;
  /** Ícono de error en rojo. */
  danger?: boolean;
}

/** Reemplaza a `alert()`. Para avisos que no hay que frenar a leer, usá `toast()`. */
export function alertDialog(opts: AlertOptions): Promise<void> {
  return openDialog<void>({
    title: opts.title,
    body: opts.text,
    icon: opts.danger ? 'warn' : 'info',
    danger: opts.danger,
    dismiss: undefined,
    buttons: [{ label: opts.okLabel ?? 'Entendido', value: undefined, variant: 'primary' }],
  });
}
