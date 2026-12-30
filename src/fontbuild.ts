// Ensamblado SVG → fuente. Convierte los comandos en coords SVG (Y abajo) al
// sistema de la fuente (Y arriba, relativo a la baseline), calcula el avance de
// cada glifo y arma un opentype.Font (salida CFF/OTF, cúbicas nativas).
//
// Métricas: el alto del lienzo se reparte entre `ascender` (su tope) y `descender`
// (su piso), o sea escala = (ascender − descender) / alto. Con 1000/800/−200 da lo
// mismo que escalar al em; si no suman el em, el tope y el piso igual caen donde dicen.
import * as opentype from 'opentype.js';
import { cmdsBounds, splitContours, type Bounds, type Cmd, type ParsedSVG } from './svgpath.ts';
import { glyphNameFor, isValidCodepoint } from './glyphmap.ts';

export interface FontMetrics {
  unitsPerEm: number;
  ascender: number; // unidades sobre la baseline que ocupa el borde superior del lienzo
  descender: number; // negativo: unidades bajo la baseline (borde inferior del lienzo)
  advanceMode: 'canvas' | 'content';
  sidebearing: number; // margen lateral (unidades de fuente) en modo 'content'
  // 'canvas' (por defecto): cada lienzo se estira al alto de la fuente por separado.
  // 'common': todos usan la escala del alto de lienzo más frecuente; los lienzos más
  // bajos (recortados al dibujo) se apoyan en la baseline y los más altos cuelgan del tope.
  scaleMode?: 'canvas' | 'common';
}

export const DEFAULT_METRICS: FontMetrics = {
  unitsPerEm: 1000,
  ascender: 800,
  descender: -200,
  advanceMode: 'canvas',
  sidebearing: 60,
};

// Ajustes propios de un glifo, en unidades de fuente. Los márgenes se miden desde el
// dibujo y reemplazan, de ese lado, al del lienzo o al margen global.
export interface GlyphAdjust {
  leftBearing?: number;
  rightBearing?: number;
  scale?: number; // 1 = sin cambio; escala desde la baseline
  offsetY?: number; // positivo = hacia arriba
}

export interface GlyphInput extends GlyphAdjust {
  codepoint: number;
  name: string;
  parsed: ParsedSVG;
}

// Avance del espacio si no hay un space.svg con medidas (fracción del em).
export const DEFAULT_SPACE_EM = 0.28;

const isSpaceChar = (cp: number) => isValidCodepoint(cp) && /\p{Zs}/u.test(String.fromCodePoint(cp));

// ¿Va a la fuente? Con contornos, siempre; vacío, sólo si es un espacio.
export function isExportable(g: { codepoint: number; parsed: ParsedSVG | null }): boolean {
  return !!g.parsed && isValidCodepoint(g.codepoint) && (g.parsed.cmds.length > 0 || isSpaceChar(g.codepoint));
}

const sameHeight = (a: number, b: number) => Math.abs(a - b) <= 0.005 * Math.max(a, b);

// Alto de lienzo más frecuente entre los glifos con dibujo (a igual cantidad, el más
// alto). Los SVG sin medidas propias no votan salvo que no haya otros. null = sin glifos.
export function commonCanvasHeight(list: ParsedSVG[]): number | null {
  const drawn = list.filter((p) => p.cmds.length);
  const declared = drawn.filter((p) => p.hasViewBox !== false);
  const heights = (declared.length ? declared : drawn).map((p) => p.viewBox.h);
  let best: number | null = null;
  let votes = 0;
  for (const h of heights) {
    const n = heights.filter((k) => sameHeight(k, h)).length;
    if (n > votes || (n === votes && best != null && h > best)) {
      best = h;
      votes = n;
    }
  }
  return best;
}

export interface LayoutOptions {
  adjust?: GlyphAdjust;
  commonHeight?: number | null; // de commonCanvasHeight(); sólo cuenta con scaleMode 'common'
  spaceAdvance?: number; // avance de un espacio sin medidas propias
}

interface Layout {
  advanceWidth: number;
  scale: number;
  dx: number; // x de fuente = (x − viewBox.x) · scale + dx
  top: number; // y de fuente = top − (y − viewBox.y) · scale
}

function layoutGlyph(parsed: ParsedSVG, m: FontMetrics, o: LayoutOptions): Layout {
  const { cmds, viewBox: vb } = parsed;
  const adj = o.adjust ?? {};
  const k = adj.scale != null && adj.scale > 0 ? adj.scale : 1;
  const common = m.scaleMode === 'common' && o.commonHeight ? o.commonHeight : null;
  const base = (m.ascender - m.descender) / (common ?? vb.h);
  const cropped = common != null && vb.h < common && !sameHeight(vb.h, common);
  const scale = base * k;
  const top = (cropped ? vb.h * base : m.ascender) * k + (adj.offsetY ?? 0);

  if (!cmds.length) {
    const own = parsed.hasViewBox === false ? o.spaceAdvance ?? m.unitsPerEm * DEFAULT_SPACE_EM : vb.w * scale;
    return { scale, top, dx: 0, advanceWidth: Math.max(0, Math.round(own + (adj.leftBearing ?? 0) + (adj.rightBearing ?? 0))) };
  }
  const b = cmdsBounds(cmds)!;
  const minX = (b.minX - vb.x) * scale;
  const maxX = (b.maxX - vb.x) * scale;
  const content = m.advanceMode === 'content';
  const left = adj.leftBearing ?? (content ? m.sidebearing : minX);
  const right = adj.rightBearing ?? (content ? m.sidebearing : vb.w * scale - maxX);
  return { scale, top, dx: left - minX, advanceWidth: Math.max(0, Math.round(left + (maxX - minX) + right)) };
}

// Convierte los comandos SVG a un opentype.Path en coords de fuente. Los puntos se
// redondean acá: opentype.js redondea diferencias entre puntos y, con decimales, el
// error se acumula de curva en curva.
function toFontPath(cmds: Cmd[], vb: ParsedSVG['viewBox'], l: Layout): opentype.Path {
  const fx = (x: number) => (x - vb.x) * l.scale + l.dx;
  const fy = (y: number) => l.top - (y - vb.y) * l.scale;
  const r = Math.round;
  const p = new opentype.Path();
  let cx = 0;
  let cy = 0;
  for (const c of cmds) {
    if (c.type === 'Z') {
      p.close();
      continue;
    }
    const x = fx(c.x);
    const y = fy(c.y);
    if (c.type === 'M') p.moveTo(r(x), r(y));
    else if (c.type === 'L') p.lineTo(r(x), r(y));
    else if (c.type === 'C') p.curveTo(r(fx(c.x1)), r(fy(c.y1)), r(fx(c.x2)), r(fy(c.y2)), r(x), r(y));
    else {
      const qx = fx(c.x1);
      const qy = fy(c.y1);
      p.curveTo(
        r((cx + 2 * qx) / 3), r((cy + 2 * qy) / 3),
        r((x + 2 * qx) / 3), r((y + 2 * qy) / 3),
        r(x), r(y),
      );
    }
    cx = x;
    cy = y;
  }
  return p;
}

// Avance de un glifo (para mostrar en la UI sin construir toda la fuente).
export function computeAdvance(parsed: ParsedSVG, m: FontMetrics, opts: LayoutOptions = {}): number {
  return layoutGlyph(parsed, m, opts).advanceWidth;
}

export interface BuiltGlyph {
  glyph: opentype.Glyph;
  advanceWidth: number;
}

// Arma un glifo de opentype a partir de un glifo de entrada.
function buildGlyph(g: GlyphInput, name: string, m: FontMetrics, opts: LayoutOptions): BuiltGlyph {
  const l = layoutGlyph(g.parsed, m, { ...opts, adjust: g });
  const path = toFontPath(g.parsed.cmds, g.parsed.viewBox, l);
  const ink = path.commands.length ? path.getBoundingBox().x1 : 0;
  const glyph = new opentype.Glyph({
    name,
    unicode: g.codepoint,
    advanceWidth: l.advanceWidth,
    leftSideBearing: Math.round(ink),
    path,
  });
  return { glyph, advanceWidth: l.advanceWidth };
}

// ---------- métricas ----------

export interface MetricLine {
  units: number; // altura sobre la baseline, en unidades de fuente
  fromTop: number; // posición en el lienzo: 0 = borde superior, 1 = borde inferior
  measured: boolean; // true = medida en un glifo cargado; false = valor sugerido
}

export interface MetricsDescription {
  canvasUnits: number; // unidades de fuente que ocupa el alto del lienzo
  baseline: MetricLine;
  xHeight: MetricLine;
  capHeight: MetricLine;
  warnings: string[];
}

// Dónde caen la baseline, la altura x y la de mayúsculas. Si se pasan los glifos, las
// alturas se miden en la «x» y la «H» cargadas; si no, son las sugeridas para dibujar.
export function describeMetrics(m: FontMetrics, glyphs: GlyphInput[] = []): MetricsDescription {
  const canvasUnits = m.ascender - m.descender;
  const commonHeight = commonCanvasHeight(glyphs.map((g) => g.parsed));
  const line = (units: number, measured: boolean): MetricLine => ({
    units: Math.round(units),
    fromTop: canvasUnits > 0 ? (m.ascender - units) / canvasUnits : 0,
    measured,
  });
  const heightOf = (chars: string, fallback: number): MetricLine => {
    for (const ch of chars) {
      const g = glyphs.find((k) => k.codepoint === ch.codePointAt(0));
      const b = g && cmdsBounds(g.parsed.cmds);
      if (!g || !b) continue;
      const l = layoutGlyph(g.parsed, m, { adjust: g, commonHeight });
      return line(l.top - (b.minY - g.parsed.viewBox.y) * l.scale, true);
    }
    return line(fallback, false);
  };
  const warnings: string[] = [];
  if (canvasUnits <= 0) warnings.push('El ascendente tiene que quedar por encima del descendente.');
  else if (canvasUnits !== m.unitsPerEm) {
    warnings.push(
      `Ascendente − descendente da ${canvasUnits} y el em es ${m.unitsPerEm}: la letra se va a ver al ${Math.round((canvasUnits / m.unitsPerEm) * 100)} % del tamaño elegido.`,
    );
  }
  return {
    canvasUnits,
    baseline: line(0, false),
    xHeight: heightOf('xvzy', m.ascender * 0.625),
    capHeight: heightOf('HEITX', m.ascender * 0.875),
    warnings,
  };
}

// ---------- nombres y estilo ----------

const TRANSLIT: Record<string, string> = {
  ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D', þ: 'th', Þ: 'Th', ı: 'i',
};

// Pasa a ASCII: Ñ → N, ú → u; lo que no tiene equivalente se descarta.
function toAscii(s: string): string {
  return [...s.normalize('NFD')].map((c) => TRANSLIT[c] ?? c).join('').replace(/[^\x20-\x7e]/g, '');
}

function nameParts(family: string, style: string, sep: string): [string, string] {
  const clean = (s: string) => toAscii(s).replace(/[^A-Za-z0-9]+/g, ' ').trim().replace(/ /g, sep);
  return [clean(family) || 'MiFuente', clean(style) || 'Regular'];
}

// Nombre PostScript: ASCII, sin espacios, "Familia-Estilo", hasta 63 caracteres.
export function postScriptName(family: string, style: string): string {
  const [f, s] = nameParts(family, style, '');
  const st = s.slice(0, 30);
  return `${f.slice(0, 62 - st.length)}-${st}`;
}

// Nombre de archivo: "Ñandú", "Bold" → "Nandu-Bold.otf".
export function fontFileName(family: string, style: string): string {
  const [f, s] = nameParts(family, style, '-');
  return `${f.slice(0, 80)}-${s.slice(0, 40)}.otf`;
}

export interface StyleInfo {
  weightClass: number; // 100…900
  italic: boolean;
  bold: boolean; // negrita que se enlaza con la regular (sólo 700)
  standard: boolean; // Regular, Bold, Italic o Bold Italic
}

// En orden: los compuestos van antes que la palabra suelta que contienen.
const WEIGHTS: Array<[RegExp, number]> = [
  [/(?:extra|ultra)(?:black|heavy)|black|heavy|super/, 900],
  [/(?:extra|ultra)(?:bold|negrita)/, 800],
  [/(?:semi|demi)(?:bold|negrita)|demi/, 600],
  [/bold|negrita/, 700],
  [/medium|media/, 500],
  [/(?:extra|ultra)(?:light|ligera)/, 200],
  [/light|ligera/, 300],
  [/thin|hairline|fina/, 100],
];

// Lee el peso y la inclinación del nombre del estilo ("SemiBold Italic", "Negrita").
export function parseStyle(style: string): StyleInfo {
  const s = toAscii(style).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const italic = /italic|oblique|cursiva/.test(s);
  const rest = s.replace(/italica?|oblique|cursiva/g, '');
  const numeric = /^([1-9]00)$/.exec(rest);
  const weightClass = numeric ? Number(numeric[1]) : WEIGHTS.find(([re]) => re.test(rest))?.[1] ?? 400;
  return {
    weightClass,
    italic,
    bold: weightClass === 700,
    standard: /^(?:|regular|normal|bold|negrita|400|700)$/.test(rest),
  };
}

export interface FontMetadata {
  author?: string;
  authorURL?: string;
  license?: string;
  licenseURL?: string;
  version?: string; // "1.2" o "Version 1.2"
  copyright?: string;
  description?: string;
}

// ---------- construcción ----------

export interface BuildOptions {
  familyName: string;
  styleName: string;
  metrics: FontMetrics;
  metadata?: FontMetadata;
  spaceAdvance?: number; // avance del espacio generado (por defecto 0,28 em)
}

export interface ReplacedGlyph {
  index: number; // posición, en la lista de entrada, del glifo que quedó afuera
  byIndex: number; // posición del que lo reemplazó
  codepoint: number;
  name: string;
}

export interface GlyphWarning {
  index: number;
  codepoint: number;
  name: string;
  code: 'canvas-height' | 'no-viewbox' | 'invalid-codepoint';
  message: string;
}

export interface BuildResult {
  font: opentype.Font;
  buffer: ArrayBuffer;
  warnings: string[];
  replaced: ReplacedGlyph[];
  glyphWarnings: GlyphWarning[];
  spaceGenerated: boolean; // no había espacio y se agregó uno
}

const hex = (cp: number) => cp.toString(16).toUpperCase().padStart(4, '0');

// Avisos por glifo sobre el alto del lienzo (el índice es el de la lista de entrada).
export function canvasHeightWarnings(glyphs: GlyphInput[], m: FontMetrics): GlyphWarning[] {
  const common = commonCanvasHeight(glyphs.map((g) => g.parsed));
  const out: GlyphWarning[] = [];
  if (common == null) return out;
  const n = (v: number) => String(Math.round(v * 100) / 100).replace('.', ',');
  glyphs.forEach((g, index) => {
    if (!g.parsed.cmds.length) return;
    const h = g.parsed.viewBox.h;
    const base = { index, codepoint: g.codepoint, name: g.name };
    if (g.parsed.hasViewBox === false) {
      out.push({ ...base, code: 'no-viewbox', message: 'El SVG no tiene lienzo: se usa la caja del dibujo y se pierde su altura real.' });
    } else if (!sameHeight(h, common)) {
      const effect =
        m.scaleMode === 'common'
          ? h < common
            ? 'se apoya en la línea de base'
            : 'cuelga del ascendente'
          : `se ${h < common ? 'agranda' : 'achica'} respecto del resto`;
      out.push({ ...base, code: 'canvas-height', message: `Lienzo de ${n(h)} de alto y el resto usa ${n(common)}: ${effect}.` });
    }
  });
  return out;
}

function checkMetrics(m: FontMetrics): void {
  if (!(m.unitsPerEm >= 16 && m.unitsPerEm <= 16384)) throw new Error('Las unidades por em van de 16 a 16384.');
  if (!(m.ascender > 0)) throw new Error('El ascendente tiene que ser mayor que 0.');
  if (!(m.descender <= 0)) throw new Error('El descendente tiene que ser 0 o negativo.');
}

type NameTable = Record<string, Record<string, { en: string }>>;

// Nombres de la fuente. Windows sólo agrupa Regular/Bold/Italic/Bold Italic: los demás
// pesos van como familia propia ("Mi Fuente Black") con la familia real en los campos
// "preferred", que es lo que leen los programas de diseño.
function applyNames(font: opentype.Font, family: string, style: string, info: StyleInfo): void {
  const names = font.names as unknown as NameTable;
  for (const table of Object.values(names)) {
    // opentype.js completa lo que falta con un espacio: mejor que no figure
    for (const key of Object.keys(table)) if (!table[key].en.trim()) delete table[key];
  }
  const linked = info.bold ? (info.italic ? 'Bold Italic' : 'Bold') : info.italic ? 'Italic' : 'Regular';
  const plain = style.replace(/\s*(?:italica?|itálica|oblique|cursiva)\s*/i, ' ').trim();
  names.windows.preferredFamily = { en: family };
  names.windows.preferredSubfamily = { en: style };
  names.windows.fontFamily = { en: info.standard || info.bold || !plain ? family : `${family} ${plain}` };
  names.windows.fontSubfamily = { en: linked };
}

// Construye la fuente completa. Si dos glifos comparten codepoint gana el último, y
// los reemplazados se devuelven en `replaced`. Siempre hay un espacio (U+0020).
export function buildFont(glyphs: GlyphInput[], opts: BuildOptions): BuildResult {
  const m = opts.metrics;
  checkMetrics(m);
  const warnings: string[] = [];
  const replaced: ReplacedGlyph[] = [];
  const glyphWarnings: GlyphWarning[] = [];

  const byCp = new Map<number, number>(); // codepoint → índice de entrada
  glyphs.forEach((g, index) => {
    if (!isValidCodepoint(g.codepoint)) {
      const message = 'El código asignado no es Unicode válido: el glifo quedó afuera.';
      glyphWarnings.push({ index, codepoint: g.codepoint, name: g.name, code: 'invalid-codepoint', message });
      warnings.push(`${g.name || 'Glifo'}: ${message}`);
      return;
    }
    const prev = byCp.get(g.codepoint);
    if (prev != null) {
      replaced.push({ index: prev, byIndex: index, codepoint: g.codepoint, name: glyphs[prev].name });
      warnings.push(`Código duplicado U+${hex(g.codepoint)}: usé el último («${g.name}») en lugar de «${glyphs[prev].name}».`);
    }
    byCp.set(g.codepoint, index);
  });

  const used = [...byCp.values()].map((i) => glyphs[i]);
  const layout: LayoutOptions = {
    commonHeight: commonCanvasHeight(used.map((g) => g.parsed)),
    spaceAdvance: opts.spaceAdvance,
  };
  const heightWarnings = canvasHeightWarnings(used, m).map((w) => ({ ...w, index: byCp.get(w.codepoint)! }));
  glyphWarnings.push(...heightWarnings);
  if (heightWarnings.length) {
    const k = heightWarnings.length;
    warnings.push(`${k} glifo${k === 1 ? ' tiene' : 's tienen'} un lienzo de otro alto: puede${k === 1 ? '' : 'n'} salir de otro tamaño.`);
  }

  const spaceGenerated = !byCp.has(0x20);
  if (spaceGenerated) {
    const parsed: ParsedSVG = { cmds: [], viewBox: { x: 0, y: 0, w: 1, h: 1 }, warnings: [], hasViewBox: false };
    used.unshift({ codepoint: 0x20, name: 'space', parsed });
  }

  // .notdef obligatorio en el índice 0 (caja vacía con avance razonable)
  const notdef = new opentype.Glyph({
    name: '.notdef',
    unicode: 0,
    advanceWidth: Math.round(m.unitsPerEm * 0.5),
    path: new opentype.Path(),
  });
  const seenName = new Set<string>(['.notdef']);
  const built: opentype.Glyph[] = [notdef];
  for (const g of used) {
    // En uso privado se conserva el nombre del archivo (en ASCII); en el resto va el
    // nombre estándar, que es de donde un PDF recupera el texto.
    const isPrivate = /\p{Co}/u.test(String.fromCodePoint(g.codepoint));
    const own = isPrivate ? toAscii(g.name).replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(?=\d)/, '_').slice(0, 50) : '';
    const base = /[A-Za-z0-9]/.test(own) ? own : glyphNameFor(g.codepoint);
    let name = base;
    for (let n = 2; seenName.has(name); n++) name = `${base}.${n}`;
    seenName.add(name);
    built.push(buildGlyph(g, name, m, layout).glyph);
  }

  const family = opts.familyName.trim() || 'MiFuente';
  const style = opts.styleName.trim() || 'Regular';
  const info = parseStyle(style);
  const meta = opts.metadata ?? {};
  const version = /\d+(?:\.\d+)?/.exec(meta.version ?? '')?.[0] ?? '1.0';
  const [major, minor = '0'] = version.split('.');
  const fontOptions = {
    familyName: family,
    styleName: style,
    postScriptName: postScriptName(family, style),
    designer: meta.author?.trim(),
    designerURL: meta.authorURL?.trim(),
    license: meta.license?.trim(),
    licenseURL: meta.licenseURL?.trim(),
    copyright: meta.copyright?.trim(),
    description: meta.description?.trim(),
    version: `Version ${major}.${minor.padEnd(3, '0')}`,
    unitsPerEm: m.unitsPerEm,
    ascender: m.ascender,
    descender: m.descender,
    weightClass: info.weightClass,
    // no se sabe el ángulo real del dibujo: −12° es el habitual y marca la itálica
    italicAngle: info.italic ? -12 : 0,
    fsSelection: (info.italic ? 0x01 : 0) | (info.bold ? 0x20 : 0) || 0x40,
    glyphs: built,
  };
  // los tipos de @types/opentype.js (1.x) declaran estos campos como string
  const font = new opentype.Font(fontOptions as unknown as opentype.FontConstructorOptions);
  // opentype.js marca macStyle.bold con todo peso ≥ 600; tiene que coincidir con
  // fsSelection (sólo Bold). El peso real ya quedó en la tabla OS/2.
  (font as unknown as { weightClass: number }).weightClass = info.bold ? 700 : 400;
  applyNames(font, family, style, info);

  return { font, buffer: font.toArrayBuffer(), warnings, replaced, glyphWarnings, spaceGenerated };
}

// ---------- acentos compuestos ----------

export interface AccentSuggestion extends GlyphInput {
  suggested: true;
  from: [number, number]; // codepoints de la letra y del diacrítico usados
  note: string | null; // algo para revisar a ojo
}

// Diacrítico → codepoints donde puede estar dibujado (suelto o combinante).
const ACCENT_SOURCES: Record<string, number[]> = {
  '\u0301': [0xb4, 0x301],
  '\u0303': [0x2dc, 0x303],
  '\u0308': [0xa8, 0x308],
};

function translateCmds(cmds: Cmd[], k: number, dx: number, dy: number): Cmd[] {
  const X = (v: number) => v * k + dx;
  const Y = (v: number) => v * k + dy;
  return cmds.map((c): Cmd => {
    if (c.type === 'Z') return c;
    if (c.type === 'C') return { type: 'C', x1: X(c.x1), y1: Y(c.y1), x2: X(c.x2), y2: Y(c.y2), x: X(c.x), y: Y(c.y) };
    if (c.type === 'Q') return { type: 'Q', x1: X(c.x1), y1: Y(c.y1), x: X(c.x), y: Y(c.y) };
    return { type: c.type, x: X(c.x), y: Y(c.y) };
  });
}

// Saca el punto de una «i»: los contornos que quedan enteros por encima del palo.
function removeDot(cmds: Cmd[]): Cmd[] | null {
  const parts = splitContours(cmds).map((c) => ({ c, b: cmdsBounds(c) as Bounds }));
  if (parts.length < 2) return null;
  const stem = parts.reduce((a, p) => (p.b.maxY - p.b.minY > a.b.maxY - a.b.minY ? p : a));
  const rest = parts.filter((p) => p.b.maxY > stem.b.minY);
  return rest.length < parts.length ? rest.flatMap((p) => p.c) : null;
}

// Propone á é í ó ú ü ñ (y mayúsculas) con la letra y el diacrítico ya cargados: el
// acento se centra sobre la letra, a una distancia fija. Sólo devuelve los que faltan.
export function composeAccented(glyphs: GlyphInput[], scaleMode: FontMetrics['scaleMode'] = 'canvas'): AccentSuggestion[] {
  const byCp = new Map(glyphs.filter((g) => g.parsed.cmds.length).map((g) => [g.codepoint, g]));
  const out: AccentSuggestion[] = [];
  for (const target of 'áéíóúüñÁÉÍÓÚÜÑ') {
    const cp = target.codePointAt(0)!;
    if (byCp.has(cp)) continue;
    const [letter, mark] = [...target.normalize('NFD')];
    const accent = ACCENT_SOURCES[mark].map((c) => byCp.get(c)).find((g) => g);
    const dotless = letter === 'i' ? byCp.get(0x131) : undefined;
    const base = dotless ?? byCp.get(letter.codePointAt(0)!);
    if (!accent || !base) continue;

    let note: string | null = null;
    let body = base.parsed.cmds;
    if (letter === 'i' && !dotless) {
      const bare = removeDot(body);
      if (bare) body = bare;
      else note = 'No pude separar el punto de la «i»: revisá que no choque con el acento.';
    }
    const vb = base.parsed.viewBox;
    const k = scaleMode === 'common' ? 1 : vb.h / accent.parsed.viewBox.h;
    const b = cmdsBounds(body)!;
    const a = cmdsBounds(accent.parsed.cmds)!;
    const gap = 0.05 * (b.maxY - b.minY);
    const dx = (b.minX + b.maxX) / 2 - ((a.minX + a.maxX) / 2) * k;
    const dy = b.minY - gap - a.maxY * k;
    const { leftBearing, rightBearing, scale, offsetY } = base;
    out.push({
      leftBearing, rightBearing, scale, offsetY,
      codepoint: cp,
      name: glyphNameFor(cp),
      parsed: { cmds: [...body, ...translateCmds(accent.parsed.cmds, k, dx, dy)], viewBox: { ...vb }, warnings: [], hasViewBox: base.parsed.hasViewBox },
      suggested: true,
      from: [base.codepoint, accent.codepoint],
      note,
    });
  }
  return out;
}
