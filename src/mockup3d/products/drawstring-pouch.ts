// SAQUITO DE LIENZO con jareta (9 × 12 cm): la bolsita de lienzo crudo con
// cierre de cordón para souvenirs, jabones, bijou.
//
// Igual que la tote, el cuerpo sale de una función analítica `surf(x, y)`
// evaluada en una grilla de tela (dos paños cosidos por los costados y el
// fondo), porque lo que lo vuelve creíble es la BOCA: la jareta fruncida, el
// labio del dobladillo y el interior. Hay dos poses que comparten la misma
// tela (mismas uv, misma zona de estampa):
// - `flat`: acostado en el piso, como la foto de catálogo (flat-lay).
// - `standing`: parado y relleno, con secciones elípticas de perímetro ≈ 2·W.
// El frunce son pliegues en abanico atados a la coordenada de TELA (no a la
// del mundo): por eso nacen en la jareta y se apagan hacia el cuerpo.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, mergeGeometries, recomputeNormals, setShadows, tubeAlong } from '../geo';

// ---- medidas (m) ----
const W = 0.09;
const H = 0.12;
const HEM = 0.013; // alto de la jareta (túnel del cordón)
const YC = H - HEM / 2; // por acá corre el cordón
const CLOTH_T = 0.0007;
const CORNER = 0.0035; // el saquito se cose del revés y se da vuelta: esquinas blandas
const RIM_R = 0.0017; // radio del canto en las costuras (pose acostada)
const BACK_D = 0.0011; // lo que el canto queda levantado del piso
const AREA_W = 0.07;
const AREA_H = 0.08;
const AREA_CY = 0.052; // centro de la zona, desde el fondo (queda 1,5 cm bajo la jareta)
const STITCH = 0.0027; // paso de puntada
const WEAVE = 72; // lienzo crudo: ~8 hilos/cm; más grueso, en una pieza de 9 cm se lee arpillera
const CORD_R = 0.0009;
// Semiejes del cuerpo relleno: perímetro ≈ 2·W. No muy panzón a propósito: lo
// que el fondo tiene de profundidad se lo come de la estampa (queda abajo).
const BODY_A = 0.038;
const BODY_B = 0.018;
const NP = 14; // pliegues del frunce en toda la vuelta

type Pose = 'flat' | 'standing';
interface Cfg {
  pose: Pose;
  cinched: boolean;
  /** Cuánto se achica la boca (0 = sin fruncir). */
  g: number;
  /** Altura de cada fila de tela en la pose parada: al medio del paño y
   *  sobre la costura lateral (ahí la tela sube directo: la oreja se cierra). */
  yTab: Float32Array;
  ySeam: Float32Array;
}

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

/** Semiejes de la sección (pose parada) a la altura de tela `v`. */
function sectionAB(cinched: boolean, v: number): [number, number] {
  const vs = H - HEM - (cinched ? 0.043 : 0.03);
  const tt = smooth((v - vs) / (YC - vs));
  const topA = cinched ? 0.008 : 0.031;
  const topB = cinched ? 0.007 : 0.017;
  // Arriba del cordón la jareta se abre apenas (el moño de tela).
  const fl = (cinched ? 0.0036 : 0.0014) * smooth((v - YC) / (H - YC));
  // Fondo: la tela sale de la costura casi horizontal (base apoyada) y sube.
  const fb = 1 - (1 - clamp01(v / 0.026)) ** 3;
  // El relleno se asienta: más panza en la mitad de abajo.
  const bf = 1 + 0.09 * Math.sin(Math.PI * clamp01((v - 0.004) / 0.09)) ** 1.5;
  const b = (BODY_B * bf + (topB - BODY_B * bf) * tt + fl) * fb;
  const a0 = BODY_A * bf + (topA - BODY_A * bf) * tt + fl;
  // La costura del fondo conserva el ancho plano: quedan las dos "orejas".
  return [a0 + (W / 2 - a0) * (1 - smooth(v / 0.03)), b];
}

const TAB_N = 240;
function makeCfg(o: Record<string, OptionValue>): Cfg {
  const pose: Pose = o.pose === 'standing' ? 'standing' : 'flat';
  const cinched = o.closure === 'cinched';
  const yTab = new Float32Array(TAB_N + 1);
  // La tela no estira: lo que avanza hacia el eje no lo gana en altura.
  const dv = H / TAB_N;
  const ySeam = new Float32Array(TAB_N + 1);
  let prev = sectionAB(cinched, 0);
  for (let i = 1; i <= TAB_N; i++) {
    const ab = sectionAB(cinched, i * dv);
    yTab[i] = yTab[i - 1] + Math.sqrt(Math.max(dv * dv - (ab[1] - prev[1]) ** 2, (0.04 * dv) ** 2));
    ySeam[i] = ySeam[i - 1] + Math.sqrt(Math.max(dv * dv - (ab[0] - prev[0]) ** 2, (0.04 * dv) ** 2));
    prev = ab;
  }
  return { pose, cinched, ySeam, g: pose === 'flat' ? (cinched ? 0.47 : 0.1) : cinched ? 1 : 0.35, yTab };
}
function rowY(cfg: Cfg, v: number, seam: number): number {
  const f = clamp01(v / H) * TAB_N;
  const i = Math.min(TAB_N - 1, Math.floor(f));
  const m = cfg.yTab[i] + (cfg.yTab[i + 1] - cfg.yTab[i]) * (f - i);
  const e = cfg.ySeam[i] + (cfg.ySeam[i + 1] - cfg.ySeam[i]) * (f - i);
  return m + (e - m) * seam;
}

/** Perfil de un pliegue: lomo redondo, valle más cerrado (como frunce real). */
const pleat = (ph: number, sharp = 0.85) => 2 * Math.abs(Math.sin(ph / 2)) ** sharp - 1;

/** Punto de la cara de afuera. `x0`,`y0`: coordenadas de la tela plana (y0 = 0
 *  en el fondo). `s`: +1 frente, −1 espalda. En pose `flat` devuelve el
 *  sistema de la tela (x, y a lo largo, z = grosor); `build` lo acuesta. */
function surf(cfg: Cfg, x0: number, y0: number, s: number, out: THREE.Vector3, info?: { cav: number }): void {
  const hy = y0 - (H - HEM);
  // Jareta: doble tela arriba del pespunte, surco de la puntada y lomo del cordón.
  const casing = 0.00035 * smooth(hy / 0.0012 + 0.5) - 0.00035 * Math.exp(-((hy / 0.0008) ** 2)) + 0.001 * Math.exp(-(((y0 - YC) / 0.0026) ** 2));

  if (cfg.pose === 'standing') {
    const [a, b] = sectionAB(cfg.cinched, y0);
    const th = (Math.PI * x0) / W;
    // Reparametrización para que la tela avance parejo sobre la elipse (si
    // no, la estampa se estira en el centro del paño).
    const ph = th - ((0.45 * (a - b)) / (a + b)) * Math.sin(2 * th);
    const sn = Math.sin(ph);
    const cs = Math.max(0, Math.cos(ph));
    let nx = b * sn;
    let nz = a * cs;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    // Coordenada de perímetro: continua al cruzar las dos costuras.
    const p = s > 0 ? x0 : W - x0;
    const pv = pleat((Math.PI * NP * p) / W + 0.8 * Math.sin((Math.PI * 3 * p) / W + 1) + 0.5 * Math.sin((Math.PI * 5 * p) / W + 4));
    const vs = H - HEM - (cfg.cinched ? 0.05 : 0.035);
    // Cada pliegue tiene su hondura y muere a distinta altura.
    const irr = 0.62 + 0.38 * Math.sin((Math.PI * 4 * p) / W + 2.3) * Math.sin((Math.PI * 9 * p) / W + 0.4);
    const reach = smooth((y0 - vs) / (YC - vs)) ** (1.7 + 1.4 * (1 - irr));
    const amp = (cfg.cinched ? 0.003 : 0.0013) * irr * reach * (1 + 0.25 * smooth((y0 - YC) / (H - YC)));
    // La costura lateral queda como un surco fino.
    const seam = -0.00055 * Math.exp(-(((W / 2 - Math.abs(x0)) / 0.0012) ** 2)) * smooth(y0 / 0.012);
    const x = a * sn;
    const z = b * cs;
    const y = rowY(cfg, y0, sn ** 6);
    const body = smooth(y0 / 0.02) * (1 - 0.6 * smooth(hy / 0.004 + 1));
    // Arrugas y bultos del relleno, en coordenadas de mundo (cierran en la costura).
    const wr = body * (0.0011 * fbm3(x / 0.02, y / 0.028, (s * z) / 0.02, 2, 7) + 0.0014 * fbm3(x / 0.04, y / 0.04, (s * z) / 0.04, 2, 19));
    const disp = amp * pv + wr + seam + casing * smooth(y0 / 0.01);
    if (info) info.cav = amp * pv + wr + seam * 3;
    out.set(x + nx * disp, y + 0.3 * amp * pv * smooth((y0 - YC) / (H - YC)), s * (z + nz * disp));
    return;
  }

  let ax = Math.abs(x0);
  let y = y0;
  let d = Math.min(W / 2 - ax, y0);
  // Esquinas del fondo: el cuadrado de la esquina se aplasta a un cuarto de círculo.
  const ca = ax - (W / 2 - CORNER);
  const cb = CORNER - y0;
  if (ca > 0 && cb > 0) {
    const m = Math.max(ca, cb);
    const k = m / Math.hypot(ca, cb);
    ax = W / 2 - CORNER + ca * k;
    y = CORNER - cb * k;
    d = CORNER - m;
  }
  d = Math.max(0, d);
  const sx = Math.sign(x0);
  const rim = d < RIM_R ? Math.sqrt(1 - (1 - d / RIM_R) ** 2) : 1;
  const fade = smooth(d / 0.007);

  // Frunce: la boca se angosta y lo que sobra de tela se va en pliegues que
  // bajan en abanico desde la jareta.
  const fan = smooth((y0 - (H - HEM - 0.066)) / 0.066);
  // El costado entra en embudo hasta el cordón (ahí está el tirón) y la
  // jareta vuelve a abrirse arriba: sin meseta, que daba silueta de botella.
  const funnel = clamp01((y0 - 0.03) / (YC - 0.03)) ** 1.9;
  const contract = cfg.g * funnel * (1 - 0.3 * smooth((y0 - YC) / (H - YC)));
  // Los pliegues no bajan derechos ni parejos: se tuercen y se funden.
  const wob = 3.6 * fbm3(x0 / 0.026, y0 / 0.06, 2.2, 2, 13);
  const php = (Math.PI * NP * x0) / W + wob + 0.6;
  // Acostado y sin relleno el pliegue es blando: lomo redondo, sin meseta.
  const pv = 0.5 * pleat(php, 1) - 0.5 * Math.cos(php);
  // Cada pliegue tiene su hondura y muere a distinta altura.
  const irr = Math.max(0.22, 0.62 + 0.95 * fbm3(x0 / 0.012, y0 / 0.08, 6.6, 2, 17));
  const amp = cfg.g * 0.0064 * irr * fan ** (2.6 + 2.2 * (1 - irr)) * (1 + 0.3 * smooth(hy / HEM));
  // Arrugas suaves de tela guardada + grano fino. Distintas por paño.
  const seed = s > 0 ? 3 : 11;
  const wr = (fbm3(x0 / 0.026, y0 / 0.036, 0.3, 2, seed) * 0.0034 + fbm3(x0 / 0.011, y0 / 0.014, 1.7, 2, seed + 5) * 0.0007) * fade;
  // La jareta siempre queda algo fruncida aunque el cordón esté flojo:
  // frunces cortos y desparejos que mueren apenas debajo del pespunte.
  const hemZone = smooth((hy + 0.008) / 0.008);
  const pk = pleat((Math.PI * 21 * x0) / W + 3.2 * fbm3(x0 / 0.02, 2.5, 9.1, 2, 61), 1.1);
  const pucker = 0.001 * (0.55 + 0.9 * fbm3(x0 / 0.008, 4.5, 1.2, 2, 67)) * hemZone * fade;
  // Margen de costura: adentro, a lo largo de los costados y el fondo, hay
  // doble tela y se marca como una banda apenas más alta.
  const allowance = 0.00045 * (1 - smooth((d - 0.0042) / 0.0012)) * (0.7 + 0.3 * fbm3(x0 / 0.008, y0 / 0.008, 8, 2, 29));
  // Marca de doblado al medio (vienen apilados y doblados).
  const fold = -0.00035 * Math.exp(-Math.abs(y0 - 0.057) / 0.0022) * (0.6 + 0.4 * fbm3(x0 / 0.02, 0, 4, 2, 9)) * fade;
  const belly = 0.0005 + 0.0034 * (1 - (1 - clamp01(d / 0.03)) ** 2);
  const lift = amp * (0.5 + 0.5 * pv) * fade + pucker * (0.5 + 0.5 * pk);
  let z: number;
  if (s > 0) {
    // El paño de arriba lleva todo el volumen; la boca se despega apenas.
    const mouth = 0.0011 * smooth(hy / HEM) * fade;
    z = rim * (belly + allowance + Math.max(-0.0012, wr + fold) + casing * (x0 > 0 ? Math.max(fade, 0.55) : fade)) + lift + mouth;
  } else {
    // El de abajo descansa en el piso; sólo lo levanta el frunce.
    z = -BACK_D * rim + 0.3 * lift + 0.0002 * rim * (fbm3(x0 / 0.02, y0 / 0.02, 5, 2, 23) + 1) * fade;
  }
  if (info) info.cav = wr * 0.4 + fold * 2 + amp * pv * 0.8 + pucker * pk * 1.6;
  // Cantos que ondulan apenas, igual en los dos paños (la costura no se abre).
  const wx = 0.0007 * fbm3(y0 / 0.03, sx * 3.3, 0.7, 2, 31) * (ax / (W / 2)) ** 3;
  const wy = 0.0006 * fbm3(x0 / 0.03, 5.5, 1.9, 2, 41) * (1 - y0 / H) ** 3;
  // Borde de la boca: irregular, sigue al frunce, y el paño de arriba queda
  // un pelo más corto (se ve el doble borde).
  const top = smooth(hy / HEM + 0.3);
  const edge = top * fade * (0.0007 * fbm3(x0 / 0.012, s * 2, 3.1, 2, 51) + 0.22 * amp * pv + 0.35 * pucker * pk - (s > 0 ? 0.0005 : 0));
  // Tela que no queda planchada contra el piso: una esquina del fondo se
  // levanta apenas y el canto ondula. Igual en los dos paños; nunca negativo.
  const cr = Math.hypot(x0 + W / 2, y0);
  const curl = 0.0032 * (1 - smooth(cr / 0.034)) ** 2 + 0.0011 * (1 - smooth(d / 0.012)) * Math.max(0, fbm3(x0 / 0.03, y0 / 0.03, 7.7, 2, 57) + 0.15) * (1 - smooth((x0 - (W / 2 - 0.024)) / 0.012) * smooth((y0 - (H - 0.045)) / 0.012)); // la salida del cordón queda apoyada
  out.set(sx * (ax * (1 - contract) + wx), y + wy + edge, z + curl);
}

/** Normal exterior de la tela en un punto (diferencias finitas). */
function clothNormal(cfg: Cfg, x0: number, y0: number, s: number, out: THREE.Vector3): void {
  const e = 0.0006;
  const xa = Math.max(-W / 2, x0 - e);
  const xb = Math.min(W / 2, x0 + e);
  const ya = Math.max(0, y0 - e);
  const yb = Math.min(H, y0 + e);
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  surf(cfg, xa, y0, s, p1);
  surf(cfg, xb, y0, s, p2);
  const du = p2.sub(p1);
  surf(cfg, x0, ya, s, p1);
  const p3 = new THREE.Vector3();
  surf(cfg, x0, yb, s, p3);
  out.crossVectors(du, p3.sub(p1)).normalize().multiplyScalar(s);
}

/** Lista creciente de 0 a `len` con paso `step` y filas extra cerca de `fine`. */
function ticks(len: number, step: number, fine: number[]): number[] {
  const set = new Set<number>();
  const n = Math.round(len / step);
  for (let i = 0; i <= n; i++) set.add(Math.round(((i / n) * len) * 1e6));
  for (const f of fine) for (const o of [-0.0016, -0.001, -0.0006, -0.00025, 0, 0.00025, 0.0006, 0.001, 0.0016]) {
    const p = f + o;
    if (p >= 0 && p <= len) set.add(Math.round(p * 1e6));
  }
  const arr = [...set].sort((p, q) => p - q);
  const outArr: number[] = [];
  for (const p of arr) {
    if (!outArr.length || p - outArr[outArr.length - 1] > 180) outArr.push(p);
    else if (p === arr[arr.length - 1]) outArr[outArr.length - 1] = p; // nunca perder el borde
  }
  return outArr.map((p) => p / 1e6);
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


interface Panel {
  outer: THREE.BufferGeometry;
  /** Datos para armar el interior una vez soldadas las normales. */
  xs: number[];
  ys: number[];
  s: number;
}

function buildOuter(cfg: Cfg, s: number): Panel {
  const xs = ticks(W, 0.00085, [0, W]).map((x) => x - W / 2);
  const ys = ticks(H, 0.00085, [0, H - HEM, H]);
  const po: number[] = [];
  const uv: number[] = [];
  const art: number[] = [];
  const ao: number[] = [];
  const info = { cav: 0 };
  const p = new THREE.Vector3();
  for (const y0 of ys) {
    for (const x0 of xs) {
      surf(cfg, x0, y0, s, p, info);
      po.push(p.x, p.y, p.z);
      // Oclusión horneada: con luz de estudio pareja el frunce casi no se
      // leía. Valles más oscuros, lomos apenas más claros, sombra bajo la jareta.
      const hy = y0 - (H - HEM);
      const k = (1 - 0.25 * smooth(-info.cav / 0.0022) + 0.05 * smooth(info.cav / 0.0025)) * (1 - 0.1 * Math.exp(-(((hy + 0.0012) / 0.0014) ** 2)));
      // Lienzo crudo: hilos más gruesos y más oscuros a lo largo de trama y
      // urdimbre, manchones suaves y alguna cascarilla. Sin esto la tela
      // parece cartulina.
      const sl = 0.075 * fbm3(x0 / 0.02, y0 / 0.0015, s * 2, 2, 71) + 0.075 * fbm3(x0 / 0.0015, y0 / 0.024, s * 2 + 5, 2, 73) + 0.05 * fbm3(x0 / 0.03, y0 / 0.03, s, 2, 79);
      const husk = fbm3(x0 / 0.0011, y0 / 0.0011, s * 7, 1, 83) > 0.8 ? 1 : 0;
      const m = k * (1 + sl);
      ao.push(m * (1 - 0.07 * husk), m * (1 - 0.1 * husk), m * (1 + 0.3 * sl) * (1 - 0.15 * husk));
      uv.push(x0, y0);
      // Desde atrás, +x queda a la izquierda del que mira: u se invierte.
      art.push(0.5 + (s * x0) / AREA_W, 0.5 + (y0 - AREA_CY) / AREA_H);
    }
  }
  return { outer: gridGeo(po, uv, xs.length, ys.length, s < 0, art, ao), xs, ys, s };
}

/** Cara de adentro (sólo cerca de la boca) + labio del dobladillo. */
function buildInner(panel: Panel, depth: number): THREE.BufferGeometry {
  const { xs, ys, s, outer } = panel;
  const cols = xs.length;
  const rows = ys.length;
  const j0 = Math.max(0, ys.findIndex((y) => y >= H - depth));
  const pos = outer.getAttribute('position');
  const nor = outer.getAttribute('normal');
  const pi: number[] = [];
  const uv: number[] = [];
  for (let j = j0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const q = j * cols + i;
      pi.push(pos.getX(q) - nor.getX(q) * CLOTH_T, pos.getY(q) - nor.getY(q) * CLOTH_T, pos.getZ(q) - nor.getZ(q) * CLOTH_T);
      uv.push(xs[i], ys[j]);
    }
  }
  const innerFace = gridGeo(pi, uv, cols, rows - j0, s > 0);

  // Labio: media caña que une afuera con adentro por el borde de la boca.
  const K = 5;
  const lp: number[] = [];
  const luv: number[] = [];
  const up = new THREE.Vector3();
  const o = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let k = 0; k <= K; k++) {
    const ang = (Math.PI * k) / K;
    for (let i = 0; i < cols; i++) {
      const q = (rows - 1) * cols + i;
      o.fromBufferAttribute(pos, q);
      n.fromBufferAttribute(nor, q);
      up.fromBufferAttribute(pos, q - cols).subVectors(o, up).normalize();
      const r = CLOTH_T / 2;
      o.addScaledVector(n, -r + r * Math.cos(ang)).addScaledVector(up, r * Math.sin(ang));
      lp.push(o.x, o.y, o.z);
      luv.push(xs[i], H + (r * Math.PI * k) / K);
    }
  }
  const lip = gridGeo(lp, luv, cols, K + 1, s < 0);
  const inner = mergeGeometries([innerFace, lip]);
  innerFace.dispose();
  lip.dispose();
  // Se oscurece hacia el fondo: sombra propia dentro de la boca. El color va
  // después de fusionar (la fusión no conserva `color`) y sale de la uv de tela.
  const iuv = inner.getAttribute('uv');
  const col = new Float32Array(iuv.count * 3);
  for (let i = 0; i < iuv.count; i++) col.fill(0.42 + 0.5 * smooth((iuv.getY(i) - (H - 0.04)) / 0.04), i * 3, i * 3 + 3);
  inner.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return inner;
}

/** Hilera de puntadas: un tubo que casi desaparece entre puntada y puntada. */
const STITCH_K = [0.02, 0.8, 1, 1, 1, 0.8, 0.02, 0.02];
function stitchRow(pts: THREE.Vector3[]): THREE.BufferGeometry {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += pts[i].distanceTo(pts[i - 1]);
  const segs = Math.max(1, Math.round(len / STITCH)) * 8;
  return tubeAlong(pts, {
    radius: 0.00036,
    tubularSegments: segs,
    radialSegments: 6,
    caps: false,
    radiusAt: (t) => STITCH_K[Math.round(t * segs) % 8],
  });
}

/** Polilínea apoyada en la cara de afuera, entre dos puntos de tela. */
function onCloth(cfg: Cfg, s: number, x1: number, y1: number, x2: number, y2: number, lift: number): THREE.Vector3[] {
  const n = Math.max(4, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.0012));
  const pts: THREE.Vector3[] = [];
  const nrm = new THREE.Vector3();
  for (let i = 0; i <= n; i++) {
    const x = x1 + ((x2 - x1) * i) / n;
    const y = y1 + ((y2 - y1) * i) / n;
    const p = new THREE.Vector3();
    surf(cfg, x, y, s, p);
    clothNormal(cfg, x, y, s, nrm);
    pts.push(p.addScaledVector(nrm, lift));
  }
  return pts;
}

// ---- cordón ----

/** Cordón de algodón retorcido de 3 cabos: el relieve gira a lo largo. */
function cordTube(pts: THREE.Vector3[], fray = false): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  const L = curve.getLength();
  return tubeAlong(curve, {
    radius: CORD_R,
    tubularSegments: Math.max(12, Math.round(L / 0.00045)),
    radialSegments: 12,
    radiusAt: (t, d, phi) => {
      const ply = 1 + 0.2 * Math.cos(3 * phi + (d / 0.0036) * Math.PI * 2);
      // Punta deshilachada: se abre y se desarma.
      const end = fray ? 1 + 0.55 * smooth((t - 0.55) / 0.45) * (0.75 + 0.5 * Math.sin(5 * phi + 2)) : 1;
      return ply * end;
    },
  });
}

/** Nudo simple apretado: un trébol de cordón, achatado. */
function knotGeo(center: THREE.Vector3, axis: THREE.Vector3): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const k = 0.00078;
  for (let i = 0; i < 48; i++) {
    const t = (i / 48) * Math.PI * 2;
    pts.push(new THREE.Vector3((Math.sin(t) + 2 * Math.sin(2 * t)) * k, (Math.cos(t) - 2 * Math.cos(2 * t)) * k * 1.12, -Math.sin(3 * t) * k * 0.85));
  }
  const g = tubeAlong(pts, {
    radius: CORD_R * 1.12,
    closed: true,
    tubularSegments: 150,
    radialSegments: 10,
    radiusAt: (_t, d, phi) => 1 + 0.12 * Math.cos(3 * phi + (d / 0.0042) * Math.PI * 2),
  });
  // El eje largo del nudo (y local) sigue la dirección del cordón.
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis.clone().normalize());
  g.applyQuaternion(q);
  g.translate(center.x, center.y, center.z);
  return g;
}

/** Cordón de la pose acostada (en el sistema de la tela): sale por el costado
 *  derecho de la jareta, hace el lazo sobre el piso y termina en el nudo. */
function cordFlat(cfg: Cfg): THREE.BufferGeometry[] {
  const p = new THREE.Vector3();
  surf(cfg, W / 2, YC, 1, p);
  const ex = p.x;
  const ey = p.y;
  const zf = -BACK_D + CORD_R * 1.25; // el relieve de los cabos no puede asomar bajo el piso
  const k = cfg.cinched ? 2.15 : 1; // fruncido sobra más cordón afuera
  // Eje del lazo: sale hacia la derecha y cae hacia el fondo del saquito.
  const spine: [number, number][] = [
    [-0.01, 0],
    [-0.002, 0],
    [0.0045 * k, -0.0012 * k],
    [0.0115 * k, -0.0062 * k],
    [0.0155 * k, -0.0145 * k],
    [0.0158 * k, -0.0225 * k],
    [0.0135 * k, -0.0292 * k],
  ];
  const axis = new THREE.CatmullRomCurve3(spine.map(([x, y]) => new THREE.Vector3(ex + x, ey + y, 0)), false, 'centripetal');
  const N = 28;
  const strands: THREE.Vector3[][] = [[], []];
  const T = new THREE.Vector3();
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    axis.getPointAt(t, p);
    axis.getTangentAt(t, T);
    // Los dos cabos se separan en el medio (se ve el "ojo" del lazo).
    const open = CORD_R * 1.02 + 0.0026 * k ** 0.6 * Math.sin(Math.PI * smooth((t - 0.2) / 0.8)) ** 1.5;
    // Adentro de la jareta van a media altura del túnel; afuera, en el piso.
    const z = zf + (0.0002 - zf) * (1 - smooth((t - 0.2) / 0.2));
    for (const [q, sg] of [[0, 1], [1, -1]] as [number, number][]) {
      strands[q].push(new THREE.Vector3(p.x - T.y * open * sg, p.y + T.x * open * sg + 0.0005 * sg * Math.sin(t * 9 + q), z + (sg > 0 ? 0 : 0.00015)));
    }
  }
  const end = axis.getPointAt(1, new THREE.Vector3());
  axis.getTangentAt(1, T);
  const kc = end.clone().addScaledVector(T, 0.0018);
  kc.z = zf + 0.0008;
  const out = [cordTube(strands[0]), cordTube(strands[1]), knotGeo(kc, T)];
  // Puntas sueltas después del nudo.
  for (const sg of [1, -1]) {
    const dir = new THREE.Vector3(T.x - T.y * 0.35 * sg, T.y + T.x * 0.35 * sg, 0).normalize();
    const a = kc.clone().addScaledVector(dir, 0.0022);
    a.z = zf;
    out.push(cordTube([a, a.clone().addScaledVector(dir, 0.003), a.clone().addScaledVector(dir, 0.0062 + 0.0012 * sg).add(new THREE.Vector3(0.0006 * sg, 0, 0))], true));
  }
  return out;
}

/** Cordón de la pose parada: sale por la costura derecha y cae apoyado sobre
 *  el hombro y el costado del saquito. */
function cordStanding(cfg: Cfg): THREE.BufferGeometry[] {
  const len = cfg.cinched ? 0.066 : 0.03;
  const N = 30;
  const strands: THREE.Vector3[][] = [[], []];
  const nrm = new THREE.Vector3();
  const at = (t: number, q: number, extra = 0): THREE.Vector3 => {
    const v = YC - len * t;
    // Se corre apenas hacia el frente mientras baja (no cuelga a plomo).
    const off = 0.0008 + 0.0075 * smooth(t / 0.7) + q * CORD_R * 2.1 * smooth(t / 0.12) + 0.0012 * Math.sin(t * 7 + q * 2);
    const x0 = W / 2 - off;
    const p = new THREE.Vector3();
    surf(cfg, x0, v, 1, p);
    clothNormal(cfg, x0, v, 1, nrm);
    // Al salir de la jareta viene de adentro; después descansa sobre la tela.
    // Fruncido, cuelga por delante de los pliegues en vez de hundirse en ellos.
    const hang = cfg.cinched ? 0.003 * smooth((t - 0.04) / 0.3) * (1 - smooth((t - 0.5) / 0.4)) : 0;
    return p.addScaledVector(nrm, (CORD_R + 0.0009) * (smooth(t / 0.08) * 2 - 1) + hang + extra);
  };
  for (let i = 0; i <= N; i++) for (const q of [0, 1]) strands[q].push(at(i / N, q));
  const end = at(1, 0.5);
  const dir = end.clone().sub(at(0.94, 0.5)).normalize();
  const kc = end.clone().addScaledVector(dir, 0.0016).addScaledVector(nrm, 0.0007);
  const out = [cordTube(strands[0]), cordTube(strands[1]), knotGeo(kc, dir)];
  for (const sg of [1, -1]) {
    const side = new THREE.Vector3().crossVectors(dir, nrm).normalize();
    const d2 = dir.clone().addScaledVector(side, 0.3 * sg).normalize();
    const a = kc.clone().addScaledVector(d2, 0.0022);
    out.push(cordTube([a, a.clone().addScaledVector(d2, 0.003), a.clone().addScaledVector(d2, 0.006 + 0.001 * sg).addScaledVector(nrm, 0.0006)], true));
  }
  return out;
}

// ---- zonas y vistas ----

function guide(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const px = w / (AREA_W * 100); // px por cm
  ctx.save();
  ctx.lineWidth = Math.max(1.5, w / 700);
  // Borde de la zona de estampa.
  ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
  ctx.strokeRect(0, 0, w, h);
  // Zona segura: 4 mm adentro (pieza chica, la plancha la mueve).
  const m = 0.4 * px;
  ctx.setLineDash([w / 90, w / 130]);
  ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
  ctx.strokeRect(m, m, w - m * 2, h - m * 2);
  // Eje central.
  ctx.setLineDash([w / 200, w / 110]);
  ctx.strokeStyle = 'rgba(255, 255, 255, .35)';
  ctx.beginPath();
  ctx.moveTo(w / 2, 0);
  ctx.lineTo(w / 2, h);
  ctx.stroke();
  // Arriba de la zona empieza el abanico del frunce: flechitas hacia la jareta.
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(34, 211, 238, .7)';
  for (const fx of [0.2, 0.5, 0.8]) {
    const cx = w * fx;
    ctx.beginPath();
    ctx.moveTo(cx - 0.18 * px, 0.36 * px);
    ctx.lineTo(cx, 0.12 * px);
    ctx.lineTo(cx + 0.18 * px, 0.36 * px);
    ctx.stroke();
  }
  ctx.restore();
}

const SIZE_CM = { w: AREA_W * 100, h: AREA_H * 100 };
const area = (id: string, label: string): PrintArea => ({
  id,
  label,
  width: Math.round((2048 * AREA_W) / AREA_H),
  height: 2048,
  physicalCm: SIZE_CM,
  drawGuide: guide,
  placements: placementsCm(SIZE_CM, [
    { id: 'center', label: 'Centro', x: 1, y: 1.5, w: 5, h: 5 },
    { id: 'full', label: 'Completa', x: 0.4, y: 0.4, w: 6.2, h: 7.2 },
    { id: 'top', label: 'Logo arriba', x: 1.5, y: 0.7, w: 4, h: 2.4 },
    { id: 'bottom', label: 'Leyenda abajo', x: 1, y: 5.6, w: 5, h: 1.8 },
  ]),
  guides: [
    { id: 'axis', label: 'Eje central', axis: 'x', pos: 0.5 },
    { id: 'middle', label: 'Media altura', axis: 'y', pos: 0.5 },
  ],
});

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const standing = o.pose === 'standing';
  const cinched = o.closure === 'cinched';
  const tgt: [number, number, number] = standing ? [0.004, 0.05, 0] : [cinched ? 0.012 : 0.008, 0.002, 0.002];
  const orbit = (id: string, label: string, az: number, el: number, dist: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    return {
      id,
      label,
      position: [tgt[0] + Math.sin(a) * Math.cos(e) * dist, tgt[1] + Math.sin(e) * dist, tgt[2] + Math.cos(a) * Math.cos(e) * dist],
      target: tgt,
    };
  };
  if (standing) {
    const ny = cinched ? 0.094 : 0.098;
    return [
      orbit('three-quarter', 'Tres cuartos', 26, 17, 0.31),
      orbit('top', 'Cenital', 8, 62, 0.3),
      orbit('front', 'Frente', 0, 5, 0.3),
      { id: 'detail', label: 'Detalle de la jareta', position: [0.062, ny + 0.05, 0.095], target: [0.008, ny - 0.012, 0.004], fov: 30 },
    ];
  }
  return [
    orbit('three-quarter', 'Tres cuartos', 20, 56, 0.265),
    orbit('top', 'Cenital', 0, 89.5, 0.25),
    orbit('front', 'Frente', 0, 60, 0.235),
    { id: 'detail', label: 'Detalle de la jareta', position: [0.082, 0.062, 0.012], target: [0.036, 0.002, -0.044], fov: 30 },
  ];
}

const DEFAULTS: Record<string, OptionValue> = { pose: 'flat', closure: 'loose' };
const RAW = '#d6cfc2'; // lienzo crudo: gris-crema, no amarillo
const CORD = '#e9e1d0';

/** El hilo del pespunte es del tono de la tela, apenas más claro. */
function threadColor(body: string): string {
  return '#' + new THREE.Color(body).lerp(new THREE.Color('#ffffff'), 0.22).getHexString();
}

const def: ProductDef = {
  id: 'drawstring-pouch',
  name: 'Saquito de lienzo',
  category: 'accesorios',
  description: 'Bolsita de lienzo crudo 9 × 12 cm con jareta y cordón de algodón.',
  order: 34,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M12 8c1.5 1.4 3 1.4 4.5 0 1.5 1.4 3 1.4 4.5 0 1.5 1.4 3 1.4 4.5 0 1.5 1.4 3 1.4 4.5 0l-1 6.5c3.3 5.5 5 11 5 16.5 0 5.5-2.8 9-7 9h-13c-4.2 0-7-3.5-7-9 0-5.5 1.7-11 5-16.5z"/>' +
    '<path d="M13 14.5h18" stroke-dasharray="2 2.4" stroke-width="1.4"/><path d="M31 13c5-1 9 1.5 8.5 7"/><path d="M38 22l3 4M41 22l-3 4" stroke-width="1.5"/></svg>',
  placement: 'ground',
  printAreas: [area('front', 'Frente'), area('back', 'Dorso')],
  options: [
    {
      id: 'bodyColor',
      label: 'Color del lienzo',
      type: 'color',
      default: RAW,
      swatches: [RAW, '#f3efe6', '#cdbb9c', '#2b2b2e', '#2a3a5e', '#5d6b4e', '#b4533a', '#d8b7b0'],
    },
    {
      id: 'cordColor',
      label: 'Color del cordón',
      type: 'color',
      default: CORD,
      swatches: [CORD, '#ffffff', '#b89a6a', '#2b2b2e', '#b4533a', '#2a3a5e', '#5d6b4e', '#d9a441'],
    },
    {
      id: 'pose',
      label: 'Presentación',
      type: 'select',
      default: 'flat',
      choices: [
        { value: 'flat', label: 'Acostado (flat-lay)' },
        { value: 'standing', label: 'Parado, relleno' },
      ],
    },
    {
      id: 'closure',
      label: 'Cierre',
      type: 'select',
      default: 'loose',
      choices: [
        { value: 'loose', label: 'Flojo (boca abierta)' },
        { value: 'cinched', label: 'Fruncido (cerrado)' },
      ],
    },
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
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const root = new THREE.Group();
    const cfg = makeCfg(ctx.options);
    const bodyColor = String(ctx.options.bodyColor ?? RAW);
    const finish = ctx.options.print === 'vinyl' ? 'vinyl' : 'ink';

    const inside = ctx.kit.surface('canvas', { color: bodyColor, detailScale: WEAVE, side: THREE.DoubleSide });
    inside.vertexColors = true;
    const cordMat = ctx.kit.surface('cotton', { color: String(ctx.options.cordColor ?? CORD), detailScale: 260, roughness: 1 });
    const thread = ctx.kit.surface('cotton', { color: threadColor(bodyColor), detailScale: 240, roughness: 0.85 });
    thread.map = null;
    const printed: THREE.MeshPhysicalMaterial[] = [];

    const panels = [buildOuter(cfg, 1), buildOuter(cfg, -1)];
    // Normales soldadas entre los dos paños: la costura no corta la luz.
    recomputeNormals(panels.map((p) => p.outer));
    // Parado se ve hasta el fondo por la boca: el interior va completo.
    const inners = panels.map((p) => buildInner(p, cfg.pose === 'standing' ? H : 0.045));
    const stitches: THREE.BufferGeometry[] = [];
    for (const panel of panels) {
      // Pespunte de la jareta, de costura a costura.
      stitches.push(stitchRow(onCloth(cfg, panel.s, -W / 2 + 0.003, H - HEM, W / 2 - 0.003, H - HEM, 0.00012)));
    }
    // Atraque que cierra la costura debajo de la salida del cordón.
    stitches.push(stitchRow(onCloth(cfg, 1, W / 2 - 0.0022, H - HEM - 0.0035, W / 2 - 0.0022, H - HEM + 0.0012, 0.00012)));

    const merge = (list: THREE.BufferGeometry[]) => {
      const g = mergeGeometries(list);
      for (const l of list) l.dispose();
      return g;
    };
    const geos: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, m: THREE.Material) => {
      geos.push(g);
      root.add(new THREE.Mesh(g, m));
    };
    for (const panel of panels) {
      const mat = ctx.kit.printable('canvas', ctx.art[panel.s > 0 ? 'front' : 'back'], { color: bodyColor, finish, detailScale: WEAVE });
      mat.vertexColors = true;
      mat.normalScale.setScalar(1.15); // trama gruesa: que se lea también a distancia de catálogo
      printed.push(mat);
      add(panel.outer, mat);
    }
    for (const g of inners) add(g, inside);
    add(merge(stitches), thread);
    add(merge(cfg.pose === 'flat' ? cordFlat(cfg) : cordStanding(cfg)), cordMat);

    if (cfg.pose === 'flat') {
      // Acostado: el frente mira hacia arriba y la boca queda lejos de la
      // cámara (así el arte se lee derecho desde el frente).
      const m = new THREE.Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, BACK_D, H / 2);
      for (const g of geos) g.applyMatrix4(m);
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; pose, cierre y técnica reconstruyen.
        if (id === 'bodyColor') {
          for (const m of printed) ctx.kit.setColor(m, String(value));
          ctx.kit.setColor(inside, String(value));
          ctx.kit.setColor(thread, threadColor(String(value)));
        } else if (id === 'cordColor') ctx.kit.setColor(cordMat, String(value));
        else return false;
        return true;
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
