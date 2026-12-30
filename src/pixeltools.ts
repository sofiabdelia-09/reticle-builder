import type { Cell, PixelGrid } from './pixelize.ts';

// Herramientas de edición sobre la grilla. Todo puro: las que "dibujan" una
// forma devuelven sus puntos (sirven también de vista previa) y las que tocan
// la grilla devuelven una nueva.

export interface Point {
  x: number;
  y: number;
}

/** Eje a lo largo del cual se refleja: 'x' = izquierda↔derecha, 'y' = arriba↔abajo. */
export type MirrorAxis = 'x' | 'y';

const same = (a: Cell, b: Cell): boolean => a === b || (a != null && b != null && a.toUpperCase() === b.toUpperCase());

/** Línea de Bresenham entre dos celdas, con las dos puntas incluidas. */
export function linePoints(a: Point, b: Point): Point[] {
  let { x, y } = a;
  const dx = Math.abs(b.x - x);
  const dy = -Math.abs(b.y - y);
  const stepX = x < b.x ? 1 : -1;
  const stepY = y < b.y ? 1 : -1;
  let err = dx + dy;
  const out: Point[] = [];
  for (;;) {
    out.push({ x, y });
    if (x === b.x && y === b.y) return out;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += stepX;
    }
    if (e2 <= dx) {
      err += dx;
      y += stepY;
    }
  }
}

/**
 * Celdas entre dos posiciones seguidas del puntero, para que un trazo rápido no
 * deje huecos. Acepta posiciones con decimales (en unidades de celda) o fuera
 * de la grilla: `paintPoints` descarta lo que no entra.
 */
export function interpolateStroke(a: Point, b: Point): Point[] {
  const cell = (p: Point): Point => ({ x: Math.floor(p.x), y: Math.floor(p.y) });
  return linePoints(cell(a), cell(b));
}

function box(a: Point, b: Point): { x0: number; y0: number; w: number; h: number } {
  return {
    x0: Math.min(a.x, b.x),
    y0: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x) + 1,
    h: Math.abs(a.y - b.y) + 1,
  };
}

// puntos de una forma dada por `inside`; sin relleno, sólo los que tocan el exterior
function shapePoints(a: Point, b: Point, filled: boolean, inside: (x: number, y: number, w: number, h: number) => boolean): Point[] {
  const { x0, y0, w, h } = box(a, b);
  const has = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && inside(x, y, w, h);
  const out: Point[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!has(x, y)) continue;
      if (!filled && has(x - 1, y) && has(x + 1, y) && has(x, y - 1) && has(x, y + 1)) continue;
      out.push({ x: x0 + x, y: y0 + y });
    }
  }
  return out;
}

/** Rectángulo entre dos esquinas opuestas (incluidas), sólo el borde o relleno. */
export function rectPoints(a: Point, b: Point, filled = false): Point[] {
  return shapePoints(a, b, filled, () => true);
}

/** Elipse inscripta en el rectángulo entre dos esquinas, sólo el borde o rellena. */
export function ellipsePoints(a: Point, b: Point, filled = false): Point[] {
  return shapePoints(a, b, filled, (x, y, w, h) => {
    const dx = Math.abs(2 * x + 1 - w);
    const dy = Math.abs(2 * y + 1 - h);
    // los ejes van siempre enteros, para que la forma toque los cuatro lados
    return dx <= 1 - (w % 2) || dy <= 1 - (h % 2) || (dx / w) ** 2 + (dy / h) ** 2 <= 1;
  });
}

/** Agrega el reflejo de los puntos respecto del centro de la grilla (dibujo simétrico). */
export function mirrorPoints(points: Point[], size: { cols: number; rows: number }, axes: MirrorAxis[]): Point[] {
  let out = points;
  for (const axis of axes) {
    out = out.concat(
      out.map(({ x, y }) => (axis === 'x' ? { x: size.cols - 1 - x, y } : { x, y: size.rows - 1 - y })),
    );
  }
  const seen = new Set<string>();
  return out.filter(({ x, y }) => {
    const k = `${x},${y}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Pinta los puntos (null borra) con un pincel cuadrado de lado `size`. */
export function paintPoints(grid: PixelGrid, points: Point[], color: Cell, size = 1): PixelGrid {
  const { cols, rows } = grid;
  const cells = grid.cells.slice();
  const half = Math.floor(size / 2);
  for (const p of points) {
    for (let y = Math.max(0, p.y - half); y < Math.min(rows, p.y - half + size); y++) {
      for (let x = Math.max(0, p.x - half); x < Math.min(cols, p.x - half + size); x++) cells[y * cols + x] = color;
    }
  }
  return { cols, rows, cells };
}

/**
 * Balde: cambia el color de la zona que incluye (x, y). `contiguous` (por
 * defecto) se limita a las celdas conectadas por los lados; en false cambia
 * todas las del mismo color. También rellena zonas transparentes.
 */
export function floodFill(grid: PixelGrid, x: number, y: number, color: Cell, opts: { contiguous?: boolean } = {}): PixelGrid {
  const { cols, rows } = grid;
  const cells = grid.cells.slice();
  const out = { cols, rows, cells };
  if (x < 0 || y < 0 || x >= cols || y >= rows) return out;
  const target = grid.cells[y * cols + x];
  if (same(target, color)) return out;
  if (opts.contiguous === false) {
    for (let i = 0; i < cells.length; i++) if (same(cells[i], target)) cells[i] = color;
    return out;
  }
  const stack: number[] = [];
  const visit = (i: number) => {
    if (!same(cells[i], target)) return;
    cells[i] = color;
    stack.push(i);
  };
  visit(y * cols + x);
  while (stack.length) {
    const i = stack.pop()!;
    const cx = i % cols;
    if (cx > 0) visit(i - 1);
    if (cx < cols - 1) visit(i + 1);
    if (i >= cols) visit(i - cols);
    if (i < cells.length - cols) visit(i + cols);
  }
  return out;
}

/** Cambia un color por otro en toda la grilla (`to` null lo borra). */
export function replaceColor(grid: PixelGrid, from: Cell, to: Cell): PixelGrid {
  return { cols: grid.cols, rows: grid.rows, cells: grid.cells.map((c) => (same(c, from) ? to : c)) };
}

/** Refleja la grilla entera. */
export function mirrorGrid(grid: PixelGrid, axis: MirrorAxis): PixelGrid {
  const { cols, rows, cells } = grid;
  return {
    cols,
    rows,
    cells: cells.map((_, i) => {
      const x = i % cols;
      const y = Math.floor(i / cols);
      return axis === 'x' ? cells[y * cols + cols - 1 - x] : cells[(rows - 1 - y) * cols + x];
    }),
  };
}

/** Desplaza el dibujo; con `wrap` lo que sale por un lado entra por el otro, si no se pierde. */
export function shiftGrid(grid: PixelGrid, dx: number, dy: number, wrap = false): PixelGrid {
  const { cols, rows, cells } = grid;
  const mod = (v: number, n: number) => ((v % n) + n) % n;
  return {
    cols,
    rows,
    cells: cells.map((_, i) => {
      let x = (i % cols) - dx;
      let y = Math.floor(i / cols) - dy;
      if (wrap) {
        x = mod(x, cols);
        y = mod(y, rows);
      }
      return x < 0 || y < 0 || x >= cols || y >= rows ? null : cells[y * cols + x];
    }),
  };
}

export interface CropResult {
  grid: PixelGrid;
  x: number; // dónde estaba la esquina del recorte en la grilla original
  y: number;
}

/** Recorta los bordes transparentes. Devuelve null si no hay ninguna celda con color. */
export function cropToContent(grid: PixelGrid): CropResult | null {
  const { cols, rows, cells } = grid;
  let [x0, y0, x1, y1] = [cols, rows, -1, -1];
  cells.forEach((c, i) => {
    if (c == null) return;
    const x = i % cols;
    const y = Math.floor(i / cols);
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  });
  if (x1 < 0) return null;
  const out: Cell[] = [];
  for (let y = y0; y <= y1; y++) out.push(...cells.slice(y * cols + x0, y * cols + x1 + 1));
  return { grid: { cols: x1 - x0 + 1, rows: y1 - y0 + 1, cells: out }, x: x0, y: y0 };
}
