// Exportación del Generador de Pixel Art: qué medidas salen y los archivos.
import { gridToPNG, gridToSVG, maxPngScale, pngSizeFor, type PixelGrid } from './pixelize.ts';
import { setPngDpi } from './pngdpi.ts';
import { PALETTES } from './palettes.ts';
import type { Prefs, Settings } from './pixelartdoc.ts';

export const PRINT_DPI = 300;

export interface ExportPlan {
  scale: number; // px por celda
  width: number;
  height: number;
  widthCm: number; // medida impresa con `dpi`
  heightCm: number;
  dpi: number;
  /** Lo pedido no entra en un canvas: sale lo más grande que se puede. */
  limited: boolean;
}

export function exportPlan(grid: { cols: number; rows: number }, prefs: Prefs): ExportPlan {
  if (prefs.sizeMode === 'cm') return pngSizeFor(grid, { cm: prefs.cm, dpi: PRINT_DPI, side: prefs.cmSide });
  const max = maxPngScale(grid);
  const scale = Math.min(prefs.cellPx, max);
  const cm = (cells: number): number => (cells * scale * 2.54) / PRINT_DPI;
  return {
    scale,
    width: grid.cols * scale,
    height: grid.rows * scale,
    widthCm: cm(grid.cols),
    heightCm: cm(grid.rows),
    dpi: PRINT_DPI,
    limited: prefs.cellPx > max,
  };
}

/** PNG con los DPI grabados. Tira un Error si el navegador no puede generarlo. */
export function pngBlob(grid: PixelGrid, plan: ExportPlan, background: string | null): Blob {
  const flat = background ? { ...grid, cells: grid.cells.map((c) => c ?? background) } : grid;
  const bin = atob(gridToPNG(flat, plan.scale).split(',')[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([setPngDpi(bytes, plan.dpi)], { type: 'image/png' });
}

const num = (n: number, digits = 1): string => n.toLocaleString('es-AR', { maximumFractionDigits: digits });
export const pxText = (p: ExportPlan): string => `${p.width} × ${p.height} px`;
export const cmText = (p: ExportPlan): string => `${num(p.widthCm)} × ${num(p.heightCm)} cm`;

export function paletteLabel(s: Settings): string {
  if (s.paletteId === 'cc') return 'Mi paleta del Conversor';
  if (s.paletteId === 'custom') return 'Personalizada';
  return PALETTES.find((p) => p.id === s.paletteId)?.name ?? (s.reduce ? `Reducida a ${s.maxColors} colores` : 'Original');
}

/** SVG con los ajustes embebidos: legibles en un comentario y como JSON para reimportar. */
export function svgText(grid: PixelGrid, s: Settings, prefs: Prefs): string {
  const { cols, rows } = grid;
  const inCm = prefs.sizeMode === 'cm';
  const plan = exportPlan(grid, prefs);
  const size = `${cols * prefs.cellPx}×${rows * prefs.cellPx}px`;
  const percent = (v: number): string => `${Math.round(v * 100)}%`;
  const meta = [
    'Generado con Design Toolbox — Generador de Pixel Art',
    `Resolución: ${cols}×${rows} celdas`,
    inCm ? `Medida: ${cmText(plan)}` : `Tamaño de celda: ${prefs.cellPx}px (salida ${size})`,
    `Paleta: ${paletteLabel(s)}`,
    `Escala de grises: ${s.grayscale ? 'sí' : 'no'}`,
    `Recorte de transparencia: ${percent(s.alphaThreshold)}`,
    `Quitar fondo: ${s.removeBg ? `sí (color ${s.bgColor}, tolerancia ${percent(s.bgTolerance)})` : 'no'}`,
  ];
  const config = {
    tool: 'dt-pixelart',
    v: 2,
    ...s,
    customPalette: s.paletteId === 'custom' ? s.customPalette : undefined,
    ...prefs,
    // van al final: al importar, son el tamaño de la grilla
    cols,
    rows,
  };
  const svg = gridToSVG(grid, prefs.cellPx, meta, config, { perCell: prefs.perCell });
  if (!inCm) return svg;
  const cm = (v: number): string => `${Math.round(v * 10000) / 10000}cm`;
  return svg.replace(
    `width="${cols * prefs.cellPx}" height="${rows * prefs.cellPx}"`,
    `width="${cm(plan.widthCm)}" height="${cm(plan.heightCm)}"`,
  );
}
