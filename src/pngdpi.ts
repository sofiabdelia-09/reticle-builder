// Graba la resolución (DPI) en un PNG insertando a mano el chunk `pHYs`
// después del IHDR. El canvas no lo escribe, y sin él los programas de
// diseño/impresión abren el archivo a 72 DPI (tamaño físico equivocado).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

// Para datos que llegan de a partes, `prev` es el CRC de lo anterior.
export function crc32(bytes: Uint8Array, prev = 0): number {
  let c = ~prev;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const IHDR_END = 8 + 4 + 4 + 13 + 4; // firma + (largo + tipo + datos + crc) del IHDR

// Devuelve un PNG nuevo con el chunk pHYs para `dpi` (igual en X e Y). Si la
// entrada no parece un PNG, la devuelve sin tocar.
export function setPngDpi(png: Uint8Array, dpi: number): Uint8Array<ArrayBuffer> {
  if (png.length < IHDR_END || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return png.slice();
  const ppm = Math.round(dpi / 0.0254); // píxeles por metro
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9); // largo de los datos
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  dv.setUint32(8, ppm);
  dv.setUint32(12, ppm);
  chunk[16] = 1; // unidad: metro
  dv.setUint32(17, crc32(chunk.subarray(4, 17)));

  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, IHDR_END), 0);
  out.set(chunk, IHDR_END);
  out.set(png.subarray(IHDR_END), IHDR_END + chunk.length);
  return out;
}

// Lee la resolución de un PNG (chunk pHYs en metros), o null si no la trae.
export function readPngDpi(png: Uint8Array): number | null {
  if (png.length < IHDR_END || png[1] !== 0x50 || png[2] !== 0x4e || png[3] !== 0x47) return null;
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let pos = 8;
  while (pos + 12 <= png.length) {
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(png[pos + 4], png[pos + 5], png[pos + 6], png[pos + 7]);
    if (type === 'pHYs' && len === 9 && pos + 17 <= png.length) {
      if (png[pos + 16] !== 1) return null; // sin unidad: sólo relación de aspecto
      const dpi = dv.getUint32(pos + 8) * 0.0254;
      return dpi > 0 ? dpi : null;
    }
    if (type === 'IDAT' || type === 'IEND') return null; // pHYs va antes de los datos
    pos += 12 + len;
  }
  return null;
}

export type DpiLevel = 'bien' | 'justo' | 'mal';

// Semáforo de resolución para un lado de la imagen: `px` píxeles impresos en
// `cm` centímetros. `maxCm` es lo más grande que conviene imprimirlo (300 DPI).
// Se clasifica con los DPI redondeados, que son los que ve el usuario.
export function dpiLevel(px: number, cm: number): { level: DpiLevel; dpi: number; maxCm: number } {
  const dpi = cm > 0 ? Math.round((px * 2.54) / cm) : 0;
  const level = dpi >= 250 ? 'bien' : dpi >= 150 ? 'justo' : 'mal';
  return { level, dpi, maxCm: Math.floor(((px * 2.54) / 300) * 10 + 1e-6) / 10 };
}
