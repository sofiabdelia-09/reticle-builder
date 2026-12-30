export interface RGB {
  r: number; // 0..255
  g: number;
  b: number;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

// ---------- Saneo de entradas ----------
// Todas las conversiones pasan por acá: los campos de la UI dejan tipear
// cualquier número y un canal fuera de rango producía colores disparatados.

/** Acota a [0, max]; NaN → 0. */
function channel(n: number, max: number): number {
  return Number.isNaN(n) ? 0 : clamp(n, 0, max);
}

/** Lleva un ángulo a [0, 360); lo que no es finito → 0. */
export function normalizeHue(h: number): number {
  if (!Number.isFinite(h)) return 0;
  if (h >= 0 && h < 360) return h; // sin ruido de coma flotante
  const m = ((h % 360) + 360) % 360;
  return m === 360 ? 0 : m; // un negativo ínfimo redondea a 360
}

/** Acota los canales a 0..255 (sin redondear). */
export function sanitizeRgb(rgb: RGB): RGB {
  return { r: channel(rgb.r, 255), g: channel(rgb.g, 255), b: channel(rgb.b, 255) };
}

/** Acota los canales a 0..100 (sin redondear). */
export function sanitizeCmyk(cmyk: CMYK): CMYK {
  return {
    c: channel(cmyk.c, 100),
    m: channel(cmyk.m, 100),
    y: channel(cmyk.y, 100),
    k: channel(cmyk.k, 100),
  };
}

export function hexToRgb(hex: string): RGB {
  const m = hex.replace('#', '').trim();
  return {
    r: parseInt(m.slice(0, 2), 16) || 0,
    g: parseInt(m.slice(2, 4), 16) || 0,
    b: parseInt(m.slice(4, 6), 16) || 0,
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.round(channel(n, 255)).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function isHex(value: string): boolean {
  return /^#?[0-9a-fA-F]{6}$/.test(value.trim());
}

// ---------- CMYK (conversión matemática, sin perfil ICC) ----------
export interface CMYK {
  c: number; // 0..100
  m: number;
  y: number;
  k: number;
}

export function rgbToCmyk(r: number, g: number, b: number): CMYK {
  const rr = channel(r, 255) / 255;
  const gg = channel(g, 255) / 255;
  const bb = channel(b, 255) / 255;
  const k = 1 - Math.max(rr, gg, bb);
  if (k >= 1) return { c: 0, m: 0, y: 0, k: 100 };
  const c = (1 - rr - k) / (1 - k);
  const m = (1 - gg - k) / (1 - k);
  const y = (1 - bb - k) / (1 - k);
  return { c: c * 100, m: m * 100, y: y * 100, k: k * 100 };
}

export function cmykToRgb(c: number, m: number, y: number, k: number): RGB {
  const cc = channel(c, 100) / 100;
  const mm = channel(m, 100) / 100;
  const yy = channel(y, 100) / 100;
  const kk = channel(k, 100) / 100;
  return {
    r: clamp(Math.round(255 * (1 - cc) * (1 - kk)), 0, 255),
    g: clamp(Math.round(255 * (1 - mm) * (1 - kk)), 0, 255),
    b: clamp(Math.round(255 * (1 - yy) * (1 - kk)), 0, 255),
  };
}

// ---------- HSL ----------
export interface HSL {
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

export function rgbToHsl(r: number, g: number, b: number): HSL {
  const rr = channel(r, 255) / 255;
  const gg = channel(g, 255) / 255;
  const bb = channel(b, 255) / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  return { h, s: s * 100, l: l * 100 };
}

// ---------- Armonías ----------
export type HarmonyType =
  | 'complementario'
  | 'analogo'
  | 'triada'
  | 'split'
  | 'tetrada'
  | 'mono';

/**
 * Cinco luminosidades crecientes, separadas por `step`, que incluyen a `l`.
 * `l` queda en el centro si hay lugar; cerca de un extremo la escalera se
 * extiende hacia el otro lado en vez de aplastar pasos contra el límite.
 */
export function lightnessLadder(l: number, step: number, min: number, max: number): number[] {
  const room = (d: number) => clamp(Math.floor(d / step), 0, 2);
  const above = room(max - l);
  const below = above < 2 ? 4 - above : room(l - min);
  return [0, 1, 2, 3, 4].map((i) => l + (i - below) * step);
}

export function harmony(rgb: RGB, type: HarmonyType): string[] {
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const mk = (hue: number, sat = s, lig = l) => {
    const c = hslToRgb(((hue % 360) + 360) % 360, sat, lig);
    return rgbToHex(c.r, c.g, c.b).toUpperCase();
  };
  switch (type) {
    case 'complementario':
      return [mk(h), mk(h + 180)];
    case 'analogo':
      return [mk(h - 30), mk(h), mk(h + 30)];
    case 'triada':
      return [mk(h), mk(h + 120), mk(h + 240)];
    case 'split':
      return [mk(h), mk(h + 150), mk(h + 210)];
    case 'tetrada':
      return [mk(h), mk(h + 90), mk(h + 180), mk(h + 270)];
    case 'mono':
      return lightnessLadder(l, 15, 8, 95).map((lig) => mk(h, s, lig));
  }
}

export function hslToRgb(h: number, s: number, l: number): RGB {
  const hh = normalizeHue(h);
  const ss = channel(s, 100) / 100;
  const ll = channel(l, 100) / 100;
  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const mm = ll - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) [r, g, b] = [c, x, 0];
  else if (hh < 120) [r, g, b] = [x, c, 0];
  else if (hh < 180) [r, g, b] = [0, c, x];
  else if (hh < 240) [r, g, b] = [0, x, c];
  else if (hh < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return {
    r: clamp(Math.round((r + mm) * 255), 0, 255),
    g: clamp(Math.round((g + mm) * 255), 0, 255),
    b: clamp(Math.round((b + mm) * 255), 0, 255),
  };
}

// ---------- Estado HSL (conserva lo que el RGB no puede guardar) ----------
/** HSL sin redondear, pensado como estado de la UI. */
export type HslState = HSL;

export function rgbFromHslState(state: HslState): RGB {
  return hslToRgb(state.h, state.s, state.l);
}

/**
 * HSL de un RGB, recuperando de `prev` lo que ese RGB no define:
 * - si `prev` ya produce este mismo color, se devuelve tal cual (sin deriva por redondeo);
 * - gris: tono previo (la saturación sí está definida: es 0);
 * - blanco o negro: tono y saturación previos.
 * Siempre vale `rgbFromHslState(hslStateFromRgb(rgb, prev))` = `rgb`.
 */
export function hslStateFromRgb(rgb: RGB, prev?: HslState): HslState {
  const next = rgbToHsl(rgb.r, rgb.g, rgb.b);
  if (!prev) return next;
  const same = rgbFromHslState(prev);
  if (same.r === rgb.r && same.g === rgb.g && same.b === rgb.b) return { ...prev };
  if (next.s > 0) return next;
  const extreme = next.l <= 0 || next.l >= 100;
  return { h: normalizeHue(prev.h), s: extreme ? channel(prev.s, 100) : 0, l: next.l };
}

// ---------- Texto para copiar ----------
/** Redondea a `decimals` y descarta los ceros de más ("42.0" → "42"). */
export function formatNumber(n: number, decimals: number): string {
  return String(Number(n.toFixed(decimals)));
}

export function formatHex(rgb: RGB): string {
  return rgbToHex(rgb.r, rgb.g, rgb.b).toUpperCase();
}

export function formatRgb(rgb: RGB): string {
  const c = sanitizeRgb(rgb);
  return `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
}

export function formatHsl(rgb: RGB, decimals = 1): string {
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const hue = normalizeHue(Number(h.toFixed(decimals))); // 359,97 redondea a 360 → 0
  return `hsl(${formatNumber(hue, decimals)}, ${formatNumber(s, decimals)}%, ${formatNumber(l, decimals)}%)`;
}

export function formatCmyk(rgb: RGB, decimals = 1): string {
  const { c, m, y, k } = rgbToCmyk(rgb.r, rgb.g, rgb.b);
  return `cmyk(${[c, m, y, k].map((v) => `${formatNumber(v, decimals)}%`).join(', ')})`;
}
