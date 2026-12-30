import { hexToRgb } from './color.ts';
import { distinctColors, mergeRects, type PixelGrid } from './pixelize.ts';

// Patrón para bordar en punto cruz o armar con mostacillas: un símbolo por
// color, conteo de celdas, medida final y una lámina SVG para imprimir.

// Ordenados para que los colores más usados se distingan mejor entre sí. Sin
// letras ni números que se confundan (I, l, O, 0, 1).
const SYMBOLS = [...'●■▲◆★○□△◇☆✕✚ABCDEFGHJKLMNPQRSTUVWXYZ23456789abdefghkmnpqrt'];

/** Más colores que esto dan símbolos de dos caracteres: conviene reducirlos antes. */
export const MAX_SINGLE_SYMBOLS = SYMBOLS.length;

export interface PatternColor {
  hex: string;
  symbol: string;
  count: number; // celdas de ese color
}

export interface Pattern {
  colors: PatternColor[]; // de más a menos usado
  total: number; // celdas con color
}

function symbolAt(i: number): string {
  if (i < SYMBOLS.length) return SYMBOLS[i];
  const n = i - SYMBOLS.length;
  return String.fromCharCode(65 + (n % 26)) + (Math.floor(n / 26) + 1); // A1, B1… Z1, A2…
}

/** Asigna un símbolo a cada color y cuenta sus celdas. */
export function buildPattern(grid: PixelGrid): Pattern {
  const colors = distinctColors(grid)
    .sort((a, b) => b.count - a.count || (a.hex < b.hex ? -1 : 1))
    .map(({ hex, count }, i) => ({ hex, count, symbol: symbolAt(i) }));
  return { colors, total: colors.reduce((s, c) => s + c.count, 0) };
}

/** Medida final del trabajo, en mm, con celdas (puntos o mostacillas) de `cellMm`. */
export function patternSize(grid: { cols: number; rows: number }, cellMm: number): { widthMm: number; heightMm: number } {
  return { widthMm: grid.cols * cellMm, heightMm: grid.rows * cellMm };
}

export interface PatternSVGOpts {
  cellMm: number; // celda del trabajo terminado: sólo para informar la medida final
  chartCellMm?: number; // celda en la lámina impresa (por defecto 3 mm)
  colored?: boolean; // pintar cada celda de su color (true) o sólo símbolos (false)
  title?: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
const cm = (mm: number) => (Math.round(mm) / 10).toLocaleString('es-AR');

// negro o blanco, lo que se lea mejor sobre el color
function inkOn(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? '#000000' : '#FFFFFF';
}

/**
 * Lámina imprimible en mm: grilla con símbolos, línea gruesa y numeración cada
 * 10 celdas, y leyenda abajo con símbolo, color y cantidad.
 */
export function patternToSVG(grid: PixelGrid, opts: PatternSVGOpts): string {
  const { cols, rows, cells } = grid;
  const cell = opts.chartCellMm ?? 3;
  const colored = opts.colored ?? true;
  const pattern = buildPattern(grid);

  const margin = 10;
  const top = margin + 20; // título, medidas y numeración
  const left = margin + 6;
  const chartW = cols * cell;
  const chartH = rows * cell;
  const legendW = 48;
  const legendRow = 6;
  const pageW = Math.max(left + chartW + margin, left + legendW * 2 + margin);
  const perLine = Math.floor((pageW - left - margin) / legendW);
  const legendTop = top + chartH + 10;
  const pageH = legendTop + Math.ceil(pattern.colors.length / perLine) * legendRow + margin;

  const out: string[] = [];
  const X = (x: number) => fmt(left + x * cell);
  const Y = (y: number) => fmt(top + y * cell);

  if (colored) {
    for (const r of mergeRects(grid)) {
      out.push(`<rect x="${X(r.x)}" y="${Y(r.y)}" width="${fmt(r.w * cell)}" height="${fmt(r.h * cell)}" fill="${r.color}"/>`);
    }
  }

  // líneas finas en cada celda, y guías gruesas cada 10 y en los bordes
  const lines = (guide: boolean): string => {
    const isGuide = (i: number, n: number) => i % 10 === 0 || i === n;
    let d = '';
    for (let x = 0; x <= cols; x++) if (isGuide(x, cols) === guide) d += `M${X(x)} ${Y(0)}V${Y(rows)}`;
    for (let y = 0; y <= rows; y++) if (isGuide(y, rows) === guide) d += `M${X(0)} ${Y(y)}H${X(cols)}`;
    return d;
  };
  out.push(`<path class="grid" d="${lines(false)}" fill="none" stroke="#999999" stroke-width="0.08"/>`);
  out.push(`<path class="guides" d="${lines(true)}" fill="none" stroke="#000000" stroke-width="0.3"/>`);

  // un grupo por color: símbolo centrado en cada celda
  const byColor = new Map<string, number[]>();
  cells.forEach((c, i) => {
    if (c == null) return;
    const list = byColor.get(c);
    if (list) list.push(i);
    else byColor.set(c, [i]);
  });
  const symbolSize = (symbol: string, size: number) => fmt(size * (symbol.length > 1 ? 0.5 : 0.7));
  for (const { hex, symbol } of pattern.colors) {
    out.push(
      `<g class="symbols" fill="${colored ? inkOn(hex) : '#000000'}" font-size="${symbolSize(symbol, cell)}" text-anchor="middle">`,
    );
    for (const i of byColor.get(hex)!) {
      out.push(`<text x="${X((i % cols) + 0.5)}" y="${Y(Math.floor(i / cols) + 0.74)}">${symbol}</text>`);
    }
    out.push('</g>');
  }

  // numeración cada 10
  out.push('<g class="numbers" font-size="2.4" fill="#000000">');
  for (let x = 10; x <= cols; x += 10) out.push(`<text x="${X(x)}" y="${fmt(top - 1.2)}" text-anchor="middle">${x}</text>`);
  for (let y = 10; y <= rows; y += 10) out.push(`<text x="${fmt(left - 1.2)}" y="${fmt(top + y * cell + 0.8)}" text-anchor="end">${y}</text>`);
  out.push('</g>');

  const { widthMm, heightMm } = patternSize(grid, opts.cellMm);
  const info = [
    `${cols} × ${rows} celdas · ${pattern.total} con color · ${pattern.colors.length} colores`,
    `Terminado: ${cm(widthMm)} × ${cm(heightMm)} cm`,
  ];
  out.push(`<text x="${left}" y="${margin + 4}" font-size="5" font-weight="bold">${esc(opts.title ?? 'Patrón')}</text>`);
  info.forEach((l, i) => out.push(`<text x="${left}" y="${margin + 9 + i * 4}" font-size="3">${esc(l)}</text>`));

  out.push('<g class="legend">');
  pattern.colors.forEach(({ hex, symbol, count }, i) => {
    const x = left + (i % perLine) * legendW;
    const y = legendTop + Math.floor(i / perLine) * legendRow;
    out.push(
      `<rect x="${fmt(x)}" y="${fmt(y)}" width="4.5" height="4.5" fill="${colored ? hex : '#FFFFFF'}" stroke="#000000" stroke-width="0.15"/>` +
        `<text x="${fmt(x + 2.25)}" y="${fmt(y + 3.35)}" font-size="${symbolSize(symbol, 4.5)}" text-anchor="middle" fill="${colored ? inkOn(hex) : '#000000'}">${symbol}</text>` +
        `<text x="${fmt(x + 6)}" y="${fmt(y + 3.3)}" font-size="3">${hex} · ${count}</text>`,
    );
  });
  out.push('</g>');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(pageW)}mm" height="${fmt(pageH)}mm" ` +
    `viewBox="0 0 ${fmt(pageW)} ${fmt(pageH)}" font-family="Arial, Helvetica, sans-serif">\n` +
    `<rect width="100%" height="100%" fill="#FFFFFF"/>\n${out.join('\n')}\n</svg>`
  );
}
