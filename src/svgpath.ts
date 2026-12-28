// Parseo puro de un SVG a contornos absolutos en coordenadas de usuario (Y hacia
// abajo, como el SVG). Convierte todos los comandos de <path> (incluidos arcos y
// las variantes suaves S/T), las formas básicas (rect/circle/ellipse/line/poly*)
// y aplica los `transform` acumulados de los ancestros. El paso de SVG → fuente
// (flip de Y + escala al em) vive en fontbuild.ts; acá sólo geometría.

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
}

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

// Parsea el atributo `d` a comandos absolutos (en coords locales del elemento).
function parsePathData(d: string): Cmd[] {
  const cmds: Cmd[] = [];
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
  let m: RegExpExecArray | null;
  let cx = 0;
  let cy = 0; // posición actual
  let sx = 0;
  let sy = 0; // inicio del subpath
  let pcx = 0;
  let pcy = 0; // último punto de control (para S/T)
  let prevType = '';
  while ((m = re.exec(d))) {
    const code = m[1];
    const rel = code === code.toLowerCase();
    const up = code.toUpperCase();
    const n = tokenizeNums(m[2]);
    let i = 0;
    const rx = (v: number) => (rel ? cx + v : v);
    const ry = (v: number) => (rel ? cy + v : v);

    if (up === 'Z') {
      cmds.push({ type: 'Z' });
      cx = sx;
      cy = sy;
      prevType = 'Z';
      continue;
    }
    // sin números → comando inválido, lo salteamos
    if (!n.length) continue;

    while (i < n.length) {
      if (up === 'M') {
        const x = rx(n[i++]);
        const y = ry(n[i++]);
        cmds.push({ type: 'M', x, y });
        cx = x;
        cy = y;
        sx = x;
        sy = y;
        // los pares extra tras una M son líneas implícitas
        prevType = 'M';
        // tras moveto, subsiguientes coords son lineto
        while (i + 1 < n.length) {
          const lx = rel ? cx + n[i++] : n[i++];
          const ly = rel ? cy + n[i++] : n[i++];
          cmds.push({ type: 'L', x: lx, y: ly });
          cx = lx;
          cy = ly;
        }
      } else if (up === 'L') {
        const x = rx(n[i++]);
        const y = ry(n[i++]);
        cmds.push({ type: 'L', x, y });
        cx = x;
        cy = y;
        prevType = 'L';
      } else if (up === 'H') {
        const x = rel ? cx + n[i++] : n[i++];
        cmds.push({ type: 'L', x, y: cy });
        cx = x;
        prevType = 'H';
      } else if (up === 'V') {
        const y = rel ? cy + n[i++] : n[i++];
        cmds.push({ type: 'L', x: cx, y });
        cy = y;
        prevType = 'V';
      } else if (up === 'C') {
        const x1 = rx(n[i++]);
        const y1 = ry(n[i++]);
        const x2 = rx(n[i++]);
        const y2 = ry(n[i++]);
        const x = rx(n[i++]);
        const y = ry(n[i++]);
        cmds.push({ type: 'C', x1, y1, x2, y2, x, y });
        pcx = x2;
        pcy = y2;
        cx = x;
        cy = y;
        prevType = 'C';
      } else if (up === 'S') {
        const smooth = prevType === 'C' || prevType === 'S';
        const x1 = smooth ? 2 * cx - pcx : cx;
        const y1 = smooth ? 2 * cy - pcy : cy;
        const x2 = rx(n[i++]);
        const y2 = ry(n[i++]);
        const x = rx(n[i++]);
        const y = ry(n[i++]);
        cmds.push({ type: 'C', x1, y1, x2, y2, x, y });
        pcx = x2;
        pcy = y2;
        cx = x;
        cy = y;
        prevType = 'S';
      } else if (up === 'Q') {
        const x1 = rx(n[i++]);
        const y1 = ry(n[i++]);
        const x = rx(n[i++]);
        const y = ry(n[i++]);
        cmds.push({ type: 'Q', x1, y1, x, y });
        pcx = x1;
        pcy = y1;
        cx = x;
        cy = y;
        prevType = 'Q';
      } else if (up === 'T') {
        const smooth = prevType === 'Q' || prevType === 'T';
        const x1 = smooth ? 2 * cx - pcx : cx;
        const y1 = smooth ? 2 * cy - pcy : cy;
        const x = rx(n[i++]);
        const y = ry(n[i++]);
        cmds.push({ type: 'Q', x1, y1, x, y });
        pcx = x1;
        pcy = y1;
        cx = x;
        cy = y;
        prevType = 'T';
      } else if (up === 'A') {
        const arx = n[i++];
        const ary = n[i++];
        const rot = n[i++];
        const large = n[i++];
        const sweep = n[i++];
        const x = rx(n[i++]);
        const y = ry(n[i++]);
        for (const [x1, y1, x2, y2, ex, ey] of arcToCubics(cx, cy, arx, ary, rot, large, sweep, x, y)) {
          cmds.push({ type: 'C', x1, y1, x2, y2, x: ex, y: ey });
        }
        cx = x;
        cy = y;
        prevType = 'A';
      } else {
        break;
      }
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
function shapeToCmds(el: Element): Cmd[] | null {
  const num = (a: string) => Number(el.getAttribute(a) || 0);
  switch (el.tagName.toLowerCase()) {
    case 'rect': {
      const x = num('x');
      const y = num('y');
      const w = num('width');
      const h = num('height');
      if (w <= 0 || h <= 0) return [];
      return [
        { type: 'M', x, y },
        { type: 'L', x: x + w, y },
        { type: 'L', x: x + w, y: y + h },
        { type: 'L', x, y: y + h },
        { type: 'Z' },
      ];
    }
    case 'circle':
    case 'ellipse': {
      const cx = num('cx');
      const cy = num('cy');
      const rx = el.tagName.toLowerCase() === 'circle' ? num('r') : num('rx');
      const ry = el.tagName.toLowerCase() === 'circle' ? num('r') : num('ry');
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
      const pts = tokenizeNums(el.getAttribute('points') || '');
      if (pts.length < 4) return [];
      const cmds: Cmd[] = [{ type: 'M', x: pts[0], y: pts[1] }];
      for (let i = 2; i + 1 < pts.length; i += 2) cmds.push({ type: 'L', x: pts[i], y: pts[i + 1] });
      if (el.tagName.toLowerCase() === 'polygon') cmds.push({ type: 'Z' });
      return cmds;
    }
    default:
      return null;
  }
}

// Calcula el viewBox a partir del atributo o de width/height; si no hay, null.
function readViewBox(svg: Element): { x: number; y: number; w: number; h: number } | null {
  const vb = svg.getAttribute('viewBox');
  if (vb) {
    const n = tokenizeNums(vb);
    if (n.length === 4 && n[2] > 0 && n[3] > 0) return { x: n[0], y: n[1], w: n[2], h: n[3] };
  }
  const w = parseFloat(svg.getAttribute('width') || '');
  const h = parseFloat(svg.getAttribute('height') || '');
  if (w > 0 && h > 0) return { x: 0, y: 0, w, h };
  return null;
}

// Caja contenedora de una lista de comandos (para fallback de viewBox).
function cmdsBBox(cmds: Cmd[]): { x: number; y: number; w: number; h: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const put = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const c of cmds) {
    if (c.type === 'Z') continue;
    put(c.x, c.y);
    if (c.type === 'C') {
      put(c.x1, c.y1);
      put(c.x2, c.y2);
    }
    if (c.type === 'Q') put(c.x1, c.y1);
  }
  if (!isFinite(minX)) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: minX, y: minY, w: maxX - minX || 1, h: maxY - minY || 1 };
}

const GEOM = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);

// Parsea un documento SVG completo (string) a comandos absolutos en coords SVG.
export function parseSVG(text: string): ParsedSVG | null {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror')) return null;
  const svg = doc.documentElement;
  if (!svg || svg.tagName.toLowerCase() !== 'svg') return null;

  const warnings: string[] = [];
  const out: Cmd[] = [];
  const unsupported = new Set<string>();

  const walk = (el: Element, parentM: Mat): void => {
    const m = mul(parentM, parseTransform(el.getAttribute('transform')));
    const tag = el.tagName.toLowerCase();
    if (tag === 'path') {
      const d = el.getAttribute('d');
      if (d) out.push(...transformCmds(parsePathData(d), m));
    } else if (GEOM.has(tag)) {
      const c = shapeToCmds(el);
      if (c) out.push(...transformCmds(c, m));
    } else if (tag === 'text' || tag === 'image') {
      unsupported.add(tag);
    }
    for (const child of Array.from(el.children)) walk(child, m);
  };
  // walk aplica el transform propio de cada elemento (incluido el del root <svg>)
  walk(svg, IDENTITY);

  if (unsupported.size) {
    warnings.push(
      `Ignoré <${Array.from(unsupported).join('>, <')}> (vectorizá el texto antes de exportar).`,
    );
  }
  if (!out.length) return { cmds: [], viewBox: { x: 0, y: 0, w: 1, h: 1 }, warnings };

  const viewBox = readViewBox(svg) || cmdsBBox(out);
  return { cmds: out, viewBox, warnings };
}
