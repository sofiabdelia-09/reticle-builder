// Lectura de los diseños del Optimizador DTF: abre la imagen, le saca los DPI y
// busca el borde transparente.
import { CM_PER_IN, MAX_QTY, PRINT_DPI } from './dtfmodel.ts';
import type { Box, Design } from './dtfmodel.ts';
import { newId } from './dtfstore.ts';
import { readPngDpi } from './pngdpi.ts';

export const ACCEPT = 'image/png,image/webp,image/jpeg';
const TRIM_SCAN_PIXELS = 4e6; // resolución a la que se busca el borde transparente
const HEAD_BYTES = 1024 * 1024; // el pHYs va antes de los datos de la imagen

export interface DesignSource {
  name: string;
  blob: Blob;
  id?: string;
  /** Medida impresa de la imagen entera; sin ella, sale de los DPI del archivo. */
  widthCm?: number;
  heightCm?: number;
  qty?: number;
}

const usable = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v > 0;

/** Falla si el navegador no puede abrir la imagen. El que llama libera `url`. */
export async function readDesign(src: DesignSource): Promise<Design> {
  const dpi = readPngDpi(new Uint8Array(await src.blob.slice(0, HEAD_BYTES).arrayBuffer())) ?? PRINT_DPI;
  const url = URL.createObjectURL(src.blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo abrir la imagen.'));
      el.src = url;
    });
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) throw new Error('La imagen no tiene medida.');
    let cmPerPx = CM_PER_IN / dpi;
    if (usable(src.widthCm)) cmPerPx = src.widthCm / w;
    else if (usable(src.heightCm)) cmPerPx = src.heightCm / h;
    const qty = src.qty !== undefined && Number.isFinite(src.qty) ? Math.round(src.qty) : 1;
    return {
      id: src.id ?? newId(),
      name: src.name.replace(/\.(png|webp|jpe?g)$/i, '') || 'diseño',
      blob: src.blob,
      img,
      url,
      full: { x: 0, y: 0, w, h },
      trim: contentBox(img, w, h),
      cmPerPx,
      qty: Math.min(MAX_QTY, Math.max(0, qty)),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

// Caja del contenido visible (alfa > umbral). Se busca sobre una copia reducida
// si la imagen es muy grande, y se agranda un píxel de esa copia por las dudas.
function contentBox(img: HTMLImageElement, w: number, h: number): Box {
  const s = Math.min(1, Math.sqrt(TRIM_SCAN_PIXELS / (w * h)));
  const cw = Math.max(1, Math.round(w * s));
  const ch = Math.max(1, Math.round(h * s));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, cw, ch);
  const d = ctx.getImageData(0, 0, cw, ch).data;
  let minX = cw;
  let minY = ch;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      if (d[(y * cw + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w, h }; // toda transparente: no se recorta
  const pad = s < 1 ? 1 : 0;
  const x0 = Math.max(0, Math.floor((minX - pad) / s));
  const y0 = Math.max(0, Math.floor((minY - pad) / s));
  const x1 = Math.min(w, Math.ceil((maxX + 1 + pad) / s));
  const y1 = Math.min(h, Math.ceil((maxY + 1 + pad) / s));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}
