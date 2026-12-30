// Resuelve el carácter (codepoint) de un glifo a partir del nombre de archivo.
// Convenciones soportadas (en orden de prioridad):
//   1. Un solo carácter:          A.svg, a.svg, 7.svg, ñ.svg  → ese carácter
//   2. Hex explícito:             uni00E9.svg, u1F600.svg      → ese codepoint
//   3. Nombre de glifo Adobe:     ampersand.svg, ntilde.svg, Ntilde.svg, Udieresis.svg
//      (en las letras manda la mayúscula inicial; en los signos no importa)
//   4. Letra + sufijo de caja:    a_mayus.svg, ntilde-upper.svg, A_minus.svg
//      (en macOS y Windows A.svg y a.svg no pueden convivir en una carpeta)
//   5. Nada de lo anterior        → área de uso privado (U+E000+), asignada afuera
// Antes de 2-4 se descartan los sufijos de copia: " copy", " copia 2", " (1)", "-01".
// Los nombres se normalizan a NFC: macOS entrega "ñ" como n + tilde combinante.

// Nombres de glifo → carácter, para signos/puntuación cuyo símbolo no sirve como
// nombre de archivo. Subconjunto práctico de los nombres estándar (AGLFN).
const GLYPH_NAMES: Record<string, number> = {
  space: 0x20,
  exclam: 0x21,
  quotedbl: 0x22,
  numbersign: 0x23,
  dollar: 0x24,
  percent: 0x25,
  ampersand: 0x26,
  quotesingle: 0x27,
  parenleft: 0x28,
  parenright: 0x29,
  asterisk: 0x2a,
  plus: 0x2b,
  comma: 0x2c,
  hyphen: 0x2d,
  minus: 0x2d,
  period: 0x2e,
  slash: 0x2f,
  zero: 0x30,
  one: 0x31,
  two: 0x32,
  three: 0x33,
  four: 0x34,
  five: 0x35,
  six: 0x36,
  seven: 0x37,
  eight: 0x38,
  nine: 0x39,
  colon: 0x3a,
  semicolon: 0x3b,
  less: 0x3c,
  equal: 0x3d,
  greater: 0x3e,
  question: 0x3f,
  at: 0x40,
  bracketleft: 0x5b,
  backslash: 0x5c,
  bracketright: 0x5d,
  asciicircum: 0x5e,
  underscore: 0x5f,
  grave: 0x60,
  braceleft: 0x7b,
  bar: 0x7c,
  braceright: 0x7d,
  asciitilde: 0x7e,
  exclamdown: 0xa1,
  cent: 0xa2,
  sterling: 0xa3,
  currency: 0xa4,
  yen: 0xa5,
  section: 0xa7,
  copyright: 0xa9,
  guillemotleft: 0xab,
  registered: 0xae,
  degree: 0xb0,
  plusminus: 0xb1,
  periodcentered: 0xb7,
  guillemotright: 0xbb,
  questiondown: 0xbf,
  multiply: 0xd7,
  divide: 0xf7,
  endash: 0x2013,
  emdash: 0x2014,
  quoteleft: 0x2018,
  quoteright: 0x2019,
  quotedblleft: 0x201c,
  quotedblright: 0x201d,
  dagger: 0x2020,
  bullet: 0x2022,
  ellipsis: 0x2026,
  euro: 0x20ac,
  Euro: 0x20ac,
  trademark: 0x2122,
  // diacríticos sueltos
  acute: 0xb4,
  dieresis: 0xa8,
  cedilla: 0xb8,
  macron: 0xaf,
  circumflex: 0x2c6,
  caron: 0x2c7,
  breve: 0x2d8,
  dotaccent: 0x2d9,
  ring: 0x2da,
  ogonek: 0x2db,
  tilde: 0x2dc,
  hungarumlaut: 0x2dd,
  // más signos
  brokenbar: 0xa6,
  ordfeminine: 0xaa,
  logicalnot: 0xac,
  twosuperior: 0xb2,
  threesuperior: 0xb3,
  mu: 0xb5,
  paragraph: 0xb6,
  onesuperior: 0xb9,
  ordmasculine: 0xba,
  onequarter: 0xbc,
  onehalf: 0xbd,
  threequarters: 0xbe,
  quotesinglbase: 0x201a,
  quotedblbase: 0x201e,
  daggerdbl: 0x2021,
  perthousand: 0x2030,
  guilsinglleft: 0x2039,
  guilsinglright: 0x203a,
  // letras sin descomposición (con par mayúscula/minúscula)
  AE: 0xc6,
  ae: 0xe6,
  OE: 0x152,
  oe: 0x153,
  Oslash: 0xd8,
  oslash: 0xf8,
  Eth: 0xd0,
  eth: 0xf0,
  Thorn: 0xde,
  thorn: 0xfe,
  Lslash: 0x141,
  lslash: 0x142,
  germandbls: 0xdf,
  dotlessi: 0x131,
};

// Diacríticos combinantes: con ellos se arman los nombres tipo `aacute`, `Ntilde`.
const MARKS: Record<string, string> = {
  acute: '\u0301',
  grave: '\u0300',
  circumflex: '\u0302',
  tilde: '\u0303',
  dieresis: '\u0308',
  ring: '\u030a',
  cedilla: '\u0327',
  caron: '\u030c',
  macron: '\u0304',
  breve: '\u0306',
  ogonek: '\u0328',
  dotaccent: '\u0307',
  hungarumlaut: '\u030b',
};
const ACCENTED_RE = new RegExp(`^([a-z])(${Object.keys(MARKS).join('|')})$`, 'i');

// Signos por nombre en minúsculas (para que `Ampersand.svg` también funcione).
const LOWER_NAMES = new Map(Object.entries(GLYPH_NAMES).map(([k, v]) => [k.toLowerCase(), v]));

// ¿Es un codepoint que se puede asignar a un glifo? Deja afuera el 0, los
// surrogates, los no-caracteres U+xxFFFE/FFFF y lo que pasa de U+10FFFF.
export function isValidCodepoint(cp: number): boolean {
  return (
    Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) && (cp & 0xfffe) !== 0xfffe
  );
}

const validOrNull = (cp: number): number | null => (isValidCodepoint(cp) ? cp : null);

// Codepoint de una cadena de un solo carácter; null si tiene más de uno.
function singleChar(s: string): number | null {
  return [...s].length === 1 ? validOrNull(s.codePointAt(0)!) : null;
}

// Quita la extensión y espacios del nombre de archivo.
export function baseName(file: string): string {
  return file.replace(/\.[^.]+$/, '').trim();
}

// Quita los sufijos que agregan el sistema o el programa al duplicar o exportar.
function stripCopySuffix(name: string): string {
  let out = name;
  for (;;) {
    const next = out
      .replace(/(?:\s+-)?[\s_-]+cop(?:y|ia)(?:[\s_-]*\(?\d+\)?)?$/i, '')
      .replace(/\s*\(\d+\)$/, '')
      .replace(/[\s_-]+0\d{1,2}$/, '');
    if (!next || next === out) return out;
    out = next;
  }
}

function lookupName(name: string): number | null {
  const accented = ACCENTED_RE.exec(name);
  if (accented) {
    const cp = singleChar((accented[1] + MARKS[accented[2].toLowerCase()]).normalize('NFC'));
    if (cp != null) return cp;
  }
  if (Object.prototype.hasOwnProperty.call(GLYPH_NAMES, name)) return GLYPH_NAMES[name];
  const cp = LOWER_NAMES.get(name.toLowerCase());
  if (cp == null) return null;
  // pares como ae/AE: manda la inicial
  const ch = String.fromCodePoint(cp);
  const cased = /^[A-Z]/.test(name) ? ch.toUpperCase() : ch.toLowerCase();
  return /\p{L}/u.test(ch) ? singleChar(cased) ?? cp : cp;
}

const CASE_SUFFIX_RE =
  /^(.+?)[\s_-]+(?:(may[uú]s(?:cula)?s?|upper(?:case)?)|min[uú]s(?:cula)?s?|lower(?:case)?)$/i;

// Devuelve el codepoint sugerido o null si hay que caer al área de uso privado.
export function guessCodepoint(file: string): number | null {
  const raw = baseName(file.normalize('NFC'));
  if (!raw) return null;

  // 1. un único carácter (incluye no-ASCII como ñ, á, €)
  const direct = singleChar(raw);
  if (direct != null) return direct;
  const name = stripCopySuffix(raw);
  const single = singleChar(name);
  if (single != null) return single;

  // 2. uniXXXX / uXXXX(XX)
  const hex = /^u(?:ni|\+)?([0-9A-Fa-f]{4,6})$/.exec(name);
  if (hex) return validOrNull(parseInt(hex[1], 16));

  // 3. nombre de glifo conocido
  const known = lookupName(name);
  if (known != null) return known;

  // 4. letra + sufijo de caja (sólo si la base es una letra con mayúscula/minúscula)
  const suffixed = CASE_SUFFIX_RE.exec(name);
  if (suffixed) {
    const base = singleChar(suffixed[1]) ?? lookupName(suffixed[1]);
    if (base != null) {
      const ch = String.fromCodePoint(base);
      if (ch.toUpperCase() !== ch.toLowerCase()) return singleChar(suffixed[2] ? ch.toUpperCase() : ch.toLowerCase());
    }
  }
  return null;
}

const hexOf = (cp: number) => cp.toString(16).toUpperCase().padStart(4, '0');

// Nombre estándar de glifo (AGL) para un codepoint: "A", "ntilde", "uni0416".
export function glyphNameFor(cp: number): string {
  const ch = isValidCodepoint(cp) ? String.fromCodePoint(cp) : '';
  if (/^[A-Za-z]$/.test(ch)) return ch;
  for (const [name, value] of Object.entries(GLYPH_NAMES)) if (value === cp) return name;
  const parts = [...ch.normalize('NFD')];
  if (parts.length === 2 && /[A-Za-z]/.test(parts[0])) {
    for (const [name, mark] of Object.entries(MARKS)) if (mark === parts[1]) return parts[0] + name;
  }
  return cp > 0xffff ? `u${hexOf(cp)}` : `uni${hexOf(cp)}`;
}

// Etiqueta legible de un codepoint: "A  U+0041" o "U+E000". Nunca lanza.
export function codepointLabel(cp: number): string {
  if (!isValidCodepoint(cp)) return '·  inválido';
  const ch = String.fromCodePoint(cp);
  // sin dibujo propio: controles, uso privado, espacios, sin asignar
  const printable = !/[\p{C}\p{Z}]/u.test(ch);
  return `${printable ? ch : cp === 0x20 ? '␠' : '·'}  U+${hexOf(cp)}`;
}

export interface CodepointInput {
  codepoint: number | null;
  message: string | null; // por qué no se aceptó (para mostrar en la UI)
}

// Interpreta lo que se escribe en la celda editable. Regla:
//   - un carácter suelto es ese carácter ("7" es el siete, "ñ" la eñe);
//   - hexadecimal con prefijo: "U+E9", "uni00E9", "0xE9", "u00E9";
//   - hexadecimal sin prefijo sólo con 4 a 6 dígitos: "00E9", "1F600".
// "AB" o "10" son ambiguos y se rechazan con un mensaje.
export function readCodepointInput(raw: string): CodepointInput {
  const s = raw.trim().normalize('NFC');
  if (!s) return { codepoint: null, message: 'Escribí un carácter o un código como U+00E9.' };
  const single = singleChar(s);
  if (single != null) return { codepoint: single, message: null };
  const hex = /^(?:(?:u\+|uni|0x)([0-9a-f]+)|u?([0-9a-f]{4,6}))$/i.exec(s);
  if (hex) {
    const cp = validOrNull(parseInt(hex[1] ?? hex[2], 16));
    return cp != null
      ? { codepoint: cp, message: null }
      : { codepoint: null, message: `«${s}» no es un código Unicode válido (van de U+0001 a U+10FFFF).` };
  }
  if (/^[0-9a-f]{2,3}$/i.test(s)) {
    return { codepoint: null, message: `«${s}» es ambiguo: escribí un solo carácter o el código completo, U+${s.toUpperCase().padStart(4, '0')}.` };
  }
  return { codepoint: null, message: `«${s}» no es un solo carácter ni un código como U+00E9.` };
}

// Igual que readCodepointInput, pero sólo el codepoint (null si no es válido).
export function parseCodepointInput(raw: string): number | null {
  return readCodepointInput(raw).codepoint;
}
