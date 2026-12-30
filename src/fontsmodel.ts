// Estado del Constructor de Fuentes, sin DOM: alta y reemplazo de glifos, revisión de
// la fuente completa y lectura de la sesión guardada. La pantalla está en fonts.ts.
import {
  DEFAULT_METRICS, canvasHeightWarnings, commonCanvasHeight, composeAccented, computeAdvance, isExportable,
  type AccentSuggestion, type GlyphInput, type LayoutOptions,
} from './fontbuild.ts';
import { PROJECT_FORMAT, PROJECT_VERSION, parseFontProject, type FontProject, type ProjectGlyph } from './fontproject.ts';
import { baseName, guessCodepoint, isValidCodepoint } from './glyphmap.ts';
import { RECOMMENDED_GLYPHS, recommendedFileName } from './glyphtemplate.ts';
import { validateGlyphSvg, type GlyphValidation } from './glyphvalidate.ts';
import { parseSVG, parsedToSVG, type ParsedSVG } from './svgpath.ts';

export const SPACE = 0x20;
const PUA_START = 0xe000;

export interface GlyphEntry extends ProjectGlyph {
  id: number;
  parsed: ParsedSVG | null;
}

export interface FontState extends Omit<FontProject, 'glyphs'> {
  glyphs: GlyphEntry[];
}

export function defaultState(): FontState {
  return {
    family: 'Mi Fuente',
    style: 'Regular',
    metrics: { ...DEFAULT_METRICS },
    metadata: {},
    spaceAdvance: undefined,
    sample: 'Hola 123',
    sampleSize: 96,
    glyphs: [],
  };
}

let nextId = 1;
const toEntry = (g: ProjectGlyph): GlyphEntry => ({ ...g, id: nextId++, parsed: parseSVG(g.svgText) });

export function stateFromProject(p: FontProject): FontState {
  // spaceAdvance va explícito: el estado se copia con Object.assign
  return { ...p, spaceAdvance: p.spaceAdvance, glyphs: p.glyphs.map(toEntry) };
}

// Primer código libre en el área de uso privado.
export function nextFreePUA(used: Iterable<number>): number {
  const taken = new Set(used);
  let cp = PUA_START;
  while (taken.has(cp)) cp++;
  return cp;
}

// ---------- sesión ----------

// La sesión es un proyecto .dtfont en localStorage. Las de antes no tenían `format`, y
// podían traer códigos inválidos: esos dibujos pasan a uso privado en vez de perderse.
export function parseSession(text: string | null): { state: FontState; repaired: number } | null {
  if (!text) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.glyphs)) return null;
  if (raw.format === undefined) Object.assign(raw, { format: PROJECT_FORMAT, version: PROJECT_VERSION });

  const glyphs = raw.glyphs.filter((g) => g && typeof g === 'object') as Array<Record<string, unknown>>;
  const valid = (v: unknown): v is number => typeof v === 'number' && isValidCodepoint(v);
  const used = new Set(glyphs.map((g) => g.codepoint).filter(valid));
  let repaired = 0;
  for (const g of glyphs) {
    if (valid(g.codepoint)) continue;
    const cp = nextFreePUA(used);
    used.add(cp);
    g.codepoint = cp;
    g.auto = true;
    repaired++;
  }
  raw.glyphs = glyphs;
  const res = parseFontProject(JSON.stringify(raw));
  return res.ok ? { state: stateFromProject(res.project), repaired } : null;
}

// ---------- alta ----------

export interface ImportSummary {
  added: GlyphEntry[];
  replaced: GlyphEntry[];
  unreadable: string[]; // archivos que no son un SVG legible: no se cargan
}

// Suma archivos. Volver a subir una letra la reemplaza (y conserva sus ajustes de
// espaciado); dos archivos de la misma tanda para el mismo carácter quedan los dos,
// marcados como repetidos. `target` fuerza el carácter, para un archivo suelto en un casillero.
export function importGlyphs(
  state: FontState,
  files: Array<{ name: string; text: string }>,
  target: number | null = null,
): ImportSummary {
  const out: ImportSummary = { added: [], replaced: [], unreadable: [] };
  const before = [...state.glyphs];
  const used = new Set<GlyphEntry>();
  for (const f of files) {
    const parsed = parseSVG(f.text);
    if (!parsed) {
      out.unreadable.push(f.name);
      continue;
    }
    const guess = target ?? guessCodepoint(f.name);
    const free = (g: GlyphEntry): boolean => !used.has(g);
    const byName = target == null ? before.filter((g) => free(g) && g.fileName === f.name) : [];
    const byCode = guess == null ? [] : before.filter((g) => free(g) && g.codepoint === guess);
    // El mismo archivo manda sobre el nombre: respeta un carácter elegido a mano.
    const old = (byName.length ? byName : byCode).pop();
    if (old) {
      // Se reemplaza todo lo que ocupaba ese carácter antes de esta tanda.
      for (const g of before) if (g.codepoint === old.codepoint) used.add(g);
      const entry: GlyphEntry = { ...old, id: nextId++, fileName: f.name, svgText: f.text, parsed, auto: target == null && old.auto };
      state.glyphs = state.glyphs.filter((g) => !(before.includes(g) && g.codepoint === old.codepoint));
      state.glyphs.push(entry);
      out.replaced.push(entry);
      continue;
    }
    const codepoint = guess ?? nextFreePUA(state.glyphs.map((g) => g.codepoint));
    const entry: GlyphEntry = { id: nextId++, fileName: f.name, svgText: f.text, parsed, codepoint, auto: guess == null };
    state.glyphs.push(entry);
    out.added.push(entry);
  }
  return out;
}

export function addComposed(state: FontState, list: AccentSuggestion[]): void {
  for (const s of list) {
    const { leftBearing, rightBearing, scale, offsetY, codepoint } = s;
    state.glyphs.push(
      toEntry({
        leftBearing, rightBearing, scale, offsetY, codepoint,
        fileName: recommendedFileName(codepoint),
        svgText: parsedToSVG(s.parsed),
        auto: false,
      }),
    );
  }
}

// ---------- revisión ----------

export interface GlyphReport {
  level: 'ok' | 'warn' | 'error'; // error = no va a la fuente
  issues: string[];
}

export interface Inspection {
  exported: GlyphEntry[]; // lo que recibe buildFont, en orden (con repetidos gana el último)
  inputs: GlyphInput[]; // los mismos, como entrada de buildFont
  byCode: Map<number, GlyphEntry[]>;
  winner: Map<number, GlyphEntry>; // el dibujo que queda por carácter
  reports: Map<number, GlyphReport>; // por id de glifo
  layout: LayoutOptions; // lo que hay que pasarle a computeAdvance
  suggestions: Map<number, AccentSuggestion>;
  ready: number; // caracteres sin nada para revisar
  review: number;
  missing: number[]; // recomendados sin dibujo
}

const validations = new WeakMap<GlyphEntry, { height: number | null; result: GlyphValidation }>();
function validate(g: GlyphEntry, expectedHeight: number | null): GlyphValidation {
  const hit = validations.get(g);
  if (hit && hit.height === expectedHeight) return hit.result;
  const result = validateGlyphSvg(g.svgText, { expectedHeight });
  validations.set(g, { height: expectedHeight, result });
  return result;
}

const toInput = (g: GlyphEntry): GlyphInput => {
  const { codepoint, leftBearing, rightBearing, scale, offsetY } = g;
  return { codepoint, leftBearing, rightBearing, scale, offsetY, name: baseName(g.fileName), parsed: g.parsed! };
};

export function inspectFont(state: FontState): Inspection {
  const exported = state.glyphs.filter((g) => isExportable({ codepoint: g.codepoint, parsed: g.parsed }));
  const winner = new Map(exported.map((g) => [g.codepoint, g]));
  const used = [...winner.values()];
  const usedInputs = used.map(toInput);
  const commonHeight = commonCanvasHeight(used.map((g) => g.parsed!));
  // El aviso de buildFont dice qué pasa con ese lienzo según el modo de escala.
  const heightNotes = new Map(canvasHeightWarnings(usedInputs, state.metrics).map((w) => [used[w.index].id, w.message]));

  const byCode = new Map<number, GlyphEntry[]>();
  const reports = new Map<number, GlyphReport>();
  for (const g of state.glyphs) {
    const same = byCode.get(g.codepoint);
    if (same) same.push(g);
    else byCode.set(g.codepoint, [g]);

    const v = validate(g, commonHeight);
    const canExport = exported.includes(g);
    const blankSpace = canExport && !g.parsed!.cmds.length; // un espacio vacío está bien
    const issues = v.issues
      .filter((i) => !blankSpace || (i.code !== 'empty' && i.code !== 'no-viewbox' && i.code !== 'canvas-height'))
      .map((i) => {
        if (i.code === 'empty') return 'No tiene ninguna forma con relleno: así no va a la fuente.';
        return i.code === 'canvas-height' || i.code === 'no-viewbox' ? heightNotes.get(g.id) ?? i.message : i.message;
      });
    reports.set(g.id, { level: canExport ? (issues.length ? 'warn' : 'ok') : 'error', issues });
  }

  let ready = 0;
  for (const [cp, list] of byCode) {
    if (list.length === 1 && reports.get(winner.get(cp)?.id ?? -1)?.level === 'ok') ready++;
  }
  const missing = RECOMMENDED_GLYPHS.flatMap((s) => s.glyphs.map((g) => g.codepoint)).filter(
    (cp) => cp !== SPACE && !byCode.has(cp), // el espacio se genera solo
  );
  const suggestions = new Map(
    composeAccented(usedInputs, state.metrics.scaleMode)
      .filter((s) => !byCode.has(s.codepoint))
      .map((s) => [s.codepoint, s]),
  );
  return {
    exported,
    inputs: exported.map(toInput),
    byCode, winner, reports, suggestions, missing, ready,
    review: byCode.size - ready,
    layout: { commonHeight, spaceAdvance: state.spaceAdvance },
  };
}

// Avance y márgenes con los que sale un glifo, tenga o no ajustes propios.
export function effectiveSpacing(g: GlyphEntry, state: FontState, layout: LayoutOptions): { advance: number; left: number; right: number } {
  if (!g.parsed) return { advance: 0, left: 0, right: 0 };
  // Con un margen grande el avance nunca llega al tope de 0, y la resta da el margen real.
  const big = 100000;
  const at = (leftBearing?: number, rightBearing?: number): number =>
    computeAdvance(g.parsed!, state.metrics, { ...layout, adjust: { ...g, leftBearing, rightBearing } });
  const both = at(big, big);
  return {
    advance: at(g.leftBearing, g.rightBearing),
    left: g.leftBearing ?? at(undefined, big) - both + big,
    right: g.rightBearing ?? at(big, undefined) - both + big,
  };
}

// Caracteres del texto que la fuente no tiene, sin repetir.
export function missingInText(text: string, insp: Inspection): number[] {
  const out = new Set<number>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (!/\s/.test(ch) && !insp.winner.has(cp)) out.add(cp);
  }
  return [...out];
}
