// Parseo puro de un SVG a contornos absolutos en coordenadas de usuario (Y hacia
// abajo, como el SVG). Convierte todos los comandos de <path> (incluidos arcos y
// las variantes suaves S/T), las formas básicas (rect/circle/ellipse/line/poly*)
// y aplica los `transform` acumulados de los ancestros. El paso de SVG → fuente
// (flip de Y + escala al em) vive en fontbuild.ts; acá sólo geometría.
//
// El núcleo (`analyzeTree`) trabaja sobre un árbol mínimo (`SvgNode`), no sobre el
// DOM: en el navegador ese árbol sale de DOMParser y en Node de `parseXml`.
//
// Qué se convierte: sólo lo que el SVG pinta con relleno. Se respetan `fill`,
// `display`, `visibility`, opacidad 0 y `fill-rule` (atributos, `style` y reglas
// simples de <style>); <defs>, <clipPath>, <mask>, <symbol>, etc. no dibujan solos.
// Las fuentes rellenan siempre con la regla nonzero, así que los contornos se
// reorientan: exteriores en sentido antihorario y huecos al revés.

export type Cmd =
  | { type: 'M'; x: number; y: number }
  | { type: 'L'; x: number; y: number }
  | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { type: 'Q'; x1: number; y1: number; x: number; y: number }
  | { type: 'Z' };

export interface ParsedSVG {
  cmds: Cmd[]; // comandos absolutos, varios subpaths (varios 'M'); coords SVG
  viewBox: { x: number; y: number; w: number; h: number };
  warnings: string[];
  // false = el SVG no declaraba viewBox ni medidas (viewBox es la caja del dibujo,
  // o 1×1 si tampoco hay dibujo). Ausente = desconocido.
  hasViewBox?: boolean;
}

// Elemento de SVG reducido a lo que hace falta (tag en minúsculas y sin prefijo).
export interface SvgNode {
  tag: string;
  attrs: Record<string, string>;
  children: SvgNode[];
  text: string; // texto directo (sólo se usa para <style>)
}

// Lo que el análisis encontró, para que glyphvalidate.ts arme sus avisos.
export interface SvgFacts {
  text: boolean;
  image: boolean;
  use: boolean; // hay algún <use>
  useUnresolved: boolean; // alguno apunta a algo externo o inexistente
  strokeOnly: number; // formas con trazo y sin relleno (se ignoran)
  strokeAndFill: number; // formas con relleno y trazo (el trazo se pierde)
  openContours: number; // contornos rellenos sin cerrar
  evenOdd: boolean; // hay fill-rule evenodd con más de un contorno
  evenOddUnsafe: boolean; // …y hay cruces: no se garantiza el mismo relleno
  masked: boolean; // usa una máscara o un recorte no rectangular
}

export interface SvgAnalysis {
  parsed: ParsedSVG;
  facts: SvgFacts;
}

// Los grupos con este id (las guías de glyphtemplate.ts) nunca se convierten.
export const GUIDES_ID = 'dt-guias';

// Matriz afín [a,b,c,d,e,f] →  x' = a·x + c·y + e ,  y' = b·x + d·y + f
type Mat = [number, number, number, number, number, number];
const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

function mul(A: Mat, B: Mat): Mat {
  return [
    A[0] * B[0] + A[2] * B[1],
    A[1] * B[0] + A[3] * B[1],
    A[0] * B[2] + A[2] * B[3],
    A[1] * B[2] + A[3] * B[3],
    A[0] * B[4] + A[2] * B[5] + A[4],
    A[1] * B[4] + A[3] * B[5] + A[5],
  ];
}

function applyX(m: Mat, x: number, y: number): number {
  return m[0] * x + m[2] * y + m[4];
}
function applyY(m: Mat, x: number, y: number): number {
  return m[1] * x + m[3] * y + m[5];
}

// Lee el atributo `transform` y lo compone (izquierda a derecha).
function parseTransform(attr: string | null): Mat {
  if (!attr) return IDENTITY;
  let m = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(attr))) {
    const fn = match[1];
    const n = (match[2].match(/[-+0-9.eE]+/g) || []).map(Number);
    let t: Mat = IDENTITY;
    if (fn === 'matrix' && n.length === 6) {
      t = [n[0], n[1], n[2], n[3], n[4], n[5]];
    } else if (fn === 'translate') {
      t = [1, 0, 0, 1, n[0] || 0, n[1] || 0];
    } else if (fn === 'scale') {
      const sx = n[0] ?? 1;
      t = [sx, 0, 0, n[1] ?? sx, 0, 0];
    } else if (fn === 'rotate') {
      const a = ((n[0] || 0) * Math.PI) / 180;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const rot: Mat = [cos, sin, -sin, cos, 0, 0];
      if (n.length >= 3) {
        t = mul(mul([1, 0, 0, 1, n[1], n[2]], rot), [1, 0, 0, 1, -n[1], -n[2]]);
      } else {
        t = rot;
      }
    } else if (fn === 'skewX') {
      t = [1, 0, Math.tan(((n[0] || 0) * Math.PI) / 180), 1, 0, 0];
    } else if (fn === 'skewY') {
      t = [1, Math.tan(((n[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    }
    m = mul(m, t);
  }
  return m;
}

// ----- conversión de arco elíptico (A) a curvas cúbicas -----
function arcToCubics(
  x1: number, y1: number,
  rx: number, ry: number,
  phiDeg: number, large: number, sweep: number,
  x2: number, y2: number,
): Array<[number, number, number, number, number, number]> {
  if (rx === 0 || ry === 0) return [];
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  // corregir radios demasiado chicos
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const sign = large !== sweep ? 1 : -1;
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const co = sign * Math.sqrt(Math.max(0, num / den));
  const cxp = (co * rx * y1p) / ry;
  const cyp = (-co * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;

  const ang = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const len = Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
    let a = Math.acos(Math.min(1, Math.max(-1, dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
  if (sweep && dTheta < 0) dTheta += 2 * Math.PI;

  const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
  const delta = dTheta / segs;
  const t = (4 / 3) * Math.tan(delta / 4);
  const out: Array<[number, number, number, number, number, number]> = [];
  let th = theta1;
  for (let i = 0; i < segs; i++) {
    const cosT1 = Math.cos(th);
    const sinT1 = Math.sin(th);
    const th2 = th + delta;
    const cosT2 = Math.cos(th2);
    const sinT2 = Math.sin(th2);
    const map = (ex: number, ey: number): [number, number] => [
      cos * rx * ex - sin * ry * ey + cx,
      sin * rx * ex + cos * ry * ey + cy,
    ];
    const [p1x, p1y] = map(cosT1 - t * sinT1, sinT1 + t * cosT1);
    const [p2x, p2y] = map(cosT2 + t * sinT2, sinT2 - t * cosT2);
    const [endx, endy] = map(cosT2, sinT2);
    out.push([p1x, p1y, p2x, p2y, endx, endy]);
    th = th2;
  }
  return out;
}

// Extrae los números de una cadena de path, respetando notación implícita.
function tokenizeNums(s: string): number[] {
  return (s.match(/-?\d*\.?\d+(?:[eE][-+]?\d+)?/g) || []).map(Number);
}

// Argumentos de un arco: las dos banderas son un solo dígito 0/1 y pueden venir
// pegadas entre sí y al número que sigue ("a1 1 0 01.5.5"). Corta en el primer error.
function tokenizeArc(s: string): number[] {
  const out: number[] = [];
  let pos = 0;
  while (true) {
    const k = out.length % 7;
    const re = k === 3 || k === 4 ? /[\s,]*([01])/y : /[\s,]*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/y;
    re.lastIndex = pos;
    const m = re.exec(s);
    if (!m) return out;
    out.push(Number(m[1]));
    pos = re.lastIndex;
  }
}

// Cuántos números consume cada comando.
const ARGC: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };

// Parsea el atributo `d` a comandos absolutos (en coords locales del elemento).
// Un juego de argumentos incompleto se descarta (nunca salen NaN).
export function parsePathData(d: string): Cmd[] {
  const cmds: Cmd[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
  let m: RegExpExecArray | null;
  let cx = 0;
  let cy = 0; // posición actual
  let sx = 0;
  let sy = 0; // inicio del subpath
  let pcx = 0;
  let pcy = 0; // último punto de control (para S/T)
  let prev = '';
  while ((m = re.exec(d))) {
    const rel = m[1] === m[1].toLowerCase();
    let up = m[1].toUpperCase();
    if (up === 'Z') {
      if (prev && prev !== 'Z') cmds.push({ type: 'Z' });
      cx = sx;
      cy = sy;
      prev = 'Z';
      continue;
    }
    const n = up === 'A' ? tokenizeArc(m[2]) : tokenizeNums(m[2]);
    const argc = ARGC[up];
    for (let i = 0; i + argc <= n.length; i += argc) {
      const a = n.slice(i, i + argc);
      const X = (k: number) => (rel ? cx + a[k] : a[k]);
      const Y = (k: number) => (rel ? cy + a[k] : a[k]);
      // tras cerrar, dibujar sin 'M' arranca otro subpath en el mismo inicio
      if (prev === 'Z' && up !== 'M') cmds.push({ type: 'M', x: sx, y: sy });
      let x = cx;
      let y = cy;
      if (up === 'M') {
        x = X(0);
        y = Y(1);
        cmds.push({ type: 'M', x, y });
        sx = x;
        sy = y;
      } else if (up === 'L') {
        x = X(0);
        y = Y(1);
        cmds.push({ type: 'L', x, y });
      } else if (up === 'H') {
        x = X(0);
        cmds.push({ type: 'L', x, y });
      } else if (up === 'V') {
        y = Y(0);
        cmds.push({ type: 'L', x, y });
      } else if (up === 'C' || up === 'S') {
        const smooth = prev === 'C' || prev === 'S';
        const o = up === 'C' ? 2 : 0;
        const x1 = up === 'C' ? X(0) : smooth ? 2 * cx - pcx : cx;
        const y1 = up === 'C' ? Y(1) : smooth ? 2 * cy - pcy : cy;
        const x2 = X(o);
        const y2 = Y(o + 1);
        x = X(o + 2);
        y = Y(o + 3);
        cmds.push({ type: 'C', x1, y1, x2, y2, x, y });
        pcx = x2;
        pcy = y2;
      } else if (up === 'Q' || up === 'T') {
        const smooth = prev === 'Q' || prev === 'T';
        const o = up === 'Q' ? 2 : 0;
        const x1 = up === 'Q' ? X(0) : smooth ? 2 * cx - pcx : cx;
        const y1 = up === 'Q' ? Y(1) : smooth ? 2 * cy - pcy : cy;
        x = X(o);
        y = Y(o + 1);
        cmds.push({ type: 'Q', x1, y1, x, y });
        pcx = x1;
        pcy = y1;
      } else {
        x = X(5);
        y = Y(6);
        if (x !== cx || y !== cy) {
          const arcs = arcToCubics(cx, cy, a[0], a[1], a[2], a[3], a[4], x, y);
          if (!arcs.length) cmds.push({ type: 'L', x, y }); // radio 0 = recta
          for (const [x1, y1, x2, y2, ex, ey] of arcs) cmds.push({ type: 'C', x1, y1, x2, y2, x: ex, y: ey });
        }
      }
      cx = x;
      cy = y;
      prev = up;
      if (up === 'M') up = 'L'; // los pares extra tras una M son líneas implícitas
    }
  }
  return cmds;
}

// Aplica una matriz a toda una lista de comandos.
function transformCmds(cmds: Cmd[], m: Mat): Cmd[] {
  if (m === IDENTITY) return cmds;
  return cmds.map((c) => {
    if (c.type === 'Z') return c;
    if (c.type === 'C') {
      return {
        type: 'C',
        x1: applyX(m, c.x1, c.y1), y1: applyY(m, c.x1, c.y1),
        x2: applyX(m, c.x2, c.y2), y2: applyY(m, c.x2, c.y2),
        x: applyX(m, c.x, c.y), y: applyY(m, c.x, c.y),
      };
    }
    if (c.type === 'Q') {
      return {
        type: 'Q',
        x1: applyX(m, c.x1, c.y1), y1: applyY(m, c.x1, c.y1),
        x: applyX(m, c.x, c.y), y: applyY(m, c.x, c.y),
      };
    }
    return { type: c.type, x: applyX(m, c.x, c.y), y: applyY(m, c.x, c.y) };
  });
}

const KAPPA = 0.5522847498307936;

// Las formas básicas se convierten a comandos de path (en coords locales).
function shapeToCmds(el: SvgNode): Cmd[] {
  const num = (a: string) => parseFloat(el.attrs[a] ?? '') || 0;
  switch (el.tag) {
    case 'path':
      return parsePathData(el.attrs.d ?? '');
    case 'rect': {
      const x = num('x');
      const y = num('y');
      const w = num('width');
      const h = num('height');
      if (w <= 0 || h <= 0) return [];
      // si falta uno de los radios vale lo mismo que el otro; tope: medio lado
      const rawX = parseFloat(el.attrs.rx ?? '');
      const rawY = parseFloat(el.attrs.ry ?? '');
      const rx = Math.min(w / 2, Math.max(0, rawX >= 0 ? rawX : rawY || 0));
      const ry = Math.min(h / 2, Math.max(0, rawY >= 0 ? rawY : rawX || 0));
      if (!rx || !ry) {
        return [
          { type: 'M', x, y },
          { type: 'L', x: x + w, y },
          { type: 'L', x: x + w, y: y + h },
          { type: 'L', x, y: y + h },
          { type: 'Z' },
        ];
      }
      const r = x + w;
      const b = y + h;
      const kx = rx * (1 - KAPPA);
      const ky = ry * (1 - KAPPA);
      const c: Cmd[] = [{ type: 'M', x: x + rx, y }];
      if (w > 2 * rx) c.push({ type: 'L', x: r - rx, y });
      c.push({ type: 'C', x1: r - kx, y1: y, x2: r, y2: y + ky, x: r, y: y + ry });
      if (h > 2 * ry) c.push({ type: 'L', x: r, y: b - ry });
      c.push({ type: 'C', x1: r, y1: b - ky, x2: r - kx, y2: b, x: r - rx, y: b });
      if (w > 2 * rx) c.push({ type: 'L', x: x + rx, y: b });
      c.push({ type: 'C', x1: x + kx, y1: b, x2: x, y2: b - ky, x, y: b - ry });
      if (h > 2 * ry) c.push({ type: 'L', x, y: y + ry });
      c.push({ type: 'C', x1: x, y1: y + ky, x2: x + kx, y2: y, x: x + rx, y }, { type: 'Z' });
      return c;
    }
    case 'circle':
    case 'ellipse': {
      const cx = num('cx');
      const cy = num('cy');
      const rx = el.tag === 'circle' ? num('r') : num('rx');
      const ry = el.tag === 'circle' ? num('r') : num('ry');
      if (rx <= 0 || ry <= 0) return [];
      const ox = rx * KAPPA;
      const oy = ry * KAPPA;
      return [
        { type: 'M', x: cx + rx, y: cy },
        { type: 'C', x1: cx + rx, y1: cy + oy, x2: cx + ox, y2: cy + ry, x: cx, y: cy + ry },
        { type: 'C', x1: cx - ox, y1: cy + ry, x2: cx - rx, y2: cy + oy, x: cx - rx, y: cy },
        { type: 'C', x1: cx - rx, y1: cy - oy, x2: cx - ox, y2: cy - ry, x: cx, y: cy - ry },
        { type: 'C', x1: cx + ox, y1: cy - ry, x2: cx + rx, y2: cy - oy, x: cx + rx, y: cy },
        { type: 'Z' },
      ];
    }
    case 'line': {
      return [
        { type: 'M', x: num('x1'), y: num('y1') },
        { type: 'L', x: num('x2'), y: num('y2') },
      ];
    }
    case 'polyline':
    case 'polygon': {
      const pts = tokenizeNums(el.attrs.points ?? '');
      if (pts.length < 4) return [];
      const cmds: Cmd[] = [{ type: 'M', x: pts[0], y: pts[1] }];
      for (let i = 2; i + 1 < pts.length; i += 2) cmds.push({ type: 'L', x: pts[i], y: pts[i + 1] });
      if (el.tag === 'polygon') cmds.push({ type: 'Z' });
      return cmds;
    }
    default:
      return [];
  }
}

// Largo de SVG en unidades de usuario (px). Los porcentajes no sirven: null.
function parseLength(v: string | undefined): number | null {
  const m = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(px|pt|pc|mm|cm|in)?\s*$/i.exec(v ?? '');
  if (!m) return null;
  const k = { px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 }[(m[2] ?? 'px').toLowerCase()] ?? 1;
  return Number(m[1]) * k;
}

type Box = { x: number; y: number; w: number; h: number };

function parseViewBoxAttr(v: string | undefined): Box | null {
  const n = tokenizeNums(v ?? '');
  return n.length === 4 && n[2] > 0 && n[3] > 0 ? { x: n[0], y: n[1], w: n[2], h: n[3] } : null;
}

// Calcula el viewBox a partir del atributo o de width/height; si no hay, null.
function readViewBox(svg: SvgNode): Box | null {
  const vb = parseViewBoxAttr(svg.attrs.viewBox);
  if (vb) return vb;
  const w = parseLength(svg.attrs.width);
  const h = parseLength(svg.attrs.height);
  return w && h && w > 0 && h > 0 ? { x: 0, y: 0, w, h } : null;
}

// ----- contornos -----

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// Caja exacta del dibujo (extremos reales de las curvas, no sus puntos de control).
export function cmdsBounds(cmds: Cmd[]): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const put = (x: number, y: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  // t ∈ (0,1) donde se anula la derivada de una cúbica en un eje
  const roots = (p0: number, p1: number, p2: number, p3: number): number[] => {
    const a = -p0 + 3 * p1 - 3 * p2 + p3;
    const b = 2 * (p0 - 2 * p1 + p2);
    const c = p1 - p0;
    const disc = b * b - 4 * a * c;
    // el término cuadrático es despreciable (p. ej. una cuadrática elevada a cúbica)
    if (Math.abs(a) < 1e-9 * (Math.abs(b) + Math.abs(c))) return b ? [-c / b] : [];
    if (disc < 0 || !a) return [];
    const s = Math.sqrt(disc);
    return [(-b + s) / (2 * a), (-b - s) / (2 * a)];
  };
  let cx = 0;
  let cy = 0;
  for (const c of cmds) {
    if (c.type === 'Z') continue;
    if (c.type === 'C' || c.type === 'Q') {
      // la cuadrática se eleva a cúbica para tener un solo camino
      const x1 = c.type === 'C' ? c.x1 : cx + (2 / 3) * (c.x1 - cx);
      const y1 = c.type === 'C' ? c.y1 : cy + (2 / 3) * (c.y1 - cy);
      const x2 = c.type === 'C' ? c.x2 : c.x + (2 / 3) * (c.x1 - c.x);
      const y2 = c.type === 'C' ? c.y2 : c.y + (2 / 3) * (c.y1 - c.y);
      for (const t of [...roots(cx, x1, x2, c.x), ...roots(cy, y1, y2, c.y)]) {
        if (t > 0 && t < 1) put(cubicAt(cx, x1, x2, c.x, t), cubicAt(cy, y1, y2, c.y, t));
      }
    }
    put(c.x, c.y);
    cx = c.x;
    cy = c.y;
  }
  return isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

// Separa los comandos en contornos (cada uno arranca con su 'M'). Los que tienen un
// solo punto no dibujan nada y se descartan.
export function splitContours(cmds: Cmd[]): Cmd[][] {
  const out: Cmd[][] = [];
  for (const c of cmds) {
    if (c.type === 'M') out.push([c]);
    else if (out.length) out[out.length - 1].push(c);
  }
  return out.filter((k) => k.some((c) => c.type !== 'M' && c.type !== 'Z'));
}

type Pt = [number, number];

// Polígono aproximado de un contorno (cada curva en 12 tramos).
function flatten(contour: Cmd[]): Pt[] {
  const pts: Pt[] = [];
  let cx = 0;
  let cy = 0;
  const N = 12;
  for (const c of contour) {
    if (c.type === 'Z') continue;
    if (c.type === 'C' || c.type === 'Q') {
      for (let i = 1; i < N; i++) {
        const t = i / N;
        const u = 1 - t;
        if (c.type === 'C') pts.push([cubicAt(cx, c.x1, c.x2, c.x, t), cubicAt(cy, c.y1, c.y2, c.y, t)]);
        else pts.push([u * u * cx + 2 * u * t * c.x1 + t * t * c.x, u * u * cy + 2 * u * t * c.y1 + t * t * c.y]);
      }
    }
    pts.push([c.x, c.y]);
    cx = c.x;
    cy = c.y;
  }
  return pts;
}

// Área con signo (Y hacia abajo): positiva = sentido horario a la vista.
function signedArea(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

// Mismo contorno recorrido al revés (siempre cerrado).
function reverseContour(contour: Cmd[]): Cmd[] {
  const segs = contour.filter((c): c is Exclude<Cmd, { type: 'Z' }> => c.type !== 'Z');
  const last = segs[segs.length - 1];
  const out: Cmd[] = [{ type: 'M', x: last.x, y: last.y }];
  for (let i = segs.length - 1; i > 0; i--) {
    const c = segs[i];
    const { x, y } = segs[i - 1];
    if (c.type === 'C') out.push({ type: 'C', x1: c.x2, y1: c.y2, x2: c.x1, y2: c.y1, x, y });
    else if (c.type === 'Q') out.push({ type: 'Q', x1: c.x1, y1: c.y1, x, y });
    else out.push({ type: 'L', x, y });
  }
  out.push({ type: 'Z' });
  return out;
}

function pointInPoly([px, py]: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ¿Algún contorno se cruza consigo mismo o con otro? (barrido en X). También cuenta
// como cruce que haya dos contornos iguales superpuestos.
function hasCrossings(polys: Pt[][]): boolean {
  const boxes = polys.map((p) => {
    const xs = p.map((q) => q[0]);
    const ys = p.map((q) => q[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), Math.abs(signedArea(p))];
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const tol = 1e-4 * (boxes[i][2] - boxes[i][0] + boxes[i][3] - boxes[i][1]);
      const same = boxes[i].slice(0, 4).every((v, k) => Math.abs(v - boxes[j][k]) <= tol);
      if (same && Math.abs(boxes[i][4] - boxes[j][4]) <= 1e-3 * boxes[i][4]) return true;
    }
  }
  const segs: Array<{ a: Pt; b: Pt; min: number; max: number }> = [];
  for (const p of polys) {
    for (let i = 0; i < p.length; i++) {
      const a = p[i];
      const b = p[(i + 1) % p.length];
      segs.push({ a, b, min: Math.min(a[0], b[0]), max: Math.max(a[0], b[0]) });
    }
  }
  segs.sort((s, t) => s.min - t.min);
  // lado de c respecto de la recta ab, con tolerancia relativa (tocarse no es cruzarse)
  const side = (a: Pt, b: Pt, c: Pt): number => {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const k = ux * vy - uy * vx;
    return Math.abs(k) <= 1e-6 * (Math.hypot(ux, uy) * Math.hypot(vx, vy)) ? 0 : Math.sign(k);
  };
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    for (let j = i + 1; j < segs.length && segs[j].min <= s.max; j++) {
      const t = segs[j];
      if (side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < 0 && side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < 0) return true;
    }
  }
  return false;
}

// Deja los contornos de UN elemento listos para rellenarse con nonzero junto a los
// de otros elementos: exterior antihorario, huecos al revés. Con nonzero alcanza con
// girar todo el elemento (así uno espejado no le abre un hueco al que tiene debajo);
// con evenodd el sentido de cada contorno sale de cuántos lo contienen.
function orientElement(contours: Cmd[][], evenOdd: boolean): { contours: Cmd[][]; unsafe: boolean } {
  const polys = contours.map(flatten);
  const areas = polys.map(signedArea);
  if (!evenOdd) {
    const total = areas.reduce((s, a) => s + a, 0);
    return { contours: total > 0 ? contours.map(reverseContour) : contours, unsafe: false };
  }
  const fixed = contours.map((c, i) => {
    let depth = 0;
    polys.forEach((other, j) => {
      if (j === i) return;
      // mayoría de puntos: un vértice apoyado justo en el borde no decide solo
      const hits = polys[i].filter((p) => pointInPoly(p, other)).length;
      if (hits * 2 > polys[i].length) depth++;
    });
    const wantPositive = depth % 2 === 1;
    return areas[i] !== 0 && areas[i] > 0 !== wantPositive ? reverseContour(c) : c;
  });
  return { contours: fixed, unsafe: hasCrossings(polys) };
}

// ----- estilos -----

const STYLE_PROPS = ['fill', 'stroke', 'stroke-width', 'fill-opacity', 'fill-rule', 'visibility'] as const;
const OWN_PROPS = ['display', 'opacity', 'mask', 'clip-path'] as const;
type Style = Record<(typeof STYLE_PROPS)[number], string>;

const INITIAL_STYLE: Style = {
  fill: 'black',
  stroke: 'none',
  'stroke-width': '1',
  'fill-opacity': '1',
  'fill-rule': 'nonzero',
  visibility: 'visible',
};

function parseDeclarations(css: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of css.split(';')) {
    const k = part.indexOf(':');
    if (k > 0) out[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).replace(/!important/i, '').trim();
  }
  return out;
}

interface Rule {
  tag: string;
  id: string;
  cls: string;
  weight: number;
  decl: Record<string, string>;
}

// Sólo selectores simples (`.cls-1`, `path`, `#id`, `path.cls-1`): es lo que exportan
// Illustrator e Inkscape. Lo demás se ignora.
function parseStylesheet(css: string): Rule[] {
  const rules: Rule[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) {
    const decl = parseDeclarations(m[2]);
    for (const sel of m[1].split(',')) {
      const k = /^(\*|[a-z][\w-]*)?(?:#([\w-]+))?(?:\.([\w-]+))?$/i.exec(sel.trim());
      if (!k || !k[0]) continue;
      const tag = k[1] && k[1] !== '*' ? k[1].toLowerCase() : '';
      rules.push({ tag, id: k[2] ?? '', cls: k[3] ?? '', weight: (k[2] ? 100 : 0) + (k[3] ? 10 : 0) + (tag ? 1 : 0), decl });
    }
  }
  return rules.sort((a, b) => a.weight - b.weight); // sort estable: a igual peso gana la última
}

// Propiedades declaradas en el elemento: atributo < hoja de estilos < style="".
function declared(node: SvgNode, rules: Rule[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of [...STYLE_PROPS, ...OWN_PROPS]) if (node.attrs[p] != null) out[p] = node.attrs[p].trim();
  if (rules.length) {
    const classes = (node.attrs.class ?? '').split(/\s+/);
    for (const r of rules) {
      if (r.tag && r.tag !== node.tag) continue;
      if (r.id && r.id !== node.attrs.id) continue;
      if (r.cls && !classes.includes(r.cls)) continue;
      Object.assign(out, r.decl);
    }
  }
  if (node.attrs.style) Object.assign(out, parseDeclarations(node.attrs.style));
  return out;
}

function inheritStyle(parent: Style, decl: Record<string, string>): Style {
  const out = { ...parent };
  for (const p of STYLE_PROPS) if (decl[p] && decl[p] !== 'inherit') out[p] = decl[p].toLowerCase();
  return out;
}

// 0 o 0% (parseFloat de algo no numérico da NaN, que no es 0)
const isZero = (v: string | undefined) => v != null && parseFloat(v) === 0;
const isNoPaint = (v: string) => v === 'none' || v === 'transparent';

// ----- recorrido -----

const GEOM = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);

// No dibujan por sí mismos: son definiciones o metadatos.
const NOT_RENDERED = new Set([
  'defs', 'clippath', 'mask', 'symbol', 'marker', 'pattern', 'lineargradient', 'radialgradient',
  'filter', 'metadata', 'title', 'desc', 'style', 'script', 'foreignobject',
]);

function collect(node: SvgNode, visit: (n: SvgNode) => void): void {
  visit(node);
  for (const c of node.children) collect(c, visit);
}

const urlId = (v: string | undefined): string | null => /^url\(\s*["']?#([^"')]+)["']?\s*\)/.exec(v ?? '')?.[1] ?? null;

// Núcleo puro: árbol de SVG → contornos + datos para validar. null si no es un <svg>.
export function analyzeTree(svg: SvgNode): SvgAnalysis | null {
  if (svg.tag !== 'svg') return null;

  const ids = new Map<string, SvgNode>();
  let css = '';
  collect(svg, (n) => {
    if (n.attrs.id && !ids.has(n.attrs.id)) ids.set(n.attrs.id, n);
    if (n.tag === 'style') css += `${n.text}\n`;
  });
  const rules = parseStylesheet(css);
  const declaredBox = readViewBox(svg);

  const facts: SvgFacts = {
    text: false, image: false, use: false, useUnresolved: false, strokeOnly: 0, strokeAndFill: 0,
    openContours: 0, evenOdd: false, evenOddUnsafe: false, masked: false,
  };
  const out: Cmd[] = [];

  const addShape = (node: SvgNode, m: Mat, style: Style): void => {
    const filled = node.tag !== 'line' && !isNoPaint(style.fill) && !isZero(style['fill-opacity']);
    const stroked = !isNoPaint(style.stroke) && !isZero(style['stroke-width']);
    if (!filled) {
      if (stroked) facts.strokeOnly++;
      return;
    }
    const contours = splitContours(transformCmds(shapeToCmds(node), m));
    if (!contours.length) return;
    if (stroked) facts.strokeAndFill++;
    for (const c of contours) {
      if (c[c.length - 1].type === 'Z') continue;
      const a = c[0] as { x: number; y: number };
      const b = c[c.length - 1] as { x: number; y: number };
      const box = cmdsBounds(c)!;
      const tol = 1e-3 * Math.max(box.maxX - box.minX, box.maxY - box.minY);
      if (Math.hypot(a.x - b.x, a.y - b.y) > tol) facts.openContours++;
    }
    const evenOdd = style['fill-rule'] === 'evenodd';
    const res = orientElement(contours, evenOdd);
    if (evenOdd && (contours.length > 1 || res.unsafe)) facts.evenOdd = true;
    if (res.unsafe) facts.evenOddUnsafe = true;
    for (const c of res.contours) out.push(...c);
  };

  // Matriz de un viewport anidado (<symbol> o <svg> interno) con viewBox.
  const viewportMat = (node: SvgNode, w: number | null, h: number | null): Mat => {
    const vb = parseViewBoxAttr(node.attrs.viewBox);
    if (!vb) return IDENTITY;
    const W = w ?? parseLength(node.attrs.width) ?? declaredBox?.w ?? vb.w;
    const H = h ?? parseLength(node.attrs.height) ?? declaredBox?.h ?? vb.h;
    const s = Math.min(W / vb.w, H / vb.h); // xMidYMid meet
    return [s, 0, 0, s, (W - vb.w * s) / 2 - vb.x * s, (H - vb.h * s) / 2 - vb.y * s];
  };

  const walk = (node: SvgNode, parentM: Mat, parentStyle: Style, depth: number, asInstance = false): void => {
    if (NOT_RENDERED.has(node.tag) && !asInstance) return;
    if (node.attrs.id?.startsWith(GUIDES_ID)) return;
    const decl = declared(node, rules);
    if (decl.display === 'none' || isZero(decl.opacity)) return;
    const style = inheritStyle(parentStyle, decl);
    let m = mul(parentM, parseTransform(node.attrs.transform ?? null));

    if (decl.mask && decl.mask !== 'none') facts.masked = true;
    const clip = ids.get(urlId(decl['clip-path']) ?? '');
    // el recorte rectangular del lienzo (Figma lo pone siempre) no cambia el dibujo
    if (clip && !(clip.children.length === 1 && clip.children[0].tag === 'rect')) facts.masked = true;

    const visible = style.visibility !== 'hidden' && style.visibility !== 'collapse';
    if (GEOM.has(node.tag)) {
      if (visible) addShape(node, m, style);
      return;
    }
    if (node.tag === 'text' || node.tag === 'image') {
      if (visible) facts[node.tag] = true;
      return;
    }
    if (node.tag === 'use') {
      facts.use = true;
      const href = node.attrs.href ?? node.attrs['xlink:href'] ?? '';
      const target = href.startsWith('#') ? ids.get(href.slice(1)) : undefined;
      if (!target || depth >= 8) {
        facts.useUnresolved = true;
        return;
      }
      m = mul(m, [1, 0, 0, 1, parseLength(node.attrs.x) ?? 0, parseLength(node.attrs.y) ?? 0]);
      if (target.tag === 'symbol' || target.tag === 'svg') {
        m = mul(m, viewportMat(target, parseLength(node.attrs.width), parseLength(node.attrs.height)));
      }
      walk(target, m, style, depth + 1, target.tag === 'symbol');
      return;
    }
    if (node.tag === 'svg' && node !== svg && depth === 0) {
      m = mul(m, [1, 0, 0, 1, parseLength(node.attrs.x) ?? 0, parseLength(node.attrs.y) ?? 0]);
      m = mul(m, viewportMat(node, null, null));
    }
    for (const child of node.children) walk(child, m, style, depth);
  };
  walk(svg, IDENTITY, INITIAL_STYLE, 0);

  const warnings: string[] = [];
  const unsupported = [facts.text && '<text>', facts.image && '<image>'].filter(Boolean);
  if (unsupported.length) warnings.push(`Ignoré ${unsupported.join(', ')} (vectorizá el texto antes de exportar).`);
  if (facts.strokeOnly) warnings.push('Ignoré trazos sin relleno: expandí el contorno (Outline stroke) antes de exportar.');
  if (facts.useUnresolved) warnings.push('Ignoré un <use> que apunta a algo que no está en el archivo.');
  if (facts.evenOddUnsafe) warnings.push('El relleno «evenodd» tiene contornos que se cruzan: revisá los huecos.');
  if (facts.masked) warnings.push('No se aplican máscaras ni recortes: el glifo puede salir más grande que en el original.');

  let viewBox = declaredBox;
  if (!viewBox) {
    const b = cmdsBounds(out);
    viewBox = b ? { x: b.minX, y: b.minY, w: b.maxX - b.minX || 1, h: b.maxY - b.minY || 1 } : { x: 0, y: 0, w: 1, h: 1 };
  }
  return { parsed: { cmds: out, viewBox, warnings, hasViewBox: !!declaredBox }, facts };
}

// ----- texto → árbol -----

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? all;
    const cp = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
  });
}

const localTag = (name: string) => name.replace(/^.*:/, '').toLowerCase();

// Parser XML mínimo para entornos sin DOMParser (Node). null si está mal formado.
export function parseXml(text: string): SvgNode | null {
  const re =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/gy;
  const stack: Array<{ name: string; node: SvgNode }> = [];
  let root: SvgNode | null = null;
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (pos < text.length) {
    const top = stack[stack.length - 1];
    if (text[pos] !== '<') {
      const next = text.indexOf('<', pos);
      const chunk = text.slice(pos, next < 0 ? undefined : next);
      if (top) top.node.text += decodeEntities(chunk);
      else if (chunk.trim()) return null;
      pos += chunk.length;
      continue;
    }
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m) return null;
    pos = re.lastIndex;
    if (m[1] != null) {
      if (top) top.node.text += m[1];
    } else if (m[2]) {
      if (stack.pop()?.name !== m[2]) return null;
    } else if (m[3]) {
      if (!top && root) return null;
      const attrs: Record<string, string> = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeEntities(a[2] ?? a[3]);
      const node: SvgNode = { tag: localTag(m[3]), attrs, children: [], text: '' };
      if (top) top.node.children.push(node);
      else root = node;
      if (!m[5]) stack.push({ name: m[3], node });
    }
  }
  return stack.length ? null : root;
}

function fromDom(el: Element): SvgNode {
  const attrs: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) attrs[a.name] = a.value;
  const tag = localTag(el.tagName);
  return { tag, attrs, children: Array.from(el.children).map(fromDom), text: tag === 'style' ? el.textContent ?? '' : '' };
}

function readTree(text: string): SvgNode | null {
  if (typeof DOMParser === 'undefined') return parseXml(text);
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror') || !doc.documentElement) return null;
  return fromDom(doc.documentElement);
}

// Como parseSVG, pero además devuelve lo que se encontró en el camino.
export function analyzeSVG(text: string): SvgAnalysis | null {
  const root = readTree(text);
  return root && analyzeTree(root);
}

// Parsea un documento SVG completo (string) a comandos absolutos en coords SVG.
export function parseSVG(text: string): ParsedSVG | null {
  return analyzeSVG(text)?.parsed ?? null;
}

const fmt = (v: number) => String(Number(v.toFixed(3)));

// Vuelve a escribir un glifo como SVG (para glifos generados, sin archivo propio).
export function parsedToSVG(p: Pick<ParsedSVG, 'cmds' | 'viewBox'>): string {
  const d = p.cmds
    .map((c) => {
      if (c.type === 'Z') return 'Z';
      if (c.type === 'C') return `C${[c.x1, c.y1, c.x2, c.y2, c.x, c.y].map(fmt).join(' ')}`;
      if (c.type === 'Q') return `Q${[c.x1, c.y1, c.x, c.y].map(fmt).join(' ')}`;
      return `${c.type}${fmt(c.x)} ${fmt(c.y)}`;
    })
    .join('');
  const { x, y, w, h } = p.viewBox;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${[x, y, w, h].map(fmt).join(' ')}">${d ? `<path d="${d}"/>` : ''}</svg>`;
}
