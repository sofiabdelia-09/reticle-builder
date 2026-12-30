import {
  type RGB,
  cmykToRgb,
  formatCmyk,
  formatHex,
  formatHsl,
  formatNumber,
  formatRgb,
  hexToRgb,
  hslToRgb,
  rgbToHex,
  sanitizeRgb,
} from './color.ts';
import {
  type OKLab,
  formatLab,
  formatOklch,
  labToRgb,
  oklchToRgb,
  rgbToOklab,
} from './colorspaces.ts';

export type ColorFormat = 'hex' | 'rgb' | 'hsl' | 'cmyk' | 'oklch' | 'lab' | 'name';

export interface ParsedColor {
  rgb: RGB; // enteros 0..255
  alpha: number; // 0..1
  format: ColorFormat;
}

const CSS_TABLE =
  'aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc ' +
  'bisque ffe4c4 black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a ' +
  'burlywood deb887 cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 ' +
  'cornflowerblue 6495ed cornsilk fff8dc crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b ' +
  'darkgoldenrod b8860b darkgray a9a9a9 darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b ' +
  'darkmagenta 8b008b darkolivegreen 556b2f darkorange ff8c00 darkorchid 9932cc darkred 8b0000 ' +
  'darksalmon e9967a darkseagreen 8fbc8f darkslateblue 483d8b darkslategray 2f4f4f ' +
  'darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 deeppink ff1493 deepskyblue 00bfff ' +
  'dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 floralwhite fffaf0 ' +
  'forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 goldenrod daa520 ' +
  'gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 ' +
  'indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 ' +
  'lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff ' +
  'lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 ' +
  'lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 ' +
  'lightslategrey 778899 lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 ' +
  'linen faf0e6 magenta ff00ff maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd ' +
  'mediumorchid ba55d3 mediumpurple 9370db mediumseagreen 3cb371 mediumslateblue 7b68ee ' +
  'mediumspringgreen 00fa9a mediumturquoise 48d1cc mediumvioletred c71585 midnightblue 191970 ' +
  'mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 navajowhite ffdead navy 000080 oldlace fdf5e6 ' +
  'olive 808000 olivedrab 6b8e23 orange ffa500 orangered ff4500 orchid da70d6 palegoldenrod eee8aa ' +
  'palegreen 98fb98 paleturquoise afeeee palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 ' +
  'peru cd853f pink ffc0cb plum dda0dd powderblue b0e0e6 purple 800080 rebeccapurple 663399 ' +
  'red ff0000 rosybrown bc8f8f royalblue 4169e1 saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 ' +
  'seagreen 2e8b57 seashell fff5ee sienna a0522d silver c0c0c0 skyblue 87ceeb slateblue 6a5acd ' +
  'slategray 708090 slategrey 708090 snow fffafa springgreen 00ff7f steelblue 4682b4 tan d2b48c ' +
  'teal 008080 thistle d8bfd8 tomato ff6347 turquoise 40e0d0 violet ee82ee wheat f5deb3 ' +
  'white ffffff whitesmoke f5f5f5 yellow ffff00 yellowgreen 9acd32';

/** Los 148 nombres de color de CSS → `#rrggbb`. */
export const CSS_COLORS: ReadonlyMap<string, string> = new Map(
  [...CSS_TABLE.matchAll(/([a-z]+) ([0-9a-f]{6})/g)].map((m) => [m[1], `#${m[2]}`]),
);

// ---------- Lectura ----------
interface Token {
  value: number;
  unit: string; // '' | '%' | 'deg' | 'rad' | 'grad' | 'turn'
}

function parseToken(text: string): Token | null {
  if (text === 'none') return { value: 0, unit: '' };
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg|rad|grad|turn)?$/.exec(text);
  return m ? { value: Number(m[1]), unit: m[2] ?? '' } : null;
}

/** Número o porcentaje; `full` es lo que vale el 100 %. */
function amount(t: Token, full: number): number | null {
  if (t.unit === '%') return (t.value / 100) * full;
  return t.unit === '' ? t.value : null;
}

const DEGREES: Record<string, number> = { '': 1, deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

function angle(t: Token): number | null {
  return t.unit === '%' ? null : t.value * DEGREES[t.unit];
}

function parseHex(text: string): ParsedColor | null {
  const m = /^(?:#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|([0-9a-f]{6}))$/.exec(text);
  if (!m) return null;
  let digits = m[1] ?? m[2];
  if (digits.length <= 4) digits = digits.replace(/./g, '$&$&');
  const alpha = digits.length === 8 ? parseInt(digits.slice(6), 16) / 255 : 1;
  return { rgb: hexToRgb(digits.slice(0, 6)), alpha, format: 'hex' };
}

function parseFunction(name: string, body: string): ParsedColor | null {
  const halves = body.split('/');
  if (halves.length > 2) return null;
  const main = halves[0].trim();
  const parts = main.includes(',') ? main.split(',').map((p) => p.trim()) : main.split(/\s+/);
  const channels = name === 'cmyk' || name === 'device-cmyk' ? 4 : 3;
  let alphaText: string | undefined = halves[1]?.trim();
  // sintaxis vieja: el alfa es un cuarto valor separado por coma
  const legacy = /^(rgb|hsl)a?$/.test(name) && main.includes(',');
  if (alphaText === undefined && legacy && parts.length === 4) alphaText = parts.pop();
  if (parts.length !== channels) return null;

  let alpha = 1;
  if (alphaText !== undefined) {
    const t = parseToken(alphaText);
    const v = t && amount(t, 1);
    if (v === null) return null;
    alpha = Math.min(1, Math.max(0, v));
  }

  const tokens: Token[] = [];
  for (const p of parts) {
    const t = parseToken(p);
    if (!t) return null;
    tokens.push(t);
  }
  const all = (values: (number | null)[]): number[] | null =>
    values.some((v) => v === null) ? null : (values as number[]);

  switch (name) {
    case 'rgb':
    case 'rgba': {
      const v = all(tokens.map((t) => amount(t, 255)));
      if (!v) return null;
      const c = sanitizeRgb({ r: v[0], g: v[1], b: v[2] });
      const rgb = { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) };
      return { rgb, alpha, format: 'rgb' };
    }
    case 'hsl':
    case 'hsla': {
      const v = all([angle(tokens[0]), amount(tokens[1], 100), amount(tokens[2], 100)]);
      return v && { rgb: hslToRgb(v[0], v[1], v[2]), alpha, format: 'hsl' };
    }
    case 'cmyk':
    case 'device-cmyk': {
      // en CSS los números sin % de device-cmyk() van de 0 a 1
      const k = name === 'cmyk' ? 1 : 100;
      const v = all(tokens.map((t) => (t.unit === '%' ? t.value : t.unit === '' ? t.value * k : null)));
      return v && { rgb: cmykToRgb(v[0], v[1], v[2], v[3]), alpha, format: 'cmyk' };
    }
    case 'oklch': {
      const v = all([amount(tokens[0], 1), amount(tokens[1], 0.4), angle(tokens[2])]);
      return v && { rgb: oklchToRgb({ L: v[0], C: v[1], h: v[2] }), alpha, format: 'oklch' };
    }
    case 'lab': {
      const v = all([amount(tokens[0], 100), amount(tokens[1], 125), amount(tokens[2], 125)]);
      // lab() de CSS y los valores Lab de Photoshop son D50
      return v && { rgb: labToRgb({ L: v[0], a: v[1], b: v[2] }, 'D50'), alpha, format: 'lab' };
    }
    default:
      return null;
  }
}

/**
 * Interpreta un color escrito o pegado en cualquiera de los formatos
 * habituales. Devuelve `null` si no lo reconoce. Los canales fuera de rango se
 * acotan; lo que no entra en sRGB se lleva al color más parecido que sí entra.
 */
export function parseColor(text: string): ParsedColor | null {
  const t = text.trim().toLowerCase().replace(/\s*;$/, '');
  const named = CSS_COLORS.get(t);
  if (named) return { rgb: hexToRgb(named), alpha: 1, format: 'name' };
  const hex = parseHex(t);
  if (hex) return hex;
  const fn = /^([a-z-]+)\(\s*([^()]*?)\s*\)$/.exec(t);
  if (fn) return parseFunction(fn[1], fn[2]);
  const loose = /^(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})$/.exec(t);
  if (loose) {
    const [r, g, b] = loose.slice(1).map(Number);
    if (Math.max(r, g, b) <= 255) return { rgb: { r, g, b }, alpha: 1, format: 'rgb' };
  }
  return null;
}

// ---------- Escritura ----------
/** Con `alpha` < 1 lo incluye. `name` cae en HEX si el color no tiene nombre CSS exacto. */
export function formatColor(rgb: RGB, format: ColorFormat, alpha = 1): string {
  const opaque = !(alpha < 1);
  const a = formatNumber(Math.max(0, alpha), 3);
  switch (format) {
    case 'rgb':
      return opaque ? formatRgb(rgb) : formatRgb(rgb).replace('rgb(', 'rgba(').replace(')', `, ${a})`);
    case 'hsl':
      return opaque ? formatHsl(rgb) : formatHsl(rgb).replace('hsl(', 'hsla(').replace(')', `, ${a})`);
    case 'cmyk':
      return formatCmyk(rgb); // sin alfa: la tinta no es transparente
    case 'oklch':
      return opaque ? formatOklch(rgb) : formatOklch(rgb).replace(')', ` / ${a})`);
    case 'lab':
      return opaque ? formatLab(rgb) : formatLab(rgb).replace(')', ` / ${a})`);
    case 'name':
      if (opaque) {
        const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
        for (const [name, value] of CSS_COLORS) if (value === hex) return name;
      }
      return formatColor(rgb, 'hex', alpha);
    case 'hex': {
      if (opaque) return formatHex(rgb);
      const aa = Math.round(Math.max(0, alpha) * 255).toString(16).padStart(2, '0');
      return formatHex(rgb) + aa.toUpperCase();
    }
  }
}

// ---------- Nombre aproximado en español ----------
const SPANISH_NAMES: [string, string][] = [
  ['Negro', '000000'], ['Gris carbón', '2b2d30'], ['Gris oscuro', '4d4d4d'], ['Gris', '808080'],
  ['Gris medio', 'a3a3a3'], ['Gris claro', 'c8c8c8'], ['Gris perla', 'e3e3e3'], ['Blanco', 'ffffff'],
  ['Gris azulado', '708090'], ['Pizarra', '3b4754'], ['Gris topo', '8b7f77'],
  ['Blanco hueso', 'f5f1e6'], ['Marfil', 'fffff0'], ['Crema', 'fff3d1'], ['Beige', 'e8dcc0'],
  ['Arena', 'd9c29a'], ['Rojo', 'ff0000'], ['Rojo carmín', 'd01733'], ['Rojo ladrillo', 'b04030'],
  ['Rojo oscuro', '8b0000'], ['Bordó', '6d1427'], ['Granate', '4a0d16'], ['Bermellón', 'e8432a'],
  ['Coral', 'ff7f50'], ['Salmón', 'fa8c7a'], ['Terracota', 'c4623f'], ['Naranja', 'ff8c00'],
  ['Naranja intenso', 'ff5a00'], ['Mandarina', 'ffa040'], ['Durazno', 'ffc9a3'], ['Ámbar', 'ffbf00'],
  ['Amarillo', 'ffff00'], ['Amarillo oro', 'ffd700'], ['Amarillo limón', 'eaf02c'],
  ['Amarillo pastel', 'fff79a'], ['Mostaza', 'd4a017'], ['Ocre', 'b8812c'], ['Caqui', 'b5ab72'],
  ['Marrón', '7b4a21'], ['Marrón claro', 'a87848'], ['Chocolate', '4e2a14'], ['Café', '6b4a36'],
  ['Marrón muy oscuro', '2a1a10'], ['Verde', '008f2a'], ['Verde flúor', '00ff00'],
  ['Verde lima', 'a4e22a'], ['Verde manzana', '7bbf3a'], ['Verde pasto', '3f9b34'],
  ['Verde bosque', '1f5c2e'], ['Verde inglés', '0f3b26'], ['Verde oliva', '6f7a28'],
  ['Verde militar', '4b5230'], ['Verde musgo', '8a9a5b'], ['Verde salvia', 'a3b59a'],
  ['Verde pastel', 'b4e8b0'], ['Verde menta', '98f0c8'], ['Verde esmeralda', '1fae70'],
  ['Verde agua', '7fd8c4'], ['Verde azulado', '1abc9c'], ['Verde petróleo', '0f5257'],
  ['Turquesa', '30d5c8'], ['Azul verdoso', '008080'], ['Cian', '00ffff'], ['Celeste', '87ceeb'],
  ['Celeste pastel', 'c4e4f5'], ['Celeste intenso', '2eb0f0'], ['Azul', '0050d8'],
  ['Azul eléctrico', '0000ff'], ['Azul francia', '3171d8'], ['Azul acero', '4a7ba6'],
  ['Azul lavanda', '8fa8e8'], ['Azul marino', '0a1f5c'], ['Azul noche', '0d1326'],
  ['Azul petróleo', '1f4e68'], ['Añil', '3a1fa0'], ['Violeta', '7a2be0'], ['Violeta oscuro', '3d1259'],
  ['Púrpura', '800080'], ['Lavanda', 'dcd4f7'], ['Lila', 'c49fdc'], ['Malva', '9c7a9c'],
  ['Berenjena', '45203f'], ['Magenta', 'ff00ff'], ['Fucsia', 'e6148c'], ['Orquídea', 'd46ad0'],
  ['Ciruela', '7a2b57'], ['Frambuesa', 'b81d55'], ['Rosa', 'ff9ec0'], ['Rosa chicle', 'ff66b0'],
  ['Rosa pastel', 'fbd9e2'], ['Rosa viejo', 'c98a92'],
];

let nameTable: { name: string; lab: OKLab }[] | null = null;

/** Nombre en español del color de la tabla más parecido (distancia en OKLab). */
export function nearestColorName(rgb: RGB): string {
  nameTable ??= SPANISH_NAMES.map(([name, hex]) => ({ name, lab: rgbToOklab(hexToRgb(hex)) }));
  const c = rgbToOklab(rgb);
  let best = '';
  let bestDist = Infinity;
  for (const { name, lab } of nameTable) {
    const d = Math.hypot(c.L - lab.L, c.a - lab.a, c.b - lab.b);
    if (d < bestDist) {
      bestDist = d;
      best = name;
    }
  }
  return best;
}
