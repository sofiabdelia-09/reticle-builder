import { buildPDF } from './gridpdf.ts';
import { setPngDpi } from './pngdpi.ts';
import { canStreamPng, encodePng } from './pngstream.ts';
import { buildExportSVG, sheetFrame, sheetsOf } from './reticulaspages.ts';
import { MM_PER_UNIT, type GridConfig } from './types.ts';
import { zipStore } from './zipstore.ts';

export const PRINT_DPI = 300;
/** Hasta acá alcanza un canvas en cualquier navegador (iOS corta en 16,7 M). */
const MAX_CANVAS_AREA = 16_000_000;
const MAX_STREAM_AREA = 400_000_000;
const MAX_SIDE = 30_000;
const STRIP = 512;

/** Píxeles del PNG: 1:1 en px; en unidades físicas, a 300 DPI. */
export function pngSize(cfg: GridConfig, spread: boolean): { w: number; h: number; dpi: number | null } {
  const px = cfg.unit === 'px';
  const pxPerMM = px ? 1 / MM_PER_UNIT.px : PRINT_DPI / 25.4;
  const f = sheetFrame(cfg, spread);
  return {
    w: Math.max(1, Math.round(f.w * pxPerMM)),
    h: Math.max(1, Math.round(f.h * pxPerMM)),
    dpi: px ? null : PRINT_DPI,
  };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('no se pudo dibujar el SVG'));
    img.src = src;
  });
}

export async function renderPNG(
  cfg: GridConfig,
  spread: boolean,
  onProgress: (done: number) => void,
): Promise<Blob> {
  const { w, h, dpi } = pngSize(cfg, spread);
  const big = w * h > MAX_CANVAS_AREA;
  if (w > MAX_SIDE || h > MAX_SIDE || w * h > (canStreamPng ? MAX_STREAM_AREA : MAX_CANVAS_AREA)) {
    throw new Error('demasiado grande');
  }
  // Sólo para rasterizar: el SVG declara el tamaño en píxeles del PNG, así el
  // navegador lo dibuja directo a esa resolución en vez de escalarlo.
  const svg = buildExportSVG(cfg, spread)
    .replace(/ width="[^"]+" height="[^"]+"/, ` width="${w}" height="${h}"`)
    .replace('xMidYMid meet', 'none');
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = await loadImage(url);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = big ? Math.min(STRIP, h) : h;
    const g = canvas.getContext('2d', { willReadFrequently: big });
    if (!g) throw new Error('sin canvas');
    if (big) {
      // Los afiches a 300 DPI no entran en un canvas: se arman por franjas.
      return await encodePng(
        w, h, dpi ?? 25.4 / MM_PER_UNIT.px, STRIP,
        (y, rows) => {
          g.clearRect(0, 0, w, canvas.height);
          g.drawImage(img, 0, -y, w, h);
          return g.getImageData(0, 0, w, rows).data;
        },
        onProgress,
      );
    }
    g.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('canvas vacío');
    if (dpi === null) return blob;
    return new Blob([setPngDpi(new Uint8Array(await blob.arrayBuffer()), dpi)], { type: 'image/png' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Un PDF; en doble página, un zip con las dos páginas sueltas, que es lo que
 *  pide una imprenta. */
export async function renderPDF(cfg: GridConfig, spread: boolean, name: string): Promise<{ blob: Blob; name: string }> {
  const pdf = (c: GridConfig): Blob => new Blob([buildPDF(c)], { type: 'application/pdf' });
  if (!spread) return { blob: pdf(cfg), name: `${name}.pdf` };
  const files = sheetsOf(cfg, true).map(({ side }) => ({ name: `${name}-${side}.pdf`, blob: pdf({ ...cfg, side }) }));
  return { blob: await zipStore(files), name: `${name}-pdf.zip` };
}
