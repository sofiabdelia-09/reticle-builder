import { computeGrid, computeSpread, computeSquareGrid, exportFrameMM, pageDimsMM } from './grid.ts';
import { buildSVG } from './svg.ts';
import { MM_PER_UNIT, type GridConfig, type PageSide } from './types.ts';

// Lo que se ve y se exporta: una página o el pliego de dos, y qué hay en cada punto.

export interface Sheet {
  side: PageSide;
  offsetX: number; // mm
}

/** Páginas que se dibujan, de izquierda a derecha. */
export function sheetsOf(cfg: GridConfig, spread: boolean): Sheet[] {
  if (!spread) return [{ side: cfg.side, offsetX: 0 }];
  const s = computeSpread(cfg);
  return [
    { side: 'izquierda', offsetX: s.left.offsetX },
    { side: 'derecha', offsetX: s.right.offsetX },
  ];
}

export interface SheetFrame {
  /** Página o pliego, en mm. */
  trimW: number;
  trimH: number;
  /** Archivo completo: con sangrado y marcas, si están activos. */
  w: number;
  h: number;
  pad: number;
  bleed: number;
  cropMarks: { x: number; y: number; w: number; h: number }[];
}

/** Como `exportFrameMM`, pero para el pliego: el sangrado y las marcas van sólo
 *  por afuera, no en el lomo. */
export function sheetFrame(cfg: GridConfig, spread: boolean): SheetFrame {
  const { w: pageW, h: trimH } = pageDimsMM(cfg);
  const f = exportFrameMM(cfg);
  if (!spread) return { ...f, trimW: pageW, trimH };
  const { w: trimW } = computeSpread(cfg);
  return {
    ...f, trimW, trimH, w: trimW + 2 * f.pad,
    cropMarks: f.cropMarks.map((m) => (m.x >= pageW ? { ...m, x: m.x + trimW - pageW } : m)),
  };
}

const n = (v: number): number => Math.round(v * 1e6) / 1e6;

/** Quita el <svg> de afuera: queda el dibujo, en la unidad de trabajo. */
const inner = (svg: string): string => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');

const marks = (f: SheetFrame, stroke: string, width: number): string =>
  f.cropMarks
    .map((m) => `<line x1="${n(m.x)}" y1="${n(m.y)}" x2="${n(m.x + m.w)}" y2="${n(m.y + m.h)}" stroke="${stroke}" stroke-width="${n(width)}"/>`)
    .join('');

/** SVG para descargar, en la unidad de trabajo. El pliego sale en un solo archivo. */
export function buildExportSVG(cfg: GridConfig, spread: boolean): string {
  if (!spread) return buildSVG(cfg, { absolute: true });
  const f = MM_PER_UNIT[cfg.unit];
  const frame = sheetFrame(cfg, true);
  const w = n(frame.w / f);
  const h = n(frame.h / f);
  const b = frame.bleed;
  const pages = sheetsOf(cfg, true).map(({ side, offsetX }) => {
    // sin sangrado propio: el de una página taparía el borde de la otra
    const page = inner(buildSVG({ ...cfg, side, bleedMM: 0, cropMarks: false }, { absolute: true }));
    return (
      `<g id="pagina-${side}" transform="translate(${n(offsetX / f)} 0)">` +
      `${page.replace(/ id="([^"]+)"/g, ` id="$1-${side}"`)}</g>`
    );
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}${cfg.unit}" height="${h}${cfg.unit}" preserveAspectRatio="xMidYMid meet">` +
    `<g transform="translate(${n(frame.pad / f)} ${n(frame.pad / f)})">` +
    (cfg.pageFill && b > 0
      ? `<g id="sangrado" transform="scale(${1 / f})"><rect x="${n(-b)}" y="${n(-b)}" width="${n(frame.trimW + 2 * b)}" height="${n(frame.trimH + 2 * b)}" fill="#ffffff"/></g>`
      : '') +
    pages.join('') +
    (cfg.cropMarks
      ? `<g id="marcas-de-corte" transform="scale(${1 / f})">${marks(frame, '#000000', (0.25 * 25.4) / 72)}</g>`
      : '') +
    '</g></svg>'
  );
}

/** Dibujo de la vista previa, en mm y con el origen en la esquina de la hoja.
 *  Necesita la config en mm (`toConfig(doc, 'mm')`). Sin el aviso que `buildSVG`
 *  escribe en la hoja: es uno solo para todos los casos, y la pantalla ya muestra
 *  el error exacto. El sangrado y las marcas se
 *  muestran con clases, porque en negro no se verían sobre el lienzo oscuro. */
export function buildPreview(cfg: GridConfig, spread: boolean): string {
  const f = sheetFrame(cfg, spread);
  const b = f.bleed;
  const pages = sheetsOf(cfg, spread).map(
    ({ side, offsetX }) => `<g transform="translate(${n(offsetX)} 0)">${inner(buildSVG({ ...cfg, side })).replace(/<text.*?<\/text>/, '')}</g>`,
  );
  const bleed =
    b > 0
      ? `<rect class="rt-bleed${cfg.pageFill ? ' is-filled' : ''}" x="${n(-b)}" y="${n(-b)}" width="${n(f.trimW + 2 * b)}" height="${n(f.trimH + 2 * b)}"/>`
      : '';
  return `${bleed}${pages.join('')}<g class="rt-crop">${marks(f, 'currentColor', 1)}</g>`;
}

// ------------------------------------------------------------- medidas ----

export interface Spot {
  label: string;
  /** Qué medidas interesan de esa zona. */
  dims: 'both' | 'w' | 'h';
  /** Zona bajo el cursor, en mm, con el origen en la esquina del pliego. */
  rect: { x: number; y: number; w: number; h: number };
}

/** Índice del tramo [borde, borde] que contiene `v`; si cae entre dos, el del
 *  anterior y `gap` en true. */
function locate(guides: number[], v: number): { i: number; gap: boolean } {
  for (let i = 0; i * 2 < guides.length; i++) {
    if (v <= guides[i * 2 + 1]) return v < guides[i * 2] ? { i: i - 1, gap: true } : { i, gap: false };
  }
  return { i: guides.length / 2 - 1, gap: false };
}

/** Qué hay en el punto (x, y), en mm. `null` afuera de la hoja o si no hay retícula. */
export function spotAt(cfg: GridConfig, spread: boolean, x: number, y: number): Spot | null {
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const sheet = sheetsOf(cfg, spread).find((s) => x >= s.offsetX && x <= s.offsetX + pageW);
  if (!sheet || y < 0 || y > pageH) return null;
  const c = { ...cfg, side: sheet.side };
  const px = x - sheet.offsetX;
  const spot = (label: string, dims: Spot['dims'], rx: number, ry: number, w: number, h: number): Spot => ({
    label, dims, rect: { x: rx + sheet.offsetX, y: ry, w, h },
  });

  const square = c.gridType === 'cuadricula' ? computeSquareGrid(c) : null;
  const grid = square ? null : computeGrid(c);
  if (!(square ?? grid)!.valid) return null;
  const a = square ? square.area : grid!.margin;

  if (y < a.y) return spot('Margen superior', 'h', 0, 0, pageW, a.y);
  if (y > a.y + a.h) return spot('Margen inferior', 'h', 0, a.y + a.h, pageW, pageH - a.y - a.h);
  const leftIsInner = sheet.side === 'derecha';
  if (px < a.x) return spot(leftIsInner ? 'Margen interno' : 'Margen externo', 'w', 0, a.y, a.x, a.h);
  if (px > a.x + a.w) {
    return spot(leftIsInner ? 'Margen externo' : 'Margen interno', 'w', a.x + a.w, a.y, pageW - a.x - a.w, a.h);
  }

  if (square) {
    const { cellW, cellH } = square;
    const cols = square.vLines.length - 1;
    const rows = square.hLines.length - 1;
    // el borde final pertenece a la última celda entera, salvo que sobre una franja
    const axis = (v: number, cell: number, count: number, size: number): { i: number; size: number } => {
      const rest = size - count * cell;
      const i = Math.min(Math.floor(v / cell), rest > 1e-6 ? count : count - 1);
      return { i, size: i === count ? rest : cell };
    };
    const cx = axis(px - a.x, cellW, cols, a.w);
    const cy = axis(y - a.y, cellH, rows, a.h);
    const cut = cx.i === cols || cy.i === rows;
    return spot(
      cut ? 'Celda cortada' : `Celda ${cx.i + 1} × ${cy.i + 1}`, 'both',
      a.x + cx.i * cellW, a.y + cy.i * cellH, cx.size, cy.size,
    );
  }

  const { columnGuides: cg, rowGuides: rg } = grid!;
  const col = locate(cg, px);
  const row = locate(rg, y);
  if (col.gap) return spot('Medianil', 'w', cg[col.i * 2 + 1], a.y, cg[col.i * 2 + 2] - cg[col.i * 2 + 1], a.h);
  if (row.gap) return spot('Medianil', 'h', a.x, rg[row.i * 2 + 1], a.w, rg[row.i * 2 + 2] - rg[row.i * 2 + 1]);
  const single = rg.length === 2;
  return spot(
    single ? `Columna ${col.i + 1}` : `Módulo ${col.i + 1} × ${row.i + 1}`, 'both',
    cg[col.i * 2], rg[row.i * 2], cg[col.i * 2 + 1] - cg[col.i * 2], rg[row.i * 2 + 1] - rg[row.i * 2],
  );
}

// -------------------------------------------------------------- reglas ----

/** Paso "redondo" (1, 2 o 5 × 10ⁿ) para que entre marcas queden al menos `minPx`. */
export function rulerStep(pxPerUnit: number, minPx: number): number {
  const raw = minPx / pxPerUnit;
  const base = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5]) if (m * base >= raw) return m * base;
  return 10 * base;
}
