import { hexToRgb } from './color.ts';

export interface AseColor {
  hex: string;
  name?: string; // por defecto, el HEX
}

export interface AseGroup {
  name: string;
  colors: readonly AseColor[];
}

const BLOCK_COLOR = 0x0001;
const BLOCK_GROUP_START = 0xc001;
const BLOCK_GROUP_END = 0xc002;

interface Block {
  type: number;
  name?: string;
  hex?: string; // sólo en las entradas de color
}

/** nameLen(2) + nombre UTF-16 con null, y en los colores modelo(4) + 3 floats(12) + tipo(2). */
function contentLength(b: Block): number {
  if (b.name === undefined) return 0;
  return 2 + (b.name.length + 1) * 2 + (b.hex === undefined ? 0 : 4 + 12 + 2);
}

function writeBlocks(blocks: Block[]): Blob {
  let total = 12; // "ASEF"(4) + versión(4) + cantidad de bloques(4)
  for (const b of blocks) total += 2 + 4 + contentLength(b); // tipo(2) + longitud(4) + contenido

  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf); // DataView usa big-endian por defecto (lo que pide ASE)
  let o = 0;
  const u8 = (n: number) => dv.setUint8(o++, n);
  const u16 = (n: number) => {
    dv.setUint16(o, n);
    o += 2;
  };
  const u32 = (n: number) => {
    dv.setUint32(o, n);
    o += 4;
  };
  const f32 = (n: number) => {
    dv.setFloat32(o, n);
    o += 4;
  };

  // cabecera
  u8(0x41); u8(0x53); u8(0x45); u8(0x46); // "ASEF"
  u16(1); u16(0); // versión 1.0
  u32(blocks.length);

  for (const b of blocks) {
    u16(b.type);
    u32(contentLength(b));
    if (b.name === undefined) continue;
    u16(b.name.length + 1); // largo del nombre (incluye terminador null)
    for (let i = 0; i < b.name.length; i++) u16(b.name.charCodeAt(i)); // UTF-16BE
    u16(0); // null terminator
    if (b.hex === undefined) continue;
    const { r, g, b: blue } = hexToRgb(b.hex);
    u8(0x52); u8(0x47); u8(0x42); u8(0x20); // modelo "RGB "
    f32(r / 255); f32(g / 255); f32(blue / 255);
    u16(0x0002); // tipo de color: normal/process
  }

  return new Blob([buf], { type: 'application/octet-stream' });
}

// El largo se guarda en 16 bits y un null cortaría el nombre.
function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 200);
}

function colorBlock({ hex, name }: AseColor): Block {
  return { type: BLOCK_COLOR, name: cleanName(name ?? '') || hex.toUpperCase(), hex };
}

/**
 * Genera un archivo .ase (Adobe Swatch Exchange) a partir de colores HEX.
 * Formato binario big-endian: cabecera "ASEF" + bloques de color RGB.
 * Lo importan Illustrator, Photoshop e InDesign; desde ahí va a CC Libraries.
 */
export function buildAseBlob(hexColors: string[]): Blob {
  return writeBlocks(hexColors.map((hex) => colorBlock({ hex })));
}

/** Como `buildAseBlob`, con nombres propios y cada paleta como un grupo de muestras. */
export function buildAseGroupsBlob(groups: readonly AseGroup[]): Blob {
  return writeBlocks(
    groups.flatMap((g) => [
      { type: BLOCK_GROUP_START, name: cleanName(g.name) || 'Paleta' },
      ...g.colors.map(colorBlock),
      { type: BLOCK_GROUP_END },
    ]),
  );
}
