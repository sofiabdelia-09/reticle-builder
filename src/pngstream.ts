// Codificador de PNG por franjas, hecho a mano. Permite exportar imágenes
// más grandes que el tope de un <canvas> (un rollo DTF de varios metros a
// 300 DPI): la imagen se pide de a franjas horizontales y se comprime al
// vuelo con CompressionStream, sin tener nunca el lienzo entero en memoria.
import { crc32 } from './pngdpi.ts';

export const canStreamPng = typeof CompressionStream !== 'undefined';

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// `getStrip(y, h)` devuelve los píxeles RGBA (sin premultiplicar) de las filas
// y..y+h-1, de `width` de ancho. `onProgress` recibe 0..1.
export async function encodePng(
  width: number,
  height: number,
  dpi: number,
  stripHeight: number,
  getStrip: (y: number, h: number) => Uint8ClampedArray,
  onProgress?: (done: number) => void,
): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  parts.push(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, width);
  idv.setUint32(4, height);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 6; // RGBA
  parts.push(chunk('IHDR', ihdr));

  const phys = new Uint8Array(9);
  const pdv = new DataView(phys.buffer);
  const ppm = Math.round(dpi / 0.0254);
  pdv.setUint32(0, ppm);
  pdv.setUint32(4, ppm);
  phys[8] = 1; // unidad: metro
  parts.push(chunk('pHYs', phys));

  // cada bloque que entrega el compresor va a su propio chunk IDAT
  const cs = new CompressionStream('deflate'); // formato zlib, el que pide PNG
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  const reading = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(chunk('IDAT', value));
    }
  })();

  const row = 1 + width * 4;
  for (let y = 0; y < height; y += stripHeight) {
    const h = Math.min(stripHeight, height - y);
    const px = getStrip(y, h);
    const raw = new Uint8Array(h * row);
    for (let r = 0; r < h; r++) {
      const o = r * row;
      const i = r * width * 4;
      // filtro "Sub": cada byte menos el del píxel de la izquierda. Las zonas
      // planas (y todo lo transparente) quedan en ceros y comprimen muy bien.
      raw[o] = 1;
      raw[o + 1] = px[i];
      raw[o + 2] = px[i + 1];
      raw[o + 3] = px[i + 2];
      raw[o + 4] = px[i + 3];
      for (let k = 4; k < width * 4; k++) raw[o + 1 + k] = px[i + k] - px[i + k - 4];
    }
    await writer.write(raw);
    onProgress?.(Math.min(1, (y + h) / height));
    // cede el hilo para que la interfaz pueda mostrar el avance
    await new Promise((r) => setTimeout(r, 0));
  }
  await writer.close();
  await reading;

  parts.push(chunk('IEND', new Uint8Array(0)));
  return new Blob(parts, { type: 'image/png' });
}
