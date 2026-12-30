import { buildAseGroupsBlob } from './ase.ts';
import { type PaletteColor } from './palettestore.ts';

export interface ExportablePalette {
  name: string;
  colors: readonly PaletteColor[];
}

/** "Verde Añil 2" → "verde-anil-2". */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Desambigua repetidos agregando 2, 3… sin pisar un nombre que ya exista. */
export function uniqueNames(names: readonly string[], separator: string): string[] {
  const reserved = new Set(names);
  const used = new Set<string>();
  return names.map((name) => {
    let out = name;
    for (let n = 2; used.has(out) || (out !== name && reserved.has(out)); n++) {
      out = `${name}${separator}${n}`;
    }
    used.add(out);
    return out;
  });
}

export function paletteFileName(palette: ExportablePalette, extension: string): string {
  return `${slugify(palette.name) || 'paleta'}.${extension}`;
}

/** Variables CSS; los colores sin nombre quedan como `--color-N`. */
export function paletteToCss(palette: ExportablePalette): string {
  const names = uniqueNames(
    palette.colors.map((c, i) => slugify(c.name ?? '') || `color-${i + 1}`),
    '-',
  );
  const vars = palette.colors.map((c, i) => `  --${names[i]}: ${c.hex};`);
  return `/* ${palette.name.replace(/\*\//g, '* /')} */\n:root {\n${vars.join('\n')}\n}`;
}

export function paletteToJson(palette: ExportablePalette): string {
  const colors = palette.colors.map((c) => (c.name ? { name: c.name, hex: c.hex } : { hex: c.hex }));
  return JSON.stringify({ name: palette.name, colors }, null, 2);
}

function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '') // no permitidos en XML
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const SW = 120;
const GAP = 16;
const LABEL = 40;
const TITLE = 40;
const COLUMNS = 6;

/** Lámina de muestras: un rectángulo por color con su nombre y HEX debajo. */
export function paletteToSvg(palette: ExportablePalette): string {
  const n = palette.colors.length;
  const cols = Math.min(COLUMNS, Math.max(1, n));
  const rows = Math.ceil(n / cols);
  const w = GAP + cols * (SW + GAP);
  const h = GAP + TITLE + rows * (SW + LABEL + GAP);
  const swatches = palette.colors.map((c, i) => {
    const x = GAP + (i % cols) * (SW + GAP);
    const y = GAP + TITLE + Math.floor(i / cols) * (SW + LABEL + GAP);
    const name = c.name
      ? `<text x="${x}" y="${y + SW + 16}" font-size="12">${escapeXml(c.name)}</text>`
      : '';
    const hexY = y + SW + (c.name ? 32 : 16);
    return (
      `  <g><rect x="${x}" y="${y}" width="${SW}" height="${SW}" fill="${c.hex}"/>${name}` +
      `<text x="${x}" y="${hexY}" font-size="11" fill="#666666">${c.hex}</text></g>`
    );
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Helvetica, Arial, sans-serif" fill="#111111">`,
    `  <text x="${GAP}" y="${GAP + 20}" font-size="18">${escapeXml(palette.name)}</text>`,
    ...swatches,
    '</svg>',
  ].join('\n');
}

/** `.ase` con la paleta como grupo. Nombres únicos: Illustrator identifica las muestras por nombre. */
export function paletteToAse(palette: ExportablePalette): Blob {
  const names = uniqueNames(palette.colors.map((c) => c.name ?? c.hex), ' ');
  const colors = palette.colors.map((c, i) => ({ hex: c.hex, name: names[i] }));
  return buildAseGroupsBlob([{ name: palette.name, colors }]);
}
