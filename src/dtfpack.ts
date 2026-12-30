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
  // Copias de un mismo diseño juntas, en bloque, para recortar más fácil. En
  // planchas de largo fijo un bloque que no entra entero se reparte.
  groupCopies?: boolean;
  // Respetar el orden de la lista: leyendo la plancha de arriba a abajo (y de
  // izquierda a derecha en una misma fila), las piezas salen en ese orden.
  keepOrder?: boolean;
}

export interface Placement {
  id: string;
  x: number;
  y: number;
  w: number; // tamaño ya girado si rotated
  h: number;
  rotated: boolean;
  fixed?: true; // pieza fija: la ubicó el usuario y el acomodo no la mueve
}

// Pieza ya ubicada. `sheet` es el número de plancha (0 si no se indica; en un
// rollo hay una sola). No tiene que figurar también en la lista de piezas.
export interface FixedPlacement extends Placement {
  sheet?: number;
}

export interface Sheet {
  width: number;
  height: number;
  placements: Placement[];
}

export interface PackResult {
  sheets: Sheet[];
  unplaced: string[]; // ids de piezas que no entran ni solas en una plancha
  // Sólo con groupCopies o keepOrder: lo que cuesta esa opción frente al mejor
  // acomodo libre que encuentra `pack` (0 si no cuesta nada).
  orderCost?: { extraLength: number; extraSheets: number };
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

  constructor(w: number, h: number) {
    this.free = [{ x: 0, y: 0, w, h }];
  }

  // Mejor posición para una pieza de w×h según la heurística, o null si no
  // entra. El puntaje se compara en orden (s1, luego s2); menor es mejor.
  // Con `after`, sólo valen posiciones que se leen después de ese punto.
  find(w: number, h: number, heur: Heuristic, after?: { x: number; y: number }): Spot | null {
    let best: Spot | null = null;
    for (const hole of this.free) {
      let f = hole;
      if (after) {
        if (f.y < after.y) f = { x: f.x, y: after.y, w: f.w, h: f.y + f.h - after.y };
        if (f.y <= after.y + EPS && f.x < after.x - EPS) continue;
      }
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
    const fresh: boolean[] = []; // qué huecos salieron de partir otro
    const add = (x: number, y: number, w: number, h: number): void => {
      next.push({ x, y, w, h });
      fresh.push(true);
    };
    for (const f of this.free) {
      const apart =
        r.x >= f.x + f.w - EPS || r.x + r.w <= f.x + EPS || r.y >= f.y + f.h - EPS || r.y + r.h <= f.y + EPS;
      if (apart) {
        next.push(f);
        fresh.push(false);
        continue;
      }
      // el hueco se parte en hasta 4 huecos máximos alrededor de la pieza
      if (r.x > f.x + EPS) add(f.x, f.y, r.x - f.x, f.h);
      if (r.x + r.w < f.x + f.w - EPS) add(r.x + r.w, f.y, f.x + f.w - (r.x + r.w), f.h);
      if (r.y > f.y + EPS) add(f.x, f.y, f.w, r.y - f.y);
      if (r.y + r.h < f.y + f.h - EPS) add(f.x, r.y + r.h, f.w, f.y + f.h - (r.y + r.h));
    }
    // Descartar huecos contenidos en otro. Los que no se partieron ya eran
    // máximos y los nuevos son pedazos de huecos viejos, así que sólo un
    // hueco nuevo puede sobrar.
    this.free = next.filter((a, i) => !fresh[i] || !contained(a, i, next));
  }
}

function contained(a: Rect, i: number, all: Rect[]): boolean {
  for (let j = 0; j < all.length; j++) {
    const b = all[j];
    if (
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
      )
    ) {
      return true;
    }
  }
  return false;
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

// Las copias de un mismo diseño (en orden de aparición) como un solo grupo; sin
// `groupCopies`, cada pieza es su propio grupo.
interface Group extends PackItem {
  n: number;
}

function toGroups(items: PackItem[], together: boolean): Group[] {
  if (!together) return items.map((it) => ({ id: it.id, w: it.w, h: it.h, n: 1 }));
  const map = new Map<string, Group>();
  for (const it of items) {
    const key = `${it.w}|${it.h}|${it.id}`;
    const g = map.get(key);
    if (g) g.n++;
    else map.set(key, { id: it.id, w: it.w, h: it.h, n: 1 });
  }
  return [...map.values()];
}

interface BlockSpot extends Spot {
  w: number;
  h: number;
  rotated: boolean;
  cols: number;
}

// Mejor lugar para `n` copias juntas en filas de `cols` (con n = 1, una pieza).
function findBlock(
  bin: Bin,
  g: Group,
  n: number,
  o: PackOptions,
  heur: Heuristic,
  maxW: number,
  after?: { x: number; y: number },
): BlockSpot | null {
  let best: BlockSpot | null = null;
  const turns = o.rotate && Math.abs(g.w - g.h) > EPS ? 2 : 1;
  for (let t = 0; t < turns; t++) {
    const w = t ? g.h : g.w;
    const h = t ? g.w : g.h;
    const most = Math.min(n, Math.max(1, Math.floor((maxW + EPS) / (w + o.gap))));
    for (let cols = most; cols >= 1; cols--) {
      const pos = bin.find(cols * (w + o.gap), Math.ceil(n / cols) * (h + o.gap), heur, after);
      if (pos && better(pos.s1, pos.s2, best)) best = { ...pos, w, h, rotated: t === 1, cols };
    }
  }
  return best;
}

function attempt(
  items: PackItem[],
  o: PackOptions,
  heur: Heuristic = 'bl',
  maxBins = Infinity,
  fixed: FixedPlacement[] = [],
): Attempt {
  // Truco de la separación: se infla cada pieza y la plancha en `gap`, así
  // entre dos piezas queda exactamente un `gap` y ninguno contra los bordes.
  const binW = o.width - 2 * o.margin + o.gap;
  const binH = o.height == null ? INF : o.height - 2 * o.margin + o.gap;
  const bins: Bin[] = [];
  const placed: RawPlacement[] = [];
  const unplaced: string[] = [];

  for (const { sheet, ...p } of fixed) {
    const b = o.height == null ? 0 : (sheet ?? 0);
    while (bins.length <= b) bins.push(new Bin(binW, binH));
    bins[b].place({ x: p.x - o.margin, y: p.y - o.margin, w: p.w + o.gap, h: p.h + o.gap });
    placed.push({ ...p, fixed: true, bin: b });
  }

  // con keepOrder, dónde quedó lo último que se ubicó
  let cursor: { bin: number; x: number; y: number } | null = null;

  for (const g of toGroups(items, !!o.groupCopies)) {
    let left = g.n;
    while (left > 0) {
      let spot: BlockSpot | null = null;
      let at = -1;
      let count = 0;
      // Primero las planchas ya abiertas; si no entra en ninguna, una nueva.
      // Se busca lugar para todas las copias juntas; si no hay, para menos.
      for (let n = left; n >= 1 && !spot; n--) {
        for (let b = cursor?.bin ?? 0; b <= bins.length && !spot; b++) {
          const isNew = b === bins.length;
          if (isNew && (bins.length >= maxBins || (o.height == null && bins.length > 0))) break; // rollo: una sola
          const bin = isNew ? new Bin(binW, binH) : bins[b];
          spot = findBlock(bin, g, n, o, heur, binW, cursor?.bin === b ? cursor : undefined);
          if (!spot) continue;
          if (isNew) bins.push(bin);
          at = b;
          count = n;
        }
      }
      if (!spot) {
        for (let i = 0; i < left; i++) unplaced.push(g.id);
        break;
      }
      const { w, h, rotated, cols } = spot;
      for (let i = 0; i < count; i++) {
        const x = spot.x + (i % cols) * (w + o.gap);
        const y = spot.y + Math.floor(i / cols) * (h + o.gap);
        bins[at].place({ x, y, w: w + o.gap, h: h + o.gap });
        placed.push({ id: g.id, x: x + o.margin, y: y + o.margin, w, h, rotated, bin: at });
      }
      if (o.keepOrder) cursor = { bin: at, x: spot.x, y: spot.y };
      left -= count;
    }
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

// Órdenes de entrada a probar según las opciones.
function ordersFor(items: PackItem[], o: PackOptions): PackItem[][] {
  if (o.keepOrder) return [items];
  // sort estable: las copias de un mismo diseño quedan juntas
  const lists = ORDERS.map((cmp) => [...items].sort(cmp));
  if (o.groupCopies) {
    // en bloque también cuenta cuánto ocupan todas las copias
    const total = new Map<string, number>();
    for (const it of items) total.set(it.id, (total.get(it.id) ?? 0) + area(it));
    lists.push([...items].sort((a, b) => total.get(b.id)! - total.get(a.id)!));
  }
  return lists;
}

function packBest(items: PackItem[], o: PackOptions, fixed: FixedPlacement[]): PackResult {
  let best: Attempt | null = null;
  // con largo fijo (varias planchas) conviene probar también las otras
  // heurísticas: a veces ahorran una plancha entera
  const heurs: Heuristic[] = o.height == null ? ['bl'] : ['bl', 'bssf', 'baf'];
  for (const sorted of ordersFor(items, o)) {
    for (const heur of heurs) {
      const res = attempt(sorted, o, heur, Infinity, fixed);
      if (!best || res.score < best.score - EPS) best = res;
    }
  }
  return toResult(best!, o);
}

// Agrega cuánto cuesta agrupar copias o respetar el orden.
function withOrderCost(res: PackResult, items: PackItem[], o: PackOptions, fixed: FixedPlacement[]): PackResult {
  if (!o.groupCopies && !o.keepOrder) return res;
  const free = packBest(items, { ...o, groupCopies: false, keepOrder: false }, fixed);
  const len = (r: PackResult): number => r.sheets.reduce((sum, s) => sum + s.height, 0);
  return {
    ...res,
    orderCost: {
      extraLength: Math.max(0, len(res) - len(free)),
      extraSheets: Math.max(0, res.sheets.length - free.sheets.length),
    },
  };
}

// Acomoda `items` en las planchas que hagan falta. `fixed` son piezas ya
// ubicadas que no se mueven: salen en el resultado con `fixed: true` y el resto
// se acomoda alrededor. Van tal cual, aunque se pisen entre sí o con el borde.
export function pack(items: PackItem[], o: PackOptions, fixed: FixedPlacement[] = []): PackResult {
  if (!items.length && !fixed.length) return { sheets: [], unplaced: [] };
  return withOrderCost(packBest(items, o, fixed), items, o, fixed);
}

// Lado que la pieza ocupa a lo largo del rollo, como mínimo, entre las
// posiciones que entran a lo ancho; null si no entra de ninguna manera.
function minLengthAlong(it: PackItem, o: PackOptions): number | null {
  const usable = o.width - 2 * o.margin + EPS;
  const straight = it.w <= usable ? it.h : Infinity;
  const turned = o.rotate && it.h <= usable ? it.w : Infinity;
  const len = Math.min(straight, turned);
  return Number.isFinite(len) ? len : null;
}

// Superficie del rollo que ocupan las piezas fijas (con su separación). Si se
// pisan entre sí no se puede sumar: se cuenta cero y la cota sigue siendo válida.
function fixedArea(fixed: FixedPlacement[], o: PackOptions, binW: number): number {
  const rects = fixed.map((p) => {
    const x0 = Math.max(0, p.x - o.margin);
    const y0 = Math.max(0, p.y - o.margin);
    const x1 = Math.min(binW, p.x - o.margin + p.w + o.gap);
    const y1 = p.y - o.margin + p.h + o.gap;
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  });
  const clash = rects.some((a, i) =>
    rects.some(
      (b, j) =>
        j > i && a.x + a.w > b.x + EPS && b.x + b.w > a.x + EPS && a.y + a.h > b.y + EPS && b.y + b.h > a.y + EPS,
    ),
  );
  return clash ? 0 : rects.reduce((sum, r) => sum + r.w * r.h, 0);
}

// Largo mínimo teórico del rollo: el área de las piezas (con su separación)
// repartida en todo el ancho. Ningún acomodo puede quedar más corto. Las
// piezas que no entran a lo ancho no cuentan: nunca van a estar en el rollo.
export function rollLowerBound(items: PackItem[], o: PackOptions, fixed: FixedPlacement[] = []): number {
  const binW = o.width - 2 * o.margin + o.gap;
  let sum = fixedArea(fixed, o, binW);
  let tallest = 0;
  for (const it of items) {
    const along = minLengthAlong(it, o);
    if (along == null) continue;
    sum += (it.w + o.gap) * (it.h + o.gap);
    tallest = Math.max(tallest, along);
  }
  for (const p of fixed) tallest = Math.max(tallest, p.y + p.h - o.margin);
  return Math.max(sum / binW - o.gap, tallest) + 2 * o.margin;
}

// Búsqueda intensiva: intenta meter todas las piezas en un rollo de largo
// `maxLength` (por ejemplo, un metro menos que el acomodo actual). Prueba las
// tres heurísticas con todos los órdenes y después variantes al azar del mejor
// orden, hasta agotar `budgetMs`. Devuelve el acomodo si lo logra, o null.
// Las piezas que no entran a lo ancho del rollo no frenan la búsqueda: vuelven
// en `unplaced`. `fixed`, igual que en `pack`.
export function packWithin(
  items: PackItem[],
  o: PackOptions,
  maxLength: number,
  budgetMs: number,
  fixed: FixedPlacement[] = [],
): PackResult | null {
  const fits = items.filter((it) => minLengthAlong(it, o) != null);
  if (!fits.length || rollLowerBound(fits, o, fixed) > maxLength + EPS) return null;
  const impossible = items.filter((it) => minLengthAlong(it, o) == null).map((it) => it.id);
  const limited: PackOptions = { ...o, height: maxLength };
  const inRoll = fixed.map((p) => ({ ...p, sheet: 0 }));
  const heurs: Heuristic[] = ['bl', 'bssf', 'baf'];
  const deadline = performance.now() + budgetMs;
  const done = (res: Attempt): PackResult =>
    withOrderCost(
      toResult({ ...res, unplaced: impossible }, o, maxLength),
      fits,
      { ...o, height: null },
      inRoll,
    );

  let base: PackItem[] | null = null;
  let baseMiss = Infinity;
  for (const sorted of ordersFor(fits, o)) {
    for (const heur of heurs) {
      const res = attempt(sorted, limited, heur, 1, inRoll);
      if (!res.unplaced.length) return done(res);
      if (res.unplaced.length < baseMiss) {
        baseMiss = res.unplaced.length;
        base = sorted;
      }
    }
    if (performance.now() > deadline) return null;
  }
  if (o.keepOrder) return null; // el orden es uno solo: no hay variantes que probar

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
    const res = attempt(next, limited, heurs[Math.floor(rnd() * heurs.length)], 1, inRoll);
    if (!res.unplaced.length) return done(res);
    if (res.unplaced.length <= baseMiss) {
      baseMiss = res.unplaced.length;
      cur = next;
    }
  }
  return null;
}

// Agrega a un acomodo ya hecho todas las piezas que entren en sus huecos, en el
// orden dado, sin mover nada ni abrir otra plancha. Las que no entran quedan en
// `unplaced`. En un rollo, `maxLength` es hasta dónde se puede llegar.
export function fillAround(
  items: PackItem[],
  o: PackOptions,
  sheets: Sheet[],
  maxLength: number | null = null,
): PackResult {
  const height = o.height ?? maxLength ?? Math.max(0, ...sheets.map((s) => s.height));
  const limited: PackOptions = { ...o, height, groupCopies: false, keepOrder: false };
  const placed = sheets.flatMap((s, sheet) => s.placements.map((p) => ({ ...p, sheet })));
  let best: Attempt | null = null;
  for (const heur of ['bl', 'bssf', 'baf'] as Heuristic[]) {
    const res = attempt(items, limited, heur, sheets.length, placed);
    if (!best || res.unplaced.length < best.unplaced.length) best = res;
  }
  const out = toResult(best!, o);
  // sólo siguen marcadas como fijas las que ya lo estaban
  out.sheets.forEach((s, i) => {
    sheets[i].placements.forEach((p, k) => {
      if (!p.fixed) delete s.placements[k].fixed;
    });
  });
  return out;
}

export interface UnplacedReason {
  reason: string; // para mostrar después del nombre: "mide 58 cm de ancho y…"
  maxW: number; // mayor tamaño que entra con las mismas proporciones (cm)
  maxH: number;
  fitsWithoutMargin: boolean; // entraría con el margen en cero
}

const cmText = (v: number): string => String(Math.round(v * 100) / 100).replace('.', ',');

// Por qué una pieza no entra ni sola en la plancha, o null si entra.
export function explainUnplaced(item: { w: number; h: number }, o: PackOptions): UnplacedReason | null {
  // mayor escala a la que entra, eligiendo la mejor posición
  const scaleFor = (margin: number): { straight: number; best: number } => {
    const W = Math.max(0, o.width - 2 * margin);
    const H = o.height == null ? Infinity : Math.max(0, o.height - 2 * margin);
    const straight = Math.min(W / item.w, H / item.h);
    const turned = o.rotate ? Math.min(W / item.h, H / item.w) : 0;
    return { straight, best: Math.max(straight, turned) };
  };
  const tol = EPS / Math.max(item.w, item.h);
  const { straight, best } = scaleFor(o.margin);
  if (best >= 1 - tol) return null;

  const W = Math.max(0, o.width - 2 * o.margin);
  const H = o.height == null ? Infinity : Math.max(0, o.height - 2 * o.margin);
  const turned = best > straight; // la posición que más cerca está de entrar
  const across = turned ? item.h : item.w;
  const along = turned ? item.w : item.h;
  const wide = across > W + EPS;
  const long = along > H + EPS;
  const why = o.margin > 0 ? `con el margen de ${cmText(o.margin)} cm por lado` : 'en esta plancha';
  let reason: string;
  if (wide && long) {
    reason = `mide ${cmText(item.w)} × ${cmText(item.h)} cm y ${why} entran hasta ${cmText(W)} × ${cmText(H)} cm`;
  } else {
    const side = wide ? across : along;
    // girada, "ancho" y "largo" confunden: se nombra sólo la medida
    const name = turned ? '' : wide ? ' de ancho' : ' de largo';
    reason = `mide ${cmText(side)} cm${name} y ${why} entran hasta ${cmText(wide ? W : H)} cm`;
  }
  if (o.rotate && Math.abs(item.w - item.h) > EPS) reason += ', ni siquiera girado';
  const down = (v: number): number => Math.floor(v * 10 + EPS) / 10; // al milímetro, para abajo
  return {
    reason,
    maxW: down(item.w * best),
    maxH: down(item.h * best),
    fitsWithoutMargin: scaleFor(0).best >= 1 - tol,
  };
}

export interface MirroredPlacement extends Placement {
  mirrored: true;
}

// Espejado horizontal para sublimación: da vuelta la plancha entera. Las cajas
// cambian de lugar y además hay que dibujar espejada cada imagen: ubicarse en
// el centro de la caja, `scale(-1, 1)` y recién después el giro si `rotated`.
export function mirrorPlacements(placements: Placement[], width: number): MirroredPlacement[] {
  return placements.map((p) => ({ ...p, x: width - p.x - p.w, mirrored: true }));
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
  if (w <= EPS || h <= EPS) return []; // el margen se come toda la plancha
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
      if (Math.min(f.w, f.h) < Math.max(minSide - EPS, 2 * EPS)) continue;
      if (!best || f.w * f.h > best.w * best.h + EPS) best = f;
    }
    if (!best) break;
    const taken = { ...best };
    bin.place(taken);
    out.push({ x: taken.x + margin, y: taken.y + margin, w: taken.w, h: taken.h });
  }
  return out;
}
