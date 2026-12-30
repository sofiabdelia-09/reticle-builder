import type { Cell, PixelGrid } from './pixelize.ts';

// Retoques a mano, guardados aparte de la grilla que sale de la imagen: así se
// puede volver a pixelar (otra paleta, otro fondo…) sin perderlos. Lógica pura.

/** Índice de celda (fila * cols + columna) → color, o null si se borró. */
export type EditLayer = Map<number, Cell>;

export interface GridSize {
  cols: number;
  rows: number;
}

/** Grilla base + retoques (devuelve una grilla nueva). */
export function applyEdits(base: PixelGrid, edits: EditLayer): PixelGrid {
  const cells = base.cells.slice();
  for (const [i, c] of edits) if (i >= 0 && i < cells.length) cells[i] = c;
  return { cols: base.cols, rows: base.rows, cells };
}

/**
 * Suma a la capa lo que cambió entre dos estados de la grilla ya compuesta
 * (por ejemplo, antes y después de usar el balde). Devuelve una capa nueva.
 */
export function recordEdits(edits: EditLayer, before: PixelGrid, after: PixelGrid): EditLayer {
  if (before.cols !== after.cols || before.rows !== after.rows) {
    throw new Error('Las dos grillas tienen que medir lo mismo.');
  }
  const out = new Map(edits);
  after.cells.forEach((c, i) => {
    if (c !== before.cells[i]) out.set(i, c);
  });
  return out;
}

/**
 * Lleva los retoques a otra resolución. Con el mismo tamaño quedan exactos. Si
 * cambia, cada celda nueva toma el retoque que más la cubre, siempre que haya
 * retoques en al menos la mitad de su superficie; un retoque que así se
 * perdería (un píxel suelto al achicar) se conserva en la celda de su centro.
 */
export function remapEdits(edits: EditLayer, from: GridSize, to: GridSize): EditLayer {
  if (from.cols === to.cols && from.rows === to.rows) return new Map(edits);
  const sx = to.cols / from.cols;
  const sy = to.rows / from.rows;
  const EPS = 1e-9;
  const sorted = [...edits].filter(([i]) => i >= 0 && i < from.cols * from.rows).sort((a, b) => a[0] - b[0]);

  // celda destino → superficie que le cubre cada valor (0..1 en total)
  const cover = new Map<number, Map<Cell, number>>();
  const touched = (i: number, visit: (target: number, area: number) => void) => {
    const x = i % from.cols;
    const y = Math.floor(i / from.cols);
    const [x0, x1, y0, y1] = [x * sx, (x + 1) * sx, y * sy, (y + 1) * sy];
    for (let ty = Math.floor(y0 + EPS); ty < Math.min(to.rows, y1 - EPS); ty++) {
      for (let tx = Math.floor(x0 + EPS); tx < Math.min(to.cols, x1 - EPS); tx++) {
        const w = Math.min(x1, tx + 1) - Math.max(x0, tx);
        const h = Math.min(y1, ty + 1) - Math.max(y0, ty);
        visit(ty * to.cols + tx, w * h);
      }
    }
  };
  for (const [i, value] of sorted) {
    touched(i, (t, area) => {
      let m = cover.get(t);
      if (!m) cover.set(t, (m = new Map()));
      m.set(value, (m.get(value) ?? 0) + area);
    });
  }

  const out: EditLayer = new Map();
  const heaviest = (m: Map<Cell, number>): Cell => {
    let best: Cell = null;
    let bestW = -1;
    for (const [v, w] of m) {
      if (w > bestW + EPS) {
        best = v;
        bestW = w;
      }
    }
    return best;
  };
  for (const [t, m] of cover) {
    let total = 0;
    for (const w of m.values()) total += w;
    if (total >= 0.5 - EPS) out.set(t, heaviest(m));
  }

  const kept = new Set(out.keys());
  for (const [i] of sorted) {
    let alive = false;
    touched(i, (t) => {
      if (kept.has(t)) alive = true;
    });
    if (alive) continue;
    const tx = Math.min(to.cols - 1, Math.floor(((i % from.cols) + 0.5) * sx));
    const ty = Math.min(to.rows - 1, Math.floor((Math.floor(i / from.cols) + 0.5) * sy));
    const t = ty * to.cols + tx;
    out.set(t, heaviest(cover.get(t)!));
  }
  return out;
}

/** Para guardar la capa en JSON (autosave o metadata del SVG). */
export function editsToJSON(edits: EditLayer): [number, Cell][] {
  return [...edits].sort((a, b) => a[0] - b[0]);
}

/** Lee lo que guardó `editsToJSON`, descartando entradas inválidas. */
export function editsFromJSON(data: unknown): EditLayer {
  const out: EditLayer = new Map();
  if (!Array.isArray(data)) return out;
  for (const e of data) {
    if (!Array.isArray(e)) continue;
    const [i, c] = e as unknown[];
    if (!Number.isInteger(i) || (i as number) < 0) continue;
    if (c === null) out.set(i as number, null);
    else if (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)) out.set(i as number, c.toUpperCase());
  }
  return out;
}
