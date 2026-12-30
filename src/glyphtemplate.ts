// Plantilla para dibujar glifos: un SVG con las guías de la fuente y la lista de
// nombres de archivo que la herramienta reconoce. Las guías van en un grupo con id
// GUIDES_ID, que svgpath.ts ignora: si quedan en el archivo no ensucian el glifo.
import { describeMetrics, type FontMetrics } from './fontbuild.ts';
import { glyphNameFor } from './glyphmap.ts';
import { GUIDES_ID } from './svgpath.ts';

export interface TemplateOptions {
  width?: number; // ancho del lienzo en unidades de fuente (por defecto 0,6 em)
  sideMargin?: number; // márgenes laterales (por defecto, el margen global)
  label?: string; // carácter que se va a dibujar, para el rótulo
}

const escapeXml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// SVG de plantilla. 1 unidad del lienzo = 1 unidad de fuente.
export function glyphTemplateSVG(m: FontMetrics, opts: TemplateOptions = {}): string {
  const d = describeMetrics(m);
  const h = d.canvasUnits;
  if (!(h > 0)) throw new Error('El ascendente tiene que quedar por encima del descendente.');
  const w = Math.max(1, Math.round(opts.width ?? m.unitsPerEm * 0.6));
  const side = Math.min(Math.max(0, opts.sideMargin ?? m.sidebearing), w / 2);
  const u = h / 1000; // grosor y cuerpo proporcionales al lienzo
  const n = (v: number) => String(Number(v.toFixed(2)));

  const rows: Array<[string, string, number, string]> = [
    ['ascendente', 'Ascendente', 0, '#9aa0a6'],
    ['mayusculas', 'Mayúsculas', d.capHeight.fromTop * h, '#2f80ed'],
    ['altura-x', 'Altura x', d.xHeight.fromTop * h, '#27ae60'],
    ['baseline', 'Línea de base', d.baseline.fromTop * h, '#eb5757'],
    ['descendente', 'Descendente', h, '#9aa0a6'],
  ];
  const lines = rows.map(([id, name, y, color]) => {
    const ty = y < 20 * u ? y + 20 * u : y - 5 * u;
    return (
      `    <line id="${GUIDES_ID}-${id}" x1="0" y1="${n(y)}" x2="${w}" y2="${n(y)}" stroke="${color}"/>\n` +
      `    <text x="${n(6 * u)}" y="${n(ty)}" fill="${color}" stroke="none">${name}</text>`
    );
  });
  const margins = [side, w - side].map(
    (x, i) =>
      `    <line id="${GUIDES_ID}-margen-${i ? 'der' : 'izq'}" x1="${n(x)}" y1="0" x2="${n(x)}" y2="${n(h)}" stroke="#bb6bd9" stroke-dasharray="${n(8 * u)}"/>`,
  );
  const title = opts.label ? `Plantilla: ${escapeXml(opts.label)}` : 'Plantilla de glifo';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${n(h)}" width="${w}" height="${n(h)}">
  <title>${title}</title>
  <g id="${GUIDES_ID}" fill="none" stroke-width="${n(1.5 * u)}" font-family="sans-serif" font-size="${n(16 * u)}">
${[...lines, ...margins].join('\n')}
  </g>
  <g id="dibujo"></g>
</svg>
`;
}

export interface RecommendedGlyph {
  char: string;
  codepoint: number;
  fileName: string; // siempre lo reconoce guessCodepoint()
}

export interface GlyphGroup {
  id: 'upper' | 'lower' | 'digits' | 'spanish' | 'accents' | 'basic';
  title: string;
  glyphs: RecommendedGlyph[];
}

// Nombre recomendado: las letras llevan _mayus/_minus porque en macOS y Windows
// "A.svg" y "a.svg" son el mismo archivo.
export function recommendedFileName(codepoint: number): string {
  const ch = String.fromCodePoint(codepoint);
  if (/^\d$/.test(ch)) return `${ch}.svg`;
  const name = glyphNameFor(codepoint);
  if (!/\p{L}/u.test(ch) || ch.toUpperCase() === ch.toLowerCase()) return `${name}.svg`;
  return `${name}_${ch === ch.toUpperCase() ? 'mayus' : 'minus'}.svg`;
}

function makeGroup(id: GlyphGroup['id'], title: string, chars: string): GlyphGroup {
  const glyphs = [...chars].map((char) => {
    const codepoint = char.codePointAt(0)!;
    return { char, codepoint, fileName: recommendedFileName(codepoint) };
  });
  return { id, title, glyphs };
}

// Juego de caracteres sugerido para una fuente en español.
export const RECOMMENDED_GLYPHS: GlyphGroup[] = [
  makeGroup('upper', 'Mayúsculas', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'),
  makeGroup('lower', 'Minúsculas', 'abcdefghijklmnopqrstuvwxyz'),
  makeGroup('digits', 'Números', '0123456789'),
  makeGroup('spanish', 'Español', 'áéíóúüñÁÉÍÓÚÜÑ¿¡'),
  makeGroup('accents', 'Acentos sueltos (para armar las letras acentuadas)', '´¨˜ı'),
  makeGroup('basic', 'Signos básicos', ' .,:;!?\'"()-–—/@#$%&*+=…“”‘’'),
];
