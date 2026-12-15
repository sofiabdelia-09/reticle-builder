// Genera los mapas del relieve de la prenda a partir de su foto.
// - El mapa de LUZ (sombras/brillos) se calcula en el shader directo de la foto.
// - El mapa de DESPLAZAMIENTO es la luminancia suavizada (blur) que acá
//   precalculamos en CPU (un blur multi-tap en el shader sería caro).
// Lógica pura salvo por el uso de <canvas> para leer/escribir píxeles, igual
// que `pixelize.ts`.

const WORK_MAX = 1400; // tope del lado mayor del lienzo de trabajo

export interface WorkSize {
  w: number;
  h: number;
}

// Dimensiones de trabajo: la foto escalada para que el lado mayor no pase de
// WORK_MAX (rinde parejo y no revienta texturas ni memoria).
export function workSize(iw: number, ih: number): WorkSize {
  const m = Math.max(iw, ih);
  if (m <= WORK_MAX) return { w: iw, h: ih };
  const r = WORK_MAX / m;
  return { w: Math.max(1, Math.round(iw * r)), h: Math.max(1, Math.round(ih * r)) };
}

export interface GarmentMaps {
  width: number;
  height: number;
  displacement: HTMLCanvasElement; // grises suavizados
  avgLum: number; // luminancia media 0..1 (tono base de la prenda)
}

const clampI = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// Blur de caja separable (horizontal + vertical) sobre un buffer de luminancia.
function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return src;
  const win = r * 2 + 1;
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  // horizontal
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[row + clampI(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / win;
      acc += src[row + clampI(x + r + 1, 0, w - 1)] - src[row + clampI(x - r, 0, w - 1)];
    }
  }
  // vertical
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[clampI(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc / win;
      acc += tmp[clampI(y + r + 1, 0, h - 1) * w + x] - tmp[clampI(y - r, 0, h - 1) * w + x];
    }
  }
  return dst;
}

export function buildMaps(img: HTMLImageElement, radius = 6): GarmentMaps {
  const { w, h } = workSize(img.naturalWidth || img.width, img.naturalHeight || img.height);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const n = w * h;
  const lum = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const L = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    lum[i] = L;
    sum += L;
  }
  const avgLum = sum / n;

  const blurred = boxBlur(lum, w, h, Math.round(radius));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d')!;
  const id = octx.createImageData(w, h);
  for (let i = 0; i < n; i++) {
    const v = Math.round(clampI(blurred[i], 0, 1) * 255);
    id.data[i * 4] = v;
    id.data[i * 4 + 1] = v;
    id.data[i * 4 + 2] = v;
    id.data[i * 4 + 3] = 255;
  }
  octx.putImageData(id, 0, 0);

  return { width: w, height: h, displacement: out, avgLum };
}
