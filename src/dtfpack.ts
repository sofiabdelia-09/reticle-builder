// Acomodo de piezas rectangulares en planchas (lógica pura, sin DOM).
// Algoritmo MaxRects con heurística "abajo-izquierda": cada pieza va al hueco
// libre donde su borde inferior quede más arriba, lo que compacta hacia el
// inicio de la plancha y minimiza el largo usado. Se prueban varios órdenes de
// entrada y se queda con el mejor resultado.
//
// Todas las medidas van en la misma unidad (la herramienta usa centímetros).

export interface PackItem {
  id: string; // identifica el diseño; se repite una vez por copia
  w: number;
  h: number;
}

export interface PackOptions {
  width: number; // ancho de la plancha
  height: number | null; // largo fijo, o null = rollo (largo automático)
  gap: number; // separación entre piezas
  margin: number; // margen libre en los bordes de la plancha
  rotate: boolean; // permitir girar 90°
}

export interface Placement {
  id: string;
  x: number;
  y: number;
  w: number; // tamaño ya girado si rotated
  h: number;
  rotated: boolean;
}

export interface Sheet {
  width: number;
  height: number;
  placements: Placement[];
}

export interface PackResult {
  sheets: Sheet[];
  unplaced: string[]; // ids de piezas que no entran ni solas en una plancha
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const EPS = 1e-6;
const INF = 1e9;

type Heuristic = 'bl' | 'bssf' | 'baf';

interface Spot {
  x: number;
  y: number;
  s1: number;
  s2: number;
}

function better(s1: number, s2: number, than: { s1: number; s2: number } | null): boolean {
  return !than || s1 < than.s1 - EPS || (Math.abs(s1 - than.s1) <= EPS && s2 < than.s2 - EPS);
}

// Una plancha en construcción: su lista de huecos libres máximos.
class Bin {
  free: Rect[];
  used: Rect[] = [];

  constructor(w: number, h: number) {
    this.free = [{ x: 0, y: 0, w, h }];
  }

  // Mejor posición para una pieza de w×h según la heurística, o null si no
  // entra. El puntaje se compara en orden (s1, luego s2); menor es mejor.
  find(w: number, h: number, heur: Heuristic): Spot | null {
    let best: Spot | null = null;
    for (const f of this.free) {
      if (w > f.w + EPS || h > f.h + EPS) continue;
      let s1: number;
      let s2: number;
      if (heur === 'bl') {
        // abajo-izquierda: que el borde inferior de la pieza quede lo más arriba posible
        s1 = f.y + h;
        s2 = f.x;
      } else if (heur === 'bssf') {
        // el hueco donde sobre menos en el lado más justo
        s1 = Math.min(f.w - w, f.h - h);
        s2 = Math.max(f.w - w, f.h - h);
      } else {
        // el hueco más chico donde entre
        s1 = f.w * f.h - w * h;
        s2 = Math.min(f.w - w, f.h - h);
      }
      if (better(s1, s2, best)) best = { x: f.x, y: f.y, s1, s2 };
    }
    return best;
  }

  place(r: Rect): void {
    const next: Rect[] = [];
    for (const f of this.free) {
      const apart =
        r.x >= f.x + f.w - EPS || r.x + r.w <= f.x + EPS || r.y >= f.y + f.h - EPS || r.y + r.h <= f.y + EPS;
      if (apart) {
        next.push(f);
        continue;
      }
      // el hueco se parte en hasta 4 huecos máximos alrededor de la pieza
      if (r.x > f.x + EPS) next.push({ x: f.x, y: f.y, w: r.x - f.x, h: f.h });
      if (r.x + r.w < f.x + f.w - EPS) next.push({ x: r.x + r.w, y: f.y, w: f.x + f.w - (r.x + r.w), h: f.h });
      if (r.y > f.y + EPS) next.push({ x: f.x, y: f.y, w: f.w, h: r.y - f.y });
      if (r.y + r.h < f.y + f.h - EPS) next.push({ x: f.x, y: r.y + r.h, w: f.w, h: f.y + f.h - (r.y + r.h) });
    }
    // descartar huecos contenidos en otro
    this.free = next.filter(
      (a, i) =>
        !next.some(
          (b, j) =>
            i !== j &&
            a.x >= b.x - EPS &&
            a.y >= b.y - EPS &&
            a.x + a.w <= b.x + b.w + EPS &&
            a.y + a.h <= b.y + b.h + EPS &&
            // dos huecos idénticos: sobrevive el primero
            !(
              j > i &&
              Math.abs(a.x - b.x) <= EPS &&
              Math.abs(a.y - b.y) <= EPS &&
              Math.abs(a.w - b.w) <= EPS &&
              Math.abs(a.h - b.h) <= EPS
            ),
        ),
    );
    this.used.push(r);
  }
}

interface RawPlacement extends Placement {
  bin: number;
}

interface Attempt {
  bins: number;
  placed: RawPlacement[];
  unplaced: string[];
  score: number; // menor es mejor
}

function attempt(items: PackItem[], o: PackOptions, heur: Heuristic = 'bl', maxBins = Infinity): Attempt {
  // Truco de la separación: se infla cada pieza y la plancha en `gap`, así
  // entre dos piezas queda exactamente un `gap` y ninguno contra los bordes.
  const binW = o.width - 2 * o.margin + o.gap;
  const binH = o.height == null ? INF : o.height - 2 * o.margin + o.gap;
  const bins: Bin[] = [];
  const placed: RawPlacement[] = [];
  const unplaced: string[] = [];

  for (const it of items) {
    const opts: Array<{ w: number; h: number; rotated: boolean }> = [{ w: it.w, h: it.h, rotated: false }];
    if (o.rotate && Math.abs(it.w - it.h) > EPS) opts.push({ w: it.h, h: it.w, rotated: true });

    let done = false;
    // primero las planchas ya abiertas; si no entra en ninguna, una nueva
    for (let b = 0; b <= bins.length && !done; b++) {
      const isNew = b === bins.length;
      if (isNew && (bins.length >= maxBins || (o.height == null && bins.length > 0))) break; // rollo: una sola
      const bin = isNew ? new Bin(binW, binH) : bins[b];
      let best: (Spot & { w: number; h: number; rotated: boolean }) | null = null;
      for (const op of opts) {
        const pos = bin.find(op.w + o.gap, op.h + o.gap, heur);
        if (pos && better(pos.s1, pos.s2, best)) best = { ...pos, ...op };
      }
      if (!best) continue;
      if (isNew) bins.push(bin);
      bin.place({ x: best.x, y: best.y, w: best.w + o.gap, h: best.h + o.gap });
      placed.push({
        id: it.id,
        x: best.x + o.margin,
        y: best.y + o.margin,
        w: best.w,
        h: best.h,
        rotated: best.rotated,
        bin: b,
      });
      done = true;
    }
    if (!done) unplaced.push(it.id);
  }

  // largo usado en la última plancha (o en el rollo)
  const last = bins.length - 1;
  let lastTop = 0;
  for (const p of placed) if (p.bin === last) lastTop = Math.max(lastTop, p.y + p.h);
  const score = unplaced.length * 1e12 + bins.length * 1e6 + lastTop;
  return { bins: bins.length, placed, unplaced, score };
}

const area = (a: PackItem): number => a.w * a.h;
const maxSide = (a: PackItem): number => Math.max(a.w, a.h);
const minSide = (a: PackItem): number => Math.min(a.w, a.h);
// con giro, lo que importa es el lado mayor/menor; sin giro, alto y ancho
const ORDERS: Array<(a: PackItem, b: PackItem) => number> = [
  (a, b) => maxSide(b) - maxSide(a) || minSide(b) - minSide(a),
  (a, b) => area(b) - area(a),
  (a, b) => b.h - a.h || b.w - a.w,
  (a, b) => b.w - a.w || b.h - a.h,
  (a, b) => minSide(b) - minSide(a) || maxSide(b) - maxSide(a),
];

function toResult(a: Attempt, o: PackOptions, rollHeight?: number): PackResult {
  const sheets: Sheet[] = [];
  for (let b = 0; b < a.bins; b++) {
    const placements = a.placed.filter((p) => p.bin === b).map(({ bin: _bin, ...p }) => p);
    let top = 0;
    for (const p of placements) top = Math.max(top, p.y + p.h);
    sheets.push({
      width: o.width,
      height: rollHeight != null || o.height == null ? top + o.margin : o.height,
      placements,
    });
  }
  return { sheets, unplaced: a.unplaced };
}

export function pack(items: PackItem[], o: PackOptions): PackResult {
  if (!items.length) return { sheets: [], unplaced: [] };
  let best: Attempt | null = null;
  // con largo fijo (varias planchas) conviene probar también las otras
  // heurísticas: a veces ahorran una plancha entera
  const heurs: Heuristic[] = o.height == null ? ['bl'] : ['bl', 'bssf', 'baf'];
  for (const cmp of ORDERS) {
    // sort estable: las copias de un mismo diseño quedan juntas
    const sorted = [...items].sort(cmp);
    for (const heur of heurs) {
      const res = attempt(sorted, o, heur);
      if (!best || res.score < best.score - EPS) best = res;
    }
  }
  return toResult(best!, o);
}

// Largo mínimo teórico del rollo: el área de las piezas (con su separación)
// repartida en todo el ancho. Ningún acomodo puede quedar más corto.
export function rollLowerBound(items: PackItem[], o: PackOptions): number {
  const binW = o.width - 2 * o.margin + o.gap;
  let sum = 0;
  let tallest = 0;
  for (const it of items) {
    sum += (it.w + o.gap) * (it.h + o.gap);
    const fitsRotated = o.rotate && it.h <= o.width - 2 * o.margin + EPS;
    tallest = Math.max(tallest, fitsRotated ? Math.min(it.w, it.h) : it.h);
  }
  return Math.max(sum / binW - o.gap, tallest) + 2 * o.margin;
}

// Búsqueda intensiva: intenta meter todas las piezas en un rollo de largo
// `maxLength` (por ejemplo, un metro menos que el acomodo actual). Prueba las
// tres heurísticas con todos los órdenes y después variantes al azar del mejor
// orden, hasta agotar `budgetMs`. Devuelve el acomodo si lo logra, o null.
export function packWithin(
  items: PackItem[],
  o: PackOptions,
  maxLength: number,
  budgetMs: number,
): PackResult | null {
  if (!items.length || rollLowerBound(items, o) > maxLength + EPS) return null;
  const limited: PackOptions = { ...o, height: maxLength };
  const heurs: Heuristic[] = ['bl', 'bssf', 'baf'];
  const deadline = performance.now() + budgetMs;

  let base: PackItem[] | null = null;
  let baseMiss = Infinity;
  for (const cmp of ORDERS) {
    const sorted = [...items].sort(cmp);
    for (const heur of heurs) {
      const res = attempt(sorted, limited, heur, 1);
      if (!res.unplaced.length) return toResult(res, o, maxLength);
      if (res.unplaced.length < baseMiss) {
        baseMiss = res.unplaced.length;
        base = sorted;
      }
    }
    if (performance.now() > deadline) return null;
  }

  // escalada al azar sobre el orden: se aceptan los cambios que no empeoran
  let seed = 12345; // fija: el mismo pedido da siempre el mismo resultado
  const rnd = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  let cur = base!;
  while (performance.now() < deadline) {
    const next = [...cur];
    const swaps = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < swaps; k++) {
      const i = Math.floor(rnd() * next.length);
      const j = Math.floor(rnd() * next.length);
      [next[i], next[j]] = [next[j], next[i]];
    }
    const res = attempt(next, limited, heurs[Math.floor(rnd() * heurs.length)], 1);
    if (!res.unplaced.length) return toResult(res, o, maxLength);
    if (res.unplaced.length <= baseMiss) {
      baseMiss = res.unplaced.length;
      cur = next;
    }
  }
  return null;
}

export interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

// Espacios en blanco aprovechables de una plancha ya armada: rectángulos que
// no se pisan entre sí, de mayor a menor, donde entra una pieza de hasta ese
// tamaño respetando el margen del borde y la separación con las vecinas.
// Se toma el hueco libre más grande, se lo "ocupa" y se repite.
export function freeRects(
  sheet: { width: number; height: number; placements: Placement[] },
  gap: number,
  margin: number,
  minSide: number,
  maxCount: number,
): FreeRect[] {
  const w = sheet.width - 2 * margin;
  const h = sheet.height - 2 * margin;
  if (w <= 0 || h <= 0) return [];
  const bin = new Bin(w, h);
  // cada pieza bloquea también su separación alrededor
  for (const p of sheet.placements) {
    const x0 = Math.max(0, p.x - margin - gap);
    const y0 = Math.max(0, p.y - margin - gap);
    const x1 = Math.min(w, p.x - margin + p.w + gap);
    const y1 = Math.min(h, p.y - margin + p.h + gap);
    if (x1 - x0 > EPS && y1 - y0 > EPS) bin.place({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
  }
  const out: FreeRect[] = [];
  while (out.length < maxCount) {
    let best: Rect | null = null;
    for (const f of bin.free) {
      if (Math.min(f.w, f.h) < minSide - EPS) continue;
      if (!best || f.w * f.h > best.w * best.h + EPS) best = f;
    }
    if (!best) break;
    const taken = { ...best };
    bin.place(taken);
    out.push({ x: taken.x + margin, y: taken.y + margin, w: taken.w, h: taken.h });
  }
  return out;
}
