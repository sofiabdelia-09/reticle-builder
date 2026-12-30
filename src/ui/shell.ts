import { getTool, type ToolId } from '../tools.ts';
import { button, type Button } from './controls.ts';
import { el } from './dom.ts';
import { iconEl, type IconName } from './icons.ts';

export interface ShellAction {
  id: string;
  label: string;
  /** En el celular las acciones con ícono (salvo la primaria) muestran sólo el ícono. */
  icon?: IconName;
  variant?: 'primary' | 'ghost' | 'danger';
  /** Sólo ícono también en escritorio. */
  iconOnly?: boolean;
  title?: string;
  disabled?: boolean;
  hidden?: boolean;
  onClick?: () => void;
}

export interface ShellOptions {
  toolId: ToolId;
  /** De izquierda a derecha; la principal va última, con variant 'primary'. */
  actions?: ShellAction[];
  /** 'split' (por defecto): lienzo + panel. 'full': sólo el stage, a lo ancho. */
  layout?: 'split' | 'full';
  /** Suma un segundo panel a la izquierda del lienzo; el texto lo nombra para
   *  lectores de pantalla. Ver `Shell.left`. */
  leftPanel?: string;
  /** La zona de trabajo cambió de tamaño (ventana, giro del celular o panel
   *  abierto). Usalo para reencuadrar en vez de escuchar `resize`. */
  onStageResize?: () => void;
}

export interface LeftPanel {
  /** Su contenido, igual que `Shell.panel`. */
  panel: HTMLElement;
  /** Sin lugar para tres columnas el panel izquierdo se oculta (`true`): la
   *  herramienta tiene que pasar lo suyo al derecho, que en el celular es la hoja.
   *  Avisa enseguida y en cada cambio. */
  onFold: (cb: (folded: boolean) => void) => void;
}

/** Ancho desde el que entran los dos paneles y un lienzo cómodo. */
const DUO_QUERY = '(min-width: 1100px)';

export interface Shell {
  root: HTMLElement;
  /** El <h1> con el nombre de la herramienta . */
  title: HTMLElement;
  /** Zona de trabajo (<main>). Poné adentro un `.ui-canvas` para el marco. */
  stage: HTMLElement;
  /** Contenido del panel de ajustes: agregá acá los `group()`. */
  panel: HTMLElement;
  /** Panel izquierdo; sólo con la opción `leftPanel`. */
  left: LeftPanel | null;
  /** Botón de una acción de la barra, para habilitarlo, ocultarlo o cambiarle
   *  el texto con `setLabel()`. */
  action: (id: string) => Button;
  /** Celular: abre (true) o achica (false) la hoja del panel. */
  setSheetOpen: (open: boolean) => void;
  /** Llamalo en la limpieza de la herramienta. */
  destroy: () => void;
}

/** Armazón común: barra de 56px con el nombre de la herramienta y sus
 *  acciones (la navegación va en el riel lateral, ui/nav.ts); abajo, lienzo y panel. Reemplaza todo el contenido de `app`. */
export function mountShell(app: HTMLElement, opts: ShellOptions): Shell {
  const tool = getTool(opts.toolId);
  const full = opts.layout === 'full';
  const root = el('div', `sh-root sh-root--${full ? 'full' : 'split'}`);

  // ---- barra ----
  const bar = el('header', 'sh-bar');
  const left = el('div', 'sh-bar-left');
  // En el celular se muestra el nombre corto: el largo no entra con las acciones.
  const title = el('h1', 'sh-title');
  title.setAttribute('aria-label', tool.name);
  title.append(el('span', 'sh-title-full', tool.name), el('span', 'sh-title-short', tool.shortName));
  left.append(title);

  const right = el('div', 'sh-actions');
  const actions = new Map<string, Button>();
  for (const a of opts.actions ?? []) {
    const b = button({
      label: a.label,
      icon: a.icon,
      variant: a.variant,
      iconOnly: a.iconOnly,
      title: a.title,
      disabled: a.disabled,
      onClick: a.onClick,
    });
    if (a.icon && a.variant !== 'primary') b.classList.add('sh-collapses');
    b.hidden = a.hidden ?? false;
    actions.set(a.id, b);
    right.append(b);
  }
  bar.append(left, right);

  // ---- cuerpo ----
  const body = el('div', 'sh-body');
  const stage = el('main', 'sh-stage');
  const aside = el('aside', 'sh-panel');
  aside.setAttribute('aria-label', 'Ajustes');
  const grip = el('button', 'sh-grip');
  grip.type = 'button';
  grip.setAttribute('aria-label', 'Agrandar o achicar el panel');
  grip.append(el('span', 'sh-grip-bar'), iconEl('chevronDown', 16));
  const panel = el('div', 'sh-panel-scroll');
  aside.append(grip, panel);
  body.append(stage);
  if (!full) body.append(aside);
  const duo = opts.leftPanel && !full ? mountLeftPanel(root, body, opts.leftPanel) : null;
  root.append(bar, body);

  // ---- hoja inferior (celular) ----
  const setSheetOpen = (open: boolean): void => {
    root.classList.toggle('is-sheet-open', open);
    grip.setAttribute('aria-expanded', String(open));
  };
  setSheetOpen(false);
  let startY: number | null = null;
  let dragged = false;
  grip.addEventListener('pointerdown', (ev) => {
    startY = ev.clientY;
    dragged = false;
    grip.setPointerCapture(ev.pointerId);
  });
  grip.addEventListener('pointermove', (ev) => {
    if (startY === null) return;
    const dy = ev.clientY - startY;
    if (Math.abs(dy) < 24) return;
    dragged = true;
    startY = null;
    setSheetOpen(dy < 0);
  });
  const endDrag = (): void => {
    startY = null;
  };
  grip.addEventListener('pointerup', endDrag);
  grip.addEventListener('pointercancel', endDrag);
  grip.addEventListener('click', () => {
    if (dragged) dragged = false; // fue un arrastre, no un toque
    else setSheetOpen(!root.classList.contains('is-sheet-open'));
  });

  app.replaceChildren(root);

  // Se mide el borde exterior: una barra de scroll que aparece no cuenta.
  let observer: ResizeObserver | null = null;
  let resizeTimer = 0;
  const { onStageResize } = opts;
  if (onStageResize) {
    let first = true; // observe() avisa una vez al empezar
    observer = new ResizeObserver(() => {
      if (first) first = false;
      else {
        // Al terminar el gesto, no en cada cuadro de la animación de la hoja.
        clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(onStageResize, 60);
      }
    });
    observer.observe(stage, { box: 'border-box' });
  }

  return {
    root,
    title,
    stage,
    panel,
    left: duo && { panel: duo.panel, onFold: duo.onFold },
    action(id) {
      const b = actions.get(id);
      if (!b) throw new Error(`[shell] no existe la acción "${id}"`);
      return b;
    },
    setSheetOpen,
    destroy() {
      duo?.destroy();
      observer?.disconnect();
      clearTimeout(resizeTimer);
    },
  };
}

function mountLeftPanel(root: HTMLElement, body: HTMLElement, label: string): LeftPanel & { destroy: () => void } {
  const aside = el('aside', 'sh-panel sh-panel--left');
  aside.setAttribute('aria-label', label);
  const panel = el('div', 'sh-panel-scroll');
  aside.append(panel);
  body.prepend(aside);

  const query = window.matchMedia(DUO_QUERY);
  let listener: ((folded: boolean) => void) | null = null;
  const sync = (): void => {
    root.classList.toggle('sh-root--duo', query.matches);
    aside.hidden = !query.matches;
    listener?.(!query.matches);
  };
  query.addEventListener('change', sync);
  sync();
  return {
    panel,
    onFold(cb) {
      listener = cb;
      cb(!query.matches);
    },
    destroy: () => query.removeEventListener('change', sync),
  };
}
