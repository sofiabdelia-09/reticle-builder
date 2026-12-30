// Lienzo del Generador de Pixel Art: dibuja la grilla, maneja zoom, paneo y
// pellizco, y traduce el puntero a celdas. No sabe nada de herramientas.
import { hexToRgb } from './color.ts';
import type { PixelGrid } from './pixelize.ts';
import type { Point } from './pixeltools.ts';
import { el } from './ui/dom.ts';

/** Espacio que tapan los controles flotantes: la imagen se encuadra en el resto. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ViewOptions {
  insets: () => Insets;
  /** ¿Arrastrar mueve la vista en vez de dibujar? */
  panning: () => boolean;
  /** Posición en celdas, con decimales; puede caer fuera de la grilla. */
  onStart: (at: Point, ev: PointerEvent) => void;
  onMove: (at: Point, ev: PointerEvent) => void;
  onEnd: () => void;
  /** El trazo se interrumpió (entró un segundo dedo): hay que descartarlo. */
  onCancel: () => void;
  onZoom: (zoom: number) => void;
}

export interface PixelView {
  el: HTMLElement;
  draw(grid: PixelGrid, isolate: string | null): void;
  /** Reencuadra en la franja libre, conservando el zoom. */
  layout(): void;
  /** Vuelve a mostrar la imagen entera. */
  fit(): void;
  zoomBy(factor: number): void;
  setGridLines(on: boolean): void;
  setCursorSize(cells: number): void;
  /** Muestra otra imagen encima de la grilla (la original), o la saca. */
  setOverlay(image: HTMLCanvasElement | null): void;
  readonly hovering: () => boolean;
  destroy(): void;
}

const MIN_GRID_LINE_PX = 4; // con celdas más chicas las líneas tapan el dibujo
const DIM = 0.28; // cuánto se ve lo que no es del color aislado

export function createPixelView(o: ViewOptions): PixelView {
  const view = el('div', 'px-view');
  const board = el('div', 'px-board ui-checker');
  const canvas = el('canvas', 'px-pixels');
  canvas.setAttribute('role', 'img');
  const lines = el('div', 'px-lines');
  const cursor = el('div', 'px-cursor');
  cursor.hidden = true;
  board.append(canvas, lines, cursor);
  view.append(board);

  let cols = 1;
  let rows = 1;
  let zoom = 1;
  let pan: Point = { x: 0, y: 0 }; // desde el centro de la franja libre, en px
  let scale = 1; // px por celda
  let origin: Point = { x: 0, y: 0 }; // esquina del tablero, relativa a la vista
  let gridLines = false;
  let cursorSize = 1;
  let hover: Point | null = null;
  let inside = false;

  // ------------------------------------------------------------ dibujo ----
  const rgbCache = new Map<string, number>();
  function packed(hex: string): number {
    let v = rgbCache.get(hex);
    if (v === undefined) {
      const { r, g, b } = hexToRgb(hex);
      v = (r << 16) | (g << 8) | b;
      if (rgbCache.size > 50_000) rgbCache.clear();
      rgbCache.set(hex, v);
    }
    return v;
  }

  function draw(grid: PixelGrid, isolate: string | null): void {
    if (canvas.width !== grid.cols || canvas.height !== grid.rows) {
      canvas.width = grid.cols;
      canvas.height = grid.rows;
    }
    const resized = cols !== grid.cols || rows !== grid.rows;
    cols = grid.cols;
    rows = grid.rows;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(cols, rows);
    grid.cells.forEach((c, i) => {
      if (c == null) return;
      const v = packed(c);
      const k = isolate && c !== isolate ? DIM : 1;
      const p = i * 4;
      img.data[p] = (v >> 16) * k;
      img.data[p + 1] = ((v >> 8) & 255) * k;
      img.data[p + 2] = (v & 255) * k;
      img.data[p + 3] = 255;
    });
    ctx.putImageData(img, 0, 0);
    canvas.setAttribute('aria-label', `Dibujo de ${cols} por ${rows} celdas`);
    if (resized) layout();
  }

  // ---------------------------------------------------------- encuadre ----
  function free(): { cx: number; cy: number; w: number; h: number } {
    const i = o.insets();
    const w = Math.max(40, view.clientWidth - i.left - i.right);
    const h = Math.max(40, view.clientHeight - i.top - i.bottom);
    return { cx: i.left + w / 2, cy: i.top + h / 2, w, h };
  }
  const fitScale = (f: { w: number; h: number }): number => Math.min(f.w / cols, f.h / rows);
  const maxZoom = (f: { w: number; h: number }): number => Math.max(16, 48 / fitScale(f));

  function layout(): void {
    if (!view.clientWidth) return;
    const f = free();
    zoom = Math.min(maxZoom(f), zoom);
    scale = fitScale(f) * zoom;
    const w = cols * scale;
    const h = rows * scale;
    // Se puede correr hasta llevar el borde al medio de la franja libre.
    const limit = (size: number): number => (zoom > 1.001 ? size / 2 : 0);
    pan = {
      x: Math.min(limit(w), Math.max(-limit(w), pan.x)),
      y: Math.min(limit(h), Math.max(-limit(h), pan.y)),
    };
    origin = { x: f.cx + pan.x - w / 2, y: f.cy + pan.y - h / 2 };
    board.style.width = `${w}px`;
    board.style.height = `${h}px`;
    board.style.transform = `translate(${origin.x}px, ${origin.y}px)`;
    lines.style.backgroundSize = `${scale}px ${scale}px`;
    lines.hidden = !gridLines || scale < MIN_GRID_LINE_PX;
    placeCursor();
  }

  /** Cambia el zoom dejando quieto el punto (x, y) de la vista. */
  function zoomTo(next: number, at: Point): void {
    const f = free();
    const g = { x: (at.x - origin.x) / scale, y: (at.y - origin.y) / scale };
    zoom = Math.min(maxZoom(f), Math.max(1, next));
    const s = fitScale(f) * zoom;
    pan = { x: at.x - g.x * s + (cols * s) / 2 - f.cx, y: at.y - g.y * s + (rows * s) / 2 - f.cy };
    layout();
    o.onZoom(zoom);
  }

  function placeCursor(): void {
    cursor.hidden = !hover || o.panning();
    if (!hover) return;
    const half = Math.floor(cursorSize / 2);
    cursor.style.left = `${(Math.floor(hover.x) - half) * scale}px`;
    cursor.style.top = `${(Math.floor(hover.y) - half) * scale}px`;
    cursor.style.width = cursor.style.height = `${cursorSize * scale}px`;
  }

  // ----------------------------------------------------------- puntero ----
  const local = (ev: MouseEvent): Point => {
    const r = view.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };
  const toCell = (p: Point): Point => ({ x: (p.x - origin.x) / scale, y: (p.y - origin.y) / scale });

  const pointers = new Map<number, Point>();
  let mode: 'idle' | 'draw' | 'pan' | 'pinch' = 'idle';
  let last: Point = { x: 0, y: 0 };
  let pinch = { dist: 1, zoom: 1 };

  function twoFingers(): { mid: Point; dist: number } {
    const [a, b] = [...pointers.values()];
    return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  view.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse' && ev.button > 1) return;
    ev.preventDefault();
    view.setPointerCapture(ev.pointerId);
    const p = local(ev);
    pointers.set(ev.pointerId, p);
    if (pointers.size === 2) {
      if (mode === 'draw') o.onCancel();
      mode = 'pinch';
      const t = twoFingers();
      last = t.mid;
      pinch = { dist: t.dist, zoom };
    } else if (pointers.size === 1) {
      last = p;
      if (ev.button === 1 || o.panning()) mode = 'pan';
      else {
        mode = 'draw';
        o.onStart(toCell(p), ev);
      }
    }
    view.classList.toggle('is-panning', mode === 'pan');
  });

  view.addEventListener('mousedown', (ev) => {
    if (ev.button === 1) ev.preventDefault(); // sin el desplazamiento automático de Windows
  });

  view.addEventListener('pointermove', (ev) => {
    const p = local(ev);
    if (ev.pointerType === 'mouse') {
      hover = toCell(p);
      placeCursor();
    }
    if (!pointers.has(ev.pointerId)) return;
    pointers.set(ev.pointerId, p);
    if (mode === 'draw') o.onMove(toCell(p), ev);
    else if (mode === 'pan') {
      pan = { x: pan.x + p.x - last.x, y: pan.y + p.y - last.y };
      last = p;
      layout();
    } else if (mode === 'pinch' && pointers.size === 2) {
      const t = twoFingers();
      pan = { x: pan.x + t.mid.x - last.x, y: pan.y + t.mid.y - last.y };
      last = t.mid;
      layout();
      zoomTo((pinch.zoom * t.dist) / pinch.dist, t.mid);
    }
  });

  const release = (ev: PointerEvent): void => {
    if (!pointers.delete(ev.pointerId)) return;
    if (mode === 'draw') {
      mode = 'idle';
      if (ev.type === 'pointerup') o.onEnd();
      else o.onCancel();
    }
    // Tras un pellizco, el dedo que queda apoyado no dibuja.
    if (!pointers.size) mode = 'idle';
    view.classList.toggle('is-panning', mode === 'pan');
  };
  view.addEventListener('pointerup', release);
  view.addEventListener('pointercancel', release);
  view.addEventListener('pointerenter', () => (inside = true));
  view.addEventListener('pointerleave', () => {
    inside = false;
    hover = null;
    placeCursor();
  });

  // Ctrl/⌘ + rueda (y el pellizco del trackpad) acerca hacia el cursor; la
  // rueda sola desplaza.
  view.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const unit = ev.deltaMode === 1 ? 16 : 1; // Firefox mide en líneas
      if (ev.ctrlKey || ev.metaKey) {
        const d = Math.min(60, Math.max(-60, ev.deltaY * unit));
        zoomTo(zoom * Math.exp(-d * 0.006), local(ev));
      } else {
        const [dx, dy] = ev.shiftKey && !ev.deltaX ? [ev.deltaY, 0] : [ev.deltaX, ev.deltaY];
        pan = { x: pan.x - dx * unit, y: pan.y - dy * unit };
        layout();
      }
    },
    { passive: false },
  );

  let overlay: HTMLCanvasElement | null = null;
  return {
    el: view,
    draw,
    layout,
    fit() {
      zoom = 1;
      pan = { x: 0, y: 0 };
      layout();
      o.onZoom(zoom);
    },
    zoomBy(factor) {
      const f = free();
      zoomTo(zoom * factor, { x: f.cx, y: f.cy });
    },
    setGridLines(on) {
      gridLines = on;
      layout();
    },
    setCursorSize(cells) {
      cursorSize = cells;
      placeCursor();
    },
    setOverlay(image) {
      overlay?.remove();
      overlay = image;
      if (image) {
        image.classList.add('px-original');
        board.append(image);
      }
    },
    hovering: () => inside,
    destroy: () => view.remove(),
  };
}
