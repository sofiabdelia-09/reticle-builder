import {
  type CMYK,
  type HarmonyType,
  type RGB,
  clamp,
  cmykToRgb,
  formatNumber,
  lightnessLadder,
  normalizeHue,
  rgbToHex,
  sanitizeCmyk,
  sanitizeRgb,
} from './color.ts';

/** L 0..1; a y b aprox. -0,4..0,4. */
export interface OKLab {
  L: number;
  a: number;
  b: number;
}

/** L 0..1; C 0..~0,37 dentro de sRGB; h en grados. */
export interface OKLCH {
  L: number;
  C: number;
  h: number;
}

/** L 0..100; a y b aprox. -128..127. */
export interface Lab {
  L: number;
  a: number;
  b: number;
}

type Vec3 = [number, number, number];
type Mat3 = readonly [Vec3, Vec3, Vec3];

function mul(m: Mat3, [x, y, z]: Vec3): Vec3 {
  return [
    m[0][0] * x + m[0][1] * y + m[0][2] * z,
    m[1][0] * x + m[1][1] * y + m[1][2] * z,
    m[2][0] * x + m[2][1] * y + m[2][2] * z,
  ];
}

// ---------- sRGB ↔ RGB lineal ----------
/** Canales 0..255 → lineales 0..1. */
export function rgbToLinear(rgb: RGB): [number, number, number] {
  const f = (v: number) => {
    const n = v / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  const c = sanitizeRgb(rgb);
  return [f(c.r), f(c.g), f(c.b)];
}

/** Lineales → 0..255 enteros, recortando lo que se salga. */
export function linearToRgb([r, g, b]: [number, number, number]): RGB {
  const f = (v: number) => {
    const n = clamp(v, 0, 1);
    return Math.round((n <= 0.0031308 ? n * 12.92 : 1.055 * n ** (1 / 2.4) - 0.055) * 255);
  };
  return { r: f(r), g: f(g), b: f(b) };
}

// ---------- OKLab / OKLCH (Björn Ottosson) ----------
function linearToOklab([r, g, b]: Vec3): OKLab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function oklabToLinear({ L, a, b }: OKLab): Vec3 {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function oklabToOklch({ L, a, b }: OKLab): OKLCH {
  const C = Math.hypot(a, b);
  // en los grises el tono es ruido numérico
  if (C < 1e-4) return { L, C: 0, h: 0 };
  return { L, C, h: normalizeHue((Math.atan2(b, a) * 180) / Math.PI) };
}

export function oklchToOklab({ L, C, h }: OKLCH): OKLab {
  const rad = (h * Math.PI) / 180;
  return { L, a: C * Math.cos(rad), b: C * Math.sin(rad) };
}

export function rgbToOklab(rgb: RGB): OKLab {
  return linearToOklab(rgbToLinear(rgb));
}

export function rgbToOklch(rgb: RGB): OKLCH {
  return oklabToOklch(rgbToOklab(rgb));
}

// Tolerancia en RGB lineal: menos de medio nivel de 8 bits.
const GAMUT_EPS = 1e-4;

function linearInGamut(lin: Vec3): boolean {
  return lin.every((v) => v >= -GAMUT_EPS && v <= 1 + GAMUT_EPS);
}

export function inSrgbGamut(color: OKLCH): boolean {
  return linearInGamut(oklabToLinear(oklchToOklab(color)));
}

/**
 * OKLCH → sRGB. Si el color no entra en sRGB se le baja el croma hasta que
 * entre, conservando luminosidad y tono (recortar canales los correría).
 */
export function oklchToRgb(color: OKLCH): RGB {
  const L = Number.isNaN(color.L) ? 0 : clamp(color.L, 0, 1);
  const C = Number.isFinite(color.C) ? Math.max(0, color.C) : 0;
  const h = normalizeHue(color.h);
  if (L <= 0) return { r: 0, g: 0, b: 0 };
  if (L >= 1) return { r: 255, g: 255, b: 255 };
  const linear = (chroma: number) => oklabToLinear(oklchToOklab({ L, C: chroma, h }));
  const direct = linear(C);
  if (linearInGamut(direct)) return linearToRgb(direct);
  let lo = 0;
  let hi = C;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (linearInGamut(linear(mid))) lo = mid;
    else hi = mid;
  }
  return linearToRgb(linear(lo));
}

export function oklabToRgb(color: OKLab): RGB {
  return oklchToRgb(oklabToOklch(color));
}

/** Distancia perceptual (euclídea en OKLab). ~0,02 es apenas distinguible. */
export function deltaE(a: RGB, b: RGB): number {
  const p = rgbToOklab(a);
  const q = rgbToOklab(b);
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
}

// ---------- CIE Lab ----------
const RGB_TO_XYZ: Mat3 = [
  [0.4123907993, 0.3575843394, 0.1804807884],
  [0.2126390059, 0.7151686788, 0.0721923154],
  [0.0193308187, 0.1191947798, 0.9505321522],
];
const XYZ_TO_RGB: Mat3 = [
  [3.2409699419, -1.5373831776, -0.4986107603],
  [-0.9692436363, 1.8759675015, 0.0415550574],
  [0.0556300797, -0.2039769589, 1.0569715142],
];
// Adaptación cromática de Bradford
const D65_TO_D50: Mat3 = [
  [1.0479297925, 0.0229468706, -0.0501922663],
  [0.0296278088, 0.9904344268, -0.0170737991],
  [-0.0092430406, 0.0150551915, 0.7518742814],
];
const D50_TO_D65: Mat3 = [
  [0.9554734215, -0.0230984549, 0.0632592432],
  [-0.0283697093, 1.0099953981, 0.0210414412],
  [0.0123140149, -0.0205076493, 1.3303659262],
];

/** D65 es el blanco de sRGB; D50 es el que usan `lab()` de CSS y Photoshop. */
export type WhitePoint = 'D65' | 'D50';
const WHITE: Record<WhitePoint, Vec3> = {
  D65: [0.9504559271, 1, 1.0890577508],
  D50: [0.9642956764, 1, 0.8251046025],
};

const LAB_E = 216 / 24389;
const LAB_K = 24389 / 27;

export function rgbToLab(rgb: RGB, white: WhitePoint = 'D65'): Lab {
  let xyz = mul(RGB_TO_XYZ, rgbToLinear(rgb));
  if (white === 'D50') xyz = mul(D65_TO_D50, xyz);
  const f = (i: number) => {
    const t = xyz[i] / WHITE[white][i];
    return t > LAB_E ? Math.cbrt(t) : (LAB_K * t + 16) / 116;
  };
  const [fx, fy, fz] = [f(0), f(1), f(2)];
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

export function labToRgb(lab: Lab, white: WhitePoint = 'D65'): RGB {
  const num = (v: number) => (Number.isFinite(v) ? v : 0);
  const fy = (clamp(num(lab.L), 0, 100) + 16) / 116;
  const inv = (t: number) => (t ** 3 > LAB_E ? t ** 3 : (116 * t - 16) / LAB_K);
  const w = WHITE[white];
  let xyz: Vec3 = [
    inv(fy + num(lab.a) / 500) * w[0],
    inv(fy) * w[1],
    inv(fy - num(lab.b) / 200) * w[2],
  ];
  if (white === 'D50') xyz = mul(D50_TO_D65, xyz);
  const lin = mul(XYZ_TO_RGB, xyz);
  return linearInGamut(lin) ? linearToRgb(lin) : oklabToRgb(linearToOklab(lin));
}

// ---------- Texto para copiar ----------
export function formatOklch(rgb: RGB): string {
  const { L, C, h } = rgbToOklch(rgb);
  const hue = normalizeHue(Number(h.toFixed(2)));
  return `oklch(${formatNumber(L, 4)} ${formatNumber(C, 4)} ${formatNumber(hue, 2)})`;
}

/** Sintaxis `lab()` de CSS, que por norma es D50. */
export function formatLab(rgb: RGB): string {
  const { L, a, b } = rgbToLab(rgb, 'D50');
  return `lab(${formatNumber(L, 2)} ${formatNumber(a, 2)} ${formatNumber(b, 2)})`;
}

// ---------- Armonías perceptuales ----------
const HUE_OFFSETS: Record<Exclude<HarmonyType, 'mono'>, number[]> = {
  complementario: [0, 180],
  analogo: [-30, 0, 30],
  triada: [0, 120, 240],
  split: [0, 150, 210],
  tetrada: [0, 90, 180, 270],
};

/**
 * Como `harmony()`, pero gira el tono en OKLCH: todas las muestras quedan con
 * la misma luminosidad percibida (en HSL un amarillo y un azul con igual L se
 * ven muy distintos). El color base sale siempre exacto.
 */
export function harmonyOklch(rgb: RGB, type: HarmonyType): string[] {
  const { L, C, h } = rgbToOklch(rgb);
  const hex = (c: RGB) => rgbToHex(c.r, c.g, c.b).toUpperCase();
  if (type === 'mono') {
    return lightnessLadder(L, 0.13, 0.2, 0.97).map((l) =>
      hex(l === L ? rgb : oklchToRgb({ L: l, C, h })),
    );
  }
  return HUE_OFFSETS[type].map((d) => hex(d === 0 ? rgb : oklchToRgb({ L, C, h: h + d })));
}

// ---------- Avisos de impresión ----------
export const MAX_TOTAL_INK = 300;

/** Suma de tintas en %, 0..400. */
export function totalInk(cmyk: CMYK): number {
  const { c, m, y, k } = sanitizeCmyk(cmyk);
  return c + m + y + k;
}

export interface InkWarning {
  kind: 'tinta' | 'saturado';
  message: string;
}

/**
 * Aviso orientativo para imprimir. Sin perfil ICC no se puede afirmar que un
 * color esté fuera de gama, así que el texto no lo hace. Pasar el CMYK que
 * tipeó el usuario: el derivado de un RGB nunca llega a 300 %.
 */
export function inkWarning(cmyk: CMYK): InkWarning | null {
  const ink = totalInk(cmyk);
  if (ink > MAX_TOTAL_INK) {
    return {
      kind: 'tinta',
      message: `Tinta total ${formatNumber(ink, 0)} %: por encima de ${MAX_TOTAL_INK} % suele traer problemas de secado. Consultá el límite con tu imprenta.`,
    };
  }
  const { C, h } = rgbToOklch(cmykToRgb(cmyk.c, cmyk.m, cmyk.y, cmyk.k));
  // verdes, cianes, azules y violetas de pantalla son los que más se apagan
  const limit = h >= 120 && h <= 330 ? 0.15 : 0.2;
  if (C < limit) return null;
  return {
    kind: 'saturado',
    message:
      'Color muy saturado: impreso puede verse más apagado que en pantalla. Es una estimación; pedí una prueba de color.',
  };
}
