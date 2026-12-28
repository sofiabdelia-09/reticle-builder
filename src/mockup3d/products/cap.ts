// GORRA — baseball de 6 gajos o trucker (frente de espuma de una pieza y
// malla atrás). Todo procedural: la copa es una superficie paramétrica
// (superelipse por meridiano, más cuadrada adelante que atrás) con las
// costuras hundidas en la propia malla; la visera es una superficie
// DESARROLLABLE (un cartón curvado: cilindro inclinado) cuyo borde interno
// coincide exacto con el ruedo plano de la copa, que es de donde sale la
// curva real de una visera. Apoya en el piso como una gorra de verdad: sobre
// las puntas de la visera y el ruedo de atrás.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, fbm3, lathe, mergeGeometries, setShadows, tubeAlong } from '../geo';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;
const wrapPi = (x: number): number => x - Math.round(x / TAU) * TAU;
const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------- medidas ----

/** Zona imprimible: 11 × 6 cm sobre el frente, medida SOBRE la tela. */
const ART_W = 0.11;
const ART_H = 0.06;
/** Distancia (por la tela) del ruedo al centro de la zona. */
const ART_RISE = 0.05;

interface CrownShape {
  a: number; // semieje en X (m)
  b: number; // semieje en Z
  H: number; // alto de la copa
  nF: number; // exponente de la superelipse adelante (más alto = más cuadrado)
  nS: number; // a los lados (define la silueta de frente)
  nB: number; // atrás
  lean: number; // cuánto sube el hombro de adelante y baja el de atrás (rad aprox.)
  puff: number; // cuánto se infla cada gajo entre costuras
  soft: number; // amplitud de las ondas de tela floja (m)
  softFront: number; // fracción de esas ondas en el frente (la entretela lo tensa)
  seams: number[]; // ángulos de costura (rad; 0 = frente, crece hacia +X)
  depth: number; // hundimiento de la costura
  sigma: number; // medio ancho de la costura
  archHalf: number; // medio ancho angular de la abertura trasera
  archH: number; // alto de la abertura
}

/** Tela de la copa. La `canvas` del kit es un tafetán con hilos de grosor
 *  irregular: a escala de gorra la baldosa (1 cm) se repite a la vista y da
 *  un cuadrillé, sobre todo en colores claros. El punto del `cotton`, bien
 *  fino, se lee como una gabardina pareja: canalé de ~0,7 mm sin repetición. */
const CLOTH = 'cotton' as const;
const WEAVE = 70;

/** La gabardina de gorra es más seca y menos peluda que el jersey de remera. */
function tameCloth(m: THREE.MeshPhysicalMaterial): void {
  m.sheen = 0.3;
  m.normalScale.setScalar(0.8);
}
/** Fracción de la inclinación del plano superior justo bajo el botón. */
const LEAN_MID = 0.7;
const SHELL = 0.0022; // espesor de la copa
const VISOR_T = 0.0036;
const VISOR_TILT = 25 * DEG;
const VISOR_HALF = 64 * DEG; // hasta dónde abraza la copa
const VISOR_LEN = 0.07;

function shapeOf(style: string): CrownShape {
  const trucker = style === 'trucker';
  const seams = (trucker ? [60, 120, 180, 240, 300] : [0, 60, 120, 180, 240, 300]).map((d) => d * DEG);
  return {
    a: 0.085,
    b: 0.1,
    H: trucker ? 0.114 : 0.104,
    nF: trucker ? 3.0 : 2.5,
    nS: trucker ? 2.25 : 2.2,
    nB: trucker ? 1.85 : 1.82,
    lean: trucker ? 0.1 : 0.12,
    puff: trucker ? 0 : 0.0017,
    soft: trucker ? 0.0012 : 0.001,
    softFront: trucker ? 0 : 0.12,
    seams,
    depth: trucker ? 0.0006 : 0.0009,
    sigma: 0.0021,
    archHalf: 21 * DEG,
    archH: 0.046,
  };
}

// ---------------------------------------------------------------- copa ----

/** Exponente 2/n del meridiano en ese ángulo (constante en todo el frente
 *  para que las filas de la zona imprimible queden a nivel). */
function expoAt(S: CrownShape, th: number): number {
  const c = Math.cos(th);
  const f = smooth(0.42, 0.8, c);
  const k = smooth(0.05, 0.75, -c);
  return 2 / (S.nS + (S.nF - S.nS) * f + (S.nB - S.nS) * k);
}

/** Punto de la copa: `th` alrededor del eje Y, `ph` de 0 (ruedo) a π/2 (botón). */
function surf(S: CrownShape, th: number, ph: number, out: THREE.Vector3): THREE.Vector3 {
  const e = expoAt(S, th);
  const s = Math.pow(Math.max(Math.cos(ph), 0), e);
  const sp = Math.max(Math.sin(ph), 0);
  const y = S.H * Math.pow(sp, e);
  const rl = s * (S.a + S.b) * 0.5;
  // Costuras: un surco gaussiano que se apaga bajo el botón.
  let g = 0;
  for (const sm of S.seams) {
    const d = (wrapPi(th - sm) * rl) / S.sigma;
    // La del centro del frente va más plana: encima se estampa.
    if (Math.abs(d) < 4) g += Math.exp(-d * d) * (sm === 0 ? 0.4 : 1);
  }
  g = Math.min(1, g) * (1 - smooth(0.8 * S.H, 0.97 * S.H, y));
  // Entre costuras el gajo se infla apenas (tela tensada sobre la entretela).
  const cth = Math.cos(th);
  const structured = smooth(0.35, 0.62, cth);
  let puff = 0;
  if (S.puff > 0) puff = S.puff * (1 - 0.4 * structured) * (0.5 - 0.5 * Math.cos(6 * th)) * Math.sin(Math.min(ph * 2.2, Math.PI));
  // Tela floja: ondas suaves y anchas, apagadas en el ruedo (ahí calzan la
  // visera, la sudadera y el cierre) y bajo el botón. Sin esto la copa es un
  // domo perfecto y se lee como plástico.
  let soft = 0;
  if (S.soft > 0) {
    const m = smooth(0.006, 0.034, y) * (1 - smooth(0.8 * S.H, 0.98 * S.H, y)) * (1 - (1 - S.softFront) * structured);
    if (m > 0) {
      const x0 = S.a * s * Math.sin(th);
      const z0 = S.b * s * cth;
      soft = S.soft * m * (fbm3(x0 * 21 + 3.1, y * 17 + 1.7, z0 * 21 + 5.3, 2, 7) + 0.45 * fbm3(x0 * 55, y * 38, z0 * 55, 2, 19));
    }
  }
  const k = 1 + (puff + soft - S.depth * g) / Math.max(rl, 0.02);
  const z = S.b * s * k * cth;
  // El plano de arriba cae hacia atrás: el hombro del frente queda más alto
  // que el de la nuca, como en una gorra real (si no, es un bombín).
  // (atrás baja menos: si no, la nuca queda recta como una cuña).
  return out.set(S.a * s * k * Math.sin(th), y + S.lean * (LEAN_MID + (1 - LEAN_MID) * Math.tanh(z / 0.035)) * z * sp, z);
}

/** Alto del borde inferior: 0 salvo en la abertura trasera (arco). */
function archAt(S: CrownShape, th: number): number {
  const d = Math.abs(wrapPi(th - Math.PI)) / S.archHalf;
  if (d >= 1) return 0;
  return S.archH * Math.pow(1 - Math.pow(d, 2.3), 1 / 2.3);
}

/** `ph` del punto que queda a la altura `y` en ese meridiano. */
function phiAtY(S: CrownShape, th: number, y: number): number {
  // Por bisección: con la inclinación del plano superior no hay inversa cerrada.
  let lo = 0;
  let hi = Math.PI / 2;
  for (let k = 0; k < 26; k++) {
    const mid = (lo + hi) / 2;
    if (surf(S, th, mid, _e).y < y) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** `t` (0 = borde inferior, 1 = botón) → `ph`. El reparto t^(1/e) deja las
 *  filas parejas en altura cerca del ruedo, donde el meridiano es vertical. */
function phiOf(S: CrownShape, th: number, t: number): number {
  const e = expoAt(S, th);
  const h = archAt(S, th);
  const p0 = h > 0 ? phiAtY(S, th, h) : 0;
  return p0 + (Math.PI / 2 - p0) * Math.pow(t, 1 / e);
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const _e = new THREE.Vector3();

/** Normal exterior por diferencias finitas de la superficie (no de la
 *  grilla): los gajos se arman por separado y así empalman sin costura de luz. */
function normalAt(S: CrownShape, th: number, ph: number, out: THREE.Vector3): THREE.Vector3 {
  if (ph > Math.PI / 2 - 4e-3) return out.set(0, 1, -S.lean * LEAN_MID).normalize();
  const h = 1.2e-3;
  surf(S, th + h, ph, _a).sub(surf(S, th - h, ph, _b));
  surf(S, th, ph + h, _c).sub(surf(S, th, Math.max(ph - h, 1e-5), _d));
  return out.crossVectors(_a, _c).normalize();
}

interface PanelOut {
  outer: THREE.BufferGeometry;
  inner: THREE.BufferGeometry | null;
}

/** Un gajo de la copa entre dos ángulos. `uv` en metros con la trama a plomo
 *  en el eje del gajo (como una pieza cortada plana); `artUv` siguiendo la
 *  tela: u = arco horizontal desde el centro del frente, v = arco de meridiano. */
function buildPanel(S: CrownShape, th0: number, th1: number, opts: { art: boolean; inner: boolean }): PanelOut {
  const cols = Math.round(((th1 - th0) / (60 * DEG)) * 72);
  const rows = 60;
  const nx = cols + 1;
  const count = nx * (rows + 1);
  const pos = new Float32Array(count * 3);
  const nor = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  const art = opts.art ? new Float32Array(count * 2) : null;
  const mid = (th0 + th1) / 2;
  const P = new THREE.Vector3();
  const N = new THREE.Vector3();
  for (let i = 0; i <= rows; i++) {
    for (let j = 0; j <= cols; j++) {
      const th = th0 + ((th1 - th0) * j) / cols;
      const ph = phiOf(S, th, i / rows);
      surf(S, th, ph, P);
      normalAt(S, th, ph, N);
      const o = i * nx + j;
      pos.set([P.x, P.y, P.z], o * 3);
      nor.set([N.x, N.y, N.z], o * 3);
    }
  }
  const dist = (p: number, q: number) => Math.hypot(pos[p * 3] - pos[q * 3], pos[p * 3 + 1] - pos[q * 3 + 1], pos[p * 3 + 2] - pos[q * 3 + 2]);
  // v = largo de meridiano acumulado (arranca en la altura real del borde).
  const sv = new Float32Array(count);
  for (let j = 0; j <= cols; j++) {
    sv[j] = pos[j * 3 + 1];
    for (let i = 1; i <= rows; i++) sv[i * nx + j] = sv[(i - 1) * nx + j] + dist(i * nx + j, (i - 1) * nx + j);
  }
  // Columna del centro del frente (th = 0) si este gajo la contiene.
  const j0 = Math.round(((0 - th0) / (th1 - th0)) * cols);
  for (let i = 0; i <= rows; i++) {
    for (let j = 0; j <= cols; j++) {
      const o = i * nx + j;
      const th = th0 + ((th1 - th0) * j) / cols;
      uv[o * 2] = (th - mid) * Math.hypot(pos[o * 3], pos[o * 3 + 2]);
      uv[o * 2 + 1] = sv[o];
    }
    if (art && j0 >= 0 && j0 <= cols) {
      let su = 0;
      const put = (j: number) => {
        const o = i * nx + j;
        art[o * 2] = 0.5 + su / ART_W;
        art[o * 2 + 1] = 0.5 + (sv[o] - ART_RISE) / ART_H;
      };
      put(j0);
      for (let j = j0 + 1; j <= cols; j++) {
        su += dist(i * nx + j, i * nx + j - 1);
        put(j);
      }
      su = 0;
      for (let j = j0 - 1; j >= 0; j--) {
        su -= dist(i * nx + j, i * nx + j + 1);
        put(j);
      }
    }
  }
  const idx: number[] = [];
  const idxIn: number[] = [];
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = i * nx + j;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
      idxIn.push(a, c, b, b, c, d);
    }
  }
  const outer = new THREE.BufferGeometry();
  outer.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  outer.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  outer.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (art) outer.setAttribute('artUv', new THREE.BufferAttribute(art, 2));
  outer.setIndex(idx);

  let inner: THREE.BufferGeometry | null = null;
  if (opts.inner) {
    const ip = new Float32Array(count * 3);
    const inn = new Float32Array(count * 3);
    for (let k = 0; k < count * 3; k++) {
      ip[k] = pos[k] - nor[k] * SHELL;
      inn[k] = -nor[k];
    }
    inner = new THREE.BufferGeometry();
    inner.setAttribute('position', new THREE.BufferAttribute(ip, 3));
    inner.setAttribute('normal', new THREE.BufferAttribute(inn, 3));
    inner.setAttribute('uv', new THREE.BufferAttribute(uv.slice(), 2));
    inner.setIndex(idxIn);
  }
  return { outer, inner };
}

/** Marco sobre el borde inferior de la copa: punto, normal, tangente del
 *  borde y la dirección "hacia la tela" (perpendicular al borde, sobre la
 *  superficie). Sirve para dobladillo, pespunte y cintas. */
function edgeFrame(S: CrownShape, th: number): { p: THREE.Vector3; n: THREE.Vector3; e: THREE.Vector3; up: THREE.Vector3 } {
  const p = surf(S, th, phiOf(S, th, 0), new THREE.Vector3());
  const n = normalAt(S, th, phiOf(S, th, 0), new THREE.Vector3());
  const h = 0.004;
  const e = surf(S, th + h, phiOf(S, th + h, 0), new THREE.Vector3()).sub(surf(S, th - h, phiOf(S, th - h, 0), _a));
  e.addScaledVector(n, -e.dot(n)).normalize();
  const up = new THREE.Vector3().crossVectors(n, e).normalize();
  return { p, n, e, up };
}

// -------------------------------------------------------------- cintas ----

interface Frame {
  p: THREE.Vector3;
  n: THREE.Vector3; // hacia afuera de la superficie
  side: THREE.Vector3; // a lo ancho de la cinta
}

/** Barre un perfil 2D `[a lo ancho, hacia afuera]` por una serie de marcos.
 *  `closed` cierra el perfil (pieza suelta) en vez de apoyarlo en la tela. */
function ribbon(frames: Frame[], profile: [number, number][], closed: boolean): THREE.BufferGeometry {
  const np = profile.length + (closed ? 1 : 0);
  const pos: number[] = [];
  const uv: number[] = [];
  let len = 0;
  frames.forEach((f, i) => {
    if (i > 0) len += f.p.distanceTo(frames[i - 1].p);
    let girth = 0;
    for (let k = 0; k < np; k++) {
      const [c, h] = profile[k % profile.length];
      if (k > 0) {
        const q = profile[(k - 1) % profile.length];
        girth += Math.hypot(c - q[0], h - q[1]);
      }
      pos.push(f.p.x + f.side.x * c + f.n.x * h, f.p.y + f.side.y * c + f.n.y * h, f.p.z + f.side.z * c + f.n.z * h);
      uv.push(len, girth);
    }
  });
  // Orientación: el perfil recorre de -side a +side por arriba.
  const dir = new THREE.Vector3().subVectors(frames[1].p, frames[0].p);
  const flip = new THREE.Vector3().crossVectors(dir, frames[0].side).dot(frames[0].n) < 0;
  const idx: number[] = [];
  for (let i = 0; i < frames.length - 1; i++) {
    for (let k = 0; k < np - 1; k++) {
      const a = i * np + k;
      const b = (i + 1) * np + k;
      const c = a + 1;
      const d = b + 1;
      if (flip) idx.push(a, c, b, c, d, b);
      else idx.push(a, b, c, c, b, d);
    }
  }
  if (closed) {
    // Tapas planas en las puntas.
    for (const end of [0, frames.length - 1]) {
      const base = pos.length / 3;
      for (let k = 0; k < profile.length; k++) {
        const o = (end * np + k) * 3;
        pos.push(pos[o], pos[o + 1], pos[o + 2]);
        uv.push(profile[k][0], profile[k][1]);
      }
      for (let k = 1; k < profile.length - 1; k++) {
        if ((end === 0) !== flip) idx.push(base, base + k, base + k + 1);
        else idx.push(base, base + k + 1, base + k);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Perfil de cinta cosida sobre la tela: plana con los cantos volcados. */
function tapeProfile(hw: number, t: number): [number, number][] {
  const r = Math.min(t * 1.6, hw * 0.5);
  const out: [number, number][] = [];
  for (let k = 0; k <= 4; k++) {
    const a = (k / 4) * (Math.PI / 2);
    out.push([-hw + r * (1 - Math.cos(a)), -0.0002 + (t + 0.0002) * Math.sin(a)]);
  }
  for (let k = 4; k >= 0; k--) {
    const a = (k / 4) * (Math.PI / 2);
    out.push([hw - r * (1 - Math.cos(a)), -0.0002 + (t + 0.0002) * Math.sin(a)]);
  }
  return out;
}

/** Perfil cerrado de tira plástica (rectángulo de cantos redondeados). */
function barProfile(hw: number, ht: number): [number, number][] {
  const r = ht * 0.95;
  const out: [number, number][] = [];
  const corner = (cx: number, cy: number, a0: number) => {
    for (let k = 0; k <= 3; k++) {
      const a = a0 + (k / 3) * (Math.PI / 2);
      out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  };
  corner(-hw + r, ht - r, Math.PI / 2);
  corner(-hw + r, -ht + r, Math.PI);
  corner(hw - r, -ht + r, Math.PI * 1.5);
  corner(hw - r, ht - r, 0);
  return out.reverse();
}

/** Pespunte: un hilo que asoma por tramos (puntadas) y se hunde entre una y
 *  otra. El eje va apenas bajo la tela, así el tramo fino queda escondido. */
function stitch(points: THREE.Vector3[], radius = 0.00034, pitch = 0.0027): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const n = Math.max(2, Math.round(curve.getLength() / pitch));
  return tubeAlong(curve, {
    radius,
    tubularSegments: n * 6,
    radialSegments: 6,
    caps: false,
    radiusAt: (t) => {
      const f = (t * n) % 1;
      return 0.1 + 0.9 * smooth(0, 0.16, f) * (1 - smooth(0.66, 0.82, f));
    },
  });
}

// -------------------------------------------------------------- visera ----

interface Visor {
  geo: THREE.BufferGeometry;
  /** Punto sobre la cara (side = +1 arriba, -1 abajo) a `d` metros del canto
   *  exterior, para `s` en -1..1 a lo ancho; null si ahí la visera es más corta. */
  at(s: number, d: number, side: number): THREE.Vector3 | null;
}

function buildVisor(S: CrownShape): Visor {
  const sa = Math.sin(VISOR_TILT);
  const ca = Math.cos(VISOR_TILT);
  // El borde interno entra apenas en el espesor de la copa.
  const a1 = S.a * 0.986;
  const b1 = S.b * 0.986;
  const x1 = 0.93 * a1;
  // Flecha del arco en función de x: sale de exigir que el borde interno caiga
  // sobre el ruedo (elipse plana). Más allá de x1 sigue recta (la elipse se
  // pone vertical y la visera es más ancha que la copa).
  const E = (x: number): number => {
    const ax = Math.abs(x);
    if (ax <= x1) return 1 - Math.sqrt(1 - (ax / a1) ** 2);
    const r = Math.sqrt(1 - (x1 / a1) ** 2);
    return 1 - r + (x1 / (a1 * a1) / r) * (ax - x1);
  };
  const dE = (x: number): number => {
    const ax = Math.min(Math.abs(x), x1);
    return (Math.sign(x) * (ax / (a1 * a1))) / Math.sqrt(1 - (ax / a1) ** 2);
  };
  /** Planta (x, q = avance sobre el eje inclinado) + desplazamiento normal → mundo. */
  const world = (x: number, q: number, off: number, out: THREE.Vector3): THREE.Vector3 => {
    const yp = -sa * b1 * E(x);
    const dd = sa * b1 * dE(x);
    const l = Math.hypot(dd, 1);
    return out.set(x + (dd / l) * off, yp * ca - q * sa + (ca / l) * off, b1 + yp * sa + q * ca + (sa / l) * off);
  };
  const xc = a1 * Math.sin(VISOR_HALF);
  const qc = -ca * b1 * E(xc);
  const inner = (s: number): [number, number] => {
    const x = a1 * Math.sin(s * VISOR_HALF);
    return [x, -ca * b1 * E(x)];
  };
  // Canto exterior: Bézier de la punta lateral al centro del frente.
  const outerEdge = (s: number): [number, number] => {
    const u = 1 - Math.abs(s);
    const v = 1 - u;
    const bx = [xc, xc + 0.019, 0.064, 0];
    const bq = [qc, qc + 0.05, VISOR_LEN, VISOR_LEN];
    const w = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
    const x = bx[0] * w[0] + bx[1] * w[1] + bx[2] * w[2] + bx[3] * w[3];
    const q = bq[0] * w[0] + bq[1] * w[1] + bq[2] * w[2] + bq[3] * w[3];
    return [x * Math.sign(s || 1), q];
  };

  const NS = 120;
  const NW = 20;
  const NA = 8;
  const perS = NW + 1 + (NA - 1) + NW + 1;
  const pos = new Float32Array((NS + 1) * perS * 3);
  const uv = new Float32Array((NS + 1) * perS * 2);
  const P = new THREE.Vector3();
  const half = VISOR_T / 2;
  for (let i = 0; i <= NS; i++) {
    const s = -1 + (2 * i) / NS;
    const I = inner(s);
    const O = outerEdge(s);
    const L = Math.hypot(O[0] - I[0], O[1] - I[1]);
    const w1 = Math.max(0, 1 - half / Math.max(L, 1e-6));
    let k = 0;
    const put = (w: number, off: number, vOff: number) => {
      world(I[0] + (O[0] - I[0]) * w, I[1] + (O[1] - I[1]) * w, off, P);
      const o = i * perS + k++;
      pos.set([P.x, P.y, P.z], o * 3);
      uv[o * 2] = I[0] + (O[0] - I[0]) * w + vOff;
      uv[o * 2 + 1] = I[1] + (O[1] - I[1]) * w;
    };
    for (let j = 0; j <= NW; j++) put((w1 * j) / NW, half, 0);
    for (let j = 1; j < NA; j++) {
      const a = (j / NA) * Math.PI;
      put(w1 + (1 - w1) * Math.sin(a), half * Math.cos(a), 0);
    }
    // La cara de abajo lleva la trama corrida para que no calque la de arriba.
    for (let j = NW; j >= 0; j--) put((w1 * j) / NW, -half, 0.37);
  }
  const idx: number[] = [];
  for (let i = 0; i < NS; i++) {
    for (let k = 0; k < perS - 1; k++) {
      const a = i * perS + k;
      const b = (i + 1) * perS + k;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Si el recorrido quedó al revés (normal de arriba mirando abajo), se invierte.
  const mid = (NS / 2) * perS + Math.floor(NW / 2);
  if ((geo.getAttribute('normal') as THREE.BufferAttribute).getY(mid) < 0) {
    for (let k = 0; k < idx.length; k += 3) [idx[k + 1], idx[k + 2]] = [idx[k + 2], idx[k + 1]];
    geo.setIndex(idx);
    geo.computeVertexNormals();
  }
  return {
    geo,
    at(s, d, side) {
      const I = inner(s);
      const O = outerEdge(s);
      const L = Math.hypot(O[0] - I[0], O[1] - I[1]);
      if (L < d + 0.005) return null;
      const w = 1 - d / L;
      return world(I[0] + (O[0] - I[0]) * w, I[1] + (O[1] - I[1]) * w, side * (half - 0.00006), new THREE.Vector3());
    },
  };
}

// --------------------------------------------------------------- malla ----

/** Mapa de alfa de la malla trucker: agujeros en tresbolillo. Una baldosa
 *  = 3 × 5,2 mm (se repite por `uv` en metros). */
const MESH_TILE: [number, number] = [0.003, 0.0052];
function meshAlpha(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  const hole = (x: number, y: number) => {
    g.beginPath();
    g.ellipse(x * c.width, y * c.height, c.width * 0.33, c.height * 0.33 * (MESH_TILE[0] / MESH_TILE[1]) * 1.02, 0, 0, TAU);
    g.fill();
  };
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) hole(x, y);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1 / MESH_TILE[0], 1 / MESH_TILE[1]);
  tex.anisotropy = 8;
  return tex;
}

// ------------------------------------------------------------- colores ----

/** Hilo "al tono": el color de la tela corrido un poco hacia el contraste. */
function threadTone(base: string, contrast: boolean): THREE.Color {
  const c = new THREE.Color(base);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  const dark = hsl.l < 0.5;
  if (contrast) return new THREE.Color(dark ? '#f1eee6' : '#1c1d21');
  return c.lerp(new THREE.Color(dark ? '#ffffff' : '#000000'), dark ? 0.07 : 0.1);
}

// ---------------------------------------------------------------- zonas ----

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const seam = String(o.style ?? 'baseball') !== 'trucker';
  return [
    {
      id: 'front',
      label: 'Frente',
      width: 2048,
      height: Math.round((2048 * ART_H) / ART_W),
      physicalCm: { w: ART_W * 100, h: ART_H * 100 },
      drawGuide(ctx, w, h) {
        const lw = Math.max(1.5, w / 700);
        ctx.save();
        ctx.lineWidth = lw;
        // Borde de la zona y margen seguro (la copa se curva hacia los lados).
        ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
        ctx.beginPath();
        ctx.roundRect(lw, lw, w - lw * 2, h - lw * 2, h * 0.06);
        ctx.stroke();
        const m = h * 0.08;
        ctx.setLineDash([w / 90, w / 130]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
        ctx.beginPath();
        ctx.roundRect(m, m, w - m * 2, h - m * 2, h * 0.05);
        ctx.stroke();
        // En la de 6 gajos la costura central cruza el arte.
        if (seam) {
          ctx.setLineDash([w / 160, w / 110]);
          ctx.strokeStyle = 'rgba(255, 255, 255, .5)';
          ctx.beginPath();
          ctx.moveTo(w / 2, 0);
          ctx.lineTo(w / 2, h);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(255, 255, 255, .6)';
          ctx.font = `${Math.round(h * 0.035)}px system-ui, sans-serif`;
          ctx.fillText('costura central', w / 2 + h * 0.02, h - m - h * 0.02);
        }
        // Abajo arranca la visera.
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(34, 211, 238, .75)';
        ctx.font = `${Math.round(h * 0.035)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText('▼ visera', w / 2, h - m * 0.3);
        ctx.restore();
      },
    },
  ];
}

// --------------------------------------------------------------- vistas ----

/** Centro visual de la gorra apoyada: el pivote de la órbita. */
const PIVOT = new THREE.Vector3(0, 0.062, 0.03);

/** Cámara mirando a `aim` desde un azimut/elevación a `dist` metros. `aim`
 *  es el punto que queda en el centro del cuadro (se elige para que entre
 *  justo la caja del producto: el motor aleja cualquier vista general que la
 *  recorte). El objetivo que se devuelve es el punto de ese mismo rayo más
 *  cercano al centro de la gorra: misma imagen, pero al orbitar se gira
 *  alrededor de la gorra y no de un punto en el aire. */
function orbit(id: string, label: string, az: number, el: number, dist: number, aim: [number, number, number], fov = 28): CameraView {
  const a = az * DEG;
  const e = el * DEG;
  const u = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
  const t = new THREE.Vector3(...aim);
  const pos = t.clone().addScaledVector(u, dist);
  t.addScaledVector(u, PIVOT.clone().sub(t).dot(u));
  return { id, label, position: [pos.x, pos.y, pos.z], target: [t.x, t.y, t.z], fov };
}

// Encuadres para 3:2 con la gorra llenando el cuadro todo lo que el motor
// deja. La inicial es la de catálogo: tres cuartos apenas desde arriba, con
// el frente (el arte) casi de lleno y la visera en escorzo.
const VIEWS: CameraView[] = [
  orbit('three-quarter', 'Tres cuartos', 32, 17, 0.43, [0.03, 0.064, 0.096]),
  orbit('front', 'Frente', 0, 9, 0.36, [0, 0.06, 0.096]),
  orbit('side', 'Perfil', 90, 6, 0.445, [0.03, 0.08, 0.032]),
  orbit('top', 'Desde arriba', 0, 68, 0.63, [0, 0.088, 0.036]),
  orbit('back', 'Cierre trasero', 150, 16, 0.47, [0.006, 0.05, 0]),
  orbit('detail', 'Detalle del frente', 20, 13, 0.35, [0, 0.05, 0.075], 30),
];

/** Colores de gorra de catálogo (negro, marino, grafito, gris, hueso, caqui,
 *  oliva, verde inglés, bordó, rojo, azul francia, mostaza). */
const SWATCHES = ['#17191d', '#1c2946', '#3a3d45', '#8a8f97', '#ece7da', '#c8b28c', '#4b5338', '#1e4a39', '#7b1e2b', '#c2282d', '#2557b8', '#dba522'];
const DEF_COLOR = '#1c2946';

const def: ProductDef = {
  id: 'cap',
  name: 'Gorra',
  category: 'indumentaria',
  description: 'Gorra baseball de 6 gajos o trucker con malla, visera curva y cierre snapback.',
  order: 30,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M8 30c0-11 6.5-19 15-19s15 8 15 19"/><path d="M8 30c5-2.2 11-3.2 17-3 6.5.2 12.5 2 18 5.5-2.5 2.6-6 3.6-9.5 2.6C27 33.200 17 31.200 8 30z"/>' +
    '<path d="M23 11v15.500" stroke-width="1.400"/><circle cx="23" cy="10" r="1.300"/></svg>',
  placement: 'ground',
  printAreas: areasFor({ style: 'baseball' }),
  areasFor,
  options: [
    {
      id: 'style',
      label: 'Estilo',
      type: 'select',
      default: 'baseball',
      choices: [
        { value: 'baseball', label: 'Baseball · 6 gajos' },
        { value: 'trucker', label: 'Trucker · frente de espuma y malla' },
      ],
    },
    { id: 'crownColor', label: 'Color de la copa', type: 'color', default: DEF_COLOR, swatches: SWATCHES },
    { id: 'visorColor', label: 'Color de la visera', type: 'color', default: DEF_COLOR, swatches: SWATCHES },
    { id: 'meshColor', label: 'Color de la malla (trucker)', type: 'color', default: DEF_COLOR, swatches: SWATCHES },
    { id: 'contrastStitch', label: 'Costuras en contraste', type: 'toggle', default: false },
    {
      id: 'finish',
      label: 'Técnica',
      type: 'select',
      default: 'vinyl',
      choices: [
        { value: 'vinyl', label: 'DTF / vinilo textil' },
        { value: 'ink', label: 'Sublimado / serigrafía' },
      ],
    },
  ],
  views: VIEWS,

  build(ctx) {
    const o = ctx.options;
    const style = String(o.style ?? 'baseball');
    const trucker = style === 'trucker';
    const S = shapeOf(style);
    let crownColor = String(o.crownColor ?? DEF_COLOR);
    let visorColor = String(o.visorColor ?? DEF_COLOR);
    let meshColor = String(o.meshColor ?? DEF_COLOR);
    let contrast = o.contrastStitch === true;
    const finish = o.finish === 'ink' ? 'ink' : 'vinyl';
    const kit = ctx.kit;

    const root = new THREE.Group();
    const cap = new THREE.Group();
    root.add(cap);

    // ---- materiales
    // El frente trucker es poliéster sobre espuma: trama más fina y pareja.
    const frontMat = kit.printable(CLOTH, ctx.art.front, { color: crownColor, finish, detailScale: trucker ? WEAVE * 1.25 : WEAVE });
    const panelMat = kit.surface(CLOTH, { color: crownColor, detailScale: WEAVE });
    const liningMat = kit.surface(CLOTH, { color: crownColor, detailScale: WEAVE, roughness: 1 });
    const visorMat = kit.surface(CLOTH, { color: visorColor, detailScale: WEAVE });
    for (const m of [frontMat, panelMat, liningMat, visorMat]) tameCloth(m);
    const bandMat = kit.surface('cotton', { color: '#121316' });
    const strapMat = kit.surface('soft-plastic', { color: '#141518', roughness: 0.5 });
    const crownThread = kit.surface('cotton', { detailScale: 90, roughness: 0.8 });
    const visorThread = kit.surface('cotton', { detailScale: 90, roughness: 0.8 });
    const holeMat = kit.surface('rubber', { color: '#050506', roughness: 1 });
    let meshMat: THREE.MeshPhysicalMaterial | null = null;
    let tapeMat: THREE.MeshPhysicalMaterial | null = null;
    let alpha: THREE.CanvasTexture | null = null;
    if (trucker) {
      alpha = meshAlpha();
      meshMat = kit.surface('soft-plastic', { color: meshColor, side: THREE.DoubleSide, roughness: 0.7 });
      meshMat.alphaMap = alpha;
      meshMat.alphaTest = 0.5;
      // Los agujeros no proyectan sombra (la malla deja pasar la luz).
      meshMat.shadowSide = THREE.DoubleSide;
      tapeMat = kit.surface('canvas', { color: meshColor, detailScale: 60 });
    }
    // El hilo al tono no tiene que brillar más que la tela.
    crownThread.sheen = 0;
    visorThread.sheen = 0;
    const paintThreads = () => {
      kit.setColor(crownThread, threadTone(trucker ? meshColor : crownColor, contrast).getHex());
      kit.setColor(visorThread, threadTone(visorColor, contrast).getHex());
    };
    paintThreads();

    // ---- copa
    const frontOuter: THREE.BufferGeometry[] = [];
    const sideOuter: THREE.BufferGeometry[] = [];
    const inners: THREE.BufferGeometry[] = [];
    const frontSpans: [number, number][] = trucker ? [[-60, 60]] : [[-60, 0], [0, 60]];
    for (const [d0, d1] of frontSpans) {
      const p = buildPanel(S, d0 * DEG, d1 * DEG, { art: true, inner: true });
      frontOuter.push(p.outer);
      inners.push(p.inner!);
    }
    for (const d0 of [60, 120, 180, 240]) {
      const p = buildPanel(S, d0 * DEG, (d0 + 60) * DEG, { art: false, inner: !trucker });
      sideOuter.push(p.outer);
      if (p.inner) inners.push(p.inner);
    }
    const merge = (list: THREE.BufferGeometry[]) => {
      const g = list.length === 1 ? list[0] : mergeGeometries(list);
      if (list.length > 1) for (const x of list) x.dispose();
      return g;
    };
    cap.add(new THREE.Mesh(merge(frontOuter), frontMat));
    cap.add(new THREE.Mesh(merge(sideOuter), meshMat ?? panelMat));
    const lining = new THREE.Mesh(merge(inners), liningMat);
    lining.userData.noCast = true;
    cap.add(lining);

    // ---- dobladillo del ruedo (tapa el canto entre tela y forro) + pespunte
    const hemPts: THREE.Vector3[] = [];
    const hemStitch: THREE.Vector3[] = [];
    const NH = 432;
    for (let i = 0; i < NH; i++) {
      const th = -Math.PI + (i / NH) * TAU + 0.5 * (TAU / NH);
      const f = edgeFrame(S, th);
      hemPts.push(f.p.clone().addScaledVector(f.n, -SHELL * 0.5).addScaledVector(f.up, 0.0003));
      hemStitch.push(f.p.clone().addScaledVector(f.up, 0.0062).addScaledVector(f.n, -0.00016));
    }
    const hem = tubeAlong(hemPts, { radius: SHELL * 0.5 + 0.0005, closed: true, tubularSegments: NH * 2, radialSegments: 10 });
    const hemMesh = new THREE.Mesh(hem, trucker ? tapeMat! : panelMat);
    cap.add(hemMesh);

    const crownStitches: THREE.BufferGeometry[] = [];
    const tapes: THREE.BufferGeometry[] = [];
    if (!trucker) {
      hemStitch.push(hemStitch[0].clone());
      crownStitches.push(stitch(hemStitch));
    } else {
      // Trucker: cinta de base que también ribetea la abertura trasera.
      const frames: Frame[] = [];
      for (let i = 0; i <= 300; i++) {
        const th = (62 + (236 * i) / 300) * DEG;
        const f = edgeFrame(S, th);
        frames.push({ p: f.p.clone().addScaledVector(f.up, 0.0062), n: f.n, side: f.up });
      }
      tapes.push(ribbon(frames, tapeProfile(0.0066, 0.0007), false));
    }

    // ---- costuras: doble pespunte (baseball) o cinta de unión (trucker)
    const P = new THREE.Vector3();
    const N = new THREE.Vector3();
    const T = new THREE.Vector3();
    for (const sm of S.seams) {
      const isFrontCenter = Math.abs(wrapPi(sm)) < 1e-6;
      if (trucker) {
        const frames: Frame[] = [];
        for (let i = 0; i <= 70; i++) {
          const t = 0.012 + (0.94 * i) / 70;
          const ph = phiOf(S, sm, t);
          surf(S, sm, ph, P);
          normalAt(S, sm, ph, N);
          // A lo ancho: horizontal, tangente a la copa.
          T.set(Math.cos(sm), 0, -Math.sin(sm));
          T.addScaledVector(N, -T.dot(N)).normalize();
          frames.push({ p: P.clone(), n: N.clone(), side: T.clone() });
        }
        tapes.push(ribbon(frames, tapeProfile(0.0048, 0.0009), false));
        continue;
      }
      for (const sgn of [-1, 1]) {
        const pts: THREE.Vector3[] = [];
        // La costura del centro del frente va sin pespunte bajo la zona
        // imprimible: arranca recién por encima del arte.
        const t0 = isFrontCenter ? 0.52 : 0.06;
        for (let i = 0; i <= 60; i++) {
          const t = t0 + ((0.93 - t0) * i) / 60;
          const ph = phiOf(S, sm, t);
          const rl = Math.max(0.006, Math.pow(Math.cos(ph), expoAt(S, sm)) * (S.a + S.b) * 0.5);
          const th = sm + (sgn * 0.0036) / rl;
          surf(S, th, ph, P);
          normalAt(S, th, ph, N);
          pts.push(P.clone().addScaledVector(N, -0.00008));
        }
        crownStitches.push(stitch(pts));
      }
    }
    if (crownStitches.length) cap.add(new THREE.Mesh(merge(crownStitches), crownThread));
    if (tapes.length) cap.add(new THREE.Mesh(merge(tapes), tapeMat!));

    // ---- botón
    const btn: [number, number][] = [];
    for (let k = 0; k <= 12; k++) {
      const a = (k / 12) * (Math.PI / 2);
      btn.push([0.0095 * Math.pow(Math.cos(a), 0.7), 0.0052 * Math.sin(a)]);
    }
    const button = new THREE.Mesh(lathe([[0.0095, -0.0012], ...btn], { segments: 48 }), visorMat);
    button.position.y = S.H - 0.0016;
    button.rotation.x = -Math.atan(S.lean * LEAN_MID);
    cap.add(button);

    // ---- ojales bordados (sólo baseball; la malla ya ventila)
    if (!trucker) {
      const rings: THREE.BufferGeometry[] = [];
      const holes: THREE.BufferGeometry[] = [];
      const q = new THREE.Quaternion();
      const m = new THREE.Matrix4();
      for (const d of [90, 150, 210, 270]) {
        const th = d * DEG;
        const ph = phiOf(S, th, 0.6);
        surf(S, th, ph, P);
        normalAt(S, th, ph, N);
        q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), N);
        m.compose(P.clone().addScaledVector(N, 0.0002), q, new THREE.Vector3(1, 1, 0.55));
        const ring = new THREE.TorusGeometry(0.0027, 0.001, 8, 28);
        ring.applyMatrix4(m);
        rings.push(ring);
        const hole = new THREE.CircleGeometry(0.0021, 20);
        m.compose(P.clone().addScaledVector(N, 0.00035), q, new THREE.Vector3(1, 1, 1));
        hole.applyMatrix4(m);
        holes.push(hole);
      }
      cap.add(new THREE.Mesh(merge(rings), crownThread), new THREE.Mesh(merge(holes), holeMat));
    }

    // ---- visera + pespuntes paralelos al canto
    const visor = buildVisor(S);
    cap.add(new THREE.Mesh(visor.geo, visorMat));
    const visorStitches: THREE.BufferGeometry[] = [];
    for (const side of [1, -1]) {
      for (const d of [0.006, 0.0135, 0.021, 0.0285, 0.036, 0.0435]) {
        const pts: THREE.Vector3[] = [];
        for (let i = 0; i <= 90; i++) {
          const p = visor.at(-1 + (2 * i) / 90, d, side);
          if (p) pts.push(p);
        }
        if (pts.length > 8) visorStitches.push(stitch(pts));
      }
    }
    cap.add(new THREE.Mesh(merge(visorStitches), visorThread));

    // ---- vivo interior (sudadera): una franja pegada al forro, siguiendo la
    // copa (que se cierra hacia arriba; una cinta recta la atravesaría).
    const smoothS: CrownShape = { ...S, seams: [] };
    {
      const lim = Math.PI - S.archHalf - 0.06;
      const NB = 260;
      const ys = [0.0012, 0.003, 0.008, 0.014, 0.02, 0.026, 0.0282, 0.0288];
      const offs = [0.0002, 0.0011, 0.0012, 0.0012, 0.0012, 0.0012, 0.0009, 0.0001];
      const pos: number[] = [];
      const nor: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      for (let i = 0; i <= NB; i++) {
        const th = -lim + (2 * lim * i) / NB;
        for (let k = 0; k < ys.length; k++) {
          const ph = phiAtY(smoothS, th, ys[k]);
          surf(smoothS, th, ph, P);
          normalAt(smoothS, th, ph, N);
          P.addScaledVector(N, -SHELL - offs[k]);
          pos.push(P.x, P.y, P.z);
          nor.push(-N.x, -N.y, -N.z);
          uv.push(th * 0.092, ys[k]);
        }
      }
      const nk = ys.length;
      for (let i = 0; i < NB; i++) {
        for (let k = 0; k < nk - 1; k++) {
          const a = i * nk + k;
          const b = a + nk;
          idx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
      g.setIndex(idx);
      const band = new THREE.Mesh(g, bandMat);
      band.userData.noCast = true;
      cap.add(band);
    }

    // ---- cierre snapback: dos tiras plásticas que se solapan, con sus botones
    {
      const R = (th: number, off: number): Frame => {
        // Sobre la copa "ideal" (sin costuras): la tira acompaña su inclinación.
        const ph = phiAtY(smoothS, th, 0.0105);
        const p = surf(smoothS, th, ph, new THREE.Vector3());
        const n = normalAt(smoothS, th, ph, new THREE.Vector3());
        const e = new THREE.Vector3(Math.cos(th), 0, -Math.sin(th));
        e.addScaledVector(n, -e.dot(n)).normalize();
        p.addScaledVector(n, off);
        return { p, n, side: new THREE.Vector3().crossVectors(n, e) };
      };
      const span = S.archHalf + 0.07;
      const deep = -SHELL * 0.5 - 0.0003;
      const under: Frame[] = [];
      const over: Frame[] = [];
      for (let i = 0; i <= 80; i++) under.push(R(Math.PI - span + (2 * span * i) / 80, deep));
      const o0 = Math.PI - 0.09;
      const o1 = Math.PI + S.archHalf + 0.03;
      for (let i = 0; i <= 50; i++) {
        const u = i / 50;
        // La tira de arriba nace pegada a la otra y entra a la copa en la punta.
        over.push(R(o0 + (o1 - o0) * u, deep + 0.0016 * (1 - smooth(0.8, 0.97, u))));
      }
      const bar = barProfile(0.0078, 0.0007);
      const parts = [ribbon(under, bar, true), ribbon(over, bar, true)];
      const dots: THREE.BufferGeometry[] = [];
      const q = new THREE.Quaternion();
      const m = new THREE.Matrix4();
      const yAxis = new THREE.Vector3(0, 1, 0);
      for (let k = 0; k < 13; k++) {
        const th = Math.PI - S.archHalf + 0.035 + k * 0.058;
        if (th > Math.PI + S.archHalf - 0.03) break;
        const onOver = th > o0 + 0.03;
        const f = R(th, deep + (onOver ? 0.0016 + 0.0007 : 0.0007));
        q.setFromUnitVectors(yAxis, f.n);
        if (onOver) {
          const peg = new THREE.CylinderGeometry(0.0019, 0.0022, 0.0009, 16);
          m.compose(f.p.clone().addScaledVector(f.n, 0.0004), q, new THREE.Vector3(1, 1, 1));
          peg.applyMatrix4(m);
          parts.push(peg);
        } else {
          const dot = new THREE.CircleGeometry(0.0017, 16);
          dot.rotateX(-Math.PI / 2);
          m.compose(f.p.clone().addScaledVector(f.n, 0.00012), q, new THREE.Vector3(1, 1, 1));
          dot.applyMatrix4(m);
          dots.push(dot);
        }
      }
      cap.add(new THREE.Mesh(merge(parts), strapMat));
      if (dots.length) cap.add(new THREE.Mesh(merge(dots), holeMat));
    }

    // ---- apoyo: se inclina hasta tocar el piso con la visera y el ruedo de atrás
    {
      const front: number[] = [];
      const back: number[] = [];
      const vp = visor.geo.getAttribute('position');
      for (let i = 0; i < vp.count; i += 3) front.push(vp.getY(i), vp.getZ(i));
      const r = SHELL * 0.5 + 0.0005;
      for (const p of hemPts) if (p.z < 0) back.push(p.y - r, p.z);
      const low = (pts: number[], beta: number) => {
        let m = Infinity;
        const c = Math.cos(beta);
        const s = Math.sin(beta);
        for (let i = 0; i < pts.length; i += 2) m = Math.min(m, pts[i] * c - pts[i + 1] * s);
        return m;
      };
      let lo = -0.6;
      let hi = 0.2;
      for (let k = 0; k < 30; k++) {
        const mid = (lo + hi) / 2;
        // Con beta más negativo el frente sube.
        if (low(front, mid) < low(back, mid)) hi = mid;
        else lo = mid;
      }
      const beta = (lo + hi) / 2;
      // La pose se hornea en los vértices: con el grupo rotado, el motor mide
      // la caja de las cajas (más grande que la gorra) y la deja flotando ~1 cm.
      const pose = new THREE.Matrix4().makeRotationX(beta);
      pose.setPosition(0, -Math.min(low(front, beta), low(back, beta)), 0);
      cap.updateMatrixWorld(true);
      cap.traverse((m) => {
        const mesh = m as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(pose, mesh.matrix));
        mesh.position.set(0, 0, 0);
        mesh.rotation.set(0, 0, 0);
        mesh.scale.set(1, 1, 1);
        mesh.updateMatrix();
      });
    }

    setShadows(root);
    // Forro y sudadera van pegados por dentro: si proyectan sombra, la marcan
    // del lado de afuera (el sesgo del mapa de sombras es mayor que la tela).
    root.traverse((m) => {
      if (m.userData.noCast) m.castShadow = false;
    });

    return {
      object: root,
      setOption(id, value) {
        if (id === 'crownColor') {
          crownColor = String(value);
          for (const m of [frontMat, panelMat, liningMat]) kit.setColor(m, crownColor);
        } else if (id === 'visorColor') {
          visorColor = String(value);
          kit.setColor(visorMat, visorColor);
        } else if (id === 'meshColor') {
          meshColor = String(value);
          if (meshMat) kit.setColor(meshMat, meshColor);
          if (tapeMat) kit.setColor(tapeMat, meshColor);
        } else if (id === 'contrastStitch') contrast = value === true;
        else return false; // estilo y técnica reconstruyen
        paintThreads();
        return true;
      },
      dispose() {
        disposeTree(root);
        alpha?.dispose();
      },
    };
  },
};

export default def;
