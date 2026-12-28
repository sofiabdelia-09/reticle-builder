// Resuelve el carácter (codepoint) de un glifo a partir del nombre de archivo.
// Convenciones soportadas (en orden de prioridad):
//   1. Un solo carácter:          A.svg, a.svg, 7.svg, ñ.svg  → ese carácter
//   2. Hex explícito:             uni00E9.svg, u1F600.svg      → ese codepoint
//   3. Nombre de glifo conocido:  ampersand.svg, space.svg     → ver GLYPH_NAMES
//   4. Nada de lo anterior        → área de uso privado (U+E000+), asignada afuera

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
  trademark: 0x2122,
};

// Quita la extensión y espacios del nombre de archivo.
export function baseName(file: string): string {
  return file.replace(/\.[^.]+$/, '').trim();
}

// Devuelve el codepoint sugerido o null si hay que caer al área de uso privado.
export function guessCodepoint(file: string): number | null {
  const name = baseName(file);
  if (!name) return null;

  // 1. un único carácter (incluye no-ASCII como ñ, á, €)
  if ([...name].length === 1) return name.codePointAt(0)!;

  // 2. uniXXXX / uXXXX(XX)
  const hex = /^u(?:ni)?([0-9A-Fa-f]{4,6})$/.exec(name);
  if (hex) {
    const cp = parseInt(hex[1], 16);
    if (cp > 0) return cp;
  }

  // 3. nombre de glifo conocido (case-insensitive)
  const known = GLYPH_NAMES[name.toLowerCase()];
  if (known != null) return known;

  return null;
}

// Etiqueta legible de un codepoint: "A  U+0041" o "U+E000".
export function codepointLabel(cp: number): string {
  const hex = cp.toString(16).toUpperCase().padStart(4, '0');
  const printable = cp >= 0x21 && cp !== 0x7f && !(cp >= 0xe000 && cp <= 0xf8ff);
  const ch = printable ? String.fromCodePoint(cp) : cp === 0x20 ? '␠' : '·';
  return `${ch}  U+${hex}`;
}

// Parsea lo que el usuario escribe en la celda editable: un carácter, "U+XXXX",
// "0xXXXX" o hex pelado. Devuelve el codepoint o null si no es válido.
export function parseCodepointInput(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if ([...s].length === 1) return s.codePointAt(0)!;
  const hex = /^(?:u\+?|0x|uni)?([0-9A-Fa-f]{2,6})$/i.exec(s);
  if (hex) {
    const cp = parseInt(hex[1], 16);
    if (cp > 0) return cp;
  }
  return null;
}
