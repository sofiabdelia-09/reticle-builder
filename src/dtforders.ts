// Diálogo "Mis pedidos" del Optimizador DTF: abrir, duplicar y borrar.
import { plural } from './dtfmodel.ts';
import { deleteOrder, duplicateOrder, listOrders } from './dtfstore.ts';
import type { OrderMeta } from './dtfstore.ts';
import { button, hint } from './ui/controls.ts';
import { alertDialog, confirmDialog, openDialog } from './ui/dialog.ts';
import { el } from './ui/dom.ts';
import { toast } from './ui/toast.ts';

export type OrderChoice = { action: 'open'; id: string } | { action: 'new' } | null;

const dateFormat = new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const missingText = (names: string[]): string =>
  `Se perdió la imagen de ${names.map((n) => `«${n}»`).join(', ')}. El resto del pedido está completo: volvé a cargar ${names.length === 1 ? 'ese archivo' : 'esos archivos'}.`;

/** Muestra los pedidos. `onDeleted` avisa en el momento, con el diálogo abierto. */
export async function chooseOrder(currentId: string, onDeleted: (id: string) => void): Promise<OrderChoice> {
  let choice: OrderChoice = null;
  const body = el('div', 'dtf-dialog');
  const list = el('ul', 'dtf-orders');
  body.append(list);
  // openDialog no expone cómo cerrarlo desde el contenido: "cancel" es lo mismo que Escape
  const close = (c: OrderChoice): void => {
    choice = c;
    body.closest('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
  };

  async function render(): Promise<void> {
    let orders: OrderMeta[];
    try {
      orders = await listOrders();
    } catch {
      list.replaceChildren(hint('Este navegador no deja leer los pedidos guardados.', 'error'));
      return;
    }
    if (!orders.length) {
      list.replaceChildren(hint('Todavía no hay pedidos. Se guardan solos cuando cargás un diseño.'));
      return;
    }
    list.replaceChildren(...orders.map(row));
  }

  function row(o: OrderMeta): HTMLElement {
    const li = el('li', `ui-card dtf-order${o.id === currentId ? ' is-active' : ''}`);
    const text = el('div', 'dtf-order-text');
    const copies = o.designs.reduce((n, d) => n + d.qty, 0);
    text.append(
      el('strong', undefined, o.name),
      el('span', undefined, [o.client, plural(o.designs.length, 'diseño'), plural(copies, 'copia'), dateFormat.format(o.updatedAt)].filter(Boolean).join(' · ')),
    );
    const open = button({ label: o.id === currentId ? 'Abierto' : 'Abrir', size: 'sm', disabled: o.id === currentId, onClick: () => close({ action: 'open', id: o.id }) });
    const copy = button({ label: `Duplicar ${o.name}`, icon: 'copy', iconOnly: true, size: 'sm', variant: 'ghost', onClick: () => void duplicate(o, copy) });
    const del = button({ label: `Borrar ${o.name}`, icon: 'trash', iconOnly: true, size: 'sm', variant: 'ghost', onClick: () => void remove(o) });
    li.append(text, open, copy, del);
    return li;
  }

  async function duplicate(o: OrderMeta, btn: HTMLButtonElement): Promise<void> {
    btn.disabled = true; // dos clics no hacen dos copias
    try {
      const res = await duplicateOrder(o.id);
      if (!res) throw new Error('ya no existe');
      if (res.missing.length) void alertDialog({ title: 'La copia quedó incompleta', text: missingText(res.missing), danger: true });
      else toast(`Duplicaste «${o.name}».`, { kind: 'ok' });
    } catch {
      toast('No se pudo duplicar el pedido: puede que no haya más lugar.', { kind: 'error' });
    }
    await render();
  }

  async function remove(o: OrderMeta): Promise<void> {
    const ok = await confirmDialog({
      title: `¿Borrar «${o.name}»?`,
      text: 'Se borran el pedido y sus imágenes de este navegador. No se puede deshacer.',
      okLabel: 'Borrar',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteOrder(o.id);
      onDeleted(o.id);
    } catch {
      toast('No se pudo borrar el pedido.', { kind: 'error' });
    }
    await render();
  }

  await render();
  const button_ = await openDialog<'new' | 'close'>({
    title: 'Mis pedidos',
    body,
    dismiss: 'close',
    buttons: [{ label: 'Pedido nuevo', value: 'new' }, { label: 'Cerrar', value: 'close', variant: 'primary', focus: true }],
  });
  return button_ === 'new' ? { action: 'new' } : choice;
}
