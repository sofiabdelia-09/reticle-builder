import { el, uid } from './dom.ts';
import { iconEl, type IconName } from './icons.ts';

export interface DropzoneOptions {
  title: string;
  text?: string;
  buttonLabel: string;
  /** Como el atributo `accept`: extensiones (.svg), tipos (image/png) o comodines (image/*). */
  accept: string;
  multiple?: boolean;
  icon?: IconName;
  onFiles: (files: File[]) => void;
  /** Soltaron o eligieron archivos, pero ninguno sirve. */
  onReject?: (files: File[]) => void;
  /** Dónde se puede soltar (por defecto, la propia zona). Pasá el lienzo o la
   *  herramienta entera para que se pueda soltar aun con el estado vacío oculto. */
  target?: HTMLElement;
}

export interface Dropzone {
  /** El estado vacío. Ocultalo con `el.hidden = true` cuando haya contenido. */
  el: HTMLElement;
  button: HTMLButtonElement;
  input: HTMLInputElement;
  /** Abre el selector de archivos (para un botón "Reemplazar" o "Agregar"). */
  open: () => void;
  destroy: () => void;
}

/** ¿El archivo cumple con un `accept`? Sirve también para lo que se pega. */
export function matchesAccept(file: File, accept: string): boolean {
  const name = file.name.toLowerCase();
  return accept
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .some((a) => {
      if (a.startsWith('.')) return name.endsWith(a);
      if (a.endsWith('/*')) return file.type.startsWith(a.slice(0, -1));
      return file.type === a;
    });
}

/** Estado vacío con botón de carga y zona de soltar. */
export function createDropzone(opts: DropzoneOptions): Dropzone {
  const box = el('div', 'ui-dropzone');
  box.append(iconEl(opts.icon ?? 'upload', 30), el('strong', undefined, opts.title));

  const button = el('button', 'ui-btn ui-btn--primary');
  button.type = 'button';
  button.append(iconEl('upload'), el('span', undefined, opts.buttonLabel));
  if (opts.text) {
    const p = el('p', undefined, opts.text);
    p.id = uid('drop');
    button.setAttribute('aria-describedby', p.id);
    box.append(p);
  }

  // Oculto a la vista pero no con `hidden`: algunos navegadores no abren el
  // selector de un input que no se dibuja. El foco lo recibe el botón.
  const input = el('input', 'ui-sr');
  input.type = 'file';
  input.accept = opts.accept;
  input.multiple = opts.multiple ?? false;
  input.tabIndex = -1;
  input.setAttribute('aria-hidden', 'true');
  box.append(button, input);

  const take = (list: FileList | null | undefined): void => {
    const all = Array.from(list ?? []);
    if (!all.length) return;
    let ok = all.filter((f) => matchesAccept(f, opts.accept));
    if (!opts.multiple) ok = ok.slice(0, 1);
    if (ok.length) opts.onFiles(ok);
    else opts.onReject?.(all);
  };
  const open = (): void => input.click();
  button.addEventListener('click', open);
  input.addEventListener('change', () => {
    take(input.files);
    input.value = ''; // permite volver a elegir el mismo archivo
  });

  const target = opts.target ?? box;
  // dragenter/leave se disparan en cada hijo: se cuentan para saber si salió.
  let depth = 0;
  const mark = (on: boolean): void => {
    box.classList.toggle('is-dragover', on);
    target.classList.toggle('is-dragover', on);
  };
  const hasFiles = (ev: DragEvent): boolean => ev.dataTransfer?.types.includes('Files') ?? false;
  const onEnter = (ev: DragEvent): void => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    depth++;
    mark(true);
  };
  const onOver = (ev: DragEvent): void => {
    if (hasFiles(ev)) ev.preventDefault();
  };
  const onLeave = (ev: DragEvent): void => {
    if (!hasFiles(ev)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) mark(false);
  };
  const onDrop = (ev: DragEvent): void => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    depth = 0;
    mark(false);
    take(ev.dataTransfer?.files);
  };
  target.addEventListener('dragenter', onEnter);
  target.addEventListener('dragover', onOver);
  target.addEventListener('dragleave', onLeave);
  target.addEventListener('drop', onDrop);

  return {
    el: box,
    button,
    input,
    open,
    destroy() {
      target.removeEventListener('dragenter', onEnter);
      target.removeEventListener('dragover', onOver);
      target.removeEventListener('dragleave', onLeave);
      target.removeEventListener('drop', onDrop);
      mark(false);
      box.remove();
    },
  };
}
