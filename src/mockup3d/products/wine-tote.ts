// BOLSA PARA VINO de lona (15 cm de ancho, para una botella de 750 ml),
// parada en el piso con la botella adentro: el pico asoma entre las dos asas.
//
// Igual que la tote, no usa `inflate`: la gracia es la BOCA ABIERTA. El cuerpo
// sale de una función `surf(x0, y0)` en coordenadas de TELA (x0 a lo ancho del
// paño, y0 desde la costura del fondo): cada fila es una sección horizontal
// cerrada cuyo medio perímetro mide siempre el ancho del paño, así la lona
// nunca se estira y el arte tampoco. Con botella la sección envuelve el
// vidrio (lente con las costuras a los costados); sin botella es una lente
// finita con el fuelle a medio abrir, que es lo que la deja parada.
// El primer tramo de tela (y0 < GH) va por DEBAJO: es la base del fuelle.

import * as THREE from 'three';
import type { CameraView, GuideLine, OptionValue, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, filletProfile, lathe, mergeGeometries, recomputeNormals, roundedBox, setShadows, tubeAlong } from '../geo';
import type { Vec2 } from '../geo';

// ---- medidas (m) ----
const W = 0.155; // ancho del paño plano
const HEM = 0.028; // dobladillo de la boca
const HX = 0.034; // media separación entre los arranques de un asa
const STRAP_W = 0.02;
const STRAP_T = 0.0024; // lona doblada en dos
const CLOTH_T = 0.0011;
const FILLET = 0.008; // radio del canto entre la base y la pared
const DROP = 0.105; // alto del arco de las asas (cortas, de mano)
const AREA_W = 0.1;
const AREA_TOP = 0.04; // de la boca al tope de la zona
const STITCH = 0.004; // paso de puntada
const WEAVE = 64;
const Z_AXIS = new THREE.Vector3(0, 0, 1);

// Botella bordelesa de 750 ml.
const B_Y0 = 0.0016; // apoya sobre la tela del fondo
const B_H = 0.325;
const B_R = 0.0365;
const B_NECK = 0.0146;
const B_SH0 = 0.192; // arranque del hombro
const B_SH1 = 0.256; // fin del hombro
const B_CAP = 0.057; // largo de la cápsula
const CLEAR = 0.002; // la tela no se pega al vidrio
const TENT_K = 0.2; // pendiente con que la lona "hace carpa" sobre el hombro
const B_MOUTH = 0.031; // media abertura de la boca con botella: casi un tubo, sin cuello de florero

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

interface Spec {
  H: number; // alto del paño plano (de la costura del fondo a la boca)
  AH: number; // alto de la zona de estampa
  ACY: number; // centro de la zona en y0
  bottle: boolean;
}
function specOf(o: Record<string, OptionValue>): Spec {
  const tall = o.size === 'tall';
  const H = tall ? 0.38 : 0.3;
  const AH = tall ? 0.27 : 0.19;
  return { H, AH, ACY: H - AREA_TOP - AH / 2, bottle: o.bottle !== false };
}

/** Radio exterior de la botella a la altura `y` (0 fuera de ella). */
function bottleR(y: number): number {
  const t = y - B_Y0;
  if (t < 0 || t > B_H) return 0;
  const f = 0.006;
  if (t < f) return B_R - f + Math.sqrt(f * f - (f - t) * (f - t));
  if (t < B_SH0) return B_R;
  if (t < B_SH1) return B_NECK + (B_R - B_NECK) * (1 - smooth(Math.pow((t - B_SH0) / (B_SH1 - B_SH0), 1.2)));
  return B_NECK - 0.0008 * clamp01((t - B_SH1) / (B_H - B_SH1));
}

// ------------------------------------------------------------ el paño ----

interface Row {
  y: number; // altura real de la fila
  inset: number; // > 0: la fila está en la base, metida hacia la costura
  a: number;
  b: number;
  xs: Float32Array;
  zs: Float32Array;
  cum: Float32Array; // largo acumulado de la media sección
}
interface Shape {
  H: number;
  bottle: boolean;
  mouthY: number;
  /** Punto de la cara de afuera. `s`: +1 frente, −1 espalda. */
  surf(x0: number, y0: number, s: number, out: THREE.Vector3, info?: { cav: number }): void;
  /** Punto + normal hacia afuera (diferencias finitas). */
  frame(x0: number, y0: number, s: number): { p: THREE.Vector3; n: THREE.Vector3 };
}

const SEC_N = 180;
/** Media sección: x = a·sen^px, z = b·cos^pz. pz < 1 da un rectángulo
 *  redondeado (base del fuelle); pz > 1, una lente con punta en la costura. */
function section(a: number, b: number, px: number, pz: number, n: number, xs?: Float32Array, zs?: Float32Array, cum?: Float32Array): number {
  let len = 0;
  let lx = -a;
  let lz = 0;
  for (let i = 0; i <= n; i++) {
    const th = -Math.PI / 2 + (Math.PI * i) / n;
    const sn = Math.sin(th);
    const x = a * Math.sign(sn) * Math.pow(Math.abs(sn), px);
    const z = b * Math.pow(Math.max(0, Math.cos(th)), pz);
    if (i > 0) len += Math.hypot(x - lx, z - lz);
    if (xs && zs && cum) {
      xs[i] = x;
      zs[i] = z;
      cum[i] = len;
    }
    lx = x;
    lz = z;
  }
  return len;
}

function makeShape(sp: Spec): Shape {
  const { H, bottle } = sp;
  const R = FILLET;
  const Q = (Math.PI * R) / 4;

  /** Media profundidad de la sección a la altura y. */
  const bOf = (y: number, mouthY: number): number => {
    if (bottle) {
      // "Carpa": la lona baja recta desde donde toca el vidrio, no copia el hombro.
      // (Incluye el punto exacto y paso fino: con paso grueso el máximo hacía
      // un serrucho y la bolsa salía con anillos.)
      let m = Math.max(B_MOUTH, bottleR(y) > 0 ? bottleR(y) + CLEAR : 0);
      for (let yj = 0; yj <= B_Y0 + B_H; yj += 0.001) {
        const r = bottleR(yj);
        if (r > 0) m = Math.max(m, r + CLEAR - TENT_K * Math.abs(y - yj));
      }
      return m;
    }
    // Vacía: fuelle a medio abrir abajo, casi chata arriba, boca apenas despegada.
    const k = 1 - smooth(y / 0.2);
    return 0.0065 + 0.0135 * k * k + 0.003 * smooth((y - (mouthY - 0.07)) / 0.07);
  };
  const bBase = bOf(0, 1);
  const GH = bBase - R + Q; // tela que queda por debajo, de la costura al canto
  const mouthY = H - GH - Q + R;

  const rows = new Map<number, Row>();
  const rowAt = (y0: number): Row => {
    const key = Math.round(y0 * 1e5);
    const hit = rows.get(key);
    if (hit) return hit;
    const d = y0 - GH;
    let inset = 0;
    let y = 0;
    if (d < -Q) inset = R + (-Q - d);
    else if (d > Q) y = R + (d - Q);
    else {
      const phi = (d + Q) / R;
      inset = R * (1 - Math.sin(phi));
      y = R * (1 - Math.cos(phi));
    }
    const b = bOf(y, mouthY);
    let px: number;
    let pz: number;
    if (bottle) {
      const k = smooth(y / 0.075);
      // Arriba del hombro la bolsa se va aplanando: lente cada vez más filosa.
      pz = 0.62 + 0.6 * k + 0.55 * smooth((bBase - b) / 0.012);
      px = 0.8 + 0.2 * k;
    } else {
      const k = smooth(y / 0.14);
      pz = 0.75 + 1.2 * k;
      px = 0.85 + 0.15 * k;
    }
    // `a` tal que el medio perímetro sea el ancho del paño (la tela no estira).
    let lo = 0.012;
    let hi = W / 2;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (section(mid, b, px, pz, 60) > W) hi = mid;
      else lo = mid;
    }
    const a = (lo + hi) / 2;
    const row: Row = { y, inset, a, b, xs: new Float32Array(SEC_N + 1), zs: new Float32Array(SEC_N + 1), cum: new Float32Array(SEC_N + 1) };
    section(a, b, px, pz, SEC_N, row.xs, row.zs, row.cum);
    rows.set(key, row);
    return row;
  };

  const surf = (x0: number, y0: number, s: number, out: THREE.Vector3, info?: { cav: number }): void => {
    const row = rowAt(y0);
    const u = Math.min(1, Math.max(-1, x0 / (W / 2)));
    const v = y0 / H;
    // Posición sobre la sección, por largo de arco.
    const L = ((u + 1) / 2) * row.cum[SEC_N];
    let i0 = 0;
    let i1 = SEC_N;
    while (i1 - i0 > 1) {
      const m = (i0 + i1) >> 1;
      if (row.cum[m] <= L) i0 = m;
      else i1 = m;
    }
    const f = (L - row.cum[i0]) / Math.max(1e-9, row.cum[i1] - row.cum[i0]);
    let x = row.xs[i0] + (row.xs[i1] - row.xs[i0]) * f;
    let z = row.zs[i0] + (row.zs[i1] - row.zs[i0]) * f;
    const zBase = z;
    // Normal aproximada (la de la elipse) para desplazar el relieve.
    let nx = x / (row.a * row.a);
    let nz = z / (row.b * row.b);
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;

    const y = row.y;
    const seam = smooth((1 - Math.abs(u)) / 0.14); // en la costura los dos paños coinciden
    const floor = smooth((y - 0.003) / 0.03) * (row.inset > 0 ? 0 : 1);
    const seed = s > 0 ? 3 : 11;
    const hy = y0 - (H - HEM);
    const stiff = 1 - 0.6 * smooth((hy + 0.02) / 0.02); // el dobladillo es más rígido
    let wr: number;
    let cav: number;
    if (bottle) {
      // Tela apoyada en el vidrio: sólo puede abombarse hacia afuera. Pliegues
      // verticales suaves, más sueltos arriba del hombro, y un fruncido bajo
      // (el peso de la lona la asienta contra el piso).
      const loose = 1 + 1.05 * smooth((y - (B_Y0 + B_SH0 - 0.02)) / 0.07);
      const fold = fbm3(x0 / 0.04, y0 / 0.26, 0.3, 2, seed);
      const fine = fbm3(x0 / 0.016, y0 / 0.04, 1.7, 2, seed + 5);
      const crush = fbm3(x0 / 0.045, y0 / 0.028, 2.9, 2, seed + 9) * (1 - smooth((y - 0.01) / 0.07));
      // Lo que sobra de paño se junta en pliegues verticales cerca de las costuras.
      const slack = fbm3(x0 / 0.017, y0 / 0.26, 5.3, 2, seed + 13) * smooth((Math.abs(u) - 0.4) / 0.35);
      // Quiebres finos: la lona no ondula, se quiebra. Valle angosto sobre
      // las líneas donde un ruido estirado en vertical cruza por cero.
      const kink = Math.exp(-Math.abs(fbm3(x0 / 0.06, y0 / 0.17, 7.7, 2, seed + 21)) / 0.035) * smooth((y - 0.02) / 0.05);
      const raw = 0.0033 * loose * fold + 0.0007 * fine + 0.0008 * crush + 0.0022 * slack - 0.001 * kink;
      wr = (raw * stiff + 0.0024 * loose) * seam; // el dobladillo no frunce, pero tampoco aprieta
      cav = raw * seam * stiff;
      // Marca de doblado (venía plegada al medio): un quiebre fino horizontal.
      const crease = 0.0009 * Math.exp(-Math.abs(y0 - H * 0.52) / 0.0035) * (0.5 + 0.5 * fbm3(x0 / 0.04, 0, 4, 2, 9));
      wr -= crease * seam;
      cav -= crease * 2 * seam;
    } else {
      wr = fbm3(x0 / 0.055, y0 / 0.21, 0.3, 2, seed) * 0.0052 + fbm3(x0 / 0.02, y0 / 0.04, 1.7, 2, seed + 5) * 0.0009;
      wr += Math.sin((x0 * 0.8 + y0 * 0.5) * 40 + s) * 0.0008 * smooth((0.75 - v) / 0.3);
      // Marcas de doblado: van para el mismo lado en los dos paños.
      // Quiebres finos de lona guardada doblada.
      wr -= 0.0009 * Math.exp(-Math.abs(fbm3(x0 / 0.07, y0 / 0.15, 7.7, 2, seed + 21)) / 0.035);
      wr -= s * 0.0016 * (Math.exp(-Math.abs(y0 - H * 0.52) / 0.004) * (0.6 + 0.4 * fbm3(x0 / 0.05, 0, 4, 2, 9)) + 0.7 * Math.exp(-Math.abs(x0 - 0.003) / 0.004) * smooth((H * 0.86 - y0) / 0.05));
      wr *= seam * stiff;
      cav = wr;
    }
    wr *= floor;
    cav *= floor;
    // Dobladillo: doble tela arriba del hilván y surco donde la puntada hunde.
    const hem = (0.0005 * smooth(hy / 0.0016 + 0.5) - 0.0004 * Math.exp(-((hy / 0.001) ** 2))) * seam;
    x += nx * (wr + hem);
    z += nz * (wr + hem);
    if (!bottle) z = Math.max(z, Math.min(zBase, 0.0014)); // los paños no se cruzan
    // Las "orejas" de las costuras ondulan (igual en los dos paños).
    x += 0.0022 * fbm3(y0 / 0.07, Math.sign(x0) * 3.3, 0.7, 2, 31) * Math.abs(u) ** 4 * floor;

    if (bottle) {
      const rmin = bottleR(y) + 0.0012;
      const rr = Math.hypot(x, z);
      if (rr < rmin && rr > 1e-6) {
        x *= rmin / rr;
        z *= rmin / rr;
      }
    }
    if (row.inset > 0) {
      // Canto y base: la sección se encoge hacia la costura del fondo (z = 0).
      z *= Math.max(0, 1 - row.inset / row.b);
      x *= 1 - (0.5 * Math.min(row.inset, R)) / row.a;
    }
    // La boca cae un poco hacia las costuras y entre las asas.
    const sag = -(0.0035 * u * u * u * u + 0.0014 * Math.exp(-((x0 / 0.016) ** 2)) + 0.0016 * seam * fbm3(x0 / 0.035, s * 2.1, 8.4, 2, 17)) * v ** 5;
    // Nada es un plano perfecto: el conjunto se alabea apenas.
    const warp = bottle ? 0 : 0.004 * fbm3(x0 / 0.3, y0 / 0.3, 6.1, 2, 21) * smooth(y / 0.08);
    if (info) info.cav = cav;
    out.set(x, y + sag, s * z + warp);
  };

  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();
  const pc = new THREE.Vector3();
  const pd = new THREE.Vector3();
  const frame = (x0: number, y0: number, s: number): { p: THREE.Vector3; n: THREE.Vector3 } => {
    const e = 0.0015;
    const p = new THREE.Vector3();
    surf(x0, y0, s, p);
    surf(Math.max(-W / 2, x0 - e), y0, s, pa);
    surf(Math.min(W / 2, x0 + e), y0, s, pb);
    surf(x0, y0 - e, s, pc);
    surf(x0, y0 + e, s, pd);
    const n = pb.clone().sub(pa).cross(pd.clone().sub(pc)).normalize().multiplyScalar(s);
    return { p, n };
  };

  return { H, bottle, mouthY, surf, frame };
}

/** Lista creciente de 0 a `len` con paso `step` y filas extra cerca de `fine`. */
function ticks(len: number, step: number, fine: number[]): number[] {
  const set = new Set<number>();
  const n = Math.round(len / step);
  for (let i = 0; i <= n; i++) set.add(Math.round((i / n) * len * 1e5));
  for (const f of fine) for (const o of [-0.0034, -0.0022, -0.0012, -0.0005, 0, 0.0005, 0.0012, 0.0022, 0.0034]) {
    const p = f + o;
    if (p >= 0 && p <= len) set.add(Math.round(p * 1e5));
  }
  const arr = [...set].sort((p, q) => p - q);
  const out: number[] = [];
  for (const p of arr) if (!out.length || p - out[out.length - 1] > 35 || p === arr[arr.length - 1]) out.push(p);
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

interface PanelGrid {
  s: number;
  xs: number[];
  ys: number[];
  outer: THREE.BufferGeometry;
}

/** Cara de afuera (imprimible) de un paño. */
function buildOuter(shape: Shape, sp: Spec, s: number): PanelGrid {
  const { H } = shape;
  const xs = ticks(W, 0.0026, [0, W]).map((x) => x - W / 2);
  const ys = ticks(H, 0.0027, [H - HEM, H]);
  const pos: number[] = [];
  const uv: number[] = [];
  const art: number[] = [];
  const ao: number[] = [];
  const info = { cav: 0 };
  const p = new THREE.Vector3();
  for (const y0 of ys) {
    for (const x0 of xs) {
      shape.surf(x0, y0, s, p, info);
      pos.push(p.x, p.y, p.z);
      // Oclusión horneada: valles más oscuros, lomos apenas más claros, sombra
      // fina bajo el dobladillo, contra las costuras y contra el piso.
      const d = W / 2 - Math.abs(x0);
      const hy = y0 - (H - HEM);
      const k =
        (1 - 0.26 * smooth(-info.cav / 0.0035) + 0.03 * smooth(info.cav / 0.004)) *
        // Hilo irregular (slub): vetas apenas más oscuras a lo largo de trama y
        // urdimbre; es lo que de lejos distingue lona de vinilo.
        (1 + 0.05 * fbm3(x0 / 0.07, y0 / 0.0065, 3.1, 2, 41) + 0.04 * fbm3(x0 / 0.0065, y0 / 0.09, 5.9, 2, 43)) *
        (1 - 0.08 * (1 - smooth(d / 0.012))) *
        (1 - 0.07 * Math.exp(-(((hy + 0.0025) / 0.003) ** 2))) *
        (1 - 0.14 * (1 - smooth(p.y / 0.03)));
      ao.push(k, k, k);
      uv.push(x0, y0);
      // Desde atrás, +x queda a la izquierda del que mira: u se invierte.
      art.push(0.5 + (s * x0) / AREA_W, 0.5 + (y0 - sp.ACY) / sp.AH);
    }
  }
  return { s, xs, ys, outer: gridGeo(pos, uv, xs.length, ys.length, s < 0, art, ao) };
}

/** Cara de adentro + labio de la boca, a partir de la de afuera ya con sus
 *  normales soldadas (así los dos paños también cierran por dentro). */
function buildInner(shape: Shape, g: PanelGrid): THREE.BufferGeometry {
  const { s, xs, ys } = g;
  const cols = xs.length;
  const rows = ys.length;
  const P = g.outer.getAttribute('position');
  const N = g.outer.getAttribute('normal');
  const pi: number[] = [];
  const uv: number[] = [];
  for (let j = 0; j < rows; j++) {
    const hy = ys[j] - (shape.H - HEM);
    const t0 = CLOTH_T * (1 + smooth((hy + 0.004) / 0.002));
    for (let i = 0; i < cols; i++) {
      const o = j * cols + i;
      // Contra la costura la lente es más fina que la tela: el forro se
      // afina con ella para no asomar del otro lado.
      const t = t0 * Math.min(1, 0.04 + (W / 2 - Math.abs(xs[i])) / 0.012);
      pi.push(P.getX(o) - N.getX(o) * t, P.getY(o) - N.getY(o) * t, P.getZ(o) - N.getZ(o) * t);
      uv.push(xs[i], ys[j]);
    }
  }
  const innerFace = gridGeo(pi, uv, cols, rows, s > 0);

  // Labio: media caña que une afuera con adentro por arriba del dobladillo.
  const K = 6;
  const lp: number[] = [];
  const luv: number[] = [];
  const top = (rows - 1) * cols;
  for (let k = 0; k <= K; k++) {
    const ang = (Math.PI * k) / K;
    for (let i = 0; i < cols; i++) {
      const o = top + i;
      const hx = (P.getX(o) - pi[o * 3]) / 2;
      const hyy = (P.getY(o) - pi[o * 3 + 1]) / 2;
      const hz = (P.getZ(o) - pi[o * 3 + 2]) / 2;
      const r = Math.hypot(hx, hyy, hz);
      lp.push(P.getX(o) - hx + hx * Math.cos(ang), P.getY(o) - hyy + hyy * Math.cos(ang) + Math.sin(ang) * r, P.getZ(o) - hz + hz * Math.cos(ang));
      luv.push(xs[i], shape.H + (r * Math.PI * k) / K);
    }
  }
  const lip = gridGeo(lp, luv, cols, K + 1, s < 0);
  const inner = mergeGeometries([innerFace, lip]);
  innerFace.dispose();
  lip.dispose();
  return inner;
}

/** Hilera de puntadas: un tubo que casi desaparece entre puntada y puntada. */
const STITCH_K = [0.02, 0.78, 1, 1, 1, 0.78, 0.02, 0.02];
function stitchRow(pts: THREE.Vector3[], up?: THREE.Vector3): THREE.BufferGeometry {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += pts[i].distanceTo(pts[i - 1]);
  const segs = Math.max(1, Math.round(len / STITCH)) * 8;
  return tubeAlong(pts, {
    radius: up ? 0.00056 : 0.00046,
    radiusY: up ? 0.0004 : 0.00046,
    up: up ? [up.x, up.y, up.z] : undefined,
    tubularSegments: segs,
    radialSegments: 6,
    caps: false,
    radiusAt: (t) => STITCH_K[Math.round(t * segs) % 8],
  });
}

/** Polilínea apoyada en la cara de afuera del paño, entre dos puntos de tela. */
function onCloth(shape: Shape, s: number, x1: number, y1: number, x2: number, y2: number): THREE.Vector3[] {
  const n = Math.max(4, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.003));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const f = shape.frame(x1 + ((x2 - x1) * i) / n, y1 + ((y2 - y1) * i) / n, s);
    pts.push(f.p.addScaledVector(f.n, 0.00014));
  }
  return pts;
}

/** Un asa corta: cinta chata cosida por dentro del dobladillo que hace un
 *  arco parado (la lona doble tiene cuerpo). Una cinta no dobla de canto:
 *  al subir gira parte de un cuarto de vuelta. Devuelve sus pespuntes. */
function buildHandle(shape: Shape, s: number): { strap: THREE.BufferGeometry; stitches: THREE.BufferGeometry[] } {
  const { H } = shape;
  const r = STRAP_T / 2;
  // Tramo cosido: pegado a la cara interna del paño.
  const sewn = (x: number, y0: number, extra = 0) => {
    const f = shape.frame(x, y0, s);
    return f.p.addScaledVector(f.n, -(CLOTH_T + r + 0.0003 + extra));
  };
  const nA = shape.frame(HX, H - 0.004, s).n;
  const nB = shape.frame(-HX, H - 0.004, s).n;
  const A = sewn(HX, H + 0.0005, 0.0004);
  const B0 = sewn(-HX, H + 0.0005, 0.0004);
  const C = A.clone().add(B0).multiplyScalar(0.5);
  const E = A.clone().sub(B0).multiplyScalar(0.5);
  const yTop = C.y;
  // Arco: U redondeada que se abre un poco y se recuesta hacia afuera. Cada
  // asa cae distinto para que no parezcan calcadas.
  const lean = s > 0 ? 0.008 : 0.016;
  const skew = s > 0 ? 0.006 : -0.009;
  const arch: THREE.Vector3[] = [];
  const NA = 22;
  for (let i = 1; i < NA; i++) {
    const tau = (Math.PI * i) / NA;
    const c = Math.cos(tau);
    const sn = Math.sin(tau);
    const q = C.clone().addScaledVector(E, c * (1 + 0.16 * sn));
    q.y += DROP * Math.pow(sn, 0.8) * (s > 0 ? 1 : 0.9);
    q.z += s * lean * sn * sn;
    q.x += skew * sn * sn;
    arch.push(q);
  }
  const pts: THREE.Vector3[] = [sewn(HX, H - HEM - 0.005), sewn(HX, H - 0.017), sewn(HX, H - 0.006), A, ...arch, B0, sewn(-HX, H - 0.006), sewn(-HX, H - 0.017), sewn(-HX, H - HEM - 0.005)];

  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const L = curve.getLength();
  const SEG = 200;
  // Sección: estadio (dos caras planas + dos cantos de media caña).
  const sec: [number, number][] = [];
  const hw = STRAP_W / 2 - r;
  for (let i = 0; i <= 4; i++) sec.push([-hw + (2 * hw * i) / 4, r]);
  for (let i = 1; i <= 5; i++) sec.push([hw + Math.sin((Math.PI * i) / 5) * r, Math.cos((Math.PI * i) / 5) * r]);
  for (let i = 1; i <= 4; i++) sec.push([hw - (2 * hw * i) / 4, -r]);
  for (let i = 1; i <= 5; i++) sec.push([-hw - Math.sin((Math.PI * i) / 5) * r, -Math.cos((Math.PI * i) / 5) * r]);
  let girth = 0;
  const arc = [0];
  for (let i = 1; i < sec.length; i++) arc.push((girth += Math.hypot(sec[i][0] - sec[i - 1][0], sec[i][1] - sec[i - 1][1])));
  const M = sec.length;

  const pos: number[] = [];
  const uv: number[] = [];
  const rows: THREE.Vector3[][] = [[], [], [], []];
  const P = new THREE.Vector3();
  const T = new THREE.Vector3();
  const Nf = new THREE.Vector3();
  const Bn = new THREE.Vector3();
  const Out = new THREE.Vector3();
  for (let i = 0; i <= SEG; i++) {
    const t = i / SEG;
    curve.getPointAt(t, P);
    curve.getTangentAt(t, T);
    // La cara de la cinta mira hacia afuera del paño en los arranques y gira
    // hacia afuera del lazo (T × Z) en lo alto del arco.
    Nf.copy(nA).lerp(nB, t);
    Nf.addScaledVector(T, -Nf.dot(T)).normalize();
    const phi = 0.42 * Math.PI * smooth(((P.y - yTop) / DROP - 0.06) / 0.62);
    Out.crossVectors(T, Z_AXIS).normalize();
    Nf.multiplyScalar(Math.cos(phi)).addScaledVector(Out, Math.sin(phi)).normalize();
    Bn.crossVectors(T, Nf).normalize();
    for (let j = 0; j < M; j++) {
      const [b, n] = sec[j];
      pos.push(P.x + Bn.x * b + Nf.x * n, P.y + Bn.y * b + Nf.y * n, P.z + Bn.z * b + Nf.z * n);
      uv.push(t * L, arc[j]);
    }
    // Pespuntes a 3 mm de cada canto, en las dos caras.
    let q = 0;
    for (const face of [1, -1]) for (const side of [1, -1]) {
      const b = side * (STRAP_W / 2 - 0.003);
      const n = face * (r + 0.00008);
      rows[q++].push(new THREE.Vector3(P.x + Bn.x * b + Nf.x * n, P.y + Bn.y * b + Nf.y * n, P.z + Bn.z * b + Nf.z * n));
    }
  }
  const strap = gridGeo(pos, uv, M, SEG + 1, true);
  recomputeNormals(strap);
  return { strap, stitches: rows.map((row) => stitchRow(row)) };
}

/** Etiqueta tejida doblada, cosida en la costura lateral. */
function buildTag(shape: Shape): THREE.BufferGeometry {
  const p = new THREE.Vector3();
  shape.surf(W / 2, shape.H * 0.42, 1, p);
  const g = roundedBox(0.012, 0.019, 0.0015, 0.0006, 3);
  g.rotateZ(-0.05);
  g.rotateY(-0.2);
  g.translate(p.x + 0.003, p.y, p.z - 0.0004);
  return g;
}
/** Etiqueta oscura sobre lona clara y clara sobre lona oscura. */
function tagColor(body: string): string {
  const c = new THREE.Color(body);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.2 ? '#232326' : '#f2efe8';
}

/** Saca el albedo de la trama (a distancia de catálogo hacía moiré); el
 *  relieve del normal map alcanza para que de cerca se lea el tejido. */
function flatWeave(mat: THREE.MeshPhysicalMaterial): void {
  mat.map = null;
  mat.normalScale.setScalar(0.85);
}

// ---------------------------------------------------------- la botella ----

function buildBottle(): { glass: THREE.BufferGeometry; capsule: THREE.BufferGeometry; band: THREE.BufferGeometry } {
  const top = B_Y0 + B_H;
  const capY = top - B_CAP;
  // Vidrio: del centro de la base hasta donde lo tapa la cápsula.
  const prof: Vec2[] = [[0, B_Y0]];
  const add = (from: number, to: number, n: number) => {
    for (let i = 0; i <= n; i++) {
      const y = from + ((to - from) * i) / n;
      prof.push([bottleR(y), y]);
    }
  };
  add(B_Y0, B_Y0 + 0.006, 8);
  add(B_Y0 + B_SH0, B_Y0 + B_SH1, 30);
  prof.push([bottleR(capY + 0.004), capY + 0.004]);
  const glass = lathe(prof, { segments: 72 });

  // Cápsula: funda de estaño sobre el cuello, marca el anillo del pico.
  const o = 0.0005;
  const capsule = lathe(
    filletProfile([
      [bottleR(capY) + o, capY],
      [bottleR(top - 0.02) + o, top - 0.0185, 0.002],
      [0.0162, top - 0.016, 0.0012],
      [0.0162, top - 0.0068, 0.0012],
      [0.0151, top - 0.0056, 0.0006],
      [0.0151, top, 0.0015],
      [0, top],
    ]),
    { segments: 64 },
  );
  // Filete al pie de la cápsula.
  const rb = bottleR(capY) + o;
  const band = lathe(
    filletProfile([
      [rb, capY - 0.0003],
      [rb + 0.00045, capY - 0.0003, 0.0002],
      [rb + 0.00045, capY + 0.0032, 0.0002],
      [rb, capY + 0.0032],
    ], 3),
    { segments: 64 },
  );
  return { glass, capsule, band };
}

// ---- zonas y vistas ----

/** Altura (y0 de tela) del hombro de la botella, para la guía. */
const SHOULDER_Y0 = B_Y0 + B_SH0 + 0.035;

const guideFor = (sp: Spec) => (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
  const px = w / (AREA_W * 100); // px por cm
  ctx.save();
  ctx.lineWidth = Math.max(1.5, w / 400);
  // Borde de la zona de estampa.
  ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
  ctx.strokeRect(0, 0, w, h);
  // Zona segura: 1 cm adentro.
  const m = 1 * px;
  ctx.setLineDash([w / 50, w / 75]);
  ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
  ctx.strokeRect(m, m, w - m * 2, h - m * 2);
  // Eje central y hombro de la botella (arriba de esa línea la bolsa afloja).
  ctx.setLineDash([w / 110, w / 60]);
  ctx.strokeStyle = 'rgba(255, 255, 255, .35)';
  const sy = ((sp.H - AREA_TOP - SHOULDER_Y0) / sp.AH) * h;
  ctx.beginPath();
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.moveTo(0, sy);
  ctx.lineTo(w, sy);
  ctx.stroke();
  // Dónde caen las asas (arrancan arriba de la zona): dos muescas por cinta.
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(34, 211, 238, .7)';
  for (const sgn of [-1, 1]) {
    const hx = w / 2 + sgn * HX * 100 * px;
    const hw = (STRAP_W * 100 * px) / 2;
    ctx.beginPath();
    ctx.moveTo(hx - hw, 0);
    ctx.lineTo(hx - hw, 0.5 * px);
    ctx.moveTo(hx + hw, 0);
    ctx.lineTo(hx + hw, 0.5 * px);
    ctx.stroke();
  }
  // Medida, chiquita, abajo a la izquierda.
  ctx.fillStyle = 'rgba(255, 255, 255, .5)';
  ctx.font = `${Math.round(0.36 * px)}px system-ui, sans-serif`;
  ctx.textBaseline = 'bottom';
  ctx.fillText(`Bolsa 15 × ${Math.round(sp.H * 100)} cm · zona ${Math.round(AREA_W * 100)} × ${Math.round(sp.AH * 100)} cm`, m + 0.2 * px, h - m - 0.15 * px);
  ctx.restore();
};

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const sp = specOf(o);
  const cm = { w: AREA_W * 100, h: Math.round(sp.AH * 1000) / 10 };
  // Subzonas en cm desde la esquina superior izquierda de la zona.
  const placements = placementsCm(cm, [
    { id: 'center', label: 'Centro', x: 1, y: (cm.h - 8) / 2, w: 8, h: 8 },
    { id: 'top', label: 'Logo arriba', x: 2, y: 1.5, w: 6, h: 6 },
    { id: 'label', label: 'Etiqueta de vino', x: 1, y: cm.h - 1.5 - 11, w: 8, h: 11 },
    { id: 'strip', label: 'Franja vertical', x: 3, y: 1.5, w: 4, h: cm.h - 3 },
    { id: 'bottom', label: 'Abajo', x: 1.5, y: cm.h - 1.5 - 5, w: 7, h: 5 },
    { id: 'full', label: 'Completa', x: 1, y: 1, w: cm.w - 2, h: cm.h - 2 },
  ]);
  const guides: GuideLine[] = [
    { id: 'axis', label: 'Eje central', axis: 'x', pos: 0.5 },
    { id: 'middle', label: 'Mitad', axis: 'y', pos: 0.5 },
    { id: 'shoulder', label: 'Hombro de la botella', axis: 'y', pos: (sp.H - AREA_TOP - SHOULDER_Y0) / sp.AH },
  ];
  const drawGuide = guideFor(sp);
  const mk = (id: string, label: string): PrintArea => ({
    id,
    label,
    width: Math.round((2048 * cm.w) / cm.h),
    height: 2048,
    physicalCm: cm,
    drawGuide,
    placements,
    guides,
  });
  return [mk('front', 'Frente'), mk('back', 'Espalda')];
}

/** Altura de la boca sin armar la malla (misma cuenta que `makeShape`). */
function mouthOf(sp: Spec): number {
  const bBase = sp.bottle ? B_R + CLEAR - TENT_K * 0.008 : 0.02;
  return sp.H - bBase + 2 * FILLET - (Math.PI * FILLET) / 2;
}

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const sp = specOf(o);
  const mouth = mouthOf(sp);
  const total = mouth + DROP;
  const cy = total / 2;
  // Encuadre al ~80 % del alto con fov 35° (0,63 de alto visible por metro).
  const dist = total / 0.63 / 0.8;
  const orbit = (id: string, label: string, az: number, el: number, k = 1): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const dd = dist * k;
    return { id, label, position: [Math.sin(a) * Math.cos(e) * dd, cy + Math.sin(e) * dd, Math.cos(a) * Math.cos(e) * dd], target: [0, cy, 0] };
  };
  return [
    orbit('three-quarter', 'Tres cuartos', 27, 12),
    orbit('front', 'Frente', 0, 4, 0.98),
    orbit('back', 'Espalda', 180 - 22, 9),
    // Detalle: la boca con el pico asomando, el dobladillo y el cajón cosido.
    // (En la alta la botella queda adentro: la cámara sube para espiar la cápsula.)
    sp.H > 0.34 && sp.bottle
      ? { id: 'detail', label: 'Detalle de la boca', position: [0.1, mouth + 0.2, 0.2], target: [0.004, mouth - 0.004, 0.006], fov: 30 }
      : { id: 'detail', label: 'Detalle de la boca', position: [0.115, mouth + 0.125, 0.235], target: [0.004, mouth + 0.012, 0.012], fov: 30 },
  ];
}

const NATURAL = '#e7dcc4';
const THREAD = '#f1e9d6';
const DEFAULTS: Record<string, OptionValue> = { size: 'short', bottle: true };

const def: ProductDef = {
  id: 'wine-tote',
  name: 'Bolsa para vino',
  category: 'accesorios',
  description: 'Bolsa de lona angosta para una botella, con asas cortas y el pico asomando.',
  order: 31,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M15 21h18l-1 22a2 2 0 0 1-2 2H18a2 2 0 0 1-2-2z"/>' +
    '<path d="M21.5 21V8h5v13"/><path d="M21.5 12.5h5"/>' +
    '<path d="M18 21c-.5-7 1.5-11 3.5-12.5"/><path d="M30 21c.5-7-1.5-11-3.5-12.5"/>' +
    '<path d="M20 30h8v8h-8z"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'bodyColor',
      label: 'Color de la lona',
      type: 'color',
      default: NATURAL,
      swatches: [NATURAL, '#f4f1ea', '#2a2a2d', '#5b1a26', '#2a3a5e', '#3b5a47', '#b4533a', '#c9b8a6'],
    },
    {
      id: 'handleColor',
      label: 'Color de las asas',
      type: 'color',
      default: NATURAL,
      swatches: [NATURAL, '#f4f1ea', '#2a2a2d', '#5b1a26', '#2a3a5e', '#7a5536', '#d9a441'],
    },
    {
      id: 'threadColor',
      label: 'Color de las costuras',
      type: 'color',
      default: THREAD,
      swatches: [THREAD, '#ffffff', '#1c1c1f', '#5b1a26', '#d9a441', '#b4533a'],
    },
    { id: 'bottle', label: 'Con botella', type: 'toggle', default: true },
    {
      id: 'capsuleColor',
      label: 'Cápsula de la botella',
      showWhen: (o) => o.bottle !== false,
      type: 'color',
      default: '#6a1524',
      swatches: ['#6a1524', '#1c1c1f', '#b8923f', '#e9e4d8', '#22382a', '#27345a'],
    },
    {
      id: 'size',
      label: 'Medida',
      type: 'select',
      default: 'short',
      choices: [
        { value: 'short', label: '15 × 30 cm (asoma el pico)' },
        { value: 'tall', label: '15 × 38 cm (cubre la botella)' },
      ],
    },
    {
      id: 'print',
      label: 'Técnica de estampa',
      type: 'select',
      default: 'ink',
      choices: [
        { value: 'ink', label: 'Serigrafía / sublimado (tinta)' },
        { value: 'vinyl', label: 'DTF / vinilo' },
      ],
    },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const root = new THREE.Group();
    const sp = specOf(ctx.options);
    const shape = makeShape(sp);
    const { H } = shape;
    const bodyColor = String(ctx.options.bodyColor ?? NATURAL);
    const finish = ctx.options.print === 'vinyl' ? 'vinyl' : 'ink';

    const inside = ctx.kit.surface('canvas', { color: bodyColor, detailScale: WEAVE });
    const strapMat = ctx.kit.surface('canvas', { color: String(ctx.options.handleColor ?? NATURAL), detailScale: WEAVE });
    const thread = ctx.kit.surface('cotton', { color: String(ctx.options.threadColor ?? THREAD), detailScale: 70, roughness: 0.8 });
    flatWeave(inside);
    flatWeave(strapMat);
    inside.vertexColors = true;
    const printed: THREE.MeshPhysicalMaterial[] = [];

    const merge = (list: THREE.BufferGeometry[]) => {
      const g = mergeGeometries(list);
      for (const l of list) l.dispose();
      return g;
    };

    const panels = [buildOuter(shape, sp, 1), buildOuter(shape, sp, -1)];
    recomputeNormals(panels.map((p) => p.outer)); // la costura lateral no corta la luz
    const stitches: THREE.BufferGeometry[] = [];
    const straps: THREE.BufferGeometry[] = [];
    const inners: THREE.BufferGeometry[] = [];
    for (const panel of panels) {
      const s = panel.s;
      const mat = ctx.kit.printable('canvas', ctx.art[s > 0 ? 'front' : 'back'], { color: bodyColor, finish, detailScale: WEAVE });
      mat.vertexColors = true;
      flatWeave(mat);
      printed.push(mat);
      root.add(new THREE.Mesh(panel.outer, mat));
      inners.push(buildInner(shape, panel));

      const h = buildHandle(shape, s);
      straps.push(h.strap);
      stitches.push(...h.stitches);

      const up = new THREE.Vector3(0, 0, s);
      // Hilván del dobladillo, de costura a costura.
      stitches.push(stitchRow(onCloth(shape, s, -W / 2 + 0.006, H - HEM, W / 2 - 0.006, H - HEM), up));
      // Cajón con cruz donde el asa va cosida por dentro.
      for (const sx of [-1, 1]) {
        const x1 = sx * HX - STRAP_W / 2 + 0.003;
        const x2 = sx * HX + STRAP_W / 2 - 0.003;
        const y1 = H - HEM + 0.0045;
        const y2 = H - 0.0045;
        const line = (ax: number, ay: number, bx: number, by: number) => stitches.push(stitchRow(onCloth(shape, s, ax, ay, bx, by), up));
        line(x1, y1, x2, y1);
        line(x1, y2, x2, y2);
        line(x1, y1, x1, y2);
        line(x2, y1, x2, y2);
        line(x1, y1, x2, y2);
        line(x1, y2, x2, y1);
      }
    }
    // El interior se oscurece hacia el fondo: sombra propia dentro de la boca.
    // (El color va después de fusionar: `mergeGeometries` no lo conserva.)
    const innerGeo = merge(inners);
    const ip = innerGeo.getAttribute('position');
    const ic = new Float32Array(ip.count * 3);
    for (let i = 0; i < ip.count; i++) ic.fill(0.5 + 0.5 * smooth((ip.getY(i) - (shape.mouthY - 0.11)) / 0.11), i * 3, i * 3 + 3);
    innerGeo.setAttribute('color', new THREE.BufferAttribute(ic, 3));
    root.add(new THREE.Mesh(innerGeo, inside), new THREE.Mesh(merge(straps), strapMat), new THREE.Mesh(merge(stitches), thread));

    const tagMat = ctx.kit.surface('cotton', { color: tagColor(bodyColor), detailScale: 150, roughness: 0.7 });
    tagMat.map = null;
    root.add(new THREE.Mesh(buildTag(shape), tagMat));

    // Botella llena: el vidrio verde con vino adentro se ve casi negro y
    // opaco, así que no hace falta transmisión (cara y acá casi toda tapada).
    const glassMat = ctx.kit.surface('plastic', { color: '#13281a', roughness: 0.07 });
    glassMat.normalMap = null;
    glassMat.clearcoat = 1;
    const capsuleMat = ctx.kit.surface('metal', { color: String(ctx.options.capsuleColor ?? '#6a1524'), roughness: 0.44, metalness: 0.55 });
    const bandMat = ctx.kit.surface('metal', { color: '#c9a455', roughness: 0.32 });
    if (sp.bottle) {
      const b = buildBottle();
      root.add(new THREE.Mesh(b.glass, glassMat), new THREE.Mesh(b.capsule, capsuleMat), new THREE.Mesh(b.band, bandMat));
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; botella, medida y técnica reconstruyen.
        if (id === 'bodyColor') {
          for (const m of printed) ctx.kit.setColor(m, String(value));
          ctx.kit.setColor(inside, String(value));
          ctx.kit.setColor(tagMat, tagColor(String(value)));
        } else if (id === 'handleColor') ctx.kit.setColor(strapMat, String(value));
        else if (id === 'threadColor') ctx.kit.setColor(thread, String(value));
        else if (id === 'capsuleColor') ctx.kit.setColor(capsuleMat, String(value));
        else return false;
        return true;
      },
      dispose: () => {
        disposeTree(root);
        // Por si la botella está apagada y sus materiales no cuelgan del árbol.
        glassMat.dispose();
        capsuleMat.dispose();
        bandMat.dispose();
      },
    };
  },
};

export default def;
