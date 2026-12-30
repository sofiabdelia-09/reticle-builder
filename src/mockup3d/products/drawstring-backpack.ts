// MOCHILA CON CORDÓN de lienzo crudo (35 × 40 cm), presentada de frente como
// en una foto cenital de catálogo.
//
// Lo que la vuelve reconocible es la JARETA FRUNCIDA: la boca se angosta y la
// tela sobrante se acomoda en pliegues verticales que se abren hacia abajo.
// Por eso el cuerpo no sale de `inflate` sino de una función analítica
// `surf(x0, y0)` en coordenadas de tela plana: el ancho se comprime con la
// altura (`widthK`) y lo que "sobra" va a una onda de pliegues compartida por
// los dos paños (en la jareta, frente y espalda se pliegan juntos). Como la
// compresión es uniforme, un pliegue es una recta vertical en la tela y sale
// en abanico en el mundo, igual que en el producto real.
// El arte se mapea en coordenadas de tela: sobre el frunce se comprime y
// ondula con los pliegues, como una estampa de verdad.

import * as THREE from 'three';
import type { CameraView, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, mergeGeometries, recomputeNormals, setShadows, tubeAlong } from '../geo';

// ---- medidas (m) ----
const W = 0.35;
const H = 0.4;
const CH = 0.03; // alto de la jareta
const TOP_K = 0.57; // cuánto queda del ancho con la boca fruncida
const GATHER_Y = 0.215; // altura (desde el fondo) donde la tela empieza a angostarse
const CORNER = 0.007;
const RIM_R = 0.004; // radio del canto en las costuras laterales
const RIM_H = 0.0022;
const AREA_W = 0.26;
const AREA_H = 0.28;
const AREA_CY = 0.168; // centro de la zona, desde el fondo
const STITCH = 0.004;
const WEAVE = 34; // lienzo: trama más gruesa que la lona de la tote
const PLEAT = 0.026; // ancho de un pliegue, medido en la tela plana
const CORD_R = 0.0023;
const EYE = 0.02; // ojal: distancia a cada borde de la esquina
const LOOP = 0.046; // cuánto cuelga el cordón por debajo del fondo
const Y_OFF = -(H - LOOP) / 2; // el conjunto (bolsa + lazos) centrado en y = 0

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
};

/** 0 abajo del frunce, 1 en la jareta. */
const gatherT = (y0: number) => clamp01((y0 - GATHER_Y) / (H - CH - GATHER_Y));
/** Factor de ancho a cada altura: hombros convexos, jareta de ancho parejo. */
const widthK = (y0: number) => 1 - (1 - TOP_K) * gatherT(y0) ** 2.1;

/** Onda de pliegues del frunce (m), igual para los dos paños. Cada pliegue
 *  muere a una altura distinta: unos llegan a media bolsa, otros no. */
function pleat(x0: number, y0: number): number {
  // Fase deformada: pliegues de ancho desparejo que además serpentean apenas.
  const ph = x0 / PLEAT + 0.85 * fbm3(x0 / 0.075, y0 / 0.3, 2.2, 2, 5) + 0.12 * fbm3(x0 / 0.02, y0 / 0.12, 6.4, 2, 15);
  const yEnd = 0.2 + 0.1 * fbm3(x0 / 0.036, 7.7, 1.3, 2, 9);
  const g = smooth((y0 - yEnd) / (H - CH - yEnd));
  // La jareta, con el cordón adentro, es más rígida: pliega algo menos.
  const stiff = 1 - 0.34 * smooth((y0 - (H - CH)) / 0.006);
  const side = smooth((W / 2 - Math.abs(x0)) / 0.014);
  // Ningún pliegue tiene la misma hondura que el de al lado.
  const depth = 0.78 + 0.42 * fbm3(x0 / 0.03, y0 / 0.4, 3.1, 2, 23);
  const wave = Math.sin(ph * Math.PI * 2);
  // Lomos un poco más anchos que los valles (tela gruesa apretada).
  // Frunce fino pegado a la jareta: muchos plieguecitos cortos que mueren
  // enseguida, encima de los largos (así se lee "tela juntada", no "cortina").
  const ph2 = x0 / 0.0105 + 0.6 * fbm3(x0 / 0.03, y0 / 0.2, 8.8, 2, 77);
  const g2 = smooth((y0 - (H - CH - 0.075)) / 0.075) ** 1.6 * clamp01(0.5 + 0.9 * fbm3(x0 / 0.022, 3.1, 0.2, 2, 83));
  const fine = 0.0015 * g2 * Math.sin(ph2 * Math.PI * 2);
  return stiff * side * (0.0066 * g ** 1.35 * depth * (wave + 0.2 * Math.cos(ph * Math.PI * 4)) + fine);
}

/** Punto del paño. `x0`,`y0`: coordenadas de la tela plana (y0 = 0 en el
 *  fondo). `s`: +1 frente, −1 espalda. En `info.cav` deja el relieve visto
 *  desde afuera (negativo = valle), para hornear oclusión. */
function surf(x0: number, y0: number, s: number, out: THREE.Vector3, info?: { cav: number }): void {
  const v = y0 / H;
  let ax = Math.abs(x0);
  let y = y0;
  let d = Math.min(W / 2 - ax, y0);
  // Esquinas del fondo aplastadas a un cuarto de círculo (grilla regular).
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
  const dSide = W / 2 - Math.abs(x0);
  const g = gatherT(y0);

  const rim = d < RIM_R ? Math.sqrt(1 - (1 - d / RIM_R) ** 2) : 1;
  // Bolsa vacía: panza mínima, que se aplasta hacia la boca fruncida.
  const belly = (0.005 + 0.011 * Math.sin(Math.PI * clamp01(v * 1.08))) * (1 - (1 - clamp01(d / 0.085)) ** 2) * (1 - 0.8 * g);
  // Arrugas propias de cada paño: largas en vertical + grano fino.
  const fade = smooth(d / 0.03);
  const seed = s > 0 ? 4 : 13;
  let wr = fbm3(x0 / 0.075, y0 / 0.2, 0.3, 2, seed) * 0.0078 + fbm3(x0 / 0.026, y0 / 0.045, 1.7, 2, seed + 5) * 0.0009;
  // Marcas de doblado (viene plegada en cuatro): mismo sentido en los dos paños.
  wr -= s * 0.0013 * (Math.exp(-Math.abs(y0 - 0.172) / 0.004) * (0.55 + 0.45 * fbm3(x0 / 0.05, 0, 4, 2, 9)) + 0.7 * Math.exp(-Math.abs(x0 + 0.006) / 0.004) * smooth((0.2 - y0) / 0.05));
  wr *= fade * (1 - 0.7 * smooth((y0 - (H - CH - 0.015)) / 0.015));
  // Jareta: túnel de tela con el cordón adentro + surco del pespunte.
  const hy = y0 - (H - CH);
  const u = clamp01(hy / CH);
  const tunnel = (0.0027 * Math.sqrt(Math.max(0, Math.sin(Math.PI * u))) - 0.0005 * Math.exp(-((hy / 0.0011) ** 2))) * smooth(dSide / 0.007);
  // Hacia el borde de arriba los dos paños se juntan en un doblez fino.
  const lipK = 1 - 0.75 * smooth((y0 - (H - 0.006)) / 0.006);

  const m = pleat(x0, y0);
  if (info) info.cav = wr + s * m;
  const z = Math.max(0, (RIM_H * rim + belly) * lipK + wr * Math.min(1, d / 0.004) + tunnel + (d > 0 ? 0.0003 * Math.min(1, d / 0.002) : 0));
  // Nada de tela es un rectángulo perfecto: el conjunto se alabea y los
  // cantos ondulan (igual en los dos paños: la costura no se abre).
  const sx = Math.sign(x0);
  const warp = 0.005 * fbm3(x0 / 0.3, y0 / 0.34, 6.1, 2, 21) + 0.003 * (v - 0.5) * (x0 / (W / 2));
  const wx = 0.0024 * fbm3(y0 / 0.07, sx * 3.3, 0.7, 2, 31) * (ax / (W / 2)) ** 3;
  const wy = 0.002 * fbm3(x0 / 0.07, 5.5, 1.9, 2, 41) * (1 - v) ** 3;
  // La boca fruncida no queda recta: ondula con los pliegues y cae a las puntas.
  const top = smooth((y0 - (H - CH - 0.02)) / (CH + 0.02));
  const ty = top * (0.003 * fbm3(x0 / 0.02, 2.2, 0.4, 2, 51) - 0.006 * (Math.abs(x0) / (W / 2)) ** 2);
  out.set(sx * (ax + wx) * widthK(y0), y + wy + ty + Y_OFF, s * z + m + warp);
}

/** Lista creciente de 0 a `len` con filas extra cerca de los puntos de `fine`. */
function ticks(len: number, step: number, fine: number[]): number[] {
  const set = new Set<number>();
  const n = Math.round(len / step);
  for (let i = 0; i <= n; i++) set.add(Math.round((i / n) * len * 1e5));
  for (const f of fine) for (const o of [-0.0034, -0.0022, -0.0012, -0.0005, 0, 0.0005, 0.0012, 0.0022, 0.0034]) {
    const p = f + o;
    if (p >= 0 && p <= len) set.add(Math.round(p * 1e5));
  }
  const arr = [...set].sort((p, q) => p - q);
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

/** Un paño (cara de afuera, imprimible). Devuelve también su fila de arriba
 *  para cerrar la boca con un labio. */
function buildPanel(s: number): { geo: THREE.BufferGeometry; top: number[]; xs: number[] } {
  const xs = ticks(W, 0.0022, [0, W]).map((x) => x - W / 2);
  const ys = ticks(H, 0.0036, [0, H - CH, H]);
  const cols = xs.length;
  const rows = ys.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const art: number[] = [];
  const ao: number[] = [];
  const info = { cav: 0 };
  const p = new THREE.Vector3();
  for (const y0 of ys) {
    for (const x0 of xs) {
      surf(x0, y0, s, p, info);
      pos.push(p.x, p.y, p.z);
      // Oclusión horneada: valles de pliegue más oscuros, lomos apenas más
      // claros, sombra fina bajo la jareta y contra las costuras.
      const d = Math.min(W / 2 - Math.abs(x0), y0);
      const hy = y0 - (H - CH);
      const k =
        (1 - 0.22 * smooth(-info.cav / 0.0062) + 0.035 * smooth(info.cav / 0.006)) *
        (1 - 0.06 * (1 - smooth(d / 0.012))) *
        (1 - 0.1 * Math.exp(-(((hy + 0.002) / 0.003) ** 2)));
      // Lienzo crudo: hilos desparejos (más gruesos, más oscuros) a lo largo
      // de trama y urdimbre + un manchado suave. Es lo que lo separa de una
      // lona teñida pareja.
      const slub =
        1 +
        0.036 * fbm3(x0 / 0.0055, y0 / 0.11, s * 2.5, 2, 61) +
        0.036 * fbm3(x0 / 0.13, y0 / 0.0075, s * 4.5, 2, 67) +
        0.035 * fbm3(x0 / 0.06, y0 / 0.06, s, 2, 71);
      const c = k * slub;
      ao.push(c, c, c);
      uv.push(x0, y0);
      // Desde atrás, +x queda a la izquierda del que mira: u se invierte.
      art.push(0.5 + (s * x0) / AREA_W, 0.5 + (y0 - AREA_CY) / AREA_H);
    }
  }
  const geo = gridGeo(pos, uv, cols, rows, s < 0, art, ao);
  return { geo, top: pos.slice((rows - 1) * cols * 3), xs };
}

/** Labio de la boca: media caña que une el borde de arriba de los dos paños. */
function buildLip(front: number[], back: number[], xs: number[]): THREE.BufferGeometry {
  const K = 6;
  const pos: number[] = [];
  const uv: number[] = [];
  for (let k = 0; k <= K; k++) {
    const ang = (Math.PI * k) / K;
    for (let i = 0; i < xs.length; i++) {
      const zf = front[i * 3 + 2];
      const zb = back[i * 3 + 2];
      const r = (zf - zb) / 2;
      pos.push(front[i * 3], front[i * 3 + 1] + Math.sin(ang) * r, (zf + zb) / 2 + r * Math.cos(ang));
      uv.push(xs[i], H + (r * Math.PI * k) / K);
    }
  }
  return gridGeo(pos, uv, xs.length, K + 1, false);
}

/** Hilera de puntadas: un tubo que casi desaparece entre puntada y puntada. */
const STITCH_K = [0.02, 0.78, 1, 1, 1, 0.78, 0.02, 0.02];
function stitchRow(pts: THREE.Vector3[], fabricLen: number): THREE.BufferGeometry {
  const segs = Math.max(1, Math.round(fabricLen / STITCH)) * 8;
  return tubeAlong(pts, {
    radius: 0.00062,
    radiusY: 0.00042,
    up: [0, 0, 1],
    tubularSegments: segs,
    radialSegments: 6,
    caps: false,
    radiusAt: (t) => STITCH_K[Math.round(t * segs) % 8],
  });
}

/** Polilínea apoyada sobre el paño `s`, entre dos puntos de tela. */
function onCloth(s: number, x1: number, y1: number, x2: number, y2: number): THREE.Vector3[] {
  const n = Math.max(4, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.0022));
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const p = new THREE.Vector3();
    surf(x1 + ((x2 - x1) * i) / n, y1 + ((y2 - y1) * i) / n, s, p);
    p.z += s * 0.00014;
    pts.push(p);
  }
  return pts;
}

/** Cordón de algodón retorcido de tres cabos (el relieve gira con el largo). */
function rope(pts: THREE.Vector3[], closed = false, fray = false): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(pts, closed, 'centripetal');
  const len = curve.getLength();
  let turns = len / 0.012;
  if (closed) turns = Math.round(turns);
  return tubeAlong(curve, {
    radius: CORD_R,
    tubularSegments: Math.max(24, Math.round(len / 0.0011)),
    radialSegments: 12,
    closed,
    radiusAt: (t, _s, phi) => (1 + 0.15 * Math.cos(3 * phi - t * turns * Math.PI * 2)) * (fray ? 1 + 0.3 * smooth((t - 0.72) / 0.28) : 1),
  });
}

/** Los dos cabos de un costado: salen de la jareta (uno del túnel del frente,
 *  otro del de la espalda), bajan sueltos por afuera del canto, hacen un lazo
 *  bajo la esquina y entran al ojal por atrás. */
function buildCords(sx: number): THREE.BufferGeometry[] {
  const p = new THREE.Vector3();
  const yC = H - CH / 2;
  const sil = (y0: number) => (W / 2) * widthK(y0);
  surf(sx * (W / 2 - EYE), EYE, 1, p);
  const eye = p.clone();
  surf(sx * (W / 2 - EYE), EYE, -1, p);
  const zb = p.z;
  const out: THREE.BufferGeometry[] = [];
  for (const j of [0, 1]) {
    const zs = j === 0 ? 1 : -1;
    const o = 0.004 + 0.007 * j; // el cabo de atrás va por afuera
    const pts: THREE.Vector3[] = [];
    const add = (x: number, y0: number, z: number) => pts.push(new THREE.Vector3(sx * x, y0 + Y_OFF, z));
    surf(sx * (W / 2 - 0.004), yC, 1, p);
    const zm = p.z - 0.0028; // plano medio de la bolsa en la boca del túnel
    add(sil(yC) - 0.006, yC - 0.004, zm + zs * 0.0012);
    add(sil(yC) + 0.006, yC - 0.007 - 0.002 * j, zm + zs * 0.0022);
    add(sil(yC) + 0.02 + 0.006 * j, yC - 0.026 - 0.004 * j, zm + zs * 0.003);
    // Bajada: acompaña el canto con algo de comba y un vaivén de soga floja.
    for (const y0 of [0.325, 0.27, 0.21, 0.15, 0.09, 0.035]) {
      const t = (yC - y0) / yC;
      const bow = (0.003 + 0.004 * j) * Math.sin(Math.PI * t) + 0.003 * Math.sin(t * 9 + j * 2 + sx);
      add(sil(y0) + o + bow, y0, zs * 0.0026 * (1 - t) + 0.002 * Math.sin(t * 7 + sx + j));
    }
    // Lazo bajo la esquina y vuelta hacia el ojal por la espalda.
    const dip = LOOP - CORD_R * 1.4 - 0.013 * (1 - j);
    add(W / 2 + 0.012 + 0.006 * j, -dip * 0.55, -0.002);
    add(W / 2 - 0.004 + 0.004 * j, -dip, -0.005);
    add(W / 2 - 0.022 + 0.005 * j, -dip * 0.6, -0.008);
    const ex = Math.abs(eye.x) + (j === 0 ? -0.0011 : 0.0011);
    const ey = eye.y - Y_OFF;
    add(ex + 0.001, ey - 0.013, zb - 0.0042);
    add(ex, ey - 0.0035, zb - 0.0034);
    add(ex, ey, zb + 0.001);
    add(ex, ey + 0.0004, eye.z + 0.0026);
    out.push(rope(pts));
  }
  return out;
}

/** Nudo del frente (trébol chato) con las dos puntas deshilachadas colgando. */
function buildKnot(sx: number): THREE.BufferGeometry[] {
  const p = new THREE.Vector3();
  surf(sx * (W / 2 - EYE), EYE, 1, p);
  const c = new THREE.Vector3(p.x, p.y - 0.0008, p.z + 0.0052);
  const k = 0.00185;
  const knot: THREE.Vector3[] = [];
  const N = 40;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * Math.PI * 2;
    knot.push(new THREE.Vector3(c.x + k * (Math.sin(t) + 2 * Math.sin(2 * t)), c.y + k * (Math.cos(t) - 2 * Math.cos(2 * t)), c.z + k * 1.15 * -Math.sin(3 * t)));
  }
  const out = [rope(knot, true)];
  for (const j of [-1, 1]) {
    const q = new THREE.Vector3();
    const tail: THREE.Vector3[] = [];
    for (let i = 0; i <= 5; i++) {
      const t = i / 5;
      const x0 = sx * (W / 2 - EYE) + j * (0.002 + 0.006 * t) - sx * 0.004 * t * t;
      // Una punta queda sobre la tela y la otra cuelga: no se enciman con el lazo.
      const y0 = EYE - 0.004 - (j > 0 ? 0.012 : 0.022) * t;
      surf(x0, Math.max(0.0005, y0), 1, q);
      // Por debajo del fondo la punta cuelga libre.
      tail.push(new THREE.Vector3(q.x, Math.min(q.y, y0 + Y_OFF), Math.max(q.z + CORD_R * 1.05, 0.004) + 0.0016 * (1 - t)));
    }
    out.push(rope(tail, false, true));
  }
  return out;
}

/** Trama del lienzo: sin mapa de albedo (a distancia hace moiré) y con el
 *  relieve algo marcado para que de cerca se lea el tejido grueso. */
function rawWeave(mat: THREE.MeshPhysicalMaterial, k = 1.3): void {
  mat.map = null;
  mat.normalScale.setScalar(k);
}

/** Hilo tono sobre tono: apenas más claro que la tela (más oscuro si es clara). */
function threadColor(body: string): string {
  const c = new THREE.Color(body);
  const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  return '#' + c.lerp(new THREE.Color(l > 0.25 ? '#b9ab8c' : '#d8d2c4'), l > 0.25 ? 0.35 : 0.3).getHexString();
}

// ---- zonas y vistas ----

const AREA_CM = { w: AREA_W * 100, h: AREA_H * 100 };
/** Dónde empieza el frunce, en coordenadas de la zona (0 = arriba). */
const GATHER_V = (AREA_CY + AREA_H / 2 - GATHER_Y) / AREA_H;

function guide(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const px = w / AREA_CM.w; // px por cm
  ctx.save();
  ctx.lineWidth = Math.max(1.5, w / 700);
  // Arriba de esta línea la tela ya se angosta y pliega: la estampa se arruga.
  ctx.fillStyle = 'rgba(255, 190, 60, .07)';
  ctx.fillRect(0, 0, w, h * GATHER_V);
  ctx.setLineDash([w / 60, w / 90]);
  ctx.strokeStyle = 'rgba(255, 190, 60, .8)';
  ctx.beginPath();
  ctx.moveTo(0, h * GATHER_V);
  ctx.lineTo(w, h * GATHER_V);
  ctx.stroke();
  // Borde de la zona de estampa.
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
  ctx.strokeRect(0, 0, w, h);
  // Zona segura: 1,5 cm adentro.
  const m = 1.5 * px;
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
  ctx.restore();
}

const area = (id: string, label: string): PrintArea => ({
  id,
  label,
  width: Math.round((2048 * AREA_W) / AREA_H),
  height: 2048,
  physicalCm: AREA_CM,
  drawGuide: guide,
  placements: placementsCm(AREA_CM, [
    { id: 'center', label: 'Centro', x: 4, y: 9, w: 18, h: 16 },
    { id: 'top', label: 'Logo arriba', x: 8, y: 4, w: 10, h: 6.5 },
    { id: 'corner', label: 'Esquina inferior', x: 16.5, y: 20.5, w: 8, h: 6 },
    { id: 'full', label: 'Completa', x: 1.5, y: 1.5, w: 23, h: 25 },
  ]),
  guides: [
    { id: 'axis', label: 'Eje central', axis: 'x', pos: 0.5 },
    { id: 'gather', label: 'Inicio del frunce', axis: 'y', pos: GATHER_V },
  ],
});

const TOTAL = H + LOOP;
const DIST = TOTAL / 0.63 / 0.84;
function orbit(id: string, label: string, az: number, el: number, k = 1): CameraView {
  const a = THREE.MathUtils.degToRad(az);
  const e = THREE.MathUtils.degToRad(el);
  const d = DIST * k;
  return { id, label, position: [Math.sin(a) * Math.cos(e) * d, Math.sin(e) * d, Math.cos(a) * Math.cos(e) * d], target: [0, 0, 0] };
}
const TOP_Y = H + Y_OFF;

const NATURAL = '#d9d0be';
const CORD_NATURAL = '#e6dcc8';

const def: ProductDef = {
  id: 'drawstring-backpack',
  name: 'Mochila con cordón',
  category: 'accesorios',
  description: 'Mochila de lienzo 35 × 40 cm con jareta fruncida y cordones de algodón.',
  order: 32,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M17 8h14l1 4c1.2 4.5 5 6.5 5 11v18H11V23c0-4.5 3.8-6.5 5-11z"/>' +
    '<path d="M16 12h16" stroke-width="1.4"/>' +
    '<path d="M21 13.5l-1.2 6M24 13.5v7M27 13.500l1.2 6" stroke-width="1.3"/>' +
    '<path d="M16 10c-6 3-9.500 9-9 17 .4 6.500 2.500 10.500 6.500 11.500M32 10c6 3 9.500 9 9 17-.4 6.500-2.500 10.500-6.500 11.500" stroke-width="1.5"/></svg>',
  placement: 'floating',
  printAreas: [area('front', 'Frente'), area('back', 'Espalda')],
  options: [
    {
      id: 'bodyColor',
      label: 'Color de la tela',
      type: 'color',
      default: NATURAL,
      swatches: [NATURAL, '#f3efe6', '#232326', '#27375a', '#3b5a47', '#b4533a', '#d9a441', '#b9404f', '#8f9aa0'],
    },
    {
      id: 'cordColor',
      label: 'Color de los cordones',
      type: 'color',
      default: CORD_NATURAL,
      swatches: [CORD_NATURAL, '#f6f3ec', '#232326', '#27375a', '#b4533a', '#d9a441', '#b9404f', '#7a5536'],
    },
    {
      id: 'print',
      label: 'Técnica de estampa',
      type: 'select',
      default: 'vinyl',
      choices: [
        { value: 'vinyl', label: 'DTF / vinilo' },
        { value: 'ink', label: 'Sublimado / serigrafía (tinta)' },
      ],
    },
  ],
  views: [
    orbit('front', 'Frente', 0, 3, 0.98),
    orbit('three-quarter', 'Tres cuartos', 32, 12),
    orbit('back', 'Espalda', 180 - 24, 8),
    { id: 'detail', label: 'Detalle de la jareta', position: [0.2, TOP_Y + 0.075, 0.3], target: [0.06, TOP_Y - 0.045, 0.004], fov: 30 },
  ],

  build(ctx) {
    const root = new THREE.Group();
    const bodyColor = String(ctx.options.bodyColor ?? NATURAL);
    const finish = ctx.options.print === 'ink' ? 'ink' : 'vinyl';

    const plain = ctx.kit.surface('canvas', { color: bodyColor, detailScale: WEAVE });
    const cordMat = ctx.kit.surface('cotton', { color: String(ctx.options.cordColor ?? CORD_NATURAL), detailScale: 90, roughness: 0.92 });
    const thread = ctx.kit.surface('cotton', { color: threadColor(bodyColor), detailScale: 70, roughness: 0.85 });
    const metal = ctx.kit.surface('chrome', { color: '#c4c4c8', roughness: 0.28 });
    const hole = ctx.kit.surface('rubber', { color: '#0c0c0d' });
    rawWeave(plain);
    cordMat.map = null;
    thread.map = null;
    const printed: THREE.MeshPhysicalMaterial[] = [];

    const stitches: THREE.BufferGeometry[] = [];
    const tops: number[][] = [];
    const panels: THREE.BufferGeometry[] = [];
    let xs: number[] = [];
    for (const [s, id] of [[1, 'front'], [-1, 'back']] as [number, string][]) {
      const panel = buildPanel(s);
      const mat = ctx.kit.printable('canvas', ctx.art[id], { color: bodyColor, finish, detailScale: WEAVE });
      mat.vertexColors = true;
      rawWeave(mat);
      printed.push(mat);
      panels.push(panel.geo);
      tops.push(panel.top);
      xs = panel.xs;
      root.add(new THREE.Mesh(panel.geo, mat));

      // Pespunte de la jareta, de costura a costura.
      stitches.push(stitchRow(onCloth(s, -W / 2 + 0.006, H - CH, W / 2 - 0.006, H - CH), W - 0.012));
      // Refuerzo en triángulo de cada esquina del ojal.
      for (const sx of [-1, 1]) {
        const c = 0.043;
        stitches.push(stitchRow(onCloth(s, sx * (W / 2 - c), 0.0045, sx * (W / 2 - 0.0045), c), c * 1.35));
      }
    }
    // Los paños comparten el canto: normales soldadas, sin costura de luz.
    recomputeNormals(panels);
    const lip = buildLip(tops[0], tops[1], xs);
    root.add(new THREE.Mesh(lip, plain));

    const merge = (list: THREE.BufferGeometry[]) => {
      const g = mergeGeometries(list);
      for (const l of list) l.dispose();
      return g;
    };
    const cords: THREE.BufferGeometry[] = [];
    const rings: THREE.BufferGeometry[] = [];
    const holes: THREE.BufferGeometry[] = [];
    const p = new THREE.Vector3();
    for (const sx of [-1, 1]) {
      cords.push(...buildCords(sx), ...buildKnot(sx));
      // Ojal metálico: un aro por cara y un disco oscuro que hace de agujero.
      for (const s of [1, -1]) {
        surf(sx * (W / 2 - EYE), EYE, s, p);
        const ring = new THREE.TorusGeometry(0.0047, 0.0013, 10, 36);
        ring.scale(1, 1, 0.62);
        ring.translate(p.x, p.y, p.z + s * 0.0005);
        rings.push(ring);
        const disc = new THREE.CircleGeometry(0.0041, 24);
        if (s < 0) disc.rotateY(Math.PI);
        disc.translate(p.x, p.y, p.z + s * 0.00035);
        holes.push(disc);
      }
    }
    root.add(new THREE.Mesh(merge(cords), cordMat), new THREE.Mesh(merge(stitches), thread), new THREE.Mesh(merge(rings), metal), new THREE.Mesh(merge(holes), hole));

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; la técnica de estampa reconstruye.
        if (id === 'bodyColor') {
          for (const m of printed) ctx.kit.setColor(m, String(value));
          ctx.kit.setColor(plain, String(value));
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
