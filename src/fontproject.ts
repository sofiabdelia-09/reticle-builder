// Proyecto de fuente en un archivo .dtfont (JSON): guarda los SVG crudos, el carácter
// y los ajustes de cada uno, las métricas y los metadatos. Al leer se valida campo por
// campo: lo que falta o está mal toma el valor por defecto y se avisa.
import { DEFAULT_METRICS, type FontMetadata, type FontMetrics, type GlyphAdjust } from './fontbuild.ts';
import { isValidCodepoint } from './glyphmap.ts';

export const PROJECT_FORMAT = 'dtfont';
export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = '.dtfont';

export interface ProjectGlyph extends GlyphAdjust {
  fileName: string;
  svgText: string;
  codepoint: number;
  auto: boolean; // codepoint asignado automáticamente (uso privado)
}

export interface FontProject {
  family: string;
  style: string;
  metrics: FontMetrics;
  metadata: FontMetadata;
  spaceAdvance?: number;
  sample: string;
  sampleSize: number;
  glyphs: ProjectGlyph[];
}

export type ProjectResult =
  | { ok: true; project: FontProject; warnings: string[] }
  | { ok: false; error: string };

const ADJUST_RANGES: Record<keyof GlyphAdjust, [number, number]> = {
  leftBearing: [-16384, 16384],
  rightBearing: [-16384, 16384],
  scale: [0.01, 100],
  offsetY: [-16384, 16384],
};
const ADJUST_KEYS = Object.keys(ADJUST_RANGES) as Array<keyof GlyphAdjust>;
const META_KEYS: Array<keyof FontMetadata> = [
  'author', 'authorURL', 'license', 'licenseURL', 'version', 'copyright', 'description',
];

export function serializeFontProject(p: FontProject): string {
  // se arma a mano para no guardar campos de más que traigan los objetos de la UI
  const glyphs = p.glyphs.map((g) => {
    const out: ProjectGlyph = { fileName: g.fileName, svgText: g.svgText, codepoint: g.codepoint, auto: g.auto };
    for (const k of ADJUST_KEYS) if (g[k] != null) out[k] = g[k];
    return out;
  });
  const metadata: FontMetadata = {};
  for (const k of META_KEYS) if (p.metadata[k]) metadata[k] = p.metadata[k];
  const { family, style, metrics, spaceAdvance, sample, sampleSize } = p;
  return JSON.stringify(
    { format: PROJECT_FORMAT, version: PROJECT_VERSION, family, style, metrics, metadata, spaceAdvance, sample, sampleSize, glyphs },
    null,
    2,
  );
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseFontProject(text: string): ProjectResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    return { ok: false, error: 'El archivo está dañado o no es un proyecto de fuente.' };
  }
  if (!isObj(raw) || raw.format !== PROJECT_FORMAT) return { ok: false, error: 'El archivo no es un proyecto de fuente (.dtfont).' };
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1) {
    return { ok: false, error: 'El proyecto no indica una versión válida.' };
  }
  if (raw.version > PROJECT_VERSION) return { ok: false, error: 'El proyecto se guardó con una versión más nueva de la herramienta.' };
  if (!Array.isArray(raw.glyphs)) return { ok: false, error: 'El proyecto no tiene la lista de glifos.' };

  const warnings: string[] = [];
  const str = (o: Obj, k: string, label: string, def: string): string => {
    if (typeof o[k] === 'string') return o[k];
    if (o[k] !== undefined) warnings.push(`${label}: valor inválido, usé «${def}».`);
    return def;
  };
  const num = (o: Obj, k: string, label: string, min: number, max: number, def: number): number => {
    const v = o[k];
    if (typeof v === 'number' && v >= min && v <= max) return v;
    if (v !== undefined) warnings.push(`${label}: valor inválido, usé ${def}.`);
    return def;
  };

  const m = isObj(raw.metrics) ? raw.metrics : {};
  const D = DEFAULT_METRICS;
  const metrics: FontMetrics = {
    unitsPerEm: Math.round(num(m, 'unitsPerEm', 'Unidades por em', 16, 16384, D.unitsPerEm)),
    ascender: num(m, 'ascender', 'Ascendente', 1, 16384, D.ascender),
    descender: num(m, 'descender', 'Descendente', -16384, 0, D.descender),
    advanceMode: m.advanceMode === 'content' ? 'content' : 'canvas',
    sidebearing: num(m, 'sidebearing', 'Margen lateral', 0, 16384, D.sidebearing),
  };
  if (m.scaleMode === 'canvas' || m.scaleMode === 'common') metrics.scaleMode = m.scaleMode;

  const metadata: FontMetadata = {};
  if (isObj(raw.metadata)) {
    for (const k of META_KEYS) {
      const v = raw.metadata[k];
      if (typeof v === 'string' && v) metadata[k] = v;
    }
  }

  const glyphs: ProjectGlyph[] = [];
  raw.glyphs.forEach((g: unknown, i) => {
    const label = `Glifo ${i + 1}`;
    if (!isObj(g) || typeof g.svgText !== 'string') {
      warnings.push(`${label}: no tiene SVG, lo salteé.`);
      return;
    }
    if (typeof g.codepoint !== 'number' || !isValidCodepoint(g.codepoint)) {
      warnings.push(`${label}: código de carácter inválido, lo salteé.`);
      return;
    }
    const out: ProjectGlyph = {
      fileName: str(g, 'fileName', label, `glifo-${i + 1}.svg`),
      svgText: g.svgText,
      codepoint: g.codepoint,
      auto: g.auto === true,
    };
    for (const k of ADJUST_KEYS) {
      const v = g[k];
      const [min, max] = ADJUST_RANGES[k];
      if (typeof v === 'number' && v >= min && v <= max) out[k] = v;
      else if (v != null) warnings.push(`${label}: ajuste «${k}» inválido, lo ignoré.`);
    }
    glyphs.push(out);
  });

  const project: FontProject = {
    family: str(raw, 'family', 'Familia', 'Mi Fuente'),
    style: str(raw, 'style', 'Estilo', 'Regular'),
    metrics,
    metadata,
    sample: str(raw, 'sample', 'Texto de muestra', 'Hola 123'),
    sampleSize: num(raw, 'sampleSize', 'Tamaño de muestra', 8, 1000, 96),
    glyphs,
  };
  const space = raw.spaceAdvance;
  if (typeof space === 'number' && space >= 0 && space <= 16384) project.spaceAdvance = space;
  else if (space != null) warnings.push('Avance del espacio: valor inválido, lo ignoré.');
  return { ok: true, project, warnings };
}
