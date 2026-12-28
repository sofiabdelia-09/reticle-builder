// BUZO CANGURO (hoodie) — maniquí invisible, flotando.
//
// No es una silueta inflada: el cuerpo es un tubo de secciones superelípticas
// (para que tenga volumen real de prenda puesta), las mangas son tubos que
// caen desde el hombro, la capucha es una superficie de revolución deformada
// (cuello parado adelante, bolsa caída atrás) y los acanalados (puños y
// cintura) tienen el canalé modelado. Todo se arma con una grilla paramétrica
// (`gridSurface`) y se mide en "coordenadas de prenda": y = 0 en el ruedo,
// frente a +Z. Al final el grupo se baja para quedar centrado en y = 0.

import * as THREE from 'three';
import type { PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, inflate, mirrorOutline, noise3, recomputeNormals, setArtUvPlanar, setShadows, tubeAlong } from '../geo';
import type { Vec2 } from '../geo';

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smooth = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Interpolación cúbica monótona (sin sobrepasos) por puntos [x, valor]. */
function spline(keys: [number, number][]): (x: number) => number {
  const n = keys.length;
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((keys[i + 1][1] - keys[i][1]) / (keys[i + 1][0] - keys[i][0]));
  const m: number[] = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  m.push(d[n - 2]);
  return (x) => {
    if (x <= keys[0][0]) return keys[0][1];
    if (x >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0;
    while (x > keys[i + 1][0]) i++;
    const h = keys[i + 1][0] - keys[i][0];
    const t = (x - keys[i][0]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * keys[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * keys[i + 1][1] + (t3 - t2) * h * m[i + 1];
  };
}

// ------------------------------------------------- grilla paramétrica ----

interface Surf {
  nu: number; // columnas guardadas (si envuelve, la última repite a la primera)
  nv: number;
  pos: Float32Array;
  nor: Float32Array;
  uv: Float32Array;
}

/** Evalúa `fn(i, j)` en una grilla y calcula normales (diferencias finitas,
 *  sin costura si `wrap`) y `uv` en metros (largo de arco acumulado). */
function gridSurface(nu: number, nv: number, wrap: boolean, fn: (i: number, j: number, out: THREE.Vector3) => void, flip = false): Surf {
  const cols = wrap ? nu + 1 : nu;
  const pos = new Float32Array(cols * nv * 3);
  const nor = new Float32Array(cols * nv * 3);
  const uv = new Float32Array(cols * nv * 2);
  const p = new THREE.Vector3();
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < cols; i++) {
      fn(wrap && i === nu ? 0 : i, j, p);
      pos.set([p.x, p.y, p.z], (j * cols + i) * 3);
    }
  }
  const at = (i: number, j: number, o: THREE.Vector3) => o.fromArray(pos, (j * cols + i) * 3);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const du = new THREE.Vector3();
  const dv = new THREE.Vector3();
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < cols; i++) {
      let i0 = i - 1;
      let i1 = i + 1;
      if (wrap) {
        if (i0 < 0) i0 = nu - 1;
        if (i1 > nu) i1 = 1;
      } else {
        i0 = Math.max(0, i0);
        i1 = Math.min(cols - 1, i1);
      }
      du.subVectors(at(i1, j, a), at(i0, j, b));
      dv.subVectors(at(i, Math.min(nv - 1, j + 1), a), at(i, Math.max(0, j - 1), b));
      a.crossVectors(du, dv);
      if (flip) a.negate();
      a.normalize();
      nor.set([a.x, a.y, a.z], (j * cols + i) * 3);
    }
  }
  // uv: u acumula a lo largo de la fila, v a lo largo de la columna.
  for (let j = 0; j < nv; j++) {
    let acc = 0;
    for (let i = 0; i < cols; i++) {
      if (i > 0) acc += at(i, j, a).distanceTo(at(i - 1, j, b));
      uv[(j * cols + i) * 2] = acc;
    }
  }
  for (let i = 0; i < cols; i++) {
    let acc = 0;
    for (let j = 0; j < nv; j++) {
      if (j > 0) acc += at(i, j, a).distanceTo(at(i, j - 1, b));
      uv[(j * cols + i) * 2 + 1] = acc;
    }
  }
  return { nu: cols, nv, pos, nor, uv };
}

/** Geometría de un tramo de columnas [c0, c1] de la grilla. */
function gridGeo(s: Surf, c0 = 0, c1 = s.nu - 1, flip = false): THREE.BufferGeometry {
  const w = c1 - c0 + 1;
  const pos = new Float32Array(w * s.nv * 3);
  const nor = new Float32Array(w * s.nv * 3);
  const uv = new Float32Array(w * s.nv * 2);
  for (let j = 0; j < s.nv; j++) {
    const src = j * s.nu + c0;
    pos.set(s.pos.subarray(src * 3, (src + w) * 3), j * w * 3);
    nor.set(s.nor.subarray(src * 3, (src + w) * 3), j * w * 3);
    uv.set(s.uv.subarray(src * 2, (src + w) * 2), j * w * 2);
  }
  const idx: number[] = [];
  for (let j = 0; j < s.nv - 1; j++) {
    for (let i = 0; i < w - 1; i++) {
      const a = j * w + i;
      const b = a + 1;
      const c = a + w;
      const d = c + 1;
      if (flip) idx.push(a, c, b, b, c, d);
      else idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// ------------------------------------------------------------ cuerpo ----

// Medidas (m), talle M/L holgado. y = 0 es el borde de abajo de la cintura.
const RIB_H = 0.066; // alto del acanalado de cintura
const POCKET_TOP = 0.295;
const Y_SHIFT = -0.37; // deja la prenda centrada alrededor de y = 0

// Perfil del cuerpo: [y, semiancho, fondo frente, fondo espalda, exponente].
// Arranca en la costura con la cintura, se abolsa encima, sube recto al
// pecho, dobla en el hombro y cierra en el escote.
const BODY_KEYS: [number, number, number, number, number][] = [
  [0.058, 0.2515, 0.1145, 0.1085, 2.6],
  [0.072, 0.256, 0.119, 0.112, 2.6],
  [0.094, 0.268, 0.128, 0.118, 2.55],
  [0.15, 0.273, 0.132, 0.12, 2.5],
  [0.32, 0.267, 0.129, 0.116, 2.4],
  [0.47, 0.275, 0.132, 0.119, 2.3],
  [0.54, 0.273, 0.122, 0.112, 2.25],
  [0.588, 0.264, 0.104, 0.099, 2.2],
  [0.63, 0.238, 0.083, 0.083, 2.1],
  [0.666, 0.176, 0.07, 0.073, 2.05],
  [0.694, 0.088, 0.063, 0.066, 2],
];
// Parámetro s en 0..1 proporcional al largo del perfil (filas parejas).
const BODY_S: number[] = (() => {
  const acc = [0];
  for (let i = 1; i < BODY_KEYS.length; i++) {
    acc.push(acc[i - 1] + Math.hypot(BODY_KEYS[i][0] - BODY_KEYS[i - 1][0], BODY_KEYS[i][1] - BODY_KEYS[i - 1][1]));
  }
  return acc.map((v) => v / acc[acc.length - 1]);
})();
const bodyCurve = (k: number) => spline(BODY_KEYS.map((row, i) => [BODY_S[i], row[k]] as [number, number]));
const B_Y = bodyCurve(0);
const B_A = bodyCurve(1);
const B_F = bodyCurve(2);
const B_B = bodyCurve(3);
const B_N = bodyCurve(4);
const S_SHOULDER = BODY_S[7];

/** Punto del cuerpo en (t, s): t = ángulo paramétrico (0 = frente, crece
 *  hacia +X), s = 0 costura de cintura … 1 escote. `nrm` recibe la normal
 *  horizontal (x, z). Incluye los pliegues suaves de la frisa. */
function torsoAt(t: number, s: number, out: THREE.Vector3, nrm?: THREE.Vector2): THREE.Vector3 {
  const a = B_A(s);
  const n = B_N(s);
  const c = Math.cos(t);
  const sn = Math.sin(t);
  const b = c >= 0 ? B_F(s) : B_B(s);
  const e = 2 / n;
  const ax = Math.pow(Math.abs(sn), e);
  const az = Math.pow(Math.abs(c), e);
  const x = a * Math.sign(sn) * ax;
  const z = b * Math.sign(c) * az;
  let nx = (Math.sign(sn) * Math.pow(ax, n - 1)) / a;
  let nz = (Math.sign(c) * Math.pow(az, n - 1)) / b;
  const nl = Math.hypot(nx, nz) || 1;
  nx /= nl;
  nz /= nl;
  // Escote: baja adelante, sube en la nuca y se corre apenas hacia el frente.
  const k = smooth(S_SHOULDER + 0.05, 1, s);
  const y = B_Y(s) + k * (c > 0 ? -0.062 * Math.pow(c, 1.5) : 0.02 * -c);
  // Pliegues: grandes y blandos (frisa gruesa), casi nada en la costura de
  // la cintura (para no asomar por el acanalado) ni en los hombros.
  const amp = 0.009 * smooth(0, 0.07, s) * (1 - 0.65 * smooth(S_SHOULDER - 0.05, 1, s));
  const yy = B_Y(s);
  let d = fbm3(x * 5.2 + 3.1, yy * 3.1, z * 5.2, 3, 11) * amp;
  // Tela que se abolsa sobre la cintura: ondas verticales cortas.
  d += noise3(t * 9, yy * 6, 2.5, 5) * 0.003 * smooth(0, 0.03, s) * (1 - smooth(0.05, 0.22, s));
  // Caída: pliegues largos en diagonal que bajan de la axila hacia el centro
  // (espejados a cada lado), más marcados en los costados.
  const ax2 = Math.abs(x);
  const across = ax2 * 0.74 - yy * 0.67;
  const along = ax2 * 0.67 + yy * 0.74;
  const drape = noise3(across * 15 + 1.7, along * 2.6, z * 3 + (x > 0 ? 0 : 7.3), 29);
  d += drape * 0.009 * smooth(0.05, 0.2, ax2) * smooth(0.02, 0.12, s) * (1 - smooth(S_SHOULDER - 0.12, S_SHOULDER + 0.02, s));
  out.set(x + nx * d, y, z + 0.012 * k + nz * d);
  if (nrm) nrm.set(nx, nz);
  return out;
}

/** s del cuerpo para una altura y (por debajo del hombro). */
function sOfY(y: number): number {
  let lo = 0;
  let hi = S_SHOULDER + 0.1;
  for (let i = 0; i < 26; i++) {
    const mid = (lo + hi) / 2;
    if (B_Y(mid) < y) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Punto del FRENTE del cuerpo para un (x, y) dado. */
function torsoFront(x: number, y: number, out: THREE.Vector3, nrm?: THREE.Vector2): THREE.Vector3 {
  const s = sOfY(y);
  const r = Math.min(0.999, Math.abs(x) / B_A(s));
  const t = Math.asin(Math.pow(r, B_N(s) / 2)) * Math.sign(x);
  return torsoAt(t, s, out, nrm);
}

/** Normal 3D aproximada del frente en (x, y). */
function frontNormal(x: number, y: number): THREE.Vector3 {
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const r = new THREE.Vector3();
  torsoFront(x - 0.004, y, p);
  torsoFront(x + 0.004, y, q);
  const dx = q.sub(p);
  torsoFront(x, y - 0.004, p);
  torsoFront(x, y + 0.004, r);
  return dx.cross(r.sub(p)).normalize();
}

// ---------------------------------------------------------- acanalado ----

/** Banda de canalé (rib 1×1): `profile` son puntos [salida radial, avance]
 *  recorridos de la costura a la punta y vuelta por adentro; `place` ubica un
 *  punto dado el ángulo, la salida y el avance. `ridges` = cantidad de
 *  canales; el relieve sólo se aplica donde el perfil mira hacia afuera. */
function ribBand(
  ridges: number,
  profile: [number, number, number][], // [salida, avance, peso del relieve]
  place: (phi: number, d: number, h: number, out: THREE.Vector3) => void,
  amp: number,
): THREE.BufferGeometry {
  const nu = ridges * 4;
  // Remuestreo del perfil para que el canto quede redondo.
  const pts = profile.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const nv = profile.length * 4;
  const rows = curve.getSpacedPoints(nv - 1);
  const surf = gridSurface(nu, nv, true, (i, j, out) => {
    const phi = (i / nu) * TAU;
    const r = rows[j];
    // Canal redondeado arriba y angosto abajo, como un punto elástico real.
    const w = Math.cos((i / 4) * TAU);
    const relief = (w > 0 ? Math.pow(w, 0.6) : -Math.pow(-w, 1.4)) * amp * clamp01(r.z);
    place(phi, r.x + relief, r.y, out);
  });
  return gridGeo(surf);
}

// ------------------------------------------------- sombra horneada ----

/** Oscurece por vértice (atributo `color`): el motor no tiene oclusión
 *  ambiental, y sin ella la axila, el interior de la capucha y los encuentros
 *  entre piezas quedan planos y la prenda parece un juguete inflable. */
function bakeShade(geo: THREE.BufferGeometry, fn: (p: THREE.Vector3, i: number) => number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) col.fill(fn(p.fromBufferAttribute(pos, i), i), i * 3, i * 3 + 3);
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

/** Separación aproximada (m) de un punto al cuerpo, medida en horizontal.
 *  Negativa adentro. Sólo vale por debajo del hombro. */
function torsoGap(p: THREE.Vector3): number {
  const s = sOfY(Math.min(0.6, Math.max(0.06, p.y)));
  const n = B_N(s);
  const a = B_A(s);
  const b = p.z >= 0 ? B_F(s) : B_B(s);
  const rx = Math.abs(p.x) / a;
  const rz = Math.abs(p.z) / b;
  const f = Math.pow(Math.pow(rx, n) + Math.pow(rz, n), 1 / n);
  return (f - 1) * (rx > rz ? a : b);
}

// ------------------------------------------------------------- mangas ----

interface SleeveSection {
  C: THREE.Vector3; // centro
  N: THREE.Vector3; // unitario, de la axila hacia afuera (en el plano del brazo)
  B: THREE.Vector3; // unitario, hacia el frente
  T: THREE.Vector3; // unitario, hacia el puño
  a: number; // semiancho en N
  b: number; // semifondo en B
}

interface Sleeve {
  body: THREE.BufferGeometry;
  cuff: THREE.BufferGeometry;
  sections: SleeveSection[];
}

// La manga se dibuja por su silueta de frente, como un molde: el borde de
// AFUERA sigue la caída del hombro (sin escalón: sale tangente a la línea del
// hombro) y el de ADENTRO nace en la axila y baja pegado al costado. Brazo
// relajado, a unos 13° del cuerpo, con el antebrazo apenas hacia adelante. Los
// primeros puntos quedan dentro del cuerpo: la sisa es la curva donde la
// manga emerge. La tela sobra sobre el puño y se abolsa antes de fruncirse.
const SLEEVE_OUT: Vec2[] = [
  [0.176, 0.63],
  [0.257, 0.601],
  [0.309, 0.548],
  [0.349, 0.47],
  [0.38, 0.37],
  [0.399, 0.27],
  [0.409, 0.175],
  [0.4135, 0.108],
  [0.411, 0.07],
];
const SLEEVE_IN: Vec2[] = [
  [0.195, 0.47],
  [0.25, 0.432],
  [0.2655, 0.39],
  [0.271, 0.33],
  [0.281, 0.26],
  [0.297, 0.175],
  [0.309, 0.108],
  [0.317, 0.07],
];
// Fondo (semieje hacia el frente) a lo largo de la manga.
const SLEEVE_RB = spline([[0, 0.066], [0.2, 0.073], [0.5, 0.064], [0.8, 0.057], [0.93, 0.055], [1, 0.047]]);
const CUFF_R = 0.0425;

function buildSleeve(side: 1 | -1): Sleeve {
  const edge = (pts: Vec2[]) => new THREE.CatmullRomCurve3(pts.map(([x, y]) => new THREE.Vector3(x * side, y, 0)), false, 'centripetal');
  const outer = edge(SLEEVE_OUT);
  const inner = edge(SLEEVE_IN);
  const nu = 120; // los pliegues cruzan en diagonal: con menos columnas se ven escalonados
  const nv = 208;
  const seed = side > 0 ? 21 : 37;
  // Avance del brazo: el codo apenas atrás, la mano adelante.
  const zAt = (u: number) => 0.002 - 0.008 * Math.sin(Math.PI * smooth(0.1, 0.75, u)) + 0.04 * smooth(0.42, 1, u);
  const centerAt = (u: number, o: THREE.Vector3) => o.addVectors(outer.getPointAt(u), inner.getPointAt(u)).multiplyScalar(0.5).setZ(zAt(u));
  const Z = new THREE.Vector3(0, 0, 1);
  const tmp = new THREE.Vector3();
  let length = 0;
  const lens: number[] = [];
  const sections: SleeveSection[] = [];
  for (let j = 0; j < nv; j++) {
    const u = j / (nv - 1);
    const C = centerAt(u, new THREE.Vector3());
    const T = centerAt(Math.min(1, u + 0.004), new THREE.Vector3()).sub(centerAt(Math.max(0, u - 0.004), tmp)).normalize();
    const half = outer.getPointAt(u).sub(inner.getPointAt(u)).multiplyScalar(0.5);
    // El último centímetro se mete dentro del puño (si muere al ras, el corte
    // contra el canalé queda serruchado).
    const tuck = 1 - 0.09 * smooth(0.972, 1, u);
    const a = half.length() * tuck;
    const N = half.normalize();
    const B = Z.clone().addScaledVector(T, -Z.dot(T)).normalize();
    if (j > 0) length += C.distanceTo(sections[j - 1].C);
    lens.push(length);
    sections.push({ C, N, B, T, a, b: SLEEVE_RB(u) * tuck });
  }
  const cavity = new Float32Array((nu + 1) * nv);
  const surf = gridSurface(nu, nv, true, (i, j, out) => {
    const f = sections[j];
    const u = j / (nv - 1);
    const phi = (i / nu) * TAU;
    const c = Math.cos(phi); // +1 = lado de afuera, -1 = axila
    const s = Math.sin(phi); // +1 = frente
    const px = f.C.x + f.N.x * c * f.a + f.B.x * s * f.b;
    const py = f.C.y + f.N.y * c * f.a + f.B.y * s * f.b;
    const pz = f.C.z + f.N.z * c * f.a + f.B.z * s * f.b;
    const sLen = lens[j];
    const end = 1 - smooth(0.95, 1, u); // el fruncido del puño queda limpio
    const start = smooth(0.1, 0.24, u); // la sisa también
    // Volumen general de la frisa.
    let d = fbm3(px * 5, py * 3.4, pz * 5, 3, seed) * lerp(0.0035, 0.006, u) * end;
    // Pliegues de arrastre: salen de la axila y cruzan el brazo en diagonal.
    const drag = noise3(c * 0.8 + 1.3, s * 0.8, sLen * 11 - 1.9 * c + 0.7 * s, seed + 5);
    d += drag * 0.008 * start * (1 - smooth(0.42, 0.62, u)) * (0.75 - 0.25 * c);
    // Pliegues de compresión: lomos redondos separados por quiebres finos
    // (|ruido| estirado alrededor de la manga: bandas que se bifurcan y no dan
    // toda la vuelta; con una onda pareja parece un fuelle). Se juntan en la
    // sangría del codo y se apilan sobre el puño, donde sobra largo de manga.
    const band = noise3(c * 0.62 + 3, s * 0.62, sLen * 12.5 + 1.1 * c - 0.6 * s, seed + 3);
    const ridge = Math.sqrt(band * band + 0.004) * 1.9 - 0.42; // |ruido| con el quiebre apenas redondeado
    const elbow = Math.exp(-Math.pow((u - 0.55) / 0.1, 2)) * Math.max(0, 0.5 - 0.42 * c + 0.25 * s);
    const stack = smooth(0.7, 0.9, u) * (0.75 - 0.25 * c);
    const fAmp = (0.0095 * elbow + 0.0095 * stack) * end;
    d += ridge * fAmp;
    // Fruncido: tablitas cortas donde la manga entra al puño.
    d += Math.cos(phi * 11 + 2 * band) * 0.0016 * smooth(0.88, 0.94, u) * (1 - smooth(0.95, 0.978, u));
    // Cuánto queda este punto en el fondo de un quiebre (para sombrearlo).
    cavity[j * (nu + 1) + i] = cavity[j * (nu + 1) + i + (i === 0 ? nu : 0)] =
      clamp01(-ridge / 0.42) * (fAmp / 0.0085) + clamp01(-drag * 1.6) * 0.5 * start * (1 - smooth(0.42, 0.62, u));
    const rx = f.N.x * c + f.B.x * s;
    const ry = f.N.y * c + f.B.y * s;
    const rz = f.N.z * c + f.B.z * s;
    out.set(px + rx * d, py + ry * d, pz + rz * d);
  });
  const body = gridGeo(surf);
  // Sombra de contacto contra el costado (fuerte en la axila, apenas una
  // línea de costura arriba del hombro) y bajo los lomos de los pliegues.
  bakeShade(body, (p, i) => {
    const near = 1 - smooth(0, 0.055, torsoGap(p));
    const low = smooth(0.6, 0.46, p.y);
    return (1 - near * near * lerp(0.14, 0.5, low)) * (1 - 0.34 * clamp01(cavity[i]));
  });

  // Puño: cilindro acanalado en la dirección final de la manga.
  const e = sections[nv - 1];
  const eN = e.N.clone().addScaledVector(e.T, -e.N.dot(e.T)).normalize();
  const eB = new THREE.Vector3().crossVectors(e.T, eN).normalize();
  const cuff = ribBand(
    30,
    [
      [-0.004, -0.008, 0],
      [0.0015, -0.001, 0.4],
      [0.0034, 0.005, 1],
      [0.0034, 0.03, 1],
      [0.0032, 0.058, 1],
      [0.0022, 0.066, 0.8],
      [-0.0008, 0.0692, 0.2],
      [-0.0044, 0.066, 0],
      [-0.005, 0.045, 0],
    ],
    (phi, d, h, out) => {
      const r = CUFF_R - 0.03 * Math.max(0, h) + d;
      const c = Math.cos(phi) * r;
      const s = Math.sin(phi) * r;
      out.set(e.C.x + e.T.x * h + eN.x * c + eB.x * s, e.C.y + e.T.y * h + eN.y * c + eB.y * s, e.C.z + e.T.z * h + eN.z * c + eB.z * s);
    },
    0.00075,
  );
  return { body, cuff, sections };
}

/** Separación (m) de un punto a la manga; negativa adentro. */
function sleeveGap(p: THREE.Vector3, sections: SleeveSection[]): number {
  let best = 1;
  const d = new THREE.Vector3();
  for (let j = 0; j < sections.length; j += 4) {
    const f = sections[j];
    d.subVectors(p, f.C);
    const e = Math.hypot(d.dot(f.N) / f.a, d.dot(f.B) / f.b);
    const g = Math.max((e - 1) * Math.min(f.a, f.b), Math.abs(d.dot(f.T)) - 0.02);
    if (g < best) best = g;
  }
  return best;
}

// ------------------------------------------------------------ capucha ----

interface Hood {
  geo: THREE.BufferGeometry;
  /** Pespunte del dobladillo de la abertura (camino cerrado). */
  hem: THREE.Vector3[];
  /** Doble pespunte de la costura central (de la coronilla a la punta). */
  seams: THREE.Vector3[][];
  /** Muestras de la cara de afuera, para la sombra que deja sobre el cuerpo. */
  shell: THREE.Vector3[];
  /** Dónde va la etiqueta: sobre la cara interna, en la nuca. */
  tagPos: THREE.Vector3;
  tagTilt: number;
}

/** Capucha caída hacia atrás: alrededor del escote, un perfil que sube por
 *  adentro abriéndose como embudo, dobla en un canto fino (el dobladillo de
 *  la abertura) y cae por afuera. Adelante es apenas el ribete de la V, a los
 *  costados un cuello parado apoyado en el hombro y atrás sube bien alto (se
 *  ve el interior detrás del cuello) y cuelga como bolsa sobre la espalda. */
function buildHood(): Hood {
  const nu = 144;
  const per = 6; // muestras por tramo del perfil
  const nKeys = 10;
  const nv = (nKeys - 1) * per + 1;
  const base = new THREE.Vector3();
  const profiles: THREE.Vector3[][] = [];
  const dirs: { x: number; z: number; bx: number; by: number; bz: number; g: number; alpha: number }[] = [];
  for (let i = 0; i < nu; i++) {
    const t = -Math.PI / 2 + (i / nu) * TAU;
    torsoAt(t, 1, base);
    // alpha: ángulo desde el frente, 0..π.
    const alpha = Math.abs(Math.atan2(Math.sin(t), Math.cos(t)));
    const f = smooth(0.06, 1.05, alpha);
    const g = smooth(1.25, 2.9, alpha);
    const hc = lerp(0.011, 0.07, f) + 0.046 * g; // alto del canto
    const ro = lerp(0.003, 0.022, f) + 0.03 * g; // cuánto se abre el embudo
    const tw = lerp(0.011, 0.022, f) + 0.02 * g; // grosor del doblez
    // Caída por afuera: la bolsa se afina hacia una punta redondeada (casi
    // lineal con el ángulo; con un escalón suave queda un domo tipo casco).
    const gl = clamp01((alpha - 1.25) / (Math.PI - 1.25));
    const gs = Math.sin((gl * Math.PI) / 2);
    const D = lerp(0.008, 0.036, f) + 0.215 * lerp(Math.pow(gl, 1.3), gs * gs, 0.3);
    const wing = 0.014 * Math.exp(-Math.pow((alpha - 2.1) / 0.5, 2));
    const w = ro + tw;
    const pts = [
      new THREE.Vector3(-0.01, -0.025, 0),
      new THREE.Vector3(-0.002 + 0.3 * ro, 0.35 * hc, 0),
      new THREE.Vector3(0.8 * ro, 0.8 * hc, 0),
      new THREE.Vector3(ro + 0.3 * tw, hc, 0),
      new THREE.Vector3(ro + 0.85 * tw, 0.84 * hc, 0),
      new THREE.Vector3(w + 0.07 * D + wing, 0.25 * hc - 0.2 * D, 0),
      new THREE.Vector3(lerp(w, 0.8 * w, g) + (0.1 + 0.05 * g) * D + wing, -0.55 * D, 0),
      new THREE.Vector3(lerp(w, 0.62 * w, g) + (0.06 + 0.06 * g) * D, -0.9 * D, 0),
      new THREE.Vector3(0.55 * w, -D - 0.014, 0),
      new THREE.Vector3(0.05 * w, -D - 0.02, 0),
    ];
    profiles.push(new THREE.CatmullRomCurve3(pts, false, 'centripetal').getPoints((nKeys - 1) * per));
    const cz = 0.012;
    const l = Math.hypot(base.x, base.z - cz) || 1;
    dirs.push({ x: base.x / l, z: (base.z - cz) / l, bx: base.x, by: base.y, bz: base.z, g, alpha });
  }
  const hoodCavity = new Float32Array((nu + 1) * nv);
  const surf = gridSurface(
    nu,
    nv,
    true,
    (i, j, out) => {
      const p = profiles[i][j];
      const d = dirs[i];
      const v = j / (nv - 1);
      const x = d.bx + d.x * p.x;
      const y = d.by + p.y;
      const z = d.bz + d.z * p.x;
      // Arrugas sólo en la cara de afuera; costura central hundida atrás.
      const outer = smooth(0.42, 0.58, v) * (1 - smooth(0.86, 0.97, v));
      let n = fbm3(x * 5.5, y * 5, z * 5.5, 3, 53) * 0.011 * outer * (0.3 + 0.7 * d.g);
      // Pliegues blandos a lo ancho de la bolsa (la capucha doblada sobre sí):
      // lomos con quiebre fino, torcidos por ruido para que no sean aros.
      // Caen en guirnalda desde los hombros hacia la costura (más abajo en el
      // centro), como cuelga una bolsa de tela sostenida por los costados.
      const wob = noise3(x * 6, 1.3, z * 6, 9);
      const swag = v * 21 + 2.6 * Math.min(1.1, Math.PI - d.alpha) + 2.3 * wob;
      const fold = Math.abs(Math.sin(swag));
      n += (fold - 0.6) * 0.0075 * outer * d.g;
      // Dos lóbulos a los lados de la costura: la tela cuelga de ella.
      const off = (Math.PI - d.alpha) / 0.42;
      n += 0.007 * off * off * Math.exp(1 - off * off) * outer * d.g;
      // Costura central: canal marcado de la coronilla a la punta.
      hoodCavity[j * (nu + 1) + i] = hoodCavity[j * (nu + 1) + i + (i === 0 ? nu : 0)] = clamp01(1 - fold / 0.6) * outer * d.g;
      n -= 0.0075 * Math.exp(-Math.pow((Math.PI - d.alpha) / 0.05, 2)) * smooth(0.25, 0.4, v) * (1 - smooth(0.9, 0.98, v)) * d.g;
      out.set(x + d.x * n, y, z + d.z * n);
    },
    true,
  );
  // Pespunte del dobladillo: una fila de la grilla, ~2 cm pasando el canto.
  const jHem = 4 * per + 3;
  const hem: THREE.Vector3[] = [];
  for (let i = 0; i < surf.nu; i++) {
    const k = (jHem * surf.nu + i) * 3;
    hem.push(new THREE.Vector3(surf.pos[k] + surf.nor[k] * 0.0003, surf.pos[k + 1] + surf.nor[k + 1] * 0.0003, surf.pos[k + 2] + surf.nor[k + 2] * 0.0003));
  }
  // Doble pespunte de la costura central, a ~1 cm a cada lado del canal.
  const grab = (i: number, j: number, lift: number) => {
    const k = (j * surf.nu + i) * 3;
    return new THREE.Vector3(surf.pos[k] + surf.nor[k] * lift, surf.pos[k + 1] + surf.nor[k + 1] * lift, surf.pos[k + 2] + surf.nor[k + 2] * lift);
  };
  const iSeam = (nu * 3) / 4;
  const seams = [-2, 2].map((di) => {
    const path: THREE.Vector3[] = [];
    for (let j = 3 * per + 2; j <= Math.round(0.9 * (nv - 1)); j++) path.push(grab(iSeam + di, j, 0.0003));
    return path;
  });
  // Muestras de la cara de afuera (una de cada tres) para la sombra de contacto.
  const shell: THREE.Vector3[] = [];
  for (let j = 4 * per; j < nv; j += 3) for (let i = 0; i < nu; i += 3) shell.push(grab(i, j, 0));
  const geo = gridGeo(surf, 0, surf.nu - 1, true);
  // Interior en sombra (más oscuro cuanto más adentro del embudo) y la cara de
  // abajo de la bolsa, que apoya contra la espalda.
  bakeShade(geo, (_p, i) => {
    const v = Math.floor(i / surf.nu) / (nv - 1);
    return lerp(0.34, 1, smooth(0.02, 0.4, v)) * lerp(1, 0.62, smooth(0.8, 0.97, v)) * (1 - 0.42 * hoodCavity[i]);
  });
  // Etiqueta: en la nuca (alpha = π → i = 3/4 de la vuelta), cara interna.
  const iBack = (nu * 3) / 4;
  const a = profiles[iBack][per - 2];
  const b = profiles[iBack][per + 3];
  const m = profiles[iBack][per];
  const db = dirs[iBack];
  const tagPos = new THREE.Vector3(0, db.by + m.y, db.bz - m.x + 0.0025);
  const tagTilt = -Math.atan2(b.x - a.x, b.y - a.y);
  return { geo, hem, seams, shell, tagPos, tagTilt };
}

// ---------------------------------------------------------- bolsillo ----

const POCKET_HALF: Vec2[] = [
  [0, POCKET_TOP],
  [0.118, POCKET_TOP],
  [0.132, POCKET_TOP - 0.012],
  [0.186, 0.142],
  [0.19, 0.125],
  [0.19, 0.06],
  [0, 0.06], // el borde de abajo muere en la costura de la cintura
];
const POCKET_DEPTH = 0.0042;

/** Distancia de (x, y) a la boca inclinada del bolsillo (lado derecho o izq.). */
function slantDist(x: number, y: number): number {
  const ax = 0.132;
  const ay = POCKET_TOP - 0.012;
  const bx = 0.186;
  const by = 0.142;
  const px = Math.abs(x) - ax;
  const py = y - ay;
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp01((px * dx + py * dy) / (dx * dx + dy * dy));
  return Math.hypot(px - dx * t, py - dy * t);
}
/** Cuánto se despega el bolsillo del cuerpo: más en las bocas (para la mano). */
const pocketLift = (x: number, y: number) => 1 + 1.9 * Math.exp(-Math.pow(slantDist(x, y) / 0.024, 2));

function buildPocket(): THREE.BufferGeometry {
  const inf = inflate(mirrorOutline(POCKET_HALF), {
    depth: POCKET_DEPTH,
    depthBack: 0,
    rim: 0.004,
    rimShare: 0.92,
    falloff: 0.012,
    cell: 0.006,
    thicknessAt: pocketLift,
  });
  inf.back.dispose();
  const geo = inf.front;
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const p = new THREE.Vector3();
  const n = new THREE.Vector2();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const lift = pos.getZ(i) - 0.0006; // el borde queda apenas hundido en el cuerpo
    torsoFront(x, y, p, n);
    pos.setXYZ(i, p.x + n.x * lift, p.y, p.z + n.y * lift);
  }
  pos.needsUpdate = true;
  recomputeNormals(geo);
  return geo;
}

/** Punto sobre el bolsillo (para el pespunte). */
function onPocket(x: number, y: number): THREE.Vector3 {
  const p = new THREE.Vector3();
  const n = new THREE.Vector2();
  torsoFront(x, y, p, n);
  const lift = POCKET_DEPTH * pocketLift(x, y) * 0.985 - 0.0001;
  return p.set(p.x + n.x * lift, p.y, p.z + n.y * lift);
}

/** Pespunte: tubo finito con el radio pulsando (puntadas separadas). */
function stitchLine(path: THREE.Vector3[], pitch = 0.0034, radius = 0.00042): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(path, false, 'centripetal', 0.5);
  const len = curve.getLength();
  const n = Math.max(1, Math.round(len / pitch));
  return tubeAlong(curve, {
    radius,
    tubularSegments: n * 6,
    radialSegments: 5,
    caps: false,
    radiusAt: (t) => {
      const ph = (t * n) % 1;
      return 0.12 + 0.88 * smooth(0.08, 0.22, ph) * (1 - smooth(0.72, 0.9, ph));
    },
  });
}

/** Camino de una polilínea 2D apoyada sobre una superficie, bien muestreado. */
function tracePath(pts: Vec2[], on: (x: number, y: number) => THREE.Vector3, step = 0.006): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) out.push(on(lerp(x0, x1, k / n), lerp(y0, y1, k / n)));
  }
  return out;
}

// -------------------------------------------------------------- zonas ----

const FRONT = { w: 0.3, h: 0.27, cy: 0.455 };
const BACK = { w: 0.34, h: 0.36, cy: 0.285 };

function guide(kind: 'front' | 'back') {
  return (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const px = w / ((kind === 'front' ? FRONT.w : BACK.w) * 100); // px por cm
    ctx.save();
    ctx.lineWidth = Math.max(1.5, w / 700);
    // Zona segura: 1,5 cm hacia adentro.
    ctx.setLineDash([w / 90, w / 130]);
    ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
    ctx.strokeRect(1.5 * px, 1.5 * px, w - 3 * px, h - 3 * px);
    // Eje de la prenda.
    ctx.strokeStyle = 'rgba(34, 211, 238, .55)';
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.stroke();
    if (kind === 'front') {
      // Por dónde caen los cordones (tapan esa franja del estampado).
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(34, 211, 238, .45)';
      ctx.lineWidth = 0.62 * px; // ancho real del cordón
      ctx.lineCap = 'round';
      for (const [sx, len] of [[-1, CORD_LEN[0]], [1, CORD_LEN[1]]] as [number, number][]) {
        const yEnd = (FRONT.cy + FRONT.h / 2 - (CORD_Y - len - 0.024)) * 100 * px;
        ctx.beginPath();
        ctx.moveTo(w / 2 + sx * CORD_X * 100 * px, 0);
        ctx.lineTo(w / 2 + sx * (CORD_X + 0.004) * 100 * px, yEnd);
        ctx.stroke();
      }
    }
    ctx.restore();
  };
}

const AREAS: PrintArea[] = [
  { id: 'front', label: 'Pecho', width: 2048, height: Math.round((2048 * FRONT.h) / FRONT.w), physicalCm: { w: FRONT.w * 100, h: FRONT.h * 100 }, drawGuide: guide('front'),
    placements: placementsCm({ w: FRONT.w * 100, h: FRONT.h * 100 }, [
      { id: 'crest', label: 'Escudo', x: 18.5, y: 3, w: 8.5, h: 8.5 },
      { id: 'crest-r', label: 'Escudo derecho', x: 3, y: 3, w: 8.5, h: 8.5 },
      { id: 'chest', label: 'Pecho centro', x: 5, y: 3, w: 20, h: 9 },
      { id: 'big', label: 'Estampa grande', x: 2, y: 2, w: 26, h: 23 },
    ]) },
  { id: 'back', label: 'Espalda', width: 2048, height: Math.round((2048 * BACK.h) / BACK.w), physicalCm: { w: BACK.w * 100, h: BACK.h * 100 }, drawGuide: guide('back'),
    placements: placementsCm({ w: BACK.w * 100, h: BACK.h * 100 }, [
      { id: 'upper', label: 'Espalda alta', x: 5, y: 3, w: 24, h: 9 },
      { id: 'big', label: 'Espalda grande', x: 3, y: 3, w: 28, h: 30 },
    ]) },
];

// Cordones: ojal a ±CORD_X, a la altura CORD_Y; el derecho cae un poco más.
const CORD_X = 0.038;
const CORD_Y = 0.618;
const CORD_LEN: [number, number] = [0.215, 0.24];

const darker = (color: string, k: number) => '#' + new THREE.Color(color).multiplyScalar(k).getHexString();

const COLORS = ['#e9e5db', '#f6f5f2', '#9a9da4', '#3b3e45', '#1a1b1f', '#1b2a4a', '#23422f', '#6d1f2c', '#c8501e', '#c9962e', '#e7b7c2', '#9cc3e4'];

const def: ProductDef = {
  id: 'hoodie',
  name: 'Buzo canguro',
  category: 'indumentaria',
  description: 'Buzo de frisa con capucha, cordones y bolsillo canguro. Estampa en pecho y espalda.',
  order: 12,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M17 9c-3 1-9 3-11 6L3 33l6 1 2-11v19h26V23l2 11 6-1-3-18c-2-3-8-5-11-6"/>' +
    '<path d="M17 9c0 5 3 9 7 11 4-2 7-6 7-11-2-2-12-2-14 0z"/>' +
    '<path d="M22 21v6M26 21v7" stroke-width="1.6"/>' +
    '<path d="M17 42l1.5-8h11l1.5 8" stroke-width="1.6"/></svg>',
  placement: 'floating',
  printAreas: AREAS,
  options: [
    { id: 'color', label: 'Color del buzo', type: 'color', default: '#e9e5db', swatches: COLORS },
    { id: 'cordColor', label: 'Color de los cordones', type: 'color', default: '#f1eee6', swatches: ['#f1eee6', '#1a1b1f', '#9a9da4', '#c8501e', '#33ff88', '#e11d48', '#2563eb', '#f5c518'] },
    {
      id: 'technique',
      label: 'Técnica de estampa',
      type: 'select',
      default: 'ink',
      choices: [
        { value: 'ink', label: 'Serigrafía / DTG (se funde con la tela)' },
        { value: 'vinyl', label: 'DTF / vinilo (capa lisa)' },
      ],
    },
  ],
  views: [
    { id: 'front', label: 'Frente', position: [0, 0.06, 1.6], target: [0, 0.03, 0] },
    { id: 'three-quarter', label: 'Tres cuartos', position: [0.9, 0.2, 1.56], target: [0, 0.03, -0.02], fov: 26 },
    { id: 'back', label: 'Espalda', position: [0, 0.08, -1.6], target: [0, 0.03, 0] },
    { id: 'detail', label: 'Detalle: capucha y cordones', position: [0.2, 0.33, 0.72], target: [0, 0.215, 0.05], fov: 32 },
    { id: 'detail-pocket', label: 'Detalle: bolsillo y puño', position: [0.56, -0.18, 0.8], target: [0.3, -0.265, 0.07], fov: 32 },
  ],

  build(ctx) {
    const o = ctx.options;
    const color = String(o.color ?? '#e9e5db');
    const cordColor = String(o.cordColor ?? '#f1eee6');
    const finish = o.technique === 'vinyl' ? 'vinyl' : 'ink';
    const root = new THREE.Group();
    const g = new THREE.Group(); // coordenadas de prenda
    g.position.y = Y_SHIFT;
    root.add(g);

    // Trama más fina que el default del kit: la cara de afuera de la frisa es
    // un jersey de punto chico (~2 mm), no un tejido de pulóver.
    const KNIT = 34;
    const frontMat = ctx.kit.printable('fleece', ctx.art.front, { color, finish, detailScale: KNIT });
    const backMat = ctx.kit.printable('fleece', ctx.art.back, { color, finish, detailScale: KNIT });
    const fleece = ctx.kit.surface('fleece', { color, detailScale: KNIT });
    const rib = ctx.kit.surface('fleece', { color, detailScale: 90 });
    // Interior: la misma tela vista por adentro, oscurecida (no hay oclusión
    // ambiental que la apague sola).
    const liner = ctx.kit.surface('fleece', { color: darker(color, 0.6), side: THREE.BackSide, detailScale: KNIT });
    // El forro comparte geometría con la cara de afuera: sin este corrimiento
    // pelea en profundidad justo en la silueta y la motea de píxeles oscuros.
    liner.polygonOffset = true;
    liner.polygonOffsetFactor = 2;
    liner.polygonOffsetUnits = 8;
    // Sombra horneada por vértice (ver `bakeShade`).
    for (const m of [frontMat, backMat, fleece]) m.vertexColors = true;
    const thread = ctx.kit.surface('cotton', { color: darker(color, 0.8), roughness: 0.7 });
    const cord = ctx.kit.surface('cotton', { color: cordColor, detailScale: 120 });
    const metal = ctx.kit.surface('chrome', { color: '#c9ccd2', roughness: 0.28 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
      const m = new THREE.Mesh(geo, mat);
      g.add(m);
      return m;
    };

    // --- Cuerpo: frente y espalda comparten borde y normales.
    const NU = 208; // múltiplo de 4: los costados caen justo en una columna
    const NV = 112;
    const torso = gridSurface(NU, NV, true, (i, j, out) => {
      torsoAt(-Math.PI / 2 + (i / NU) * TAU, j / (NV - 1), out);
    });
    const front = gridGeo(torso, 0, NU / 2);
    const back = gridGeo(torso, NU / 2, NU);
    setArtUvPlanar(front, { facing: '+z', center: [0, FRONT.cy, 0], width: FRONT.w, height: FRONT.h });
    setArtUvPlanar(back, { facing: '-z', center: [0, BACK.cy, 0], width: BACK.w, height: BACK.h });
    add(front, frontMat);
    add(back, backMat);
    add(front, liner);
    add(back, liner);

    // --- Cintura acanalada.
    const A0 = 0.2365;
    const hem = ribBand(
      236,
      [
        [-0.0045, 0.03, 0],
        [-0.0042, 0.006, 0],
        [-0.001, 0.0006, 0.3],
        [0.0026, 0.0028, 0.9],
        [0.0036, 0.009, 1],
        [0.0036, 0.034, 1],
        [0.0036, 0.058, 1],
        [0.0026, 0.0655, 0.7],
        [-0.0005, 0.069, 0.1],
        [-0.004, 0.0685, 0],
      ],
      (phi, d, h, out) => {
        const grow = 1 + 0.03 * (h / RIB_H);
        const a = (A0 + d) * grow;
        const c = Math.cos(phi);
        const s = Math.sin(phi);
        const b = (c >= 0 ? 0.1045 : 0.0985) * grow + d;
        const e = 2 / 2.6;
        out.set(a * Math.sign(s) * Math.pow(Math.abs(s), e), h, b * Math.sign(c) * Math.pow(Math.abs(c), e));
      },
      0.0008,
    );
    add(hem, rib);

    // --- Mangas y puños.
    const sleeves = ([1, -1] as const).map((side) => {
      const s = buildSleeve(side);
      add(s.body, fleece);
      add(s.body, liner);
      add(s.cuff, rib);
      return s;
    });

    // --- Capucha.
    const hood = buildHood();
    add(hood.geo, fleece);
    add(stitchLine(hood.hem, 0.0036, 0.00045), thread);
    for (const seam of hood.seams) add(stitchLine(seam, 0.0036, 0.00045), thread);

    // --- Sombras de contacto sobre el cuerpo: axila y costado bajo la manga,
    // y la espalda y los hombros bajo la bolsa de la capucha.
    for (const geo of [front, back]) {
      bakeShade(geo, (q) => {
        let k = 1;
        if (Math.abs(q.x) > 0.17 && q.y > 0.03) {
          const near = 1 - smooth(0, 0.06, sleeveGap(q, sleeves[q.x > 0 ? 0 : 1].sections));
          k *= 1 - near * near * lerp(0.14, 0.5, smooth(0.6, 0.46, q.y));
        }
        if (q.y > 0.36) {
          let d2 = 1;
          for (const h of hood.shell) d2 = Math.min(d2, h.distanceToSquared(q));
          const near = 1 - smooth(0.004, 0.05, Math.sqrt(d2));
          k *= 1 - 0.42 * near * near;
        }
        return k;
      });
    }

    // --- Etiqueta de talle en la nuca (se ve por la abertura del cuello).
    const label = new THREE.PlaneGeometry(0.042, 0.02, 1, 1);
    const luv = label.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < luv.count; i++) luv.setXY(i, luv.getX(i) * 0.042, luv.getY(i) * 0.02);
    const tag = add(label, ctx.kit.surface('cotton', { color: '#f3f1ea', detailScale: 160, side: THREE.DoubleSide }));
    tag.position.copy(hood.tagPos);
    tag.rotation.x = hood.tagTilt;

    // --- Fondo oscuro dentro del cuello: mirando desde arriba tapa el
    // interior hueco (arranque de las mangas) con una "sombra" de tela.
    const floor = new THREE.CircleGeometry(1, 40);
    floor.rotateX(-Math.PI / 2);
    floor.scale(0.15, 1, 0.074);
    const fuv = floor.getAttribute('uv') as THREE.BufferAttribute;
    for (let i = 0; i < fuv.count; i++) fuv.setXY(i, fuv.getX(i) * 0.3, fuv.getY(i) * 0.15);
    const shade = ctx.kit.surface('fleece', { color: darker(color, 0.3), side: THREE.DoubleSide, detailScale: KNIT });
    add(floor, shade).position.set(0, 0.585, 0.004);

    // --- Bolsillo canguro con pespunte.
    const pocket = buildPocket();
    bakeShade(pocket, () => 1);
    add(pocket, fleece);
    const inset = 0.007;
    const stitchHalf: Vec2[] = [
      [0.19 - inset, 0.068],
      [0.19 - inset, 0.126],
      [0.186 - inset - 0.006, 0.145],
      [0.132 - 0.016, POCKET_TOP - 0.018],
      [0.118, POCKET_TOP - inset],
      [0, POCKET_TOP - inset],
    ];
    for (const sx of [1, -1]) {
      add(stitchLine(tracePath(stitchHalf.map(([x, y]) => [x * sx, y] as Vec2), onPocket)), thread);
    }

    // --- Ojales, cordones y punteras.
    const p = new THREE.Vector3();
    const n2 = new THREE.Vector2();
    const eyeletGeo = new THREE.TorusGeometry(0.0046, 0.0013, 10, 28);
    [-1, 1].forEach((sx, k) => {
      const x0 = sx * CORD_X;
      const nrm = frontNormal(x0, CORD_Y);
      torsoFront(x0, CORD_Y, p);
      const eye = add(eyeletGeo, metal);
      eye.position.copy(p).addScaledVector(nrm, 0.0006);
      eye.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nrm);
      // El cordón sale del ojal y cae apoyado en el pecho, con un vaivén leve.
      const len = CORD_LEN[k];
      const pts: THREE.Vector3[] = [p.clone().addScaledVector(nrm, -0.006), p.clone().addScaledVector(nrm, 0.0015)];
      const R = 0.0031;
      const steps = 22;
      let last = p.clone();
      for (let i = 1; i <= steps; i++) {
        const y = CORD_Y - 0.008 - ((len - 0.008) * i) / steps;
        const x = x0 + sx * 0.004 * (i / steps) + 0.0035 * Math.sin(i * 0.55 + k * 2.1) * (i / steps);
        torsoFront(x, y, p, n2);
        last = new THREE.Vector3(p.x + n2.x * (R + 0.0006), p.y, p.z + n2.y * (R + 0.0006));
        pts.push(last);
      }
      const braid = 0.0042;
      add(
        tubeAlong(new THREE.CatmullRomCurve3(pts, false, 'centripetal'), {
          radius: R,
          tubularSegments: 260,
          radialSegments: 12,
          radiusAt: (_t, s, phi) => 1 + 0.07 * Math.cos((s / braid) * TAU + phi * 2) + 0.04 * Math.cos((s / braid) * TAU - phi * 3),
        }),
        cord,
      );
      // Puntera metálica.
      const tip = [last.clone().add(new THREE.Vector3(0, 0.004, 0)), last.clone().add(new THREE.Vector3(sx * 0.0006, -0.022, 0.0006))];
      add(tubeAlong(new THREE.LineCurve3(tip[0], tip[1]), { radius: R * 1.12, tubularSegments: 6, radialSegments: 16 }), metal);
    });

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        if (id === 'color') {
          const c = String(value);
          for (const m of [frontMat, backMat, fleece, rib]) ctx.kit.setColor(m, c);
          ctx.kit.setColor(liner, darker(c, 0.6));
          ctx.kit.setColor(shade, darker(c, 0.3));
          ctx.kit.setColor(thread, darker(c, 0.8));
          return true;
        }
        if (id === 'cordColor') {
          ctx.kit.setColor(cord, String(value));
          return true;
        }
        return false; // la técnica cambia el material de la estampa
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;

