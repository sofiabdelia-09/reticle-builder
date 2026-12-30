// ZIP a mano, sin compresión (método "store"), para bajar varios PNG en un solo
// archivo: ya vienen comprimidos. Los datos nunca se juntan en memoria: se leen
// de a pedazos para calcular el CRC y el Blob final sólo los referencia.
import { crc32 } from './pngdpi.ts';

const CHUNK = 8 * 1024 * 1024;
const MAX_U32 = 0xffffffff;
const FLAG_UTF8 = 0x0800; // nombres en UTF-8
const VERSION = 20;

async function blobCrc(blob: Blob, onBytes: (n: number) => void): Promise<number> {
  let crc = 0;
  for (let at = 0; at < blob.size; at += CHUNK) {
    const bytes = new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
    crc = crc32(bytes, crc);
    onBytes(bytes.length);
  }
  return crc;
}

// Sin carpetas ni caracteres que Windows no acepta, y sin nombres repetidos.
function uniqueName(name: string, used: Set<string>): string {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim() || 'archivo';
  const dot = clean.lastIndexOf('.');
  const base = dot > 0 ? clean.slice(0, dot) : clean;
  const ext = dot > 0 ? clean.slice(dot) : '';
  let out = clean;
  for (let i = 2; used.has(out.toLowerCase()); i++) out = `${base} (${i})${ext}`;
  used.add(out.toLowerCase());
  return out;
}

export async function zipStore(
  files: Array<{ name: string; blob: Blob }>,
  onProgress?: (done: number) => void, // 0..1
  date = new Date(),
): Promise<Blob> {
  if (files.length > 0xfffe) throw new Error('Son demasiados archivos para un solo zip.');
  // fecha y hora en formato MS-DOS (de a 2 segundos, desde 1980)
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const total = files.reduce((n, f) => n + f.blob.size, 0) || 1;
  const enc = new TextEncoder();
  const used = new Set<string>();
  const parts: BlobPart[] = [];
  const central: BlobPart[] = [];
  let offset = 0;
  let centralSize = 0;
  let read = 0;

  for (const f of files) {
    const name = enc.encode(uniqueName(f.name, used));
    const size = f.blob.size;
    if (offset + 30 + name.length + size > MAX_U32) {
      throw new Error('Los archivos juntos pesan más de 4 GB: bajalos por separado.');
    }
    const crc = await blobCrc(f.blob, (n) => {
      read += n;
      onProgress?.(read / total);
    });

    // los campos que comparten la cabecera local y la del directorio central
    const common = new DataView(new ArrayBuffer(26));
    common.setUint16(0, VERSION, true);
    common.setUint16(2, FLAG_UTF8, true);
    common.setUint16(4, 0, true); // método 0: sin compresión
    common.setUint16(6, time, true);
    common.setUint16(8, day, true);
    common.setUint32(10, crc, true);
    common.setUint32(14, size, true); // comprimido
    common.setUint32(18, size, true); // original
    common.setUint16(22, name.length, true);
    common.setUint16(24, 0, true); // sin campo extra
    const shared = new Uint8Array(common.buffer);

    const local = new Uint8Array(30 + name.length);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    local.set(shared, 4);
    local.set(name, 30);

    const entry = new Uint8Array(46 + name.length);
    const ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true);
    // hecho en "Unix": con 0 (DOS) algunos descompresores rompen los acentos
    ev.setUint16(4, (3 << 8) | VERSION, true);
    entry.set(shared, 6);
    ev.setUint32(38, (0o100644 << 16) >>> 0, true); // archivo común, rw-r--r--
    ev.setUint32(42, offset, true);
    entry.set(name, 46);

    parts.push(local, f.blob);
    central.push(entry);
    offset += local.length + size;
    centralSize += entry.length;
  }
  if (offset + centralSize > MAX_U32) {
    throw new Error('Los archivos juntos pesan más de 4 GB: bajalos por separado.');
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
