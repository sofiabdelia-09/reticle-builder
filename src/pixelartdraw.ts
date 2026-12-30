// Qué celdas toca cada herramienta de dibujo. Puro: la pantalla lo usa tanto
// para la vista previa del trazo como para el resultado.
import type { Cell, PixelGrid } from './pixelize.ts';
import {
  ellipsePoints,
  floodFill,
  linePoints,
  mirrorPoints,
  paintPoints,
  rectPoints,
  type MirrorAxis,
  type Point,
} from './pixeltools.ts';

export type Tool = 'brush' | 'eraser' | 'bucket' | 'picker' | 'line' | 'rect' | 'ellipse' | 'hand';
export type ShapeTool = 'line' | 'rect' | 'ellipse';

export const isShape = (t: Tool): t is ShapeTool => t === 'line' || t === 'rect' || t === 'ellipse';

export interface DrawOpts {
  color: Cell; // null borra
  size: number; // lado del pincel, en celdas
  axes: MirrorAxis[];
  /** Sólo se tocan las celdas de este color (modo "aislar"). */
  mask: string | null;
}

/** Celdas que cubre un pincel cuadrado de lado `size` al pasar por los puntos. */
export function brushCells(points: Point[], size: number): Point[] {
  if (size <= 1) return points;
  const half = Math.floor(size / 2);
  const seen = new Set<string>();
  const out: Point[] = [];
  for (const p of points) {
    for (let y = p.y - half; y < p.y - half + size; y++) {
      for (let x = p.x - half; x < p.x - half + size; x++) {
        const k = `${x},${y}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ x, y });
      }
    }
  }
  return out;
}

function masked(before: PixelGrid, after: PixelGrid, mask: string | null): PixelGrid {
  if (!mask) return after;
  return { ...after, cells: after.cells.map((c, i) => (before.cells[i] === mask ? c : before.cells[i])) };
}

/** Pinta los puntos con el pincel, la simetría y la máscara. */
export function drawPoints(grid: PixelGrid, points: Point[], o: DrawOpts): PixelGrid {
  // El reflejo va después de engrosar: con un pincel de lado par el centro no
  // cae en el medio, y espejar sólo los centros correría el dibujo una celda.
  const cells = mirrorPoints(brushCells(points, o.size), grid, o.axes);
  return masked(grid, paintPoints(grid, cells, o.color), o.mask);
}

/** Balde, repetido en cada reflejo. */
export function fillAt(grid: PixelGrid, at: Point, o: DrawOpts, contiguous: boolean): PixelGrid {
  const out = mirrorPoints([at], grid, o.axes).reduce((g, p) => floodFill(g, p.x, p.y, o.color, { contiguous }), grid);
  return masked(grid, out, o.mask);
}

/** Con Shift: líneas a 0, 45 o 90 grados, y cuadrados o círculos perfectos. */
export function constrain(tool: ShapeTool, a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const [ax, ay] = [Math.abs(dx), Math.abs(dy)];
  if (tool === 'line') {
    if (ax > ay * 2) return { x: b.x, y: a.y };
    if (ay > ax * 2) return { x: a.x, y: b.y };
  }
  const side = Math.max(ax, ay);
  return { x: a.x + (dx < 0 ? -side : side), y: a.y + (dy < 0 ? -side : side) };
}

export function drawShape(grid: PixelGrid, tool: ShapeTool, a: Point, b: Point, o: DrawOpts, filled: boolean): PixelGrid {
  if (tool === 'line') return drawPoints(grid, linePoints(a, b), o);
  const points = (tool === 'rect' ? rectPoints : ellipsePoints)(a, b, filled);
  return drawPoints(grid, points, filled ? { ...o, size: 1 } : o);
}
