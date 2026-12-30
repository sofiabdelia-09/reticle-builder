// NECESER de lona 25 × 16 cm con cierre arriba, parado y apenas relleno.
// Tres poses: parado (lleno) o acostado y chato con el frente o el dorso
// arriba (flat-lay), cada una con sus vistas.
//
// No usa `inflate`: lo que vende un neceser es el CIERRE y cómo los dos paños
// llegan a él. Por eso cada columna del paño es un perfil analítico en el
// plano (z, y): media base apoyada en el piso, el radio del fondo, la pared
// con su panza y el "techito" que sube hasta la cremallera. El paño se
// recorre por longitud de arco medida DESDE ARRIBA, así el arte queda derecho
// y paralelo al cierre aunque abajo la tela se acomode. Los costados y las
// esquinas se pellizcan a espesor cero (costura dada vuelta, sin pespunte a
// la vista). Encima va geometría real: doblez de la lona, cinta del cierre,
// dientes metálicos uno por uno, cursor con puente, tirador y tirita, topes
// y el pespunte que cose la lona a la cinta.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, mergeGeometries, recomputeNormals, roundedBox, setShadows, tubeAlong } from '../geo';

// ---- medidas (m) ----
const W = 0.25;
const CLOTH_H = 0.152; // lona desde el doblez del fondo hasta su borde de arriba
const HT_END = 0.156; // altura del lomo del cierre en las puntas
const REVEAL = 0.0072; // cinta del cierre a la vista, de la lona a los dientes
const LIP = 0.0022; // espesor del doblez de la lona sobre la cinta
const SEAM_T = 0.0019; // medio espesor mínimo (dos lonas + cinta)
const FILLET = 0.012; // radio con que el fondo sube a la pared
const CORNER = 0.016; // esquinas inferiores suaves
const RIM_R = 0.0036; // ancho del pellizco de la costura lateral
const STITCH = 0.0036; // paso de puntada
const WEAVE = 90; // trama fina: a distancia de catálogo se funde, sin moiré
const TOOTH_PITCH = 0.0016; // cierre n.º 5: se tiene que leer a distancia de catálogo
const SLIDER_X = W / 2 - 0.0088;

const AREA_W = 0.22;
const AREA_H = 0.11;
const AREA_CY = 0.08; // centro de la zona, medido desde el fondo sobre la tela

const NATURAL = '#e4dccb'; // mismo crudo que la tote: se venden juntos
const ZIP_NATURAL = '#d2c7b0'; // cinta cruda, un tono más tostada que la lona
const HARDWARE: Record<string, string> = { nickel: '#c9cbd0', gold: '#e2bd6a', black: '#2b2b2e', rose: '#d9a48e' };

/** Cuánto relleno lleva según la pose: parado va lleno (si no, no se para);
 *  acostado va casi vacío y chato, como en una foto cenital de catálogo. */
interface Form {
  flat: boolean;
  base: number; // media profundidad del fondo, al medio
  belly: number; // panza extra de la pared
  roof: number; // cuánto se acuesta el techito al medio (rad)
  htMid: number; // altura del lomo al medio (el relleno "come" tela y baja)
  slack: number; // multiplicador de arrugas (vacío, la lona queda floja)
  up: 1 | -1; // acostado: qué paño mira al techo (+1 frente, −1 dorso)
}
const STANDING: Form = { flat: false, base: 0.0165, belly: 0.006, roof: THREE.MathUtils.degToRad(46), htMid: 0.1535, slack: 1, up: 1 };
const LYING: Form = { flat: true, base: 0.0072, belly: 0.0042, roof: THREE.MathUtils.degToRad(30), htMid: 0.1552, slack: 1.1, up: 1 };
const LYING_BACK: Form = { ...LYING, up: -1 };
const BACK_SQUASH = 0.3; // acostado, el dorso se aplasta contra la mesa
const formOf = (o: Record<string, OptionValue>): Form => (o.pose === 'flat' ? LYING : o.pose === 'flat-back' ? LYING_BACK : STANDING);

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

// ---- perfil de una columna ----

interface Column {
  z: Float32Array;
  y: Float32Array;
  len: Float32Array; // longitud de arco acumulada
  L: number;
  base: number; // largo de la parte apoyada + radio del fondo
  ht: number; // altura del lomo del cierre
  ca: number; // dirección del techito hacia el lomo: (−ca, sa) en (z, y)
  sa: number;
}
interface Sample {
  z: number;
  y: number;
  tz: number;
  ty: number;
}

function makeColumn(ax: number, f: Form): Column {
  const u = clamp01(ax / (W / 2));
  // Relleno: lleno al medio, cero en las costuras (planta en forma de lente).
  const fill = Math.pow(Math.max(0, 1 - Math.pow(u, 2.3)), 0.78);
  const b = SEAM_T + f.base * fill;
  const r = Math.min(FILLET, b);
  const alpha = Math.PI / 2 - f.roof * fill;
  const ht = HT_END - (HT_END - f.htMid) * fill;
  const ca = Math.cos(alpha);
  const sa = Math.sin(alpha);
  // Borde de la lona: a REVEAL del lomo, montado LIP sobre la cinta.
  const ez = ca * REVEAL + sa * LIP;
  const ey = ht - sa * REVEAL + ca * LIP;

  const zs: number[] = [];
  const ys: number[] = [];
  const NB = 5;
  if (b - r > 1e-5) for (let i = 0; i < NB; i++) {
    zs.push(((b - r) * i) / NB);
    ys.push(0);
  }
  const NA = 12;
  for (let i = 0; i < NA; i++) {
    const th = ((Math.PI / 2) * i) / NA;
    zs.push(b - r + r * Math.sin(th));
    ys.push(r * (1 - Math.cos(th)));
  }
  const nBase = zs.length;
  // Pared: Hermite que arranca vertical y llega al borde con la pendiente del
  // techito, más una panza que tiene el máximo a un tercio de la altura.
  const k = Math.hypot(ez - b, ey - r) * 0.92;
  const NW = 96;
  for (let i = 0; i <= NW; i++) {
    const t = i / NW;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    const belly = f.belly * fill * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.8)), 1.3);
    zs.push(h00 * b + h01 * ez + h11 * (-ca * k) + belly);
    ys.push(h00 * r + h10 * k + h01 * ey + h11 * (sa * k));
  }
  const n = zs.length;
  const len = new Float32Array(n);
  for (let i = 1; i < n; i++) len[i] = len[i - 1] + Math.hypot(zs[i] - zs[i - 1], ys[i] - ys[i - 1]);
  return { z: new Float32Array(zs), y: new Float32Array(ys), len, L: len[n - 1], base: len[nBase], ht, ca, sa };
}

function sampleColumn(c: Column, s: number, o: Sample): void {
  const n = c.len.length;
  let lo = 0;
  let hi = n - 1;
  const ss = Math.min(c.L, Math.max(0, s));
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c.len[mid] <= ss) lo = mid;
    else hi = mid;
  }
  const seg = c.len[hi] - c.len[lo] || 1e-9;
  const f = (ss - c.len[lo]) / seg;
  o.z = c.z[lo] + (c.z[hi] - c.z[lo]) * f;
  o.y = c.y[lo] + (c.y[hi] - c.y[lo]) * f;
  // Tangente suavizada entre tramos vecinos (si no, el relieve se escalona).
  const i0 = Math.max(0, lo - 1);
  const i1 = Math.min(n - 1, hi + 1);
  const tz = c.z[i1] - c.z[i0];
  const ty = c.y[i1] - c.y[i0];
  const tl = Math.hypot(tz, ty) || 1;
  o.tz = tz / tl;
  o.ty = ty / tl;
}

/** Pellizco de la costura lateral: 0 en el canto, 1 a RIM_R hacia adentro. */
const pinchAt = (d: number) => (d < RIM_R ? Math.sqrt(1 - (1 - Math.max(0, d) / RIM_R) ** 2) : 1);

/** Relieve de arrugas (m) en coordenadas de tela (`yc` desde el fondo). */
function wrinkles(x0: number, yc: number, s: number): number {
  const seed = s > 0 ? 3 : 11;
  // Pliegues amplios y blandos + grano fino.
  let w = fbm3(x0 / 0.075, yc / 0.12, 0.3, 2, seed) * 0.0064 + fbm3(x0 / 0.038, yc / 0.06, 2.4, 2, seed + 2) * 0.0013 + fbm3(x0 / 0.022, yc / 0.034, 1.7, 2, seed + 5) * 0.0006;
  // Tirones que salen en abanico de las puntas del cierre (ahí la lona tira).
  for (const sx of [-1, 1]) {
    const dx = (x0 - (sx * W) / 2) * -sx;
    const dy = CLOTH_H - yc;
    const rad = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    w += 0.0015 * Math.sin(ang * 13 + sx * 1.3 + s) * Math.exp(-rad / 0.06) * smooth(rad / 0.02) * smooth(dy / 0.022);
    // Y otros más suaves desde las esquinas del fondo.
    const rb = Math.hypot(dx, yc);
    w += 0.0007 * Math.sin(Math.atan2(yc, dx) * 9 + sx + s * 2) * Math.exp(-rb / 0.05) * smooth(rb / 0.022);
  }
  // Frunce chico bajo el pespunte del cierre.
  const dTop = CLOTH_H - yc;
  w += 0.00042 * Math.sin(x0 * 480 + 3 * fbm3(x0 / 0.03, 1.1, 0.2, 2, seed + 9)) * Math.exp(-dTop / 0.009) * smooth(dTop / 0.005);
  // Marca de doblado a media altura (viene plegado en la bolsa).
  w -= s * 0.00065 * Math.exp(-Math.abs(yc - 0.071) / 0.0045) * (0.55 + 0.45 * fbm3(x0 / 0.05, 0, 4, 2, 9));
  return w;
}

/** Deformación común a TODAS las piezas: nada de tela queda en un plano. */
function deform(geos: THREE.BufferGeometry[], f: Form): void {
  const amt = f.flat ? 0.3 : 1;
  for (const g of geos) {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      const h = clamp01(y / HT_END);
      const warp = amt * Math.pow(h, 1.5) * (0.0042 * fbm3(x / 0.17, 0.3, 6.1, 2, 21) + 0.0012);
      const lift = h * h * 0.0014 * fbm3(x / 0.06, 2.2, 0.4, 2, 33);
      let z = p.getZ(i) + warp;
      if (f.flat && z * f.up < 0) z *= BACK_SQUASH;
      p.setXYZ(i, x, y + lift, z);
    }
    p.needsUpdate = true;
  }
}

/** Lista creciente de 0 a `len` con filas extra cerca de `fine` (cantos). */
function ticks(len: number, step: number, fine: number[]): number[] {
  const set = new Set<number>();
  const n = Math.round(len / step);
  for (let i = 0; i <= n; i++) set.add(Math.round(((i / n) * len) * 1e5));
  for (const f of fine) for (const o of [-0.0034, -0.0022, -0.0012, -0.0005, 0, 0.0005, 0.0012, 0.0022, 0.0034]) {
    const p = f + o;
    if (p >= 0 && p <= len) set.add(Math.round(p * 1e5));
  }
  const arr = [...set].sort((p, q) => p - q);
  const out: number[] = [];
  for (const p of arr) if (!out.length || p - out[out.length - 1] > 35 || p === arr[arr.length - 1]) out.push(p);
  if (out.length > 1 && out[out.length - 1] - out[out.length - 2] <= 35) out.splice(out.length - 2, 1);
  return out.map((p) => p / 1e5);
}

function gridGeo(pos: number[], uv: number[], cols: number, rows: number, flip: boolean, artUv?: number[], color?: number[]): THREE.BufferGeometry {
  const idx: number[] = [];
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const a = j * cols + i;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      if (flip) idx.push(a, d, b, a, c, d);
      else idx.push(a, b, d, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  if (artUv) g.setAttribute('artUv', new THREE.BufferAttribute(new Float32Array(artUv), 2));
  if (color) g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(color), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Hilera de puntadas: un tubo que casi desaparece entre puntada y puntada. */
const STITCH_K = [0.02, 0.78, 1, 1, 1, 0.78, 0.02, 0.02];
function stitchRow(pts: THREE.Vector3[]): THREE.BufferGeometry {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += pts[i].distanceTo(pts[i - 1]);
  const segs = Math.max(1, Math.round(len / STITCH)) * 8;
  return tubeAlong(pts, {
    radius: 0.00066,
    radiusY: 0.00044,
    up: [0, 0, 1],
    tubularSegments: segs,
    radialSegments: 6,
    caps: false,
    radiusAt: (t) => STITCH_K[Math.round(t * segs) % 8],
  });
}

/** Evaluador del cuerpo (con su caché de columnas: nada a nivel de módulo). */
function makeBody(f: Form) {
  const cache = new Map<number, Column>();
  const col = (ax: number): Column => {
    const key = Math.round(ax * 1e6);
    let c = cache.get(key);
    if (!c) cache.set(key, (c = makeColumn(ax, f)));
    return c;
  };
  const o: Sample = { z: 0, y: 0, tz: 0, ty: 1 };

  /** Punto de la cara de afuera. `yb`: altura nominal sobre la tela (0 = fondo,
   *  CLOTH_H = borde del cierre). `s`: +1 frente, −1 dorso. Devuelve en `info`
   *  la coordenada de tela real (para `artUv`) y el relieve de arruga. */
  function point(x0: number, yb: number, s: number, out: THREE.Vector3, info?: { yc: number; cav: number; d: number }): void {
    let ax = Math.abs(x0);
    let y = yb;
    let d = W / 2 - ax;
    // Esquinas del fondo: el cuadrado se aplasta a un cuarto de círculo.
    const a = ax - (W / 2 - CORNER);
    const b = CORNER - yb;
    if (a > 0 && b > 0) {
      const m = Math.max(a, b);
      const k = m / Math.hypot(a, b);
      ax = W / 2 - CORNER + a * k;
      y = CORNER - b * k;
      d = CORNER - m;
    }
    const c = col(ax);
    const sArc = (y / CLOTH_H) * c.L;
    sampleColumn(c, sArc, o);
    const fromTop = c.L - sArc;
    const yc = CLOTH_H - fromTop;
    // Sin arrugas en lo apoyado, ni contra las costuras, ni en el doblez.
    // Contra el cierre el relieve entra de a poco (2 cm): si aparecía en 4 mm
    // dejaba un escalón que, acostado y con luz de arriba, se veía como mancha.
    const mask = smooth(d / 0.022) * smooth((sArc - c.base * 0.7) / 0.016) * smooth(fromTop / 0.02);
    const wall = smooth((sArc - c.base * 0.7) / 0.016) * smooth(fromTop / 0.004);
    // Frunce de la costura lateral: ondas cortas pegadas al canto.
    const pucker = 0.00055 * Math.sin(yc * 330 + 3 * fbm3(yc / 0.03, Math.sign(x0) * 2, 0.6, 2, 17)) * smooth(d / 0.004) * Math.exp(-d / 0.011) * wall;
    const w = wrinkles(x0, yc, s) * f.slack * mask + pucker;
    const pinch = pinchAt(d);
    const z = Math.max(0, o.z + o.ty * w) * pinch;
    const yy = Math.max(0, o.y - o.tz * w);
    // El canto lateral ondula apenas (igual en los dos paños: no se abre) y
    // se endereza al llegar al cierre, donde lo tensa la cinta.
    const sx = Math.sign(x0);
    const wav = 0.0019 * fbm3(yc / 0.045, sx * 3.3, 0.7, 2, 31) * (ax / (W / 2)) ** 6 * smooth(fromTop / 0.035);
    out.set(sx * (ax + wav), yy, s * z);
    if (info) {
      info.yc = yc;
      info.cav = w;
      info.d = d;
    }
  }

  /** Paño: cara de afuera imprimible + doblez de la lona sobre la cinta. */
  function panel(s: number): { outer: THREE.BufferGeometry; lip: THREE.BufferGeometry; tape: THREE.BufferGeometry } {
    const xs = ticks(W, 0.002, [0, W]).map((x) => x - W / 2);
    const ys = ticks(CLOTH_H, 0.002, [0, CLOTH_H]);
    const cols = xs.length;
    const pos: number[] = [];
    const uv: number[] = [];
    const art: number[] = [];
    const ao: number[] = [];
    const cav: number[] = [];
    const info = { yc: 0, cav: 0, d: 0 };
    const p = new THREE.Vector3();
    for (const yb of ys) {
      for (const x0 of xs) {
        point(x0, yb, s, p, info);
        pos.push(p.x, p.y, p.z);
        uv.push(p.x, info.yc);
        // Desde atrás, +x queda a la izquierda del que mira: u se invierte.
        art.push(0.5 + (s * p.x) / AREA_W, 0.5 + (info.yc - AREA_CY) / AREA_H);
        // Oclusión horneada: valles más oscuros, sombra fina contra la
        // costura, contra el piso y bajo el doblez del cierre.
        const k =
          (1 - (f.flat ? 0.3 : 0.2) * smooth(-info.cav / 0.0026) + 0.03 * smooth(info.cav / 0.003)) *
          (1 - 0.1 * (1 - smooth(info.d / 0.01))) *
          (f.flat ? 1 : 1 - 0.16 * (1 - smooth(p.y / 0.012))) *
          (1 - 0.06 * Math.exp(-(((CLOTH_H - info.yc - 0.0038) / 0.0016) ** 2)));
        ao.push(k, k, k);
        cav.push(info.cav);
      }
    }
    if (f.flat) {
      // Acostado la luz cae de frente y borra el relieve: se hornea un
      // sombreado suave de las arrugas, como con luz rasante desde arriba-izq.
      for (let j = 1; j < ys.length - 1; j++) {
        for (let i = 1; i < cols - 1; i++) {
          const n = j * cols + i;
          const dx = (cav[n + 1] - cav[n - 1]) / (xs[i + 1] - xs[i - 1]);
          const dy = (cav[n + cols] - cav[n - cols]) / (ys[j + 1] - ys[j - 1]);
          const k = 1 + Math.max(-0.1, Math.min(0.06, 0.9 * (s * dx - dy)));
          ao[n * 3] *= k;
          ao[n * 3 + 1] *= k;
          ao[n * 3 + 2] *= k;
        }
      }
    }
    const outer = gridGeo(pos, uv, cols, ys.length, s < 0, art, ao);

    // Doblez (media caña) y cinta del cierre, columna por columna.
    const K = 7;
    const lp: number[] = [];
    const luv: number[] = [];
    const QS = [0, 0.001, 0.002, REVEAL - 0.0028, REVEAL - 0.0018, REVEAL - 0.0008, REVEAL, REVEAL + 0.003];
    const tp: number[] = [];
    const tuv: number[] = [];
    const tao: number[] = [];
    const cs = xs.map((x0) => col(Math.abs(x0)));
    for (let k = 0; k <= K; k++) {
      const ph = (Math.PI * k) / K;
      for (let i = 0; i < cols; i++) {
        const c = cs[i];
        const pinch = pinchAt(W / 2 - Math.abs(xs[i]));
        // Centro de la caña: medio LIP por debajo del borde de la lona.
        const cz = c.ca * REVEAL + c.sa * LIP * 0.5;
        const cy = c.ht - c.sa * REVEAL + c.ca * LIP * 0.5;
        const rr = LIP / 2;
        const z = cz + rr * (c.sa * Math.cos(ph) - c.ca * Math.sin(ph));
        const yy = cy + rr * (c.ca * Math.cos(ph) + c.sa * Math.sin(ph));
        lp.push(xs[i], yy, s * z * pinch);
        luv.push(xs[i], CLOTH_H + rr * ph);
      }
    }
    for (const q of QS) {
      for (let i = 0; i < cols; i++) {
        const c = cs[i];
        const pinch = pinchAt(W / 2 - Math.abs(xs[i]));
        // Apenas por debajo del plano del techito, para no pelear con el doblez.
        const z = c.ca * q - c.sa * 0.00012;
        const yy = c.ht - c.sa * q - c.ca * 0.00012;
        tp.push(xs[i], yy, s * Math.max(0, z) * pinch);
        tuv.push(xs[i], q);
        // Sombra del doblez de la lona y de los dientes sobre la cinta.
        const k = 1 - 0.3 * smooth((q - (REVEAL - 0.0028)) / 0.002) - 0.22 * (1 - smooth(q / 0.002));
        tao.push(k, k, k);
      }
    }
    const lip = gridGeo(lp, luv, cols, K + 1, s < 0);
    const tape = gridGeo(tp, tuv, cols, QS.length, s > 0, undefined, tao);
    return { outer, lip, tape };
  }

  /** Polilínea sobre la lona a `fromTop` del borde del cierre (pespunte). */
  function topRow(s: number, fromTop: number, x1: number, x2: number): THREE.Vector3[] {
    const n = Math.ceil(Math.abs(x2 - x1) / 0.003);
    const pts: THREE.Vector3[] = [];
    const px = new THREE.Vector3();
    const py = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
      const x = x1 + ((x2 - x1) * i) / n;
      const p = new THREE.Vector3();
      // Mismo evaluador que el paño: la puntada sigue las arrugas.
      const yb = CLOTH_H * (1 - fromTop / col(Math.abs(x)).L);
      point(x, yb, s, p);
      // Se levanta por la NORMAL de la lona: arriba el paño va muy acostado y
      // un corrimiento sólo en z dejaba la puntada medio enterrada.
      point(x + 0.0006, yb, s, px);
      point(x, yb - 0.0006, s, py);
      px.sub(p);
      py.sub(p);
      const nrm = px.cross(py).normalize();
      if (nrm.z * s < 0) nrm.negate();
      p.addScaledVector(nrm, 0.0003);
      pts.push(p);
    }
    return pts;
  }

  return { col, panel, topRow };
}

/** Dientes metálicos: uno por uno, alternados, mordiéndose al medio. */
function buildTeeth(col: (ax: number) => Column, x1: number, x2: number): THREE.BufferGeometry {
  const proto = roundedBox(TOOTH_PITCH * 0.78, 0.0023, 0.0039, 0.00045, 2);
  const list: THREE.BufferGeometry[] = [];
  const n = Math.floor((x2 - x1) / TOOTH_PITCH);
  for (let i = 0; i <= n; i++) {
    const x = x1 + i * TOOTH_PITCH;
    const side = i % 2 ? 1 : -1;
    const g = proto.clone();
    // Cada diente se recuesta un poco con su mitad del techito.
    g.rotateX(side * 0.1);
    g.translate(x, col(Math.abs(x)).ht + 0.0005, side * 0.00105);
    list.push(g);
  }
  const merged = mergeGeometries(list);
  for (const g of list) g.dispose();
  proto.dispose();
  return merged;
}

/** Cursor + puente + eslabón + tirador (metal), la tirita y su costura. */
function buildSlider(ht: number, flat: boolean, up: number): { metal: THREE.BufferGeometry; ribbon: THREE.BufferGeometry; knot: THREE.BufferGeometry } {
  const parts: THREE.BufferGeometry[] = [];
  const top = ht + 0.0037;
  // Cuerpo: más ancho hacia +x (la boca en Y, por donde entran los dientes).
  const body = roundedBox(0.0112, 0.0047, 0.0094, 0.0016, 5);
  const bp = body.getAttribute('position');
  for (let i = 0; i < bp.count; i++) bp.setZ(i, bp.getZ(i) * (0.82 + 0.3 * (bp.getX(i) / 0.0112 + 0.5)));
  body.translate(SLIDER_X, ht + 0.0014, 0);
  parts.push(body);
  // Puente por donde pasa la argolla.
  const arch: THREE.Vector3[] = [];
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    arch.push(new THREE.Vector3(SLIDER_X - 0.0036 + 0.0072 * t, top - 0.0006 + 0.003 * Math.sin(Math.PI * t) ** 0.7, 0));
  }
  parts.push(tubeAlong(arch, { radius: 0.00078, tubularSegments: 28, radialSegments: 10 }));
  // Eslabón: lazo alargado que pasa por debajo del puente, monta el canto
  // del cursor y cae por delante hasta la chapita.
  const spine = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(SLIDER_X, top + 0.0007, 0.0006),
      new THREE.Vector3(SLIDER_X + 0.0002, top + 0.0008, 0.0036),
      new THREE.Vector3(SLIDER_X + 0.0006, top - 0.0008, 0.0064),
      new THREE.Vector3(SLIDER_X + 0.0012, top - 0.0046, 0.0074),
    ],
    false,
    'centripetal',
  );
  const LW = 0.0015; // medio ancho del lazo
  const loop: THREE.Vector3[] = [];
  const NS = 12;
  const xhat = new THREE.Vector3(1, 0, 0);
  for (let i = 0; i <= NS; i++) loop.push(spine.getPoint(i / NS).addScaledVector(xhat, LW));
  const endT = spine.getTangent(1);
  for (let i = 1; i < 6; i++) {
    const ph = (Math.PI * i) / 6;
    loop.push(spine.getPoint(1).addScaledVector(xhat, LW * Math.cos(ph)).addScaledVector(endT, LW * Math.sin(ph)));
  }
  for (let i = NS; i >= 0; i--) loop.push(spine.getPoint(i / NS).addScaledVector(xhat, -LW));
  const startT = spine.getTangent(0);
  for (let i = 1; i < 6; i++) {
    const ph = (Math.PI * i) / 6;
    loop.push(spine.getPoint(0).addScaledVector(xhat, -LW * Math.cos(ph)).addScaledVector(startT, -LW * Math.sin(ph)));
  }
  const link = tubeAlong(loop, { radius: 0.0005, tubularSegments: 120, radialSegments: 10, closed: true });
  // Con el dorso arriba, el tirador cae del otro lado: media vuelta sobre el cursor.
  const side = (g: THREE.BufferGeometry) => {
    if (up < 0) {
      g.translate(-SLIDER_X, 0, 0);
      g.rotateY(Math.PI);
      g.translate(SLIDER_X, 0, 0);
    }
    return g;
  };
  parts.push(side(link));

  // Tirador: chapita con ojal abajo, colgando del frente.
  const pull: THREE.BufferGeometry[] = [];
  const plate = roundedBox(0.0058, 0.0125, 0.0012, 0.00055, 3);
  plate.translate(0, -0.0092, 0);
  const eyeBottom = new THREE.TorusGeometry(0.0031, 0.00066, 10, 36);
  eyeBottom.scale(1, 0.8, 1);
  const barY = -0.0178; // travesaño de abajo, donde abraza la tirita
  eyeBottom.translate(0, barY + 0.0025, 0);
  pull.push(plate, eyeBottom);

  // Tirita: cinta doblada que pasa por el ojal y cae con las dos puntas juntas.
  const RL = 0.03;
  const rp: THREE.Vector3[] = [];
  const leg = (zs: number, t: number) => new THREE.Vector3(0.0009 * Math.sin(t * 2.2) * t, barY - RL * t, zs * (0.00075 + 0.0004 * (1 - t)));
  for (let i = 0; i <= 8; i++) rp.push(leg(1, 1 - i / 8));
  rp.push(new THREE.Vector3(0, barY + 0.0009, 0.0009), new THREE.Vector3(0, barY + 0.0015, 0), new THREE.Vector3(0, barY + 0.0009, -0.0009));
  for (let i = 0; i <= 8; i++) rp.push(leg(-1, i / 8));
  let ribbon = tubeAlong(rp, { radius: 0.00042, radiusY: 0.0026, up: [1, 0, 0], tubularSegments: 90, radialSegments: 12 });
  // Costura cruzada que junta las dos puntas.
  const kp = leg(0, 0.86);
  let knot = stitchRow([new THREE.Vector3(kp.x - 0.0021, kp.y, 0.00125), new THREE.Vector3(kp.x + 0.0021, kp.y, 0.00125)]);

  // El conjunto cuelga apenas abierto hacia afuera y recostado en la pared.
  const place = (g: THREE.BufferGeometry) => {
    // Cuelga casi a plomo, pegado a la costura: así nunca pisa la zona de
    // estampa (ni su clic). Acostado descansa sobre la lona.
    g.rotateX(flat ? -0.025 : -0.07);
    g.rotateZ(0.1 * up);
    g.translate(SLIDER_X + 0.0006, top - 0.0016, flat ? 0.0044 : 0.0072);
    return side(g);
  };
  for (const g of pull) parts.push(place(g));
  ribbon = place(ribbon);
  knot = place(knot);

  // Los toros de three no traen uv en metros: da igual, el metal no tiene trama.
  const metal = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return { metal, ribbon, knot };
}

/** Etiqueta tejida doblada, cosida en la costura lateral izquierda. */
function buildTag(): THREE.BufferGeometry {
  const g = roundedBox(0.012, 0.019, 0.0015, 0.0006, 3);
  g.rotateZ(0.05);
  g.rotateY(0.2);
  g.translate(-(W / 2 + 0.0042), 0.058, 0.0004);
  return g;
}
/** Etiqueta oscura sobre lona clara y clara sobre lona oscura. */
function tagColor(body: string): string {
  const c = new THREE.Color(body);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.2 ? '#232326' : '#f2efe8';
}
/** Hilo del pespunte: el tono de la lona, un poco corrido para que se lea. */
function threadColor(body: string): string {
  const c = new THREE.Color(body);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(hsl.h, hsl.s * 0.85, hsl.l > 0.35 ? hsl.l * 0.86 : hsl.l + 0.16);
  return '#' + c.getHexString();
}

/** Sin mapa de albedo de la trama: a distancia de catálogo hacía moiré. */
function flatWeave(mat: THREE.MeshPhysicalMaterial, normal = 0.85): void {
  mat.map = null;
  mat.normalScale.setScalar(normal);
}

// ---- zonas y vistas ----

function guide(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const px = w / (AREA_W * 100); // px por cm
  ctx.save();
  ctx.lineWidth = Math.max(1.5, w / 700);
  // Borde de la zona de estampa.
  ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
  ctx.strokeRect(0, 0, w, h);
  // Zona segura: 1 cm adentro (la lona se corre en la plancha).
  const m = px;
  ctx.setLineDash([w / 90, w / 130]);
  ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
  ctx.strokeRect(m, m, w - m * 2, h - m * 2);
  // Ejes.
  ctx.setLineDash([w / 200, w / 110]);
  ctx.strokeStyle = 'rgba(255, 255, 255, .35)';
  ctx.beginPath();
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.moveTo(0, h / 2);
  ctx.lineTo(w, h / 2);
  ctx.stroke();
  // Dientes del cierre: marcan de qué lado queda (1,5 cm más arriba).
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(34, 211, 238, .7)';
  ctx.beginPath();
  const step = 0.45 * px;
  for (let x = w / 2 - 3 * px; x <= w / 2 + 3 * px + 1; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 0.32 * px);
  }
  ctx.stroke();
  ctx.restore();
}

const AREA_CM = { w: AREA_W * 100, h: AREA_H * 100 };
const area = (id: string, label: string): PrintArea => ({
  id,
  label,
  width: 2048,
  height: Math.round((2048 * AREA_H) / AREA_W),
  physicalCm: AREA_CM,
  drawGuide: guide,
  placements: placementsCm(AREA_CM, [
    { id: 'center', label: 'Centro', x: 5, y: 1.5, w: 12, h: 8 },
    { id: 'band', label: 'Franja central', x: 1, y: 3.5, w: 20, h: 4 },
    { id: 'left', label: 'Lateral izquierdo', x: 1.5, y: 2, w: 7, h: 7 },
    { id: 'corner', label: 'Esquina inferior', x: 14.5, y: 6.5, w: 6.5, h: 3.5 },
    { id: 'full', label: 'Completa', x: 1, y: 1, w: 20, h: 9 },
  ]),
  guides: [
    { id: 'axis', label: 'Eje central', axis: 'x', pos: 0.5 },
    { id: 'mid', label: 'Línea media', axis: 'y', pos: 0.5 },
    { id: 'baseline', label: 'Línea de base', axis: 'y', pos: 9 / 11 },
  ],
});

const AREAS: PrintArea[] = [area('front', 'Frente'), area('back', 'Dorso')];

const CY = 0.077; // centro visual del neceser parado
const LENS = 24; // tele corto: de cerca con 35° el neceser se veía en cuña
function orbit(id: string, label: string, az: number, el: number, dist: number, ty = CY, fov = LENS): CameraView {
  const a = THREE.MathUtils.degToRad(az);
  const e = THREE.MathUtils.degToRad(el);
  return {
    id,
    label,
    position: [Math.sin(a) * Math.cos(e) * dist, ty + Math.sin(e) * dist, Math.cos(a) * Math.cos(e) * dist],
    target: [0, ty, 0],
    fov,
  };
}

const VIEWS: CameraView[] = [
  orbit('three-quarter', 'Tres cuartos', 27, 14, 0.59),
  orbit('front', 'Frente', 0, 5, 0.55),
  orbit('back', 'Dorso', 180 - 24, 12, 0.59),
  orbit('top', 'Desde arriba', 8, 58, 0.56, 0.085),
  { id: 'detail', label: 'Detalle del cierre', position: [SLIDER_X - 0.012, HT_END + 0.058, 0.118], target: [SLIDER_X - 0.027, HT_END - 0.014, 0.004], fov: 30 },
];
// Acostado: mismas vistas (ids y orden), pero pensadas como flat-lay. El
// cierre queda en z ≈ −HT_END / 2; "Frente" es la cenital pura.
const FLAT_Y = 0.008;
const ZIP_Z = -HT_END / 2;
const flatDetail = (sx: number): CameraView => ({
  id: 'detail',
  label: 'Detalle del cierre',
  position: [sx * (SLIDER_X - 0.014), 0.115, ZIP_Z + 0.082],
  target: [sx * (SLIDER_X - 0.027), 0.008, ZIP_Z + 0.014],
  fov: 30,
});
const cenital = (id: string, label: string) => orbit(id, label, 0, 89, 0.55, FLAT_Y);
const VIEWS_FLAT: CameraView[] = [
  orbit('three-quarter', 'Tres cuartos', 20, 50, 0.58, FLAT_Y),
  cenital('front', 'Frente'),
  orbit('back', 'Dorso', 180 - 24, 38, 0.58, FLAT_Y),
  orbit('top', 'Desde arriba', -14, 66, 0.56, FLAT_Y),
  flatDetail(1),
];
// Dorso arriba: la cenital pasa a ser "Dorso" y el cursor queda a la izquierda.
const VIEWS_FLAT_BACK: CameraView[] = [
  orbit('three-quarter', 'Tres cuartos', -20, 50, 0.58, FLAT_Y),
  orbit('front', 'Frente', 180 + 24, 38, 0.58, FLAT_Y),
  cenital('back', 'Dorso'),
  orbit('top', 'Desde arriba', 14, 66, 0.56, FLAT_Y),
  flatDetail(-1),
];
function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const f = formOf(o);
  return !f.flat ? VIEWS : f.up > 0 ? VIEWS_FLAT : VIEWS_FLAT_BACK;
}

const def: ProductDef = {
  id: 'pouch',
  name: 'Neceser',
  category: 'accesorios',
  description: 'Neceser de lona 25 × 16 cm con cierre metálico, tirador y costuras a la vista.',
  order: 33,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M7 15h34v20a4 4 0 0 1-4 4H11a4 4 0 0 1-4-4z"/><path d="M7 19.5h34" stroke-width="1.4" stroke-dasharray="1.6 2.2"/>' +
    '<path d="M37 12.5h4.5v5H37z"/><path d="M39.2 17.5v6"/></svg>',
  placement: 'ground',
  printAreas: AREAS,
  // Las zonas no cambian con las opciones, pero declarar `areasFor` hace que
  // el anfitrión remonte el producto al cambiar la pose y la cámara (si no se
  // tocó) se reencuadre con las vistas de esa pose en vez de quedar de canto.
  areasFor: () => AREAS,
  options: [
    {
      id: 'bodyColor',
      label: 'Color de la lona',
      type: 'color',
      default: NATURAL,
      swatches: [NATURAL, '#f4f1ea', '#232326', '#2a3a5e', '#3b5a47', '#b4533a', '#d9a441', '#e2b7b0', '#8f9aa0'],
    },
    {
      id: 'zipColor',
      label: 'Color del cierre',
      type: 'color',
      default: ZIP_NATURAL,
      swatches: [ZIP_NATURAL, '#f4f1ea', '#232326', '#2a3a5e', '#b4533a', '#d9a441', '#7a5536', '#d7263d'],
    },
    {
      id: 'hardware',
      label: 'Herrajes',
      type: 'select',
      default: 'gold',
      choices: [
        { value: 'gold', label: 'Dorado' },
        { value: 'nickel', label: 'Níquel' },
        { value: 'rose', label: 'Oro rosa' },
        { value: 'black', label: 'Negro' },
      ],
    },
    {
      id: 'pose',
      label: 'Pose',
      type: 'select',
      default: 'standing',
      choices: [
        { value: 'standing', label: 'Parado' },
        { value: 'flat', label: 'Acostado, frente arriba' },
        { value: 'flat-back', label: 'Acostado, dorso arriba' },
      ],
    },
    { id: 'tag', label: 'Etiqueta lateral', type: 'toggle', default: true },
    {
      id: 'print',
      label: 'Técnica de estampa',
      type: 'select',
      default: 'ink',
      choices: [
        { value: 'ink', label: 'Sublimado / serigrafía (tinta)' },
        { value: 'vinyl', label: 'DTF / vinilo' },
      ],
    },
  ],
  views: VIEWS,
  viewsFor,

  build(ctx) {
    const root = new THREE.Group();
    const inner = new THREE.Group();
    root.add(inner);
    const form = formOf(ctx.options);
    const bodyColor = String(ctx.options.bodyColor ?? NATURAL);
    const zipColor = String(ctx.options.zipColor ?? ZIP_NATURAL);
    const finish = ctx.options.print === 'vinyl' ? 'vinyl' : 'ink';
    const hwColor = HARDWARE[String(ctx.options.hardware)] ?? HARDWARE.gold;

    const plain = ctx.kit.surface('canvas', { color: bodyColor, detailScale: WEAVE });
    const tapeMat = ctx.kit.surface('canvas', { color: zipColor, detailScale: 150, roughness: 0.82 });
    const ribbonMat = ctx.kit.surface('canvas', { color: zipColor, detailScale: 150, roughness: 0.8 });
    const thread = ctx.kit.surface('cotton', { color: threadColor(bodyColor), detailScale: 70, roughness: 0.8 });
    const metal = ctx.kit.surface('metal', { color: hwColor, roughness: 0.45, metalness: 0.9 });
    const tagMat = ctx.kit.surface('cotton', { color: tagColor(bodyColor), detailScale: 150, roughness: 0.7 });
    flatWeave(plain);
    flatWeave(tapeMat, 0.6);
    tapeMat.vertexColors = true;
    flatWeave(ribbonMat, 0.6);
    tagMat.map = null;
    const printed: THREE.MeshPhysicalMaterial[] = [];

    const body = makeBody(form);
    const all: THREE.BufferGeometry[] = [];
    const lips: THREE.BufferGeometry[] = [];
    const stitches: THREE.BufferGeometry[] = [];
    const outers: THREE.BufferGeometry[] = [];
    const merge = (list: THREE.BufferGeometry[]) => {
      const g = mergeGeometries(list);
      for (const l of list) l.dispose();
      return g;
    };

    for (const [s, id] of [[1, 'front'], [-1, 'back']] as [number, string][]) {
      const p = body.panel(s);
      const mat = ctx.kit.printable('canvas', ctx.art[id], { color: bodyColor, finish, detailScale: WEAVE });
      mat.vertexColors = true;
      flatWeave(mat);
      printed.push(mat);
      inner.add(new THREE.Mesh(p.outer, mat));
      outers.push(p.outer);
      lips.push(p.lip);
      // La cinta va suelta (sin fusionar): lleva su sombra en color de vértice.
      all.push(p.tape);
      inner.add(new THREE.Mesh(p.tape, tapeMat));
      // Pespunte que cose la lona a la cinta, de costura a costura.
      stitches.push(stitchRow(body.topRow(s, 0.0038, -W / 2 + 0.006, W / 2 - 0.006)));
    }
    const lipGeo = merge(lips);
    const ht = body.col(SLIDER_X).ht;
    const slider = buildSlider(ht, form.flat, form.up);
    stitches.push(slider.knot);
    const stitchGeo = merge(stitches);

    // Dientes hasta el cursor; topes en las dos puntas.
    const hw: THREE.BufferGeometry[] = [buildTeeth(body.col, -W / 2 + 0.0105, SLIDER_X - 0.004), slider.metal];
    const stopL = roundedBox(0.0032, 0.0026, 0.0066, 0.0008, 3);
    stopL.translate(-W / 2 + 0.008, body.col(W / 2 - 0.008).ht + 0.0006, 0);
    const stopR = roundedBox(0.002, 0.0024, 0.0056, 0.0007, 3);
    stopR.translate(SLIDER_X + 0.0064, body.col(SLIDER_X + 0.0064).ht + 0.0005, 0);
    hw.push(stopL, stopR);
    const hwGeo = merge(hw);
    const tagGeo = buildTag();

    all.push(...outers, lipGeo, stitchGeo, hwGeo, slider.ribbon, tagGeo);
    deform(all, form);
    // Lona y doblez comparten normales: sin costura de luz en el borde.
    recomputeNormals([...outers, lipGeo]);
    // La cinta es la única otra pieza con relieve propio; herrajes y puntadas
    // conservan sus normales (la deformación es de décimas de milímetro).
    for (const m of inner.children) if ((m as THREE.Mesh).material === tapeMat) (m as THREE.Mesh).geometry.computeVertexNormals();

    inner.add(
      new THREE.Mesh(lipGeo, plain),
      new THREE.Mesh(stitchGeo, thread),
      new THREE.Mesh(hwGeo, metal),
      new THREE.Mesh(slider.ribbon, ribbonMat),
    );
    if (ctx.options.tag !== false) inner.add(new THREE.Mesh(tagGeo, tagMat));

    if (form.flat) {
      // Acostado: el paño elegido mira al techo y el cierre queda lejos de la
      // cámara (el arte se lee derecho desde +Z). Se apoya y centra por su caja.
      inner.rotation.set(-Math.PI / 2, form.up > 0 ? 0 : Math.PI, 0);
      const box = new THREE.Box3().setFromObject(root);
      inner.position.set(0, -box.min.y, -(box.min.z + box.max.z) / 2);
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; la técnica y la etiqueta reconstruyen.
        if (id === 'bodyColor') {
          for (const m of printed) ctx.kit.setColor(m, String(value));
          ctx.kit.setColor(plain, String(value));
          ctx.kit.setColor(thread, threadColor(String(value)));
          ctx.kit.setColor(tagMat, tagColor(String(value)));
        } else if (id === 'zipColor') {
          ctx.kit.setColor(tapeMat, String(value));
          ctx.kit.setColor(ribbonMat, String(value));
        } else if (id === 'hardware') ctx.kit.setColor(metal, HARDWARE[String(value)] ?? HARDWARE.gold);
        else return false;
        return true;
      },
      dispose: () => {
        disposeTree(root);
        // Por si la etiqueta está apagada y no cuelga del árbol.
        tagGeo.dispose();
        tagMat.dispose();
      },
    };
  },
};

export default def;
