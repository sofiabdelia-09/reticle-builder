// BUZO CUELLO REDONDO — frisa, sin capucha ni bolsillo, look "maniquí invisible".
//
// Misma idea que la remera (no se copia el canguro): frente y espalda son
// campos de altura z = Z(x, y) sobre el molde 2D, cerrados en las costuras
// (costados, hombros, bordes de manga) y ABIERTOS en cuello, cintura y puños.
// `inflate` se usa sólo como mallador. La manga larga se describe con un eje
// curvo (codo apenas flexionado) y un medio ancho por tramo: de ahí salen el
// contorno, el volumen del tubo y los pliegues (codo, tela apilada sobre el
// puño). Los acanalados (cuello, cintura, puños) son bandas lofteadas que se
// apoyan exactas sobre esa misma Z analítica.

import * as THREE from 'three';
import type { CameraView, GuideLine, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, inflate, mirrorOutline, recomputeNormals, setArtUvPlanar, setShadows, tubeAlong } from '../geo';
import type { Vec2 } from '../geo';

// ----------------------------------------------------------- medidas ----
// Talle L, en metros.

const LENGTH = 0.7; // del punto alto del hombro al borde de la cintura
const HEM_Y = -LENGTH / 2;
const TOP_Y = LENGTH / 2;
const RIB_H = 0.062; // alto del elástico de la cintura
const RIB_TOP = HEM_Y + RIB_H;
const CUFF_H = 0.066; // alto del puño
const COLLAR_H = 0.024; // ancho del ribete del cuello
const CHEST = 0.246; // medio ancho del cuerpo
const RIB_W = 0.222; // medio ancho de la cintura (el elástico junta la tela)
const NECK_W = 0.096;
const DROP_FRONT = 0.088;
const DROP_BACK = 0.026;
const SHOULDER_X = 0.285; // hombro caído: la costura queda sobre el brazo
const SHOULDER_SLOPE = 18; // grados
const ARMPIT_Y = 0.032;

// Manga: eje curvo (ángulos bajo la horizontal) que se cierra en el codo.
const SL_LEN = 0.63;
const SL_TH0 = 66;
const SL_TH1 = 82;
const SL_BEND0 = 0.14;
const SL_BEND1 = 0.44;
const SL_ELBOW = 0.3;
const CUFF_HALF = 0.044;
const S_CUFF = SL_LEN - CUFF_H;
const SL_DS = 0.004;
const SL_N = Math.round(SL_LEN / SL_DS);
const BUNCH = 0.047; // paso de los rollos de tela apilada sobre el puño

// Zonas de estampa. Sin bolsillo canguro el frente baja hasta la cintura.
const FRONT = { w: 0.3, h: 0.38, cy: 0.005 };
const BACK = { w: 0.3, h: 0.4, cy: 0.055 };

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const sstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Interpolación cúbica (Hermite, tangentes por diferencias) por puntos clave. */
function keyCurve(keys: Vec2[]): (t: number) => number {
  const n = keys.length;
  const m: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = keys[Math.max(0, i - 1)];
    const b = keys[Math.min(n - 1, i + 1)];
    m.push((b[1] - a[1]) / (b[0] - a[0]));
  }
  return (t) => {
    if (t <= keys[0][0]) return keys[0][1];
    if (t >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0;
    while (t > keys[i + 1][0]) i++;
    const h = keys[i + 1][0] - keys[i][0];
    const s = (t - keys[i][0]) / h;
    const s2 = s * s;
    const s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * keys[i][1] + (s3 - 2 * s2 + s) * h * m[i] + (-2 * s3 + 3 * s2) * keys[i + 1][1] + (s3 - s2) * h * m[i + 1];
  };
}

function quad(a: Vec2, c: Vec2, b: Vec2, n: number, skipFirst = true): Vec2[] {
  const out: Vec2[] = [];
  for (let i = skipFirst ? 1 : 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
  }
  return out;
}

// ------------------------------------------------------------- molde ----

interface Pattern {
  front: Vec2[]; // contornos completos (antihorario)
  back: Vec2[];
  /** Medio ancho del cuerpo a esa altura (la misma tabla del contorno). */
  widthAt(y: number): number;
  /** y del borde de la cintura en x normalizada (−1…1). */
  hemYAt(xn: number, back: boolean): number;
  neckY(x: number, back: boolean): number;
  /** z del frente (≥ 0) y de la espalda (≤ 0). */
  zFront(x: number, y: number): number;
  zBack(x: number, y: number): number;
  /** Punto de la manga derecha: `s` metros desde el hombro por el eje, `lat`
   *  metros hacia el borde de arriba. */
  sleevePoint(s: number, lat: number): Vec2;
  /** Medio ancho de la manga en `s` (sin el vaivén del borde). */
  halfAt(s: number): number;
  /** Costura de sisa (del hombro a la axila). */
  armhole: Vec2[];
  /** Borde de abajo de la manga, de la axila al puño. */
  underside: Vec2[];
  /** ¿Está (casi) sobre una costura cerrada? */
  onSeam(x: number, y: number): boolean;
  maxX: number;
}

function makePattern(): Pattern {
  const N: Vec2 = [NECK_W, TOP_Y];
  const S: Vec2 = [SHOULDER_X, TOP_Y - (SHOULDER_X - NECK_W) * Math.tan(THREE.MathUtils.degToRad(SHOULDER_SLOPE))];
  const A: Vec2 = [CHEST, ARMPIT_Y];

  // --- Manga: eje muestreado cada 4 mm ---------------------------------
  const halfBase = keyCurve([[0, 0.074], [0.12, 0.074], [0.3, 0.068], [0.48, 0.061], [SL_LEN, 0.056]]);
  // Sobre el puño la tela se junta en 4 cm; el puño en sí es recto.
  const halfAt = (s: number) => lerp(halfBase(s), CUFF_HALF, sstep(S_CUFF - 0.04, S_CUFF, s));
  const thetaAt = (s: number) => THREE.MathUtils.degToRad(lerp(SL_TH0, SL_TH1, sstep(SL_BEND0, SL_BEND1, s)));
  const cx = new Float64Array(SL_N + 1);
  const cy = new Float64Array(SL_N + 1);
  const ax = new Float64Array(SL_N + 1); // dirección del eje (hombro → puño)
  const ay = new Float64Array(SL_N + 1);
  {
    const th = thetaAt(0);
    cx[0] = S[0] - Math.sin(th) * halfAt(0);
    cy[0] = S[1] - Math.cos(th) * halfAt(0);
    for (let i = 0; i <= SL_N; i++) {
      const t = thetaAt(i * SL_DS);
      ax[i] = Math.cos(t);
      ay[i] = -Math.sin(t);
      if (i < SL_N) {
        const tm = thetaAt((i + 0.5) * SL_DS);
        cx[i + 1] = cx[i] + Math.cos(tm) * SL_DS;
        cy[i + 1] = cy[i] - Math.sin(tm) * SL_DS;
      }
    }
  }
  // La perpendicular "hacia el borde de arriba" es (−ay, ax).
  const sleevePoint = (s: number, lat: number): Vec2 => {
    const f = clamp(s / SL_DS, 0, SL_N);
    const i = Math.min(SL_N - 1, Math.floor(f));
    const k = f - i;
    const ox = -lerp(ay[i], ay[i + 1], k);
    const oy = lerp(ax[i], ax[i + 1], k);
    return [lerp(cx[i], cx[i + 1], k) + ox * lat, lerp(cy[i], cy[i + 1], k) + oy * lat];
  };
  /** Coordenadas de manga de un punto: devuelve `s` y deja `lat` en `latOut`. */
  let latOut = 0;
  const sleeveAt = (x: number, y: number): number => {
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i <= SL_N; i += 1) {
      const d = (x - cx[i]) ** 2 + (y - cy[i]) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    const dx = x - cx[best];
    const dy = y - cy[best];
    latOut = -dx * ay[best] + dy * ax[best];
    return clamp(best * SL_DS + dx * ax[best] + dy * ay[best], 0, SL_LEN);
  };
  // Tela apilada sobre el puño: los rollos también muerden la silueta.
  const bunchEnv = (s: number) => sstep(S_CUFF - 0.19, S_CUFF - 0.06, s) * (1 - sstep(S_CUFF - 0.034, S_CUFF - 0.008, s));
  const bunchPhase = (s: number, lat: number) => ((s + 0.25 * lat) / BUNCH) * Math.PI * 2;
  const wob = (s: number, side: number) => {
    const free = sstep(0.06, 0.16, s) * (1 - sstep(S_CUFF - 0.05, S_CUFF - 0.02, s));
    return 0.003 * bunchEnv(s) * Math.sin(bunchPhase(s, side * halfAt(s))) + 0.0018 * Math.sin(s * 37 + side * 2.1) * free;
  };
  const topAt = (s: number) => sleevePoint(s, halfAt(s) + wob(s, 1));
  const underAt = (s: number) => sleevePoint(s, -halfAt(s) - wob(s, -1));

  const rArm = Math.hypot(S[0] - A[0], S[1] - A[1]) * 0.5;
  const rSleeve = (s: number) => lerp(rArm * 0.92, halfAt(s), sstep(0, 0.24, s));

  // Borde de abajo: de la axila al tramo paralelo al eje, y de ahí al puño.
  const sJ = 0.27;
  const UJ = underAt(sJ);
  const underside: Vec2[] = [A];
  const underR: number[] = [rArm];
  {
    const o = sleevePoint(sJ * 0.5, 1);
    const c0 = sleevePoint(sJ * 0.5, 0);
    const ctrl: Vec2 = [lerp(A[0], UJ[0], 0.5) - (o[0] - c0[0]) * 0.006, lerp(A[1], UJ[1], 0.5) - (o[1] - c0[1]) * 0.006];
    const q = quad(A, ctrl, UJ, 10);
    q.forEach((p, i) => {
      underside.push(p);
      underR.push(lerp(rArm, rSleeve(sJ), sstep(0, 1, (i + 1) / 10)));
    });
    for (let s = sJ + 0.005; s < SL_LEN - 0.001; s += 0.005) {
      underside.push(underAt(s));
      underR.push(rSleeve(s));
    }
    underside.push(underAt(SL_LEN));
    underR.push(rSleeve(SL_LEN));
  }

  // Borde de arriba: del puño al hombro (esquina redondeada) y al cuello.
  const topRun: Vec2[] = [];
  const topR: number[] = [];
  {
    const r1 = 0.07;
    const r2 = 0.08;
    for (let s = SL_LEN; s > r2 + 0.003; s -= 0.005) {
      topRun.push(topAt(s));
      topR.push(rSleeve(s));
    }
    const S1 = topAt(r2);
    topRun.push(S1);
    topR.push(rSleeve(r2));
    const sl = Math.hypot(N[0] - S[0], N[1] - S[1]);
    const S2: Vec2 = [S[0] + ((N[0] - S[0]) / sl) * r1, S[1] + ((N[1] - S[1]) / sl) * r1];
    const corner = quad(S1, S, S2, 10);
    const line: Vec2[] = [];
    for (let i = 1; i <= 8; i++) line.push([lerp(S2[0], N[0], i / 8), lerp(S2[1], N[1], i / 8)]);
    const rest = [...corner, ...line];
    rest.forEach((p, i) => {
      topRun.push(p);
      topR.push(lerp(rArm * 0.92, 0.1, sstep(0, 1, (i + 1) / rest.length)));
    });
  }

  // --- Costado: tabla (y, medio ancho) -----------------------------------
  const SIDE_N = 56;
  const side: Vec2[] = [];
  for (let i = 0; i <= SIDE_N; i++) {
    const y = lerp(HEM_Y, A[1], i / SIDE_N);
    const t = clamp((y - RIB_TOP) / (A[1] - RIB_TOP), 0, 1);
    // Cuerpo casi recto con un vaivén leve; sobre el elástico la tela se
    // abolsa y entra al acanalado en 3 cm.
    const body = CHEST - 0.005 * Math.sin(Math.PI * t) ** 2 + 0.002 * Math.sin(t * 9.4 + 0.6) * Math.sin(Math.PI * t);
    side.push([lerp(RIB_W, body, sstep(RIB_TOP, RIB_TOP + 0.03, y)), y]);
  }
  const widthAt = (y: number) => {
    const f = clamp((y - HEM_Y) / (A[1] - HEM_Y), 0, 1) * SIDE_N;
    const i = Math.min(SIDE_N - 1, Math.floor(f));
    return lerp(side[i][0], side[i + 1][0], f - i);
  };

  const hemYAt = (xn: number, back: boolean) => HEM_Y - (back ? 0.002 : 0.005) * (1 - Math.min(1, xn * xn)) ** 1.5;
  const hemLine = (back: boolean): Vec2[] => {
    const pts: Vec2[] = [];
    const n = 28;
    for (let i = 0; i < n; i++) pts.push([(RIB_W * i) / n, hemYAt(i / n, back)]);
    return pts;
  };

  const neckY = (x: number, back: boolean) => {
    const p = back ? 2 : 2.15;
    const drop = back ? DROP_BACK : DROP_FRONT;
    return TOP_Y - drop * Math.pow(Math.max(0, 1 - Math.pow(Math.min(1, Math.abs(x) / NECK_W), p)), 1 / p);
  };
  const neckline = (back: boolean): Vec2[] => {
    const pts: Vec2[] = [];
    const n = 36;
    for (let i = 1; i <= n; i++) {
      const x = NECK_W * Math.cos((i / n) * (Math.PI / 2));
      pts.push([i === n ? 0 : x, neckY(x, back)]);
    }
    return pts;
  };
  const half = (back: boolean): Vec2[] => [...hemLine(back), ...side, ...underside.slice(1), ...topRun, ...neckline(back)];

  // --- Bordes cerrados (costuras) con su radio de redondeo ---------------
  //   grupo 0: costado · 1: manga por abajo · 2: manga por arriba + hombro
  const segs: number[] = []; // ax, ay, bx, by, ra, rb, grupo
  const addRun = (pts: Vec2[], group: number, rAt: (i: number) => number) => {
    for (let i = 0; i < pts.length - 1; i++) segs.push(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], rAt(i), rAt(i + 1), group);
  };
  const rSide = CHEST * 0.62;
  addRun(side, 0, () => rSide);
  addRun(underside, 1, (i) => underR[i]);
  addRun(topRun, 2, (i) => topR[i]);

  const P = 2.3;
  const q3 = [0, 0, 0];
  const smin = (a: number, b: number, k: number) => {
    const h = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.min(a, b) - h * h * k * 0.25;
  };
  /** Distancia normalizada (dist / radio) al borde cerrado más cercano. */
  const edgeQ = (x: number, y: number): number => {
    q3[0] = q3[1] = q3[2] = 81;
    for (let s = 0; s < segs.length; s += 7) {
      const dx = segs[s + 2] - segs[s];
      const dy = segs[s + 3] - segs[s + 1];
      const t = clamp(((x - segs[s]) * dx + (y - segs[s + 1]) * dy) / (dx * dx + dy * dy), 0, 1);
      const ex = x - (segs[s] + dx * t);
      const ey = y - (segs[s + 1] + dy * t);
      const r = lerp(segs[s + 4], segs[s + 5], t);
      const d = (ex * ex + ey * ey) / (r * r); // al cuadrado: la raíz, una vez por grupo
      const g = segs[s + 6];
      if (d < q3[g]) q3[g] = d;
    }
    for (let g = 0; g < 3; g++) q3[g] = Math.sqrt(q3[g]);
    if (Math.min(q3[0], q3[1], q3[2]) < 1e-7) return 0;
    // Debajo de la axila la manga cuelga pegada al cuerpo: el costado no debe
    // aplastar la manga ni el borde de la manga al cuerpo.
    if (y < A[1]) {
      const f = 1.5 * sstep(0, 0.08, A[1] - y); // gradual: un corte brusco marca una raya a la altura de la axila
      if (x <= CHEST + 0.003) q3[1] += f;
      else q3[0] += f;
    }
    return Math.max(0, smin(smin(q3[0], q3[1], 0.12), q3[2], 0.3));
  };
  /** Distancia (m) a la costura cerrada más cercana. */
  const seamDist = (x: number, y: number): number => {
    let best = Infinity;
    for (let s = 0; s < segs.length; s += 7) {
      const dx = segs[s + 2] - segs[s];
      const dy = segs[s + 3] - segs[s + 1];
      const t = clamp(((x - segs[s]) * dx + (y - segs[s + 1]) * dy) / (dx * dx + dy * dy), 0, 1);
      best = Math.min(best, (x - (segs[s] + dx * t)) ** 2 + (y - (segs[s + 1] + dy * t)) ** 2);
    }
    return Math.sqrt(best);
  };
  const prof = (q: number, p: number) => (q <= 0 ? 0 : q >= 1 ? 1 : Math.pow(1 - Math.pow(1 - q, p), 1 / p));
  // Pegado a donde el escote llega al hombro, perfil en carpa (ver remera).
  const profP = (x: number, y: number) => lerp(1.06, P, sstep(0.012, 0.07, Math.hypot(x - N[0], y - N[1])));

  // --- Volumen -------------------------------------------------------------
  // Torso (t = 0 cintura … 1 hombro): el elástico ciñe, arriba la frisa abolsa.
  const dFront = keyCurve([[0, 0.071], [0.09, 0.074], [0.16, 0.089], [0.3, 0.091], [0.58, 0.1], [0.72, 0.106], [0.86, 0.09], [1, 0.064]]);
  const dBack = keyCurve([[0, 0.067], [0.09, 0.07], [0.16, 0.083], [0.35, 0.083], [0.68, 0.094], [0.86, 0.088], [1, 0.064]]);
  const dSleeve = keyCurve([[0, 0.058], [0.2, 0.053], [0.4, 0.045], [S_CUFF - 0.03, 0.041], [S_CUFF, 0.029], [SL_LEN, 0.028]]);
  /** Peso "manga" (0 torso … 1 manga). */
  const sleeveW = (a: number, y: number): number => {
    const armX = lerp(A[0], S[0], clamp((y - A[1]) / (S[1] - A[1]), 0, 1));
    const up = sstep(armX - 0.07, armX + 0.035, a);
    const below = 1 - sstep(A[1] - 0.03, A[1] + 0.04, y);
    return lerp(up, sstep(A[0] - 0.003, A[0] + 0.004, a), below);
  };

  // --- Pliegues ------------------------------------------------------------
  const pull = (vx: number, vy: number, deg: number, len: number, amp: number, w0: number, w1: number): number => {
    const ang = THREE.MathUtils.degToRad(deg);
    const along = vx * Math.cos(ang) + vy * Math.sin(ang);
    if (along <= 0) return 0;
    const r = Math.hypot(vx, vy);
    const perp = (-vx * Math.sin(ang) + vy * Math.cos(ang)) / (w0 + along * w1);
    return amp * (1 - 1.6 * perp * perp) * Math.exp(-perp * perp) * sstep(0.012, 0.06, r) * (1 - sstep(len * 0.45, len, r));
  };
  const folds = (x: number, y: number, back: boolean, sl: number, s: number, lat: number): number => {
    const seed = back ? 31 : 7;
    const a = Math.abs(x);
    const sx = x < 0 ? -1 : 1;
    const lop = sx > 0 ? 1 : 0.82; // un lado apenas distinto: la simetría perfecta delata el 3D
    let z = 0;
    if (sl < 1) {
      const cyPrint = back ? BACK.cy : FRONT.cy;
      // La zona de estampa queda más calma.
      const calm = sstep(0.1, 0.19, a) + (1 - sstep(-0.22, -0.12, y - cyPrint));
      const quiet = lerp(0.4, 1, clamp(calm, 0, 1));
      // Frisa: pliegues más anchos y blandos que un jersey.
      let t = fbm3(x / 0.25 + 3.1, y / 0.42, back ? 2.7 : 0.4, 3, seed) * 0.0085 * quiet;
      // Tirones desde la axila hacia el pecho / la cintura.
      const vx = a - (A[0] - 0.014);
      const vy = y - (A[1] + 0.014);
      const dirs = back ? [[200, 0.22, 0.006], [232, 0.3, 0.008], [262, 0.26, 0.006]] : [[196, 0.19, 0.005], [224, 0.29, 0.0074], [254, 0.27, 0.006], [152, 0.13, 0.0034]];
      for (const [deg, len, amp] of dirs) t += pull(vx, vy, deg + sx * (back ? 5 : -4), len, amp, 0.016, 0.11) * lop;
      // Caída a cada lado de la estampa: un valle blando con su lomo.
      const fall = sstep(0, 0.17, A[1] - 0.015 - y);
      if (fall > 0) {
        const xv = (back ? 0.162 : 0.176) + (sx > 0 ? 0 : 0.012) + 0.014 * Math.sin(y * 8.5 + seed) + 0.028 * sstep(A[1] - 0.2, A[1], y);
        const g = (c: number, w: number) => Math.exp(-(((a - c) / w) ** 2));
        t += (-0.0072 * g(xv, 0.03) + 0.004 * g(xv + 0.056, 0.032) + 0.0022 * g(xv - 0.055, 0.032)) * fall * lop;
      }
      // Sobre el elástico: la tela sobrante hace bolsa y frunces cortos.
      const bl = 1 - sstep(RIB_TOP + 0.02, RIB_TOP + 0.15, y);
      const ph = fbm3(x / 0.3, y / 0.5, 1.7, 2, seed + 3) * 2.4;
      t += Math.sin((x / (back ? 0.071 : 0.079)) * Math.PI * 2 + ph) * 0.0046 * bl * (0.5 + 0.5 * fbm3(x / 0.16, 0.3, 4.2, 2, seed + 9)) * sstep(-0.02, 0.06, CHEST - a);
      // Nada de esto sobre el acanalado (va tirante).
      z += t * (1 - sl) * sstep(RIB_TOP + 0.003, RIB_TOP + 0.05, y);
    }
    if (sl > 0) {
      const hw = halfAt(s);
      // Pliegues largos que cuelgan del hombro.
      let t = fbm3(s / 0.2 + (back ? 5 : 1), lat / 0.05, sx * 1.3, 2, seed + 21) * 0.0058;
      // Caída en diagonal: lomos largos que bajan girando alrededor del brazo.
      t += Math.sin((lat / 0.1 + s / 0.21) * Math.PI * 2 + sx + (back ? 2 : 0)) * 0.0034 * sstep(0.06, 0.2, s) * (1 - sstep(S_CUFF - 0.2, S_CUFF - 0.08, s));
      // Codo: quiebres en abanico desde la cara interna.
      const vs = s - SL_ELBOW;
      const vl = lat + hw * 0.92;
      const k = back ? 0.7 : 1;
      // Angostos y largos: con el ancho de antes se leían como abolladuras.
      t += pull(vs, vl, 58, 0.19, -0.0052 * k, 0.009, 0.085);
      t += pull(vs, vl, 88, 0.2, 0.0056 * k, 0.0095, 0.085);
      t += pull(vs, vl, 120, 0.19, -0.0046 * k, 0.009, 0.085);
      t += pull(vs - 0.06, vl, 96, 0.16, 0.0038 * k, 0.009, 0.085);
      // Tela apilada sobre el puño.
      const wig = 2.3 * fbm3(s / 0.09, lat / 0.05, sx * 2.1, 2, seed + 40); // fase bien revuelta: tres rollos parejos se leían como fuelle
      const amp = 0.6 + 0.55 * fbm3(s / 0.05, lat / 0.07, sx * 3.3, 2, seed + 44);
      t += Math.sin(bunchPhase(s, lat) + wig) * 0.0038 * amp * bunchEnv(s);
      z += t * sl * sstep(0.01, 0.1, s) * (1 - sstep(S_CUFF - 0.012, S_CUFF - 0.002, s));
    }
    return z;
  };

  const zAt = (x: number, y: number, back: boolean): number => {
    const a = Math.abs(x);
    const q = edgeQ(a, y);
    if (q <= 0) return 0;
    const sl = sleeveW(a, y);
    let s = 0;
    let lat = 0;
    if (sl > 0) {
      s = sleeveAt(a, y);
      lat = latOut;
    }
    const t = (y - HEM_Y) / LENGTH;
    const depth = lerp(back ? dBack(t) : dFront(t), dSleeve(s) * (back ? 0.94 : 1), sl);
    return depth * prof(q, profP(a, y)) + folds(x, y, back, sl, s, lat) * sstep(0, 0.3, q);
  };

  const armhole = quad(S, [lerp(S[0], A[0], 0.5) - 0.03, lerp(S[1], A[1], 0.6)], A, 40, false);
  const front = mirrorOutline(half(false));
  let maxX = 0;
  for (const p of front) maxX = Math.max(maxX, p[0]);

  return {
    front,
    back: mirrorOutline(half(true)),
    widthAt,
    hemYAt,
    neckY,
    zFront: (x, y) => zAt(x, y, false),
    zBack: (x, y) => -zAt(x, y, true),
    sleevePoint,
    halfAt,
    armhole,
    underside,
    // En metros y con holgura: donde la silueta curva (tela juntándose sobre
    // el puño) el remuestreo del contorno corre el borde más de 1 mm y, con
    // una tolerancia relativa al radio, quedaba un tajito abierto.
    onSeam: (x, y) => seamDist(Math.abs(x), y) < 0.003,
    maxX,
  };
}


/** `inflate` deja, en la franja entre los anillos del borde y la grilla,
 *  triángulos aguja de varios cm sobre los tramos rectos (ruedo). Con su
 *  relieve suave no se notan; con pliegues encima se ven como tajos. Acá se
 *  voltea la arista larga de cada aguja hasta que no quede ninguna. */
function fixSlivers(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position');
  const index = geo.getIndex();
  if (!index) return;
  const ix = Array.from(index.array as ArrayLike<number>);
  const nt = ix.length / 3;
  const X = (i: number) => pos.getX(i);
  const Y = (i: number) => pos.getY(i);
  const len = (a: number, b: number) => Math.hypot(X(a) - X(b), Y(a) - Y(b));
  const side = (a: number, b: number, c: number) => (X(b) - X(a)) * (Y(c) - Y(a)) - (X(c) - X(a)) * (Y(b) - Y(a));
  const angle = (o: number, a: number, b: number) => {
    const ux = X(a) - X(o);
    const uy = Y(a) - Y(o);
    const wx = X(b) - X(o);
    const wy = Y(b) - Y(o);
    return Math.atan2(Math.abs(ux * wy - uy * wx), ux * wx + uy * wy);
  };
  const MIN = 0.011; // sólo aristas más largas que ~1,6 celdas: los anillos del borde no se tocan
  const key = (a: number, b: number) => (a < b ? a * 1e6 + b : b * 1e6 + a);
  // Arista → sus (hasta) dos triángulos; se mantiene al voltear.
  const edges = new Map<number, [number, number]>();
  const link = (k: number, t: number) => {
    const e = edges.get(k);
    if (!e) edges.set(k, [t, -1]);
    else if (e[0] === -1) e[0] = t;
    else e[1] = t;
  };
  const relink = (k: number, from: number, to: number) => {
    const e = edges.get(k);
    if (!e) return;
    if (e[0] === from) e[0] = to;
    else if (e[1] === from) e[1] = to;
  };
  const queue: number[] = [];
  for (let t = 0; t < nt; t++) {
    let long = false;
    for (let k = 0; k < 3; k++) {
      const a = ix[t * 3 + k];
      const b = ix[t * 3 + ((k + 1) % 3)];
      link(key(a, b), t);
      if (len(a, b) >= MIN) long = true;
    }
    if (long) queue.push(t);
  }
  let budget = 40000;
  while (queue.length && budget-- > 0) {
    const t = queue.pop()!;
    // Rotar para que (p, q) sea la arista más larga.
    let best = 0;
    let L = 0;
    for (let k = 0; k < 3; k++) {
      const l = len(ix[t * 3 + k], ix[t * 3 + ((k + 1) % 3)]);
      if (l > L) {
        L = l;
        best = k;
      }
    }
    if (L < MIN) continue;
    const p = ix[t * 3 + best];
    const q = ix[t * 3 + ((best + 1) % 3)];
    const r = ix[t * 3 + ((best + 2) % 3)];
    const e = edges.get(key(p, q));
    if (!e) continue;
    const nb = e[0] === t ? e[1] : e[0];
    if (nb < 0) continue;
    const d = [ix[nb * 3], ix[nb * 3 + 1], ix[nb * 3 + 2]].find((v) => v !== p && v !== q);
    if (d === undefined) continue;
    // Criterio de Delaunay: voltear si los ángulos opuestos a la arista suman
    // más de 180° y el cuadrilátero es convexo.
    if (angle(r, p, q) + angle(d, p, q) < Math.PI + 0.02) continue;
    if (Math.abs(side(p, d, r)) < 1e-10 || Math.abs(side(d, q, r)) < 1e-10) continue;
    if (side(r, d, p) * side(r, d, q) >= 0) continue;
    // (p, q, r) + (q, p, d) → (p, d, r) + (d, q, r)
    ix[t * 3] = p;
    ix[t * 3 + 1] = d;
    ix[t * 3 + 2] = r;
    ix[nb * 3] = d;
    ix[nb * 3 + 1] = q;
    ix[nb * 3 + 2] = r;
    edges.delete(key(p, q));
    edges.set(key(d, r), [t, nb]);
    relink(key(p, d), nb, t);
    relink(key(q, r), t, nb);
    queue.push(t, nb);
  }
  geo.setIndex(ix);
}

// ------------------------------------------------------------- bandas ----

interface Frame {
  p: THREE.Vector3;
  w: THREE.Vector3; // a lo ancho de la banda, sobre la tela
  n: THREE.Vector3; // hacia afuera de la prenda
  s: number; // metros recorridos
  u: number; // parámetro del lazo
}

/** Estaciones equiespaciadas a lo largo de un lazo cerrado `pointAt(u, h)`
 *  (u en 0..1; h = cuánto se entra en la tela desde el borde). `dirAt`
 *  permite imponer la dirección de la banda (cuello) en vez de seguir la tela. */
function loopFrames(
  pointAt: (u: number, h: number) => THREE.Vector3,
  step: number,
  multipleOf: number,
  dirAt?: (p: THREE.Vector3) => THREE.Vector3,
): { frames: Frame[]; length: number } {
  const M = 900;
  const pts: THREE.Vector3[] = [];
  const acc: number[] = [0];
  for (let i = 0; i <= M; i++) {
    pts.push(pointAt((i % M) / M, 0));
    if (i) acc.push(acc[i - 1] + pts[i].distanceTo(pts[i - 1]));
  }
  const length = acc[M];
  // Cantidad entera de repeticiones del motivo (puntadas, canalé): cierra sin salto.
  const reps = Math.max(8, Math.round(length / multipleOf));
  const count = reps * Math.max(2, Math.round(multipleOf / step));
  const us: number[] = [];
  let j = 0;
  for (let i = 0; i < count; i++) {
    const d = (i / count) * length;
    while (j < M - 1 && acc[j + 1] < d) j++;
    us.push((j + (d - acc[j]) / Math.max(acc[j + 1] - acc[j], 1e-12)) / M);
  }
  const ps = us.map((u) => pointAt(u, 0));
  const frames: Frame[] = [];
  const eps = 0.004;
  for (let i = 0; i < count; i++) {
    const p = ps[i];
    const T = ps[(i + 1) % count].clone().sub(ps[(i + count - 1) % count]).normalize();
    const w0 = dirAt ? dirAt(p) : pointAt(us[i], eps).sub(p).normalize();
    const n = new THREE.Vector3().crossVectors(T, w0).normalize();
    const w = new THREE.Vector3().crossVectors(n, T).normalize();
    frames.push({ p, w, n, s: (i / count) * length, u: us[i] });
  }
  return { frames, length };
}

/** Banda lofteada: en cada estación la sección `[h, t]` (h a lo ancho, t
 *  hacia afuera) se apoya en el marco. Lazo cerrado a lo largo. */
function bandGeometry(
  frames: Frame[],
  section: (f: Frame) => Vec2[],
  closedSection: boolean,
  /** Si se pasa, la banda sigue la tela de verdad (no una regla recta). */
  surface?: (u: number, h: number) => THREE.Vector3,
): THREE.BufferGeometry {
  const n = frames.length;
  const first = section(frames[0]);
  const m = first.length;
  const cols = closedSection ? m + 1 : m;
  const pos = new Float32Array((n + 1) * cols * 3);
  const uv = new Float32Array((n + 1) * cols * 2);
  // La tela es suave a lo ancho de la banda: alcanza con evaluarla en tres
  // alturas por estación e interpolar (parábola) el resto de la sección.
  let hMax = 0;
  for (const [h] of first) hMax = Math.max(hMax, h);
  const hMid = hMax / 2;
  for (let i = 0; i <= n; i++) {
    const f = frames[i % n];
    const sec = i === 0 ? first : section(f);
    const s0 = surface ? surface(f.u, 0) : null;
    const s1 = surface ? surface(f.u, hMid) : null;
    const s2 = surface ? surface(f.u, hMax) : null;
    let v = 0;
    for (let j = 0; j < cols; j++) {
      const [h, t] = sec[j % m];
      if (j) v += Math.hypot(h - sec[j - 1][0], t - sec[j - 1][1]);
      const k = i * cols + j;
      if (s0 && s1 && s2) {
        const a = ((h - hMid) * (h - hMax)) / (hMid * hMax);
        const b = (h * (h - hMax)) / (hMid * (hMid - hMax));
        const c = (h * (h - hMid)) / (hMax * (hMax - hMid));
        pos[k * 3] = s0.x * a + s1.x * b + s2.x * c + f.n.x * t;
        pos[k * 3 + 1] = s0.y * a + s1.y * b + s2.y * c + f.n.y * t;
        pos[k * 3 + 2] = s0.z * a + s1.z * b + s2.z * c + f.n.z * t;
      } else {
        pos[k * 3] = f.p.x + f.w.x * h + f.n.x * t;
        pos[k * 3 + 1] = f.p.y + f.w.y * h + f.n.y * t;
        pos[k * 3 + 2] = f.p.z + f.w.z * h + f.n.z * t;
      }
      uv[k * 2] = i === n ? frames[n - 1].s * (n / (n - 1)) : f.s;
      uv[k * 2 + 1] = v;
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < cols - 1; j++) {
      const a = i * cols + j;
      const b = (i + 1) * cols + j;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(pos.length), 3));
  geo.setIndex(idx);
  recomputeNormals(geo);
  return geo;
}

const SHEEN = 0.6;
const KNIT = 34; // punto de la frisa por fuera
const STITCH = 0.003; // largo de puntada

/** Acanalado (cintura / puños): banda doble que da la vuelta por el borde,
 *  con el canalé en relieve y la costura de unión hundida arriba. */
function ribSection(H: number, pitch: number, T: number): (f: Frame) => Vec2[] {
  return (f) => {
    const k = 1 + 0.34 * Math.cos((f.s / pitch) * Math.PI * 2);
    const o = T * k;
    const i = -T * 0.8 * k;
    return [
      [H * 0.55, i],
      [H * 0.25, i],
      [0.0024, i],
      [0.0007, i * 0.7],
      [-0.0005, 0],
      [0.0007, o * 0.7],
      [0.0024, o],
      [H * 0.2, o * 1.06],
      [H * 0.4, o * 1.12],
      [H * 0.6, o * 1.12],
      [H * 0.8, o * 1.06],
      [H - 0.004, o],
      [H - 0.0014, o * 0.72],
      [H + 0.0003, T * 0.22],
      [H + 0.002, -0.0004],
    ];
  };
}

/** Doble pespunte (collareta) sobre la tela, junto a una costura. */
function coverSection(f: Frame): Vec2[] {
  const T = 0.0005;
  const hole = (0.5 + 0.5 * Math.cos((f.s / STITCH) * Math.PI * 2)) ** 2;
  const g = 0.0004 * (0.3 + 0.7 * hole);
  const row = (h: number): Vec2[] => [[h - 0.001, T], [h - 0.0005, T - g * 0.55], [h, T - g], [h + 0.0005, T - g * 0.55], [h + 0.001, T]];
  return [[-0.0006, 0.0002], [0.0008, T], ...row(0.0032), ...row(0.0082), [0.0104, T * 0.9], [0.0118, T * 0.35], [0.013, -0.0003]];
}

const RIB_NECK = 0.0034; // paso del canalé del cuello
const RIB_BAND = 0.005; // cintura y puños (2×2)

/** Ribete del cuello: banda doble de canalé, abombada. */
function collarSection(f: Frame): Vec2[] {
  const H = COLLAR_H;
  const rib = 1 + 0.2 * Math.cos((f.s / RIB_NECK) * Math.PI * 2);
  const hs = [0.0002, 0.0016, H * 0.2, H * 0.4, H * 0.6, H * 0.8, H - 0.0016, H - 0.0003];
  const end = (h: number) => (h < 0.001 || h > H - 0.001 ? 0.7 : 1);
  const outer: Vec2[] = hs.map((h) => [h, (0.0015 + 0.001 * Math.sin((Math.PI * h) / H)) * rib * end(h)]);
  const inner: Vec2[] = hs.map((h) => [h, -(0.0013 + 0.0005 * Math.sin((Math.PI * h) / H)) * rib * end(h)] as Vec2).reverse();
  return [...outer, [H + 0.0002, 0], ...inner, [-0.0004, 0]];
}

// ------------------------------------------------------------ producto ----

const FLEECE_SWATCHES = [
  '#aeb0b3', // gris melange
  '#ebe7dd', // crudo
  '#f3f2ee', // blanco
  '#17181b', // negro
  '#3a3d43', // gris topo
  '#1b2742', // azul marino
  '#2a52a0', // azul francia
  '#9fc1de', // celeste
  '#6a1b2a', // bordó
  '#b3232d', // rojo
  '#1f4a37', // verde inglés
  '#4e553a', // verde militar
  '#d6c4a2', // arena
  '#c9962e', // mostaza
  '#e7b7c2', // rosa
  '#bfa5d6', // lila
  '#5c4334', // chocolate
];

const darken = (hex: string, k: number): string => `#${new THREE.Color(hex).multiplyScalar(k).getHexString()}`;

function areas(): PrintArea[] {
  const guide = (label: string, wCm: number) => (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const cm = w / wCm;
    ctx.save();
    ctx.lineWidth = Math.max(1.5, w / 600);
    // Zona segura (1,5 cm) y eje de la prenda.
    ctx.strokeStyle = 'rgba(34, 211, 238, .85)';
    ctx.setLineDash([w / 60, w / 90]);
    ctx.strokeRect(1.5 * cm, 1.5 * cm, w - 3 * cm, h - 3 * cm);
    ctx.strokeStyle = 'rgba(34, 211, 238, .45)';
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(34, 211, 238, .9)';
    ctx.font = `${Math.round(w / 42)}px system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    ctx.fillText(label, 2 * cm, 2 * cm);
    ctx.restore();
  };
  const fCm = { w: FRONT.w * 100, h: FRONT.h * 100 };
  const bCm = { w: BACK.w * 100, h: BACK.h * 100 };
  const armpit = (a: { cy: number; h: number }): GuideLine[] => [{ id: 'armpit', label: 'Línea de axilas', axis: 'y', pos: (a.cy + a.h / 2 - ARMPIT_Y) / a.h }];
  // El "escudo" es el pecho izquierdo de quien lo usa: de frente, a la derecha.
  const front = placementsCm(fCm, [
    { id: 'crest', label: 'Escudo', x: 17.5, y: 3, w: 9, h: 9 },
    { id: 'crest-r', label: 'Escudo derecho', x: 3.5, y: 3, w: 9, h: 9 },
    { id: 'chest', label: 'Pecho centro', x: 5, y: 3, w: 20, h: 9 },
    { id: 'big', label: 'Estampa grande', x: 2, y: 3, w: 26, h: 30 },
  ]);
  const back = placementsCm(bCm, [
    { id: 'upper', label: 'Espalda alta', x: 3, y: 3, w: 24, h: 9 },
    { id: 'big', label: 'Espalda grande', x: 2, y: 3, w: 26, h: 33 },
  ]);
  const px = (a: { w: number; h: number }) => Math.round((2048 * a.w) / a.h);
  return [
    { id: 'front', label: 'Frente', width: px(FRONT), height: 2048, physicalCm: fCm, drawGuide: guide('Frente · 30 × 38 cm', fCm.w), placements: front, guides: armpit(FRONT) },
    { id: 'back', label: 'Espalda', width: px(BACK), height: 2048, physicalCm: bCm, drawGuide: guide('Espalda · 30 × 40 cm', bCm.w), placements: back, guides: armpit(BACK) },
  ];
}


/** Distancia a la que la caja de la prenda llena `fill` del cuadro 3:2
 *  (misma cuenta que hace el motor con las esquinas de la caja). El motor
 *  achica cualquier vista general que pase de 0,96: quedándose justo debajo
 *  la prenda sale lo más grande posible. */
function frameDistance(dir: THREE.Vector3, target: THREE.Vector3, box: THREE.Box3, fov: number, fill: number): number {
  const fwd = dir.clone().negate();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, fwd);
  const tan = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  const rel = new THREE.Vector3();
  let d = 2;
  for (let it = 0; it < 24; it++) {
    let c = 0;
    for (let i = 0; i < 8; i++) {
      rel.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(target).addScaledVector(dir, -d);
      const depth = Math.max(1e-4, rel.dot(fwd));
      c = Math.max(c, Math.abs(rel.dot(right)) / (depth * tan * 1.5), Math.abs(rel.dot(up)) / (depth * tan));
    }
    d *= c / fill;
  }
  return d;
}

function views(): CameraView[] {
  // Caja aproximada de la prenda (la real la mide el motor).
  const xm = makePattern().maxX + 0.004;
  const box = new THREE.Box3(new THREE.Vector3(-xm, HEM_Y - 0.008, -0.1), new THREE.Vector3(xm, TOP_Y + 0.016, 0.112));
  const target = new THREE.Vector3(0, -0.005, 0);
  // Tele corto: comprime la perspectiva como una foto de catálogo.
  const FOV = 24;
  const general = (id: string, label: string, x: number, y: number, z: number): CameraView => {
    const dir = new THREE.Vector3(x, y, z).normalize();
    const p = target.clone().addScaledVector(dir, frameDistance(dir, target, box, FOV, 0.86));
    return { id, label, position: [p.x, p.y, p.z], target: [target.x, target.y, target.z], fov: FOV };
  };
  return [
    general('front', 'Frente', 0, 0.03, 1),
    general('three-quarter', 'Tres cuartos', 0.6, 0.1, 1),
    general('back', 'Espalda', 0, 0.03, -1),
    { id: 'detail-chest', label: 'Detalle del pecho', position: [0.2, TOP_Y - 0.07, 0.74], target: [0.012, TOP_Y - 0.15, 0.06], fov: 32 },
    { id: 'detail-cuff', label: 'Detalle: puño y cintura', position: [0.6, -0.2, 0.62], target: [0.31, -0.275, 0.03], fov: 32 },
  ];
}

const def: ProductDef = {
  id: 'sweatshirt',
  name: 'Buzo cuello redondo',
  category: 'indumentaria',
  description: 'Buzo de frisa cuello redondo, sin capucha ni bolsillo. Frente de 30 × 38 cm y espalda de 30 × 40 cm.',
  order: 13,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M18 7 9.500 10.500C7.500 11.400 6.300 13 6 15L3 36.500l6 1L11.500 22V41h25V22L39 37.500l6-1L42 15c-.3-2-1.500-3.600-3.500-4.500L30 7c-1 2.800-3.200 4.200-6 4.200S19 9.800 18 7Z"/>' +
    '<path d="M11.500 36.500h25M4 32.600l5.800 1M44 32.600l-5.800 1" stroke-width="1.5"/>' +
    '<path d="m21.500 14 2.500 3.200 2.500-3.200" stroke-width="1.4"/></svg>',
  placement: 'floating',
  printAreas: areas(),
  options: [
    { id: 'color', label: 'Color de la frisa', type: 'color', default: '#aeb0b3', swatches: FLEECE_SWATCHES },
    {
      id: 'technique',
      label: 'Técnica de estampa',
      type: 'select',
      default: 'vinyl',
      choices: [
        { value: 'vinyl', label: 'DTF / vinilo' },
        { value: 'ink', label: 'Sublimado / DTG' },
      ],
    },
  ],
  views: views(),

  build(ctx) {
    const o = ctx.options;
    const pat = makePattern();
    let fabric = String(o.color ?? '#aeb0b3');
    const finishOf = (v: unknown): 'ink' | 'vinyl' => (v === 'ink' ? 'ink' : 'vinyl');
    const root = new THREE.Group();

    // --- Cuerpo: `inflate` como mallador, z analítica ------------------
    const meshOpts = { depth: 0.01, rim: 0.016, rimRings: 8, cell: 0.006, smooth: 0 };
    const mf = inflate(pat.front, meshOpts);
    const mb = inflate(pat.back, meshOpts);
    mf.back.dispose();
    mb.front.dispose();
    const front = mf.front;
    const back = mb.back;
    const setZ = (geo: THREE.BufferGeometry, zf: (x: number, y: number) => number) => {
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const edge = geo.getAttribute('edgeDist');
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        // El perfil sube vertical desde la costura: un vértice de borde que
        // el remuestreo corrió una décima de mm ya abriría un tajo. Los del
        // borde cerrado van a z = 0 exacto.
        pos.setZ(i, edge.getX(i) < 1e-6 && pat.onSeam(x, y) ? 0 : zf(x, y));
      }
      pos.needsUpdate = true;
    };
    fixSlivers(front);
    fixSlivers(back);
    setZ(front, pat.zFront);
    setZ(back, pat.zBack);
    recomputeNormals([front, back]);
    // Oclusión horneada en la axila: ahí la manga nace pegada al cuerpo y el
    // mapa de sombras deja pasar luz (un destello blanco en plena sombra).
    for (const g of [front, back]) {
      const pos = g.getAttribute('position');
      const col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const d = Math.hypot(Math.abs(pos.getX(i)) - (CHEST + 0.002), pos.getY(i) - (ARMPIT_Y - 0.014));
        col.fill(1 - 0.55 * Math.exp(-((d / 0.022) ** 2)), i * 3, i * 3 + 3);
      }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    for (const g of [front, back]) {
      g.computeBoundingBox();
      g.computeBoundingSphere();
    }
    setArtUvPlanar(front, { facing: '+z', center: [0, FRONT.cy, 0], width: FRONT.w, height: FRONT.h });
    setArtUvPlanar(back, { facing: '-z', center: [0, BACK.cy, 0], width: BACK.w, height: BACK.h });

    const printMat = (area: string, fin: 'ink' | 'vinyl') => {
      const m = ctx.kit.printable('fleece', ctx.art[area], { color: fabric, finish: fin, detailScale: KNIT });
      m.sheen *= SHEEN;
      m.vertexColors = true;
      return m;
    };
    let frontMat = printMat('front', finishOf(o.technique));
    let backMat = printMat('back', finishOf(o.technique));
    // El revés: mismas mallas vistas por dentro, sin estampa y más oscuras.
    const INNER = 0.58;
    const innerMat = ctx.kit.surface('fleece', { color: darken(fabric, INNER), side: THREE.BackSide, detailScale: KNIT });
    innerMat.polygonOffset = true;
    innerMat.polygonOffsetFactor = 1;
    innerMat.polygonOffsetUnits = 2;
    const trimMat = ctx.kit.surface('fleece', { color: fabric, detailScale: KNIT });
    // Acanalados: punto más fino que la frisa.
    const ribMat = ctx.kit.surface('fleece', { color: fabric, detailScale: 70 });
    // Fondo de la axila: material propio, bien oscuro (con el del kit la
    // pelusa lo encendía y la lengüeta se veía más clara que la tela).
    const WEB = 0.05; // lineal: ≈ 25 % en sRGB
    const webMat = new THREE.MeshBasicMaterial({ color: darken(fabric, WEB), side: THREE.DoubleSide });
    const paint = (mat: THREE.MeshPhysicalMaterial, hex: string) => {
      ctx.kit.setColor(mat, hex);
      // La pelusa del kit lava los tonos medios (un bordó sale rosado): se la
      // baja un poco para que el color quede más cerca del swatch.
      mat.sheen *= SHEEN;
    };
    paint(trimMat, fabric);
    paint(ribMat, fabric);
    paint(innerMat, darken(fabric, INNER));
    const frontMesh = new THREE.Mesh(front, frontMat);
    const backMesh = new THREE.Mesh(back, backMat);
    root.add(frontMesh, backMesh);
    const innerMeshes = [new THREE.Mesh(front, innerMat), new THREE.Mesh(back, innerMat)];
    root.add(...innerMeshes);

    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const seamMeshes: THREE.Mesh[] = [];

    // --- Elástico de la cintura ------------------------------------------
    const hemPoint = (u: number, h: number) => {
      const c = -Math.cos(u * Math.PI * 2);
      const y = pat.hemYAt(c, u >= 0.5) + h;
      const x = pat.widthAt(y) * c;
      return V(x, y, u < 0.5 ? pat.zFront(x, y) : pat.zBack(x, y));
    };
    const hem = loopFrames(hemPoint, RIB_BAND / 4, RIB_BAND);
    root.add(new THREE.Mesh(bandGeometry(hem.frames, ribSection(RIB_H, RIB_BAND, 0.0016), false, hemPoint), ribMat));

    // --- Puños ---------------------------------------------------------------
    const cuffPoint = (side: number) => (u: number, h: number) => {
      // Del lado izquierdo el lazo se recorre al revés (normal hacia afuera).
      const uu = side > 0 ? u : 1 - u;
      const s = SL_LEN - h;
      const [x, y] = pat.sleevePoint(s, -Math.cos(uu * Math.PI * 2) * pat.halfAt(s));
      return V(x * side, y, uu < 0.5 ? pat.zFront(x, y) : pat.zBack(x, y));
    };
    for (const side of [1, -1]) {
      const at = cuffPoint(side);
      const cuff = loopFrames(at, RIB_BAND / 4, RIB_BAND);
      root.add(new THREE.Mesh(bandGeometry(cuff.frames, ribSection(CUFF_H, RIB_BAND, 0.0015), false, at), ribMat));
    }

    // --- Ribete del cuello ------------------------------------------------
    const neckPoint = (u: number) => {
      const c = -Math.cos(u * Math.PI * 2);
      const x = NECK_W * c;
      const isBack = u >= 0.5;
      const y = pat.neckY(x, isBack);
      return V(x, y, isBack ? pat.zBack(x, y) : pat.zFront(x, y));
    };
    // Cono alrededor del eje del cuello: casi parado contra el pecho y la
    // nuca, volcado hacia adentro sobre los hombros.
    const zc = (pat.zFront(0, pat.neckY(0, false)) + pat.zBack(0, pat.neckY(0, true))) / 2;
    const neckDir = (p: THREE.Vector3) => {
      const rho = V(p.x, 0, p.z - zc).normalize();
      const lean = THREE.MathUtils.degToRad(lerp(rho.z > 0 ? 20 : 26, 52, rho.x * rho.x));
      return V(-rho.x * Math.sin(lean), Math.cos(lean), -rho.z * Math.sin(lean));
    };
    const neck = loopFrames(neckPoint, RIB_NECK / 4, RIB_NECK, neckDir);
    root.add(new THREE.Mesh(bandGeometry(neck.frames, collarSection, true), ribMat));

    // --- Collareta del escote: doble pespunte pegado a la costura del cuello.
    // Además tapa la rendija de la malla del cuerpo contra el ribete.
    const neckSeamPoint = (u: number, h: number) => {
      const uu = 1 - u; // al revés: acá h crece hacia la tela
      const c = -Math.cos(uu * Math.PI * 2);
      const x0 = NECK_W * c;
      const isBack = uu >= 0.5;
      const drop = isBack ? DROP_BACK : DROP_FRONT;
      const y0 = pat.neckY(x0, isBack);
      let gx = x0 / (NECK_W * NECK_W);
      let gy = (y0 - TOP_Y) / (drop * drop);
      const gl = Math.hypot(gx, gy) || 1;
      gx /= gl;
      gy = gy / gl - 0.29 * Math.abs(gx); // sobre el hombro, seguir su pendiente
      const l = Math.hypot(gx, gy) || 1;
      const x = x0 + (gx / l) * h;
      const y = y0 + (gy / l) * h;
      return V(x, y, isBack ? pat.zBack(x, y) : pat.zFront(x, y));
    };
    const neckSeam = loopFrames(neckSeamPoint, STITCH / 4, STITCH);
    root.add(new THREE.Mesh(bandGeometry(neckSeam.frames, coverSection, false, neckSeamPoint), trimMat));

    // --- Triángulo en V bajo el cuello (refuerzo clásico del buzo) -------
    {
      const vw = 0.024;
      const y0 = pat.neckY(0, false);
      const apexY = y0 - 0.05;
      const topY = (x: number) => pat.neckY(x, false) - 0.0125; // por debajo de la collareta
      const R = 10;
      const C = 10;
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      for (let j = 0; j <= R; j++) {
        const v = j / R;
        for (let i = 0; i <= C; i++) {
          const x = (i / C - 0.5) * 2 * vw * (1 - v);
          const y = lerp(topY(x), apexY, v);
          pos.push(x, y, pat.zFront(x, y) + 0.00035);
          uv.push(x, y);
        }
      }
      for (let j = 0; j < R; j++) {
        for (let i = 0; i < C; i++) {
          const a = j * (C + 1) + i;
          const b = a + C + 1;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const tri = new THREE.BufferGeometry();
      tri.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      tri.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      tri.setIndex(idx);
      tri.computeVertexNormals();
      root.add(new THREE.Mesh(tri, ribMat));
      for (const side of [1, -1]) {
        const pts: THREE.Vector3[] = [];
        for (let k = 0; k <= 18; k++) {
          const v = k / 18;
          const x = side * vw * (1 - v);
          const y = lerp(topY(x), apexY, v);
          pts.push(V(x, y, pat.zFront(x, y) + 0.0005));
        }
        root.add(new THREE.Mesh(tubeAlong(pts, { radius: 0.0016, radiusY: 0.00045, up: [0, 0, 1], tubularSegments: 40, radialSegments: 8, caps: false }), trimMat));
      }
    }

    // --- Costuras de sisa: un lomo blando que sigue la tela (no un cordón
    // apoyado: de costado se leía como una raya blanca dibujada) -----------
    for (const side of [1, -1]) {
      for (const isBack of [false, true]) {
        // Termina 4 cm antes de la axila: dentro del pliegue la cinta quedaba
        // de puente entre las dos paredes y brillaba como una astilla blanca.
        const line = pat.armhole.slice(3, -6);
        const W = 0.0034; // medio ancho del lomo
        const C = 8;
        const pos: number[] = [];
        const uv: number[] = [];
        const idx: number[] = [];
        line.forEach(([x, y], i) => {
          const a = line[Math.max(0, i - 1)];
          const b = line[Math.min(line.length - 1, i + 1)];
          const tl = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const nx = -(b[1] - a[1]) / tl;
          const ny = (b[0] - a[0]) / tl;
          // Se desvanece en las puntas: nace en el hombro y muere en la axila.
          const env = sstep(0, 0.16, i / (line.length - 1)) * (1 - sstep(0.8, 1, i / (line.length - 1)));
          for (let j = 0; j <= C; j++) {
            const h = (j / C - 0.5) * 2;
            const px = x + nx * h * W;
            const py = y + ny * h * W;
            const bump = 0.00015 + 0.00075 * env * (1 - h * h) ** 2;
            pos.push(px * side, py, isBack ? pat.zBack(px, py) - bump : pat.zFront(px, py) + bump);
            uv.push(px * side, py);
          }
        });
        // Orientación: la cara tiene que mirar hacia afuera de la prenda.
        const flip = side < 0 !== isBack;
        for (let i = 0; i < line.length - 1; i++) {
          for (let j = 0; j < C; j++) {
            const a = i * (C + 1) + j;
            const b = a + C + 1;
            if (flip) idx.push(a, a + 1, b, b, a + 1, b + 1);
            else idx.push(a, b, a + 1, b, b + 1, a + 1);
          }
        }
        const seam = new THREE.BufferGeometry();
        seam.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        seam.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        seam.setIndex(idx);
        seam.computeVertexNormals();
        const m = new THREE.Mesh(seam, trimMat);
        seamMeshes.push(m);
        root.add(m);
      }
    }

    // --- Fondo de la axila: donde la manga cuelga pegada al cuerpo la rendija
    // nace de ancho cero y contra un fondo claro se leía como un tajo blanco.
    // Una lengüeta de tela en el plano medio la cierra hasta que abre ~3 mm:
    // queda en sombra entre los dos volúmenes, como el pliegue real.
    for (const side of [1, -1]) {
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      let rows = 0;
      for (const [ux, uy] of pat.underside) {
        const bx = pat.widthAt(uy);
        if (rows > 1 && ux - bx > 0.0035) break;
        pos.push(bx * side, uy, 0, Math.max(bx, ux) * side, uy, 0);
        uv.push(bx * side, uy, ux * side, uy);
        rows++;
      }
      for (let i = 0; i < rows - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
      if (rows < 2) continue;
      const web = new THREE.BufferGeometry();
      web.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      web.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      web.setIndex(idx);
      web.computeVertexNormals();
      root.add(new THREE.Mesh(web, webMat));
    }

    // --- Etiqueta de talle, cosida por dentro en la nuca ------------------
    const lw = 0.03;
    const lh = 0.036;
    const ly0 = pat.neckY(0, true) + 0.004;
    const labelGeo = new THREE.PlaneGeometry(lw, lh, 8, 10);
    {
      const pos = labelGeo.getAttribute('position') as THREE.BufferAttribute;
      const uv = labelGeo.getAttribute('uv') as THREE.BufferAttribute;
      const art = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const down = 0.5 - pos.getY(i) / lh; // 0 arriba (cosida) … 1 abajo (suelta)
        const y = ly0 - down * lh;
        pos.setXYZ(i, x, y, pat.zBack(x, y) + 0.0014 + 0.0035 * down * down + 0.9 * x * x);
        art[i * 2] = uv.getX(i);
        art[i * 2 + 1] = uv.getY(i);
        uv.setXY(i, x, y);
      }
      labelGeo.setAttribute('artUv', new THREE.BufferAttribute(art, 2));
      labelGeo.computeVertexNormals();
    }
    const labelCanvas = document.createElement('canvas');
    labelCanvas.width = 224;
    labelCanvas.height = 272;
    {
      const g = labelCanvas.getContext('2d')!;
      g.fillStyle = '#20242a';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = '700 104px system-ui, sans-serif';
      g.fillText('L', 112, 112);
      g.font = '600 21px system-ui, sans-serif';
      g.fillText('FRISA DE ALGODÓN', 112, 196);
      g.fillRect(40, 222, 144, 3);
    }
    const labelTex = new THREE.CanvasTexture(labelCanvas);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    labelTex.anisotropy = 4;
    const labelMat = ctx.kit.printable('canvas', labelTex, { color: '#f3f1ea', finish: 'ink', detailScale: 90, side: THREE.DoubleSide });
    root.add(new THREE.Mesh(labelGeo, labelMat));
    setShadows(root);
    // El revés no proyecta sombra propia (es la misma malla que el derecho).
    for (const m of innerMeshes) m.castShadow = m.receiveShadow = false;
    // El lomo de la costura va a 0,15 mm de la tela: su sombra propia la mancharía.
    for (const m of seamMeshes) m.castShadow = false;

    return {
      object: root,
      setOption(id, value) {
        // Todo en vivo: el color repinta y la técnica sólo cambia el acabado.
        if (id === 'color') {
          fabric = String(value);
          for (const m of [frontMat, backMat, trimMat, ribMat]) paint(m, fabric);
          paint(innerMat, darken(fabric, INNER));
          webMat.color.set(darken(fabric, WEB));
        } else if (id === 'technique') {
          frontMat.dispose();
          backMat.dispose();
          frontMesh.material = frontMat = printMat('front', finishOf(value));
          backMesh.material = backMat = printMat('back', finishOf(value));
        } else return false;
        return true;
      },
      dispose: () => {
        disposeTree(root);
        labelTex.dispose();
      },
    };
  },
};

export default def;
