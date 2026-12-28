// ZIP hecho a mano, sin compresión (método "store"). Sirve para bajar packs
// de renders PNG/WebM, que ya vienen comprimidos: deflate no ganaría nada y
// nos obligaría a traer una dependencia.
//
// Formato (todo little-endian): por archivo una cabecera local + datos; al
// final el directorio central (una entrada por archivo) y el registro EOCD.

let crcTable: Uint32Array | null = null;

function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Normaliza el nombre: barras hacia adelante, sin raíz ni `..`, y sin
 *  repetidos (dos entradas iguales confunden a varios descompresores). */
function safeName(name: string, used: Set<string>): string {
  const parts = name
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..');
  let clean = parts.join('/') || 'archivo';
  if (used.has(clean)) {
    const dot = clean.lastIndexOf('.');
    const slash = clean.lastIndexOf('/');
    const base = dot > slash + 1 ? clean.slice(0, dot) : clean;
    const ext = dot > slash + 1 ? clean.slice(dot) : '';
    let i = 2;
    while (used.has(`${base} (${i})${ext}`)) i++;
    clean = `${base} (${i})${ext}`;
  }
  used.add(clean);
  return clean;
}

export function zipStore(files: { name: string; data: Uint8Array }[]): Blob {
  const enc = new TextEncoder();
  const now = new Date();
  // Fecha/hora en formato MS-DOS (resolución de 2 s, años desde 1980).
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const FLAG_UTF8 = 0x0800; // bit 11: nombre en UTF-8
  const VERSION = 20;

  const used = new Set<string>();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const f of files) {
    const name = enc.encode(safeName(f.name, used));
    const size = f.data.length;
    const crc = crc32(f.data);

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, VERSION, true);
    lv.setUint16(6, FLAG_UTF8, true);
    lv.setUint16(8, 0, true); // método 0 = store
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true); // comprimido == original
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true); // sin campo extra
    local.set(name, 30);

    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    // "Hecho por" Unix (3): con host DOS (0) el unzip de Info-ZIP ignora el
    // bit UTF-8 y lee los nombres como CP437 (rompe acentos y eñes).
    cv.setUint16(4, (3 << 8) | VERSION, true);
    cv.setUint16(6, VERSION, true); // necesario para extraer
    cv.setUint16(8, FLAG_UTF8, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    // 30 extra, 32 comentario, 34 disco, 36 attrs internos: 0
    cv.setUint32(38, (0o100644 << 16) >>> 0, true); // archivo regular rw-r--r--
    cv.setUint32(42, offset, true);
    cen.set(name, 46);

    parts.push(local, f.data);
    central.push(cen);
    offset += local.length + size;
  }

  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true); // entradas en este disco
  ev.setUint16(10, central.length, true); // entradas totales
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true); // dónde arranca el directorio central

  return new Blob([...parts, ...central, eocd] as BlobPart[], { type: 'application/zip' });
}
