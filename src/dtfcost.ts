// Costo por diseño y precio de venta (lógica pura, sin DOM).

export interface DesignCost {
  id: string;
  copies: number;
  area: number; // superficie de todas sus copias, en cm²
  share: number; // parte del total que le toca (0 a 1)
  cost: number; // costo de todas sus copias
  unitCost: number; // costo de cada copia
  salePrice: number | null; // precio sugerido por copia (null sin ganancia cargada)
}

// Reparte `total` entre los diseños según la SUPERFICIE que ocupan: un logo de
// pecho no paga lo mismo que una espalda. El espacio que queda vacío se reparte
// en la misma proporción, así la suma da siempre el total. `profitPct` es la
// ganancia sobre el costo: con 100, se vende al doble de lo que costó.
export function costByDesign(
  total: number,
  pieces: Array<{ id: string; w: number; h: number }>,
  profitPct: number | null = null,
): DesignCost[] {
  const rows = new Map<string, { copies: number; area: number }>();
  let sum = 0;
  for (const p of pieces) {
    const row = rows.get(p.id) ?? { copies: 0, area: 0 };
    row.copies++;
    row.area += p.w * p.h;
    sum += p.w * p.h;
    rows.set(p.id, row);
  }
  return [...rows].map(([id, { copies, area }]) => {
    const share = sum > 0 ? area / sum : 0;
    const cost = total * share;
    const unitCost = cost / copies;
    const salePrice = profitPct == null ? null : unitCost * (1 + profitPct / 100);
    return { id, copies, area, share, cost, unitCost, salePrice };
  });
}

// Lee un precio escrito a la argentina: punto de miles y coma decimal. Un punto
// sólo se toma como decimal si no puede ser de miles ("12.5", "0.500"). Devuelve
// null si no se entiende.
export function parsePrice(text: string): number | null {
  const s = text
    .replace(/ars|\$|\s/gi, '')
    .replace(/[.,]?-$/, ''); // "$ 12.500.-"
  let clean: string;
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d*)?$/.test(s)) clean = s.replace(/\./g, '').replace(',', '.');
  else if (/^(\d+,\d*|,\d+)$/.test(s)) clean = s.replace(',', '.');
  else if (/^[1-9]\d{0,2}(,\d{3})+\.\d+$/.test(s)) clean = s.replace(/,/g, ''); // "12,500.50", pegado de otro lado
  else if (/^(\d+\.?\d*|\.\d+)$/.test(s)) clean = s;
  else return null;
  const v = Number(clean);
  return Number.isFinite(v) ? v : null;
}
