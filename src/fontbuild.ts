// Ensamblado SVG → fuente. Convierte los comandos en coords SVG (Y abajo) al
// sistema de la fuente (Y arriba, relativo a la baseline), calcula el avance de
// cada glifo y arma un opentype.Font (salida CFF/OTF, cúbicas nativas).
import * as opentype from 'opentype.js';
import type { Cmd, ParsedSVG } from './svgpath.ts';

export interface FontMetrics {
  unitsPerEm: number;
  ascender: number; // unidades sobre la baseline que ocupa el borde superior del lienzo
  descender: number; // negativo: unidades bajo la baseline (borde inferior del lienzo)
  advanceMode: 'canvas' | 'content';
  sidebearing: number; // margen lateral (unidades de fuente) en modo 'content'
}

export const DEFAULT_METRICS: FontMetrics = {
  unitsPerEm: 1000,
  ascender: 800,
  descender: -200,
  advanceMode: 'canvas',
  sidebearing: 60,
};

export interface GlyphInput {
  codepoint: number;
  name: string;
  parsed: ParsedSVG;
}

// Convierte los comandos SVG a un opentype.Path en coords de fuente.
// scale mapea la altura del viewBox al em; el tope del lienzo cae en `ascender`.
function toFontPath(cmds: Cmd[], vb: ParsedSVG['viewBox'], m: FontMetrics, dx: number): opentype.Path {
  const scale = m.unitsPerEm / vb.h;
  const fx = (x: number) => (x - vb.x) * scale + dx;
  const fy = (y: number) => m.ascender - (y - vb.y) * scale;
  const p = new opentype.Path();
  for (const c of cmds) {
    if (c.type === 'M') p.moveTo(fx(c.x), fy(c.y));
    else if (c.type === 'L') p.lineTo(fx(c.x), fy(c.y));
    else if (c.type === 'C') p.curveTo(fx(c.x1), fy(c.y1), fx(c.x2), fy(c.y2), fx(c.x), fy(c.y));
    else if (c.type === 'Q') p.quadraticCurveTo(fx(c.x1), fy(c.y1), fx(c.x), fy(c.y));
    else if (c.type === 'Z') p.close();
  }
  return p;
}

// Caja contenedora en X de los comandos ya escalados (para modo 'content').
function scaledXRange(cmds: Cmd[], vb: ParsedSVG['viewBox'], m: FontMetrics): [number, number] {
  const scale = m.unitsPerEm / vb.h;
  let min = Infinity;
  let max = -Infinity;
  const put = (x: number) => {
    const fx = (x - vb.x) * scale;
    if (fx < min) min = fx;
    if (fx > max) max = fx;
  };
  for (const c of cmds) {
    if (c.type === 'Z') continue;
    put(c.x);
    if (c.type === 'C') {
      put(c.x1);
      put(c.x2);
    }
    if (c.type === 'Q') put(c.x1);
  }
  if (!isFinite(min)) return [0, 0];
  return [min, max];
}

// Avance + desplazamiento en X (dx) de un glifo según el modo de métrica.
function advanceAndShift(parsed: ParsedSVG, m: FontMetrics): { advanceWidth: number; dx: number } {
  const { cmds, viewBox } = parsed;
  if (m.advanceMode === 'content' && cmds.length) {
    const [minX, maxX] = scaledXRange(cmds, viewBox, m);
    return { dx: m.sidebearing - minX, advanceWidth: Math.round(m.sidebearing * 2 + (maxX - minX)) };
  }
  return { dx: 0, advanceWidth: Math.round(viewBox.w * (m.unitsPerEm / viewBox.h)) };
}

// Avance de un glifo (para mostrar en la UI sin construir toda la fuente).
export function computeAdvance(parsed: ParsedSVG, m: FontMetrics): number {
  return advanceAndShift(parsed, m).advanceWidth;
}

export interface BuiltGlyph {
  glyph: opentype.Glyph;
  advanceWidth: number;
}

// Arma un glifo de opentype a partir de un glifo de entrada.
function buildGlyph(g: GlyphInput, m: FontMetrics): BuiltGlyph {
  const { cmds, viewBox } = g.parsed;
  const { advanceWidth, dx } = advanceAndShift(g.parsed, m);
  const path = cmds.length ? toFontPath(cmds, viewBox, m, dx) : new opentype.Path();
  const glyph = new opentype.Glyph({
    name: g.name,
    unicode: g.codepoint,
    advanceWidth,
    path,
  });
  return { glyph, advanceWidth };
}

export interface BuildOptions {
  familyName: string;
  styleName: string;
  metrics: FontMetrics;
}

export interface BuildResult {
  font: opentype.Font;
  buffer: ArrayBuffer;
  warnings: string[];
}

// Construye la fuente completa. Deduplica codepoints (gana el primero) y nombres.
export function buildFont(glyphs: GlyphInput[], opts: BuildOptions): BuildResult {
  const warnings: string[] = [];
  const m = opts.metrics;

  // .notdef obligatorio en el índice 0 (caja vacía con avance razonable)
  const notdef = new opentype.Glyph({
    name: '.notdef',
    unicode: 0,
    advanceWidth: Math.round(m.unitsPerEm * 0.5),
    path: new opentype.Path(),
  });

  const seenCp = new Set<number>();
  const seenName = new Set<string>(['.notdef']);
  const built: opentype.Glyph[] = [notdef];

  for (const g of glyphs) {
    if (seenCp.has(g.codepoint)) {
      warnings.push(`Codepoint duplicado U+${g.codepoint.toString(16).toUpperCase()}: usé el primero.`);
      continue;
    }
    seenCp.add(g.codepoint);
    // nombre único para la tabla post
    let name = g.name || `glyph${g.codepoint.toString(16)}`;
    let n = 2;
    while (seenName.has(name)) name = `${g.name}.${n++}`;
    seenName.add(name);
    built.push(buildGlyph({ ...g, name }, m).glyph);
  }

  const font = new opentype.Font({
    familyName: opts.familyName || 'MiFuente',
    styleName: opts.styleName || 'Regular',
    unitsPerEm: m.unitsPerEm,
    ascender: m.ascender,
    descender: m.descender,
    glyphs: built,
  });

  return { font, buffer: font.toArrayBuffer(), warnings };
}
