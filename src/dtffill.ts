// Aprovechar el espacio ya pagado: qué copias extra entran en lo armado sin
// que la imprenta cobre más (lógica pura, sin DOM).
import { fillAround, pack, packWithin } from './dtfpack.ts';
import type { PackItem, PackOptions, PackResult } from './dtfpack.ts';

export interface FillSuggestion {
  add: Array<{ id: string; count: number }>; // copias a sumar de cada diseño
  area: number; // superficie que se aprovecha, en cm²
  result: PackResult; // el acomodo con las copias nuevas, listo para usar
  moves: boolean; // true: hubo que reacomodar piezas que ya estaban
}

const MAX_COPIES = 999;

// Sugerencias de relleno, de la que más superficie aprovecha a la que menos.
// `items` son los mismos que se le pasaron a `pack` (sin las piezas fijas, que
// se reconocen por su marca `fixed`) y `result` es su acomodo actual. En un rollo
// se completa hasta el tramo de `billCm` ya facturado (con 0, hasta el largo
// usado); con largo fijo, las planchas que ya hay. Primero prueba sin mover
// nada; si queda tiempo, reacomodando todo para sumar alguna copia más.
export function suggestFill(
  items: PackItem[],
  result: PackResult,
  options: PackOptions,
  billCm: number,
  budgetMs = 300,
): FillSuggestion[] {
  const { sheets } = result;
  if (!sheets.length) return [];
  const deadline = performance.now() + budgetMs;
  const late = (): boolean => performance.now() > deadline;

  const used = sheets[0].height;
  const billed = billCm > 0 ? Math.max(1, Math.ceil((used - 1e-6) / billCm)) * billCm : used;
  const length = options.height ?? billed;
  const fixed = sheets.flatMap((s, sheet) => s.placements.filter((p) => p.fixed).map((p) => ({ ...p, sheet })));

  // superficie útil que queda libre: de ahí sale el máximo de copias a probar
  const usable =
    (options.width - 2 * options.margin + options.gap) * (length - 2 * options.margin + options.gap) * sheets.length;
  const taken = sheets.reduce(
    (sum, s) => sum + s.placements.reduce((a, p) => a + (p.w + options.gap) * (p.h + options.gap), 0),
    0,
  );
  // también los diseños que sólo tienen copias fijas (con su medida sin girar)
  const pinned = fixed.map((p): PackItem => (p.rotated ? { id: p.id, w: p.h, h: p.w } : { id: p.id, w: p.w, h: p.h }));
  const designs = [...new Map([...pinned, ...items].map((it) => [it.id, it])).values()];
  const copies = (d: PackItem): PackItem[] => {
    const most = Math.floor((usable - taken) / ((d.w + options.gap) * (d.h + options.gap)) + 1e-6);
    return Array.from({ length: Math.max(0, Math.min(MAX_COPIES, most)) }, () => d);
  };

  const found = new Map<string, FillSuggestion>();
  const keep = (extra: PackItem[], res: PackResult, moves: boolean): void => {
    const count = new Map<string, number>();
    for (const it of extra) count.set(it.id, (count.get(it.id) ?? 0) + 1);
    const add = designs.filter((d) => count.has(d.id)).map((d) => ({ id: d.id, count: count.get(d.id)! }));
    if (!add.length) return;
    const key = JSON.stringify(add);
    const area = extra.reduce((sum, it) => sum + it.w * it.h, 0);
    if (!found.has(key)) found.set(key, { add, area, result: res, moves });
  };
  // Rellena alrededor de `base` y devuelve las copias que entraron. Si `base`
  // ya es un reacomodo, `added` son las copias que se le habían sumado.
  const fill = (candidates: PackItem[], base = sheets, added: PackItem[] = []): PackItem[] => {
    if (!candidates.length) return [];
    const res = fillAround(candidates, options, base, length);
    const missing = new Map<string, number>();
    for (const id of res.unplaced) missing.set(id, (missing.get(id) ?? 0) + 1);
    const extra = candidates.filter((it) => {
      const n = missing.get(it.id) ?? 0;
      if (n > 0) missing.set(it.id, n - 1);
      return n === 0;
    });
    // lo que ya no entraba en el pedido original sigue sin entrar
    keep([...added, ...extra], { sheets: res.sheets, unplaced: result.unplaced }, base !== sheets);
    return extra;
  };

  // 1) cada diseño solo
  const single = new Map<string, PackItem[]>();
  for (const d of designs) {
    if (late()) break;
    single.set(d.id, fill(copies(d)));
  }
  // 2) de a dos: todo lo que entre de uno y el resto con el otro
  for (const a of designs) {
    const first = single.get(a.id);
    if (!first?.length) continue;
    for (const b of designs) {
      if (late()) break;
      if (a !== b && single.get(b.id)?.length) fill([...first, ...copies(b)]);
    }
  }
  // 3) reacomodando todo, a ver si entra una copia más de cada uno, y con lo
  // que sobre, otro diseño. Con las copias agrupadas o en orden no se toca lo
  // que ya está.
  if (!options.groupCopies && !options.keepOrder) {
    const each = budgetMs / 2 / designs.length;
    for (const d of designs) {
      let extra = single.get(d.id);
      if (!extra || !copies(d).length) continue;
      let moved: PackResult | null = null;
      while (!late() && extra.length < copies(d).length) {
        const more: PackItem[] = [...extra, d];
        const all = [...items, ...more];
        const left = Math.min(each, deadline - performance.now());
        let res: PackResult | null;
        if (options.height == null) {
          res = packWithin(all, options, length, left, fixed);
        } else {
          res = pack(all, options, fixed);
          if (res.sheets.length > sheets.length) res = null;
        }
        if (!res || res.unplaced.length > result.unplaced.length) break;
        extra = more;
        moved = res;
        keep(extra, res, true);
      }
      for (const b of designs) {
        if (!moved || late()) break;
        if (b !== d) fill(copies(b), moved.sheets, extra);
      }
    }
  }

  // una sugerencia que pide lo mismo que otra, pero menos copias, sobra
  const all = [...found.values()];
  const covers = (a: FillSuggestion, b: FillSuggestion): boolean =>
    a.add.length === b.add.length &&
    b.add.every((x) => a.add.some((y) => y.id === x.id && y.count >= x.count)) &&
    a.area > b.area;
  return all.filter((s) => !all.some((o) => covers(o, s))).sort((a, b) => b.area - a.area);
}

// "Entran 3 copias más de «logo» sin pasar al metro siguiente".
export function describeFill(
  s: FillSuggestion,
  nameOf: (id: string) => string,
  limit = 'sin pasar al metro siguiente',
): string {
  const parts = s.add.map(({ id, count }, i) => {
    const unit = i === 0 ? ` ${count === 1 ? 'copia' : 'copias'} más` : '';
    return `${count}${unit} de «${nameOf(id)}»`;
  });
  const one = s.add.length === 1 && s.add[0].count === 1;
  return `${one ? 'Entra' : 'Entran'} ${parts.join(' y ')} ${limit}`;
}
