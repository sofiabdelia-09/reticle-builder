// Quita un fondo de color sólido de una imagen (chroma key simple), devolviendo
// un canvas con alfa. Mismo criterio de tolerancia que el Pixel Art, con una
// banda de "feather" para que el borde no quede dentado. Lógica pura salvo el
// uso de <canvas> para leer/escribir píxeles.
import { hexToRgb } from './color.ts';

const MAX_RGB_DIST = 441.6729559300637; // distancia RGB máxima (√(255²·3))

export function removeSolidBackground(
  img: HTMLImageElement,
  bgHex: string,
  tolerance: number,
): HTMLCanvasElement {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data;

  const { r: br, g: bg, b: bb } = hexToRgb(bgHex);
  const far = MAX_RGB_DIST * tolerance; // más lejos que esto: se conserva
  const near = far * 0.6; // más cerca que esto: fondo puro (alfa 0)
  const band = Math.max(1e-6, far - near);

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const dr = d[i] - br;
    const dg = d[i + 1] - bg;
    const db = d[i + 2] - bb;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (dist <= near) {
      d[i + 3] = 0;
    } else if (dist < far) {
      d[i + 3] = Math.round(d[i + 3] * ((dist - near) / band));
    }
  }
  ctx.putImageData(id, 0, 0);
  return c;
}
