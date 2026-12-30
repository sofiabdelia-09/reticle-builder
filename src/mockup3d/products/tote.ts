// BOLSA TOTE de lona de algodón en tres medidas de catálogo (30 × 35, 35 × 40
// y 50 × 40 cm, ancho × alto de la BOLSA), colgada de un gancho invisible.
//
// No usa `inflate`: una tote tiene la BOCA ABIERTA y eso es lo que la vuelve
// creíble (se ve el interior, el dobladillo y por dónde entran las asas). Por
// eso el cuerpo sale de una función analítica `surf(x, y)` evaluada en una
// grilla: dos paños (frente +Z, espalda −Z) cosidos por los costados y el
// fondo, cada uno con cara de afuera, cara de adentro y el labio del
// dobladillo. Las asas son cintas de sección chata que convergen y pasan de
// plano por una clavija (por eso giran un cuarto de vuelta), y todo el cosido (hilván
// del dobladillo, cajón con cruz de cada asa, pespuntes de las cintas) es
// geometría real: tubitos que sólo engordan donde hay puntada.

import * as THREE from 'three';
import type { CameraView, GuideLine, OptionValue, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, mergeGeometries, recomputeNormals, roundedBox, setShadows, tubeAlong } from '../geo';

// ---- medidas (m) ----
/** Una medida de catálogo. La geometría entera sale de acá. */
interface Spec {
  id: string;
  W: number; // ancho de la bolsa
  H: number; // alto de la bolsa
  HX: number; // media separación entre los arranques de un asa
  AW: number; // zona de estampa: ancho
  AH: number; // zona de estampa: alto
  ACY: number; // centro de la zona, medido desde el fondo
}
// La zona deja ~4 cm a las costuras laterales y al fondo, y 3–4 cm al hilván
// del dobladillo: es lo que entra cómodo en la plancha sin pisar costuras.
const SIZES: Record<string, Spec> = {
  '30x35': { id: '30x35', W: 0.3, H: 0.35, HX: 0.054, AW: 0.22, AH: 0.25, ACY: 0.163 },
  '35x40': { id: '35x40', W: 0.35, H: 0.4, HX: 0.062, AW: 0.26, AH: 0.29, ACY: 0.185 },
  // Ancha, tipo bolsa de compras: las asas van bastante más separadas.
  '50x40': { id: '50x40', W: 0.5, H: 0.4, HX: 0.105, AW: 0.4, AH: 0.29, ACY: 0.185 },
};
const DEFAULT_SIZE = '35x40';
/** Una sesión guardada sin `size` (o con un valor viejo) cae en el default. */
const specOf = (o: Record<string, OptionValue>): Spec => SIZES[String(o.size)] ?? SIZES[DEFAULT_SIZE];

const HEM = 0.03; // dobladillo de la boca
const STRAP_W = 0.026;
const STRAP_T = 0.0024; // lona doblada en dos
const CLOTH_T = 0.0011;
const CORNER = 0.009; // las esquinas del fondo nunca quedan a 90° vivos
const RIM_R = 0.0042; // radio del canto en las costuras
const RIM_H = 0.0026;
const STITCH = 0.0042; // paso de puntada
const WEAVE = 46; // ~10 hilos/cm, lona de 220 g: se lee en el detalle y de lejos se funde
const TAG_Y = 0.105; // altura de la etiqueta lateral, desde el fondo
const PEG_R = 0.0125; // radio de la clavija invisible de la que cuelga
const Z_AXIS = new THREE.Vector3(0, 0, 1);

const DROPS: Record<string, number> = { long: 0.27, short: 0.16 };
/** En la bolsa ancha las tiras arrancan más lejos: se alargan para que el lazo
 *  no quede achatado contra la boca. */
const dropOf = (o: Record<string, OptionValue>): number => (DROPS[String(o.handles)] ?? DROPS.long) + Math.max(0, specOf(o).HX - 0.066) * 0.9;

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

/** Punto del paño. `x0`,`y0`: coordenadas de la tela plana (y0 = 0 en el
 *  fondo). `s`: +1 frente, −1 espalda. Devuelve la cara de afuera y, en
 *  `inner`, la z de la cara de adentro. */
function surf(sp: Spec, x0: number, y0: number, s: number, out: THREE.Vector3, info?: { cav: number }): number {
  const { W, H, HX } = sp;
  const v = y0 / H;
  let ax = Math.abs(x0);
  let y = y0;
  let d = Math.min(W / 2 - ax, y0);
  // Esquinas del fondo: el cuadrado de la esquina se aplasta a un cuarto de
  // círculo (mapa concéntrico), así la grilla sigue siendo regular.
  const a = ax - (W / 2 - CORNER);
  const b = CORNER - y0;
  if (a > 0 && b > 0) {
    const m = Math.max(a, b);
    const k = m / Math.hypot(a, b);
    ax = W / 2 - CORNER + a * k;
    y = CORNER - b * k;
    d = CORNER - m;
  }
  d = Math.max(0, d);

  // Canto redondo de la costura + panza suave (más llena abajo, casi chata en la boca).
  const rim = d < RIM_R ? Math.sqrt(1 - (1 - d / RIM_R) ** 2) : 1;
  // La boca se abre más entre las asas (el peso de la tela la despega).
  const mouth = 0.0055 * smooth((v - 0.72) / 0.28) * Math.exp(-((x0 / (HX * 1.29)) ** 2));
  const belly = (0.0095 + mouth + 0.0115 * Math.sin(Math.PI * clamp01(v * 1.12))) * (1 - (1 - clamp01(d / 0.1)) ** 2);
  // Arrugas: pliegues largos en vertical + un grano más fino. Distintas por paño.
  const fade = smooth(d / 0.035);
  const seed = s > 0 ? 3 : 11;
  // Un paño más grande cuelga más flojo: los pliegues crecen con el ancho.
  const amp = 1.3 * (0.6 + 0.4 * (W / 0.35));
  let wr = fbm3(x0 / 0.09, y0 / 0.27, 0.3, 2, seed) * 0.0105 * amp + fbm3(x0 / 0.03, y0 / 0.05, 1.7, 2, seed + 5) * 0.0011;
  // Un pliegue diagonal amplio, como de bolsa que estuvo doblada.
  wr += Math.sin((x0 * 0.8 + y0 * 0.5) * 34 + s) * 0.0011 * smooth((0.75 - v) / 0.3);
  // Marcas de doblado (la bolsa viene plegada en cuatro): quiebres finos que
  // van para el mismo lado en los dos paños.
  // La ancha se pliega en tres a lo ancho; las otras, al medio.
  const fv = smooth((H - 0.05 - y0) / 0.05);
  const foldV = W > 0.45
    ? 0.7 * (Math.exp(-Math.abs(x0 - W / 6 - 0.003) / 0.0045) + Math.exp(-Math.abs(x0 + W / 6 - 0.002) / 0.0045))
    : 0.8 * Math.exp(-Math.abs(x0 - 0.004) / 0.0045);
  wr -= s * 0.0029 * (Math.exp(-Math.abs(y0 - H * 0.488) / 0.0045) * (0.6 + 0.4 * fbm3(x0 / 0.05, 0, 4, 2, 9)) + foldV * fv);
  wr *= fade * (1 - 0.55 * smooth((y0 - (H - HEM - 0.02)) / 0.02)); // el dobladillo es más rígido
  // Tirones de las asas: lomos que bajan abriéndose desde cada arranque.
  const up = smooth((v - 0.3) / 0.6);
  const fan = HX * (1 + 0.32 * (1 - v));
  const ridge = 0.0046 * amp * up * (Math.exp(-(((ax - fan) / 0.017) ** 2)) - 0.55 * Math.exp(-((ax / (HX * 0.6)) ** 2)) * (1 - smooth((v - 0.9) / 0.1)));
  // Dobladillo: doble tela arriba del hilván y surco donde la puntada hunde.
  const hy = y0 - (H - HEM);
  const hem = 0.00055 * smooth(hy / 0.0016 + 0.5) - 0.0004 * Math.exp(-((hy / 0.001) ** 2));

  if (info) info.cav = wr + ridge; // relieve de arruga (m): negativo = valle
  const z = Math.max(0.00035, 0.0005 + RIM_H * rim + belly + wr + ridge + hem * fade);
  // La boca cuelga entre las asas y cae hacia las puntas.
  const sag = -0.0035 * Math.exp(-((x0 / (HX * 0.55)) ** 2)) - 0.007 * smooth((ax - HX - 0.014) / (W / 2 - HX - 0.014));
  // Nada de tela es un plano ni un rectángulo perfecto: el conjunto se alabea
  // y los cantos ondulan apenas (igual en los dos paños: la costura no se abre).
  const sx = Math.sign(x0);
  const warp = 0.007 * fbm3(x0 / 0.3, y0 / 0.34, 6.1, 2, 21) + 0.004 * (v - 0.5) * (x0 / (W / 2));
  const wx = 0.0026 * fbm3(y0 / 0.08, sx * 3.3, 0.7, 2, 31) * (ax / (W / 2)) ** 3;
  const wy = 0.0024 * fbm3(x0 / 0.07, 5.5, 1.9, 2, 41) * (1 - v) ** 3;
  out.set(sx * (ax + wx), y + wy + sag * v * v * v, s * z + warp);
  return out.z - s * Math.min(z - 0.00015, CLOTH_T * (1 + smooth((hy + 0.004) / 0.002)));
}
/** Lista creciente de 0 a `len`, con paso `step` y filas extra cerca de los
 *  puntos de `fine` (cantos, hilván) para que el detalle chico tenga malla. */
function ticks(len: number, step: number, fine: number[]): number[] {
  const set = new Set<number>();
  const n = Math.round(len / step);
  for (let i = 0; i <= n; i++) set.add(Math.round(((i / n) * len) * 1e5));
  for (const f of fine) for (const o of [-0.0034, -0.0022, -0.0012, -0.0005, 0, 0.0005, 0.0012, 0.0022, 0.0034]) {
    const p = f + o;
    if (p >= 0 && p <= len) set.add(Math.round(p * 1e5));
  }
  const arr = [...set].sort((p, q) => p - q);
  // Saca vecinos pegados (triángulos aguja).
  const outArr: number[] = [];
  for (const p of arr) if (!outArr.length || p - outArr[outArr.length - 1] > 35 || p === arr[arr.length - 1]) outArr.push(p);
  return outArr.map((p) => p / 1e5);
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

/** Un paño: cara de afuera (imprimible) y cara de adentro + labio. */
function buildPanel(sp: Spec, s: number, yOff: number): { outer: THREE.BufferGeometry; inner: THREE.BufferGeometry } {
  const { W, H } = sp;
  const xs = ticks(W, 0.0042, [0, W]).map((x) => x - W / 2);
  const ys = ticks(H, 0.0042, [0, H - HEM, H]);
  const cols = xs.length;
  const rows = ys.length;
  const po: number[] = [];
  const pi: number[] = [];
  const uv: number[] = [];
  const art: number[] = [];
  const ao: number[] = [];
  const info = { cav: 0 };
  const p = new THREE.Vector3();
  for (const y0 of ys) {
    for (const x0 of xs) {
      const zi = surf(sp, x0, y0, s, p, info);
      po.push(p.x, p.y + yOff, p.z);
      // Oclusión horneada en color de vértice: con luz de estudio muy pareja
      // los pliegues casi no se leían. Valles más oscuros, lomos apenas más
      // claros, sombra fina bajo el dobladillo y contra las costuras.
      const d = Math.min(W / 2 - Math.abs(x0), y0);
      const hy = y0 - (H - HEM);
      const k =
        (1 - 0.2 * smooth(-info.cav / 0.011) + 0.03 * smooth(info.cav / 0.008)) *
        (1 - 0.07 * (1 - smooth(d / 0.012))) *
        (1 - 0.07 * Math.exp(-(((hy + 0.0025) / 0.003) ** 2)));
      ao.push(k, k, k);
      pi.push(p.x, p.y + yOff, zi);
      uv.push(x0, y0);
      // Desde atrás, +x queda a la izquierda del que mira: u se invierte.
      art.push(0.5 + (s * x0) / sp.AW, 0.5 + (y0 - sp.ACY) / sp.AH);
    }
  }
  const outer = gridGeo(po, uv, cols, rows, s < 0, art, ao);
  const innerFace = gridGeo(pi, uv, cols, rows, s > 0);

  // Labio: media caña que une afuera con adentro por arriba del dobladillo.
  const K = 6;
  const lp: number[] = [];
  const luv: number[] = [];
  const top = (rows - 1) * cols;
  for (let k = 0; k <= K; k++) {
    const ang = (Math.PI * k) / K;
    for (let i = 0; i < cols; i++) {
      const zo = po[(top + i) * 3 + 2];
      const zi = pi[(top + i) * 3 + 2];
      const r = Math.abs(zo - zi) / 2;
      lp.push(po[(top + i) * 3], po[(top + i) * 3 + 1] + Math.sin(ang) * r, (zo + zi) / 2 + ((zo - zi) / 2) * Math.cos(ang));
      luv.push(xs[i], H + ((r * Math.PI * k) / K));
    }
  }
  // Filas = k (de afuera hacia adentro): para el frente eso es ir hacia −z.
  const lip = gridGeo(lp, luv, cols, K + 1, s < 0);
  const inner = mergeGeometries([innerFace, lip]);
  innerFace.dispose();
  lip.dispose();
  recomputeNormals([outer, inner]);
  return { outer, inner };
}

/** Hilera de puntadas sobre una polilínea: un tubo que casi desaparece entre
 *  puntada y puntada (8 anillos por paso, con las puntas afinadas). */
const STITCH_K = [0.02, 0.78, 1, 1, 1, 0.78, 0.02, 0.02];
function stitchRow(pts: THREE.Vector3[], flat: boolean): THREE.BufferGeometry {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += pts[i].distanceTo(pts[i - 1]);
  const segs = Math.max(1, Math.round(len / STITCH)) * 8;
  return tubeAlong(pts, {
    radius: flat ? 0.00058 : 0.00046,
    radiusY: flat ? 0.0004 : 0.00046,
    up: flat ? [0, 0, 1] : undefined,
    tubularSegments: segs,
    radialSegments: 6,
    caps: false,
    radiusAt: (t) => STITCH_K[Math.round(t * segs) % 8],
  });
}

/** Polilínea apoyada en la cara de afuera del paño `s`, entre dos puntos de tela. */
function onCloth(sp: Spec, s: number, yOff: number, x1: number, y1: number, x2: number, y2: number): THREE.Vector3[] {
  const n = Math.max(4, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.004));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const p = new THREE.Vector3();
    surf(sp, x1 + ((x2 - x1) * i) / n, y1 + ((y2 - y1) * i) / n, s, p);
    p.y += yOff;
    p.z += s * 0.00012;
    pts.push(p);
  }
  return pts;
}

/** Un asa: cinta chata (sección de estadio) que sale de adentro del
 *  dobladillo y hace un arco. Devuelve también sus cuatro pespuntes. */
function buildHandle(sp: Spec, s: number, yOff: number, drop: number): { strap: THREE.BufferGeometry; stitches: THREE.BufferGeometry[] } {
  const { H, HX } = sp;
  const p = new THREE.Vector3();
  const r = STRAP_T / 2;
  const pts: THREE.Vector3[] = [];
  // Tramo cosido: pegado a la cara interna del paño.
  const sewn = (x: number, y0: number, extra = 0) => {
    const zi = surf(sp, x, y0, s, p);
    return new THREE.Vector3(p.x, p.y + yOff, zi - s * (r + 0.0003 + extra));
  };
  // La bolsa cuelga de un gancho invisible: las dos tiras de cada asa suben
  // tensas, convergen y pasan de plano por arriba de una clavija (eje Z). Una
  // cinta no dobla de canto, así que en la subida gira un cuarto de vuelta.
  const arch: THREE.Vector3[] = [];
  const top = surf(sp, HX, H, s, p);
  const yTop = p.y + yOff;
  const zBase = top - s * r;
  const zPeg = s * (STRAP_W / 2 + 0.0007); // las dos asas, una al lado de la otra
  const yc = yTop + drop - PEG_R; // centro de la clavija
  const dPeg = Math.hypot(HX, yc - yTop);
  const thT = Math.atan2(yTop - yc, HX) + Math.acos(PEG_R / dPeg); // punto de tangencia
  const xT = PEG_R * Math.cos(thT);
  const yT = yc + PEG_R * Math.sin(thT);
  const bow = s > 0 ? 0.0045 : 0.0075; // la de atrás va un poco más floja
  const leg = (sx: number, u: number) => {
    const e = smooth(u);
    return new THREE.Vector3(
      sx * (HX + (xT - HX) * u + bow * Math.sin(Math.PI * u) * (sx > 0 ? 1 : 0.7)) + 0.0025 * Math.sin(u * 7 + s) * (1 - u),
      yTop + (yT - yTop) * u,
      zBase + (zPeg - zBase) * e + s * 0.003 * Math.sin(Math.PI * u) * sx,
    );
  };
  const NL = 9;
  for (let i = 1; i < NL; i++) arch.push(leg(1, i / NL));
  const NA = 12;
  for (let i = 0; i <= NA; i++) {
    const th = thT + ((Math.PI - 2 * thT) * i) / NA;
    arch.push(new THREE.Vector3(PEG_R * Math.cos(th), yc + PEG_R * Math.sin(th), zPeg));
  }
  for (let i = NL - 1; i >= 1; i--) arch.push(leg(-1, i / NL));
  pts.push(sewn(HX, H - HEM - 0.006), sewn(HX, H - 0.02), sewn(HX, H - 0.006), sewn(HX, H + 0.0005, 0.0004));
  pts.push(...arch);
  pts.push(sewn(-HX, H + 0.0005, 0.0004), sewn(-HX, H - 0.006), sewn(-HX, H - 0.02), sewn(-HX, H - HEM - 0.006));

  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const L = curve.getLength();
  const SEG = 220;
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
  const M = sec.length; // el último repite al primero (costura de uv)

  const pos: number[] = [];
  const uv: number[] = [];
  const rows: THREE.Vector3[][] = [[], [], [], []];
  const P = new THREE.Vector3();
  const T = new THREE.Vector3();
  const Nf = new THREE.Vector3();
  const B = new THREE.Vector3();
  const Out = new THREE.Vector3();
  const zs = new THREE.Vector3(0, 0, s);
  for (let i = 0; i <= SEG; i++) {
    const t = i / SEG;
    curve.getPointAt(t, P);
    curve.getTangentAt(t, T);
    // La cara de la cinta mira a ±Z en el arranque y gira hasta mirar hacia
    // afuera del lazo (T × Z): así llega de plano a la clavija.
    Nf.copy(zs).addScaledVector(T, -zs.dot(T)).normalize();
    const phi = (Math.PI / 2) * smooth(((P.y - yTop) / (yT - yTop) - 0.1) / 0.62);
    Out.crossVectors(T, Z_AXIS).normalize();
    Nf.multiplyScalar(Math.cos(phi)).addScaledVector(Out, Math.sin(phi)).normalize();
    B.crossVectors(T, Nf).normalize();
    for (let j = 0; j < M; j++) {
      const [b, n] = sec[j];
      pos.push(P.x + B.x * b + Nf.x * n, P.y + B.y * b + Nf.y * n, P.z + B.z * b + Nf.z * n);
      uv.push(t * L, arc[j]);
    }
    // Pespuntes a 3 mm de cada canto, en las dos caras.
    let q = 0;
    for (const face of [1, -1]) for (const side of [1, -1]) {
      const b = side * (STRAP_W / 2 - 0.0032);
      const n = face * (r + 0.00008);
      rows[q++].push(new THREE.Vector3(P.x + B.x * b + Nf.x * n, P.y + B.y * b + Nf.y * n, P.z + B.z * b + Nf.z * n));
    }
  }
  const strap = gridGeo(pos, uv, M, SEG + 1, true);
  recomputeNormals(strap);
  return { strap, stitches: rows.map((row) => stitchRow(row, false)) };
}

/** Etiqueta tejida doblada, cosida en la costura lateral: el detalle chico
 *  que tienen las totes de marca. */
function buildTag(sp: Spec, yOff: number): THREE.BufferGeometry {
  const p = new THREE.Vector3();
  surf(sp, sp.W / 2, TAG_Y, 1, p);
  const g = roundedBox(0.013, 0.021, 0.0015, 0.0006, 3);
  g.rotateZ(-0.045);
  g.rotateY(-0.22);
  g.translate(p.x + 0.0042, p.y + yOff, p.z - 0.0005);
  return g;
}
/** Etiqueta oscura sobre lona clara y clara sobre lona oscura. */
function tagColor(body: string): string {
  const c = new THREE.Color(body);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.2 ? '#232326' : '#f2efe8';
}

/** Saca el mapa de albedo de la trama: a distancia de catálogo hacía un
 *  cuadriculado tipo moiré (se ve el tile). El relieve del normal map alcanza
 *  para que de cerca se lea el tejido. */
function flatWeave(mat: THREE.MeshPhysicalMaterial): void {
  mat.map = null;
  mat.normalScale.setScalar(1.05); // el tile del relieve también se repetía a la vista
}

// ---- zonas y vistas ----

const guideFor = (sp: Spec) => (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
  const px = w / (sp.AW * 100); // px por cm
  const cx = w / 2;
  const top = (sp.ACY + sp.AH / 2) * 100; // cm desde el fondo hasta el tope de la zona
  const Y = (cm: number) => (top - cm) * px; // cm desde el fondo → px del lienzo
  ctx.save();
  ctx.lineWidth = Math.max(1.5, w / 700);
  // Borde de la zona de estampa.
  ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
  ctx.strokeRect(0, 0, w, h);
  // Zona segura: 1,5 cm adentro (la tela se mueve en la plancha).
  const m = 1.5 * px;
  ctx.setLineDash([w / 90, w / 130]);
  ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
  ctx.strokeRect(m, m, w - m * 2, h - m * 2);
  // Eje central y marca de doblado (la bolsa viene plegada al medio).
  ctx.setLineDash([w / 200, w / 110]);
  ctx.strokeStyle = 'rgba(255, 255, 255, .35)';
  ctx.beginPath();
  ctx.moveTo(cx, 0);
  ctx.lineTo(cx, h);
  ctx.moveTo(0, Y(sp.H * 48.8));
  ctx.lineTo(w, Y(sp.H * 48.8));
  ctx.stroke();
  // Dónde caen las asas (arrancan arriba de la zona): dos muescas por cinta.
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(34, 211, 238, .7)';
  for (const sgn of [-1, 1]) {
    const hx = cx + sgn * sp.HX * 100 * px;
    const hw = (STRAP_W * 100 * px) / 2;
    ctx.beginPath();
    ctx.moveTo(hx - hw, 0);
    ctx.lineTo(hx - hw, 0.6 * px);
    ctx.moveTo(hx + hw, 0);
    ctx.lineTo(hx + hw, 0.6 * px);
    ctx.stroke();
  }
  // Medida, chiquita, abajo a la izquierda.
  ctx.fillStyle = 'rgba(255, 255, 255, .5)';
  ctx.font = `${Math.round(0.62 * px)}px system-ui, sans-serif`;
  ctx.textBaseline = 'bottom';
  ctx.fillText(`Bolsa ${Math.round(sp.W * 100)} × ${Math.round(sp.H * 100)} cm · zona ${Math.round(sp.AW * 100)} × ${Math.round(sp.AH * 100)} cm`, m + 0.3 * px, h - m - 0.25 * px);
  ctx.restore();
};

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const sp = specOf(o);
  const cm = { w: Math.round(sp.AW * 1000) / 10, h: Math.round(sp.AH * 1000) / 10 };
  const k = 2048 / Math.max(cm.w, cm.h);
  // Subzonas en cm desde la esquina superior izquierda de la zona.
  const sq = Math.min(cm.w, cm.h) - 6; // cuadrado central con aire
  const logoW = Math.min(12, cm.w * 0.4);
  const cornerW = Math.min(8, cm.w * 0.3);
  const hx = sp.HX * 100;
  const items = [
    { id: 'center', label: 'Centro', x: (cm.w - sq) / 2, y: (cm.h - sq) / 2, w: sq, h: sq },
    { id: 'top', label: 'Logo arriba', x: (cm.w - logoW) / 2, y: 2, w: logoW, h: logoW * 0.7 },
    { id: 'bottom', label: 'Franja inferior', x: 2, y: cm.h - 2 - 6, w: cm.w - 4, h: 6 },
    { id: 'corner', label: 'Esquina inferior', x: cm.w - 2.5 - cornerW, y: cm.h - 2.5 - cornerW * 0.75, w: cornerW, h: cornerW * 0.75 },
    { id: 'full', label: 'Completa', x: 1.5, y: 1.5, w: cm.w - 3, h: cm.h - 3 },
  ];
  // En la ancha entra una composición apaisada y dos mitades.
  if (cm.w > cm.h) {
    items.splice(1, 0,
      { id: 'left', label: 'Mitad izquierda', x: 2, y: 3, w: cm.w / 2 - 3.5, h: cm.h - 6 },
      { id: 'right', label: 'Mitad derecha', x: cm.w / 2 + 1.5, y: 3, w: cm.w / 2 - 3.5, h: cm.h - 6 },
      // De asa a asa: en las angostas coincidiría con "Logo arriba".
      { id: 'between', label: 'Entre asas', x: cm.w / 2 - hx, y: 1.5, w: hx * 2, h: 9 },
    );
  }
  const placements = placementsCm(cm, items);
  const foldY = (sp.ACY + sp.AH / 2 - sp.H * 0.488) / sp.AH;
  const guides: GuideLine[] = [
    { id: 'axis', label: 'Eje central', axis: 'x', pos: 0.5 },
    { id: 'handle-l', label: 'Asa izquierda', axis: 'x', pos: 0.5 - sp.HX / sp.AW },
    { id: 'handle-r', label: 'Asa derecha', axis: 'x', pos: 0.5 + sp.HX / sp.AW },
    { id: 'fold', label: 'Marca de doblado', axis: 'y', pos: foldY },
  ];
  const drawGuide = guideFor(sp);
  const mk = (id: string, label: string): PrintArea => ({
    id,
    label,
    width: Math.round(cm.w * k),
    height: Math.round(cm.h * k),
    physicalCm: cm,
    drawGuide,
    placements,
    guides,
  });
  return [mk('front', 'Frente'), mk('back', 'Espalda')];
}

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const sp = specOf(o);
  const { W, H, HX } = sp;
  const drop = dropOf(o);
  const total = H + drop;
  // Encuadre al 78 % del alto con fov 35° (0,63 de alto visible por metro);
  // la bolsa ancha manda por el ancho (cuadro 3:2).
  const dist = Math.max(total, W * 1.22) / 0.63 / 0.86;
  const orbit = (id: string, label: string, az: number, el: number, k = 1): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const dd = dist * k;
    return { id, label, position: [Math.sin(a) * Math.cos(e) * dd, Math.sin(e) * dd, Math.cos(a) * Math.cos(e) * dd], target: [0, 0, 0] };
  };
  // Detalle: el arranque derecho del asa, con el dobladillo y el cajón cosido.
  const ty = total / 2 - drop - 0.012;
  return [
    orbit('three-quarter', 'Tres cuartos', 24, 9, 0.96),
    orbit('front', 'Frente', 0, 2, 0.98),
    orbit('back', 'Espalda', 180 - 26, 8),
    { id: 'detail', label: 'Detalle del asa', position: [HX + 0.12, ty + 0.13, 0.27], target: [HX - 0.012, ty + 0.004, 0.006], fov: 30 },
  ];
}

const DEFAULTS: Record<string, OptionValue> = { size: DEFAULT_SIZE, handles: 'long' };
const NATURAL = '#e4dccb'; // crudo: menos amarillo que la lona teñida

const def: ProductDef = {
  id: 'tote',
  name: 'Bolsa tote',
  category: 'accesorios',
  description: 'Tote de lona de algodón en tres medidas (30 × 35, 35 × 40 y 50 × 40 cm), con asas y costuras a la vista.',
  order: 30,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M10 19h28l-1.5 23h-25z"/><path d="M18 19v-6a6 6 0 0 1 12 0v6"/>' +
    '<path d="M10.4 23.5h27.2" stroke-dasharray="2 2.4" stroke-width="1.4"/></svg>',
  placement: 'floating',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'size',
      label: 'Medida (ancho × alto)',
      type: 'select',
      default: DEFAULT_SIZE,
      choices: [
        { value: '30x35', label: '30 × 35 cm' },
        { value: '35x40', label: '35 × 40 cm' },
        { value: '50x40', label: '50 × 40 cm (ancha)' },
      ],
    },
    {
      id: 'bodyColor',
      label: 'Color de la lona',
      type: 'color',
      default: NATURAL,
      swatches: [NATURAL, '#f4f1ea', '#2a2a2d', '#2a3a5e', '#3b5a47', '#b4533a', '#d9a441', '#c9b8a6', '#8f9aa0'],
    },
    {
      id: 'handleColor',
      label: 'Color de las asas',
      type: 'color',
      default: NATURAL,
      swatches: [NATURAL, '#f4f1ea', '#2a2a2d', '#2a3a5e', '#b4533a', '#d9a441', '#7a5536'],
    },
    {
      id: 'stitchColor',
      label: 'Color de las costuras',
      type: 'color',
      default: '#f1e9d6',
      swatches: ['#f1e9d6', '#2a2a2d', '#d7263d', '#2a3a5e', '#d9a441', '#3b5a47'],
    },
    {
      id: 'handles',
      label: 'Asas',
      type: 'select',
      default: 'long',
      choices: [
        { value: 'long', label: 'Largas (al hombro)' },
        { value: 'short', label: 'Cortas (de mano)' },
      ],
    },
    { id: 'tag', label: 'Etiqueta lateral', type: 'toggle', default: true },
    {
      id: 'print',
      label: 'Técnica de estampa',
      type: 'select',
      default: 'ink',
      choices: [
        { value: 'ink', label: 'Serigrafía / DTG (tinta)' },
        { value: 'vinyl', label: 'DTF / vinilo' },
      ],
    },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const root = new THREE.Group();
    const sp = specOf(ctx.options);
    const { W, H, HX } = sp;
    const drop = dropOf(ctx.options);
    const yOff = -(H + drop) / 2; // el conjunto queda centrado en y = 0
    const bodyColor = String(ctx.options.bodyColor ?? NATURAL);
    const finish = ctx.options.print === 'vinyl' ? 'vinyl' : 'ink';

    const inside = ctx.kit.surface('canvas', { color: bodyColor, detailScale: WEAVE });
    const strapMat = ctx.kit.surface('canvas', { color: String(ctx.options.handleColor ?? NATURAL), detailScale: WEAVE });
    const thread = ctx.kit.surface('cotton', { color: String(ctx.options.stitchColor ?? '#f1e9d6'), detailScale: 70, roughness: 0.8 });
    flatWeave(inside);
    flatWeave(strapMat);
    const printed: THREE.MeshPhysicalMaterial[] = [];

    const stitches: THREE.BufferGeometry[] = [];
    const straps: THREE.BufferGeometry[] = [];
    const inners: THREE.BufferGeometry[] = [];
    for (const [s, id] of [[1, 'front'], [-1, 'back']] as [number, string][]) {
      const panel = buildPanel(sp, s, yOff);
      const mat = ctx.kit.printable('canvas', ctx.art[id], { color: bodyColor, finish, detailScale: WEAVE });
      mat.vertexColors = true;
      printed.push(mat);
      flatWeave(mat);
      root.add(new THREE.Mesh(panel.outer, mat));
      inners.push(panel.inner);

      const h = buildHandle(sp, s, yOff, drop);
      straps.push(h.strap);
      stitches.push(...h.stitches);

      // Hilván del dobladillo, de costura a costura.
      stitches.push(stitchRow(onCloth(sp, s, yOff, -W / 2 + 0.007, H - HEM, W / 2 - 0.007, H - HEM), true));
      // Cajón con cruz donde el asa va cosida por dentro.
      for (const sx of [-1, 1]) {
        const x1 = sx * HX - STRAP_W / 2 + 0.003;
        const x2 = sx * HX + STRAP_W / 2 - 0.003;
        const y1 = H - HEM + 0.0045;
        const y2 = H - 0.0045;
        const line = (ax: number, ay: number, bx: number, by: number) => stitches.push(stitchRow(onCloth(sp, s, yOff, ax, ay, bx, by), true));
        line(x1, y1, x2, y1);
        line(x1, y2, x2, y2);
        line(x1, y1, x1, y2);
        line(x2, y1, x2, y2);
        line(x1, y1, x2, y2);
        line(x1, y2, x2, y1);
      }
    }
    const merge = (list: THREE.BufferGeometry[]) => {
      const g = mergeGeometries(list);
      for (const l of list) l.dispose();
      return g;
    };
    // El interior se oscurece hacia el fondo: sombra propia dentro de la boca.
    const innerGeo = merge(inners);
    const ip = innerGeo.getAttribute('position');
    const ic = new Float32Array(ip.count * 3);
    for (let i = 0; i < ip.count; i++) ic.fill(0.5 + 0.45 * smooth((ip.getY(i) - yOff - (H - 0.11)) / 0.11), i * 3, i * 3 + 3);
    innerGeo.setAttribute('color', new THREE.BufferAttribute(ic, 3));
    inside.vertexColors = true;
    root.add(new THREE.Mesh(innerGeo, inside), new THREE.Mesh(merge(straps), strapMat), new THREE.Mesh(merge(stitches), thread));

    const tagMat = ctx.kit.surface('cotton', { color: tagColor(bodyColor), detailScale: 150, roughness: 0.7 });
    tagMat.map = null;
    if (ctx.options.tag !== false) root.add(new THREE.Mesh(buildTag(sp, yOff), tagMat));

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; la medida, el largo de las asas y la técnica reconstruyen.
        if (id === 'bodyColor') {
          for (const m of printed) ctx.kit.setColor(m, String(value));
          ctx.kit.setColor(inside, String(value));
          ctx.kit.setColor(tagMat, tagColor(String(value)));
        } else if (id === 'handleColor') ctx.kit.setColor(strapMat, String(value));
        else if (id === 'stitchColor') ctx.kit.setColor(thread, String(value));
        else return false;
        return true;
      },
      dispose: () => {
        disposeTree(root);
        tagMat.dispose(); // por si la etiqueta está apagada y no cuelga del árbol
      },
    };
  },
};

export default def;
