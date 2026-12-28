// REMERA — manga corta, cuello redondo, look "maniquí invisible".
//
// No es un sándwich plano: el frente y la espalda son dos campos de altura
// z = Z(x, y) sobre el molde 2D de la prenda, cerrados sólo en las costuras
// (costados, hombros, bordes de manga) y ABIERTOS en cuello, ruedo y puños,
// así que se ve el interior como en una foto de catálogo. `inflate` de geo.ts
// se usa nada más que como mallador (anillos finos pegados al borde); la z la
// pone este archivo. Como Z es analítica, los detalles (dobladillos con doble
// pespunte, ribete acanalado, costuras de sisa) se apoyan exactos encima.

import * as THREE from 'three';
import type { CameraView, GuideLine, OptionValue, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, fbm3, inflate, mirrorOutline, recomputeNormals, setArtUvPlanar, setShadows, tubeAlong } from '../geo';
import type { Vec2 } from '../geo';

// ------------------------------------------------------------- molde ----

interface Fit {
  length: number; // largo desde el punto alto del hombro al ruedo (m)
  chest: number; // medio ancho a la altura de la axila
  hem: number; // medio ancho en el ruedo
  waistDip: number; // cuánto entra el costado a media altura
  neckW: number; // medio ancho del escote (línea de costura del cuello)
  dropFront: number; // caída del escote adelante / atrás
  dropBack: number;
  shoulderX: number; // x de la punta del hombro
  shoulderSlope: number; // grados
  armpitDrop: number; // de la punta del hombro a la axila, en vertical
  sleeveAngle: number; // grados bajo la horizontal
  sleeveLen: number; // largo del borde superior de la manga
  cuff: number; // ancho de la boca de manga
  depth: number; // multiplicador del volumen del torso
  sleeveDepth: number;
  printY: number; // centro de la zona de estampa (frente / espalda)
  printYBack: number;
}

const FITS: Record<string, Fit> = {
  regular: {
    length: 0.73,
    chest: 0.238,
    hem: 0.237,
    waistDip: 0.006,
    neckW: 0.1,
    dropFront: 0.104,
    dropBack: 0.03,
    shoulderX: 0.232,
    shoulderSlope: 15,
    armpitDrop: 0.215,
    sleeveAngle: 43,
    sleeveLen: 0.22,
    cuff: 0.158,
    depth: 1.16,
    sleeveDepth: 0.046,
    printY: 0.012,
    printYBack: 0.04,
  },
  oversize: {
    length: 0.77,
    chest: 0.287,
    hem: 0.289,
    waistDip: 0.003,
    neckW: 0.102,
    dropFront: 0.104,
    dropBack: 0.03,
    shoulderX: 0.287,
    shoulderSlope: 18,
    armpitDrop: 0.235,
    sleeveAngle: 47,
    sleeveLen: 0.235,
    cuff: 0.176,
    depth: 1.22,
    sleeveDepth: 0.05,
    printY: 0.03,
    printYBack: 0.06,
  },
};

const fitOf = (o: Record<string, OptionValue>): Fit => FITS[String(o.fit)] ?? FITS.regular;

const PRINT_W = 0.3;
const PRINT_H = 0.4;
const HEM_BAND = 0.021; // alto del dobladillo
const COLLAR_H = 0.021; // ancho del ribete del cuello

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

interface Pattern {
  fit: Fit;
  hemY: number;
  topY: number;
  front: Vec2[]; // contornos completos (antihorario)
  back: Vec2[];
  /** Medio ancho del cuerpo a esa altura (interpola la misma tabla del contorno). */
  widthAt(y: number): number;
  /** y del ruedo en x normalizada (−1…1): cae apenas al centro, más adelante. */
  hemYAt(xn: number, back: boolean): number;
  neckY(x: number, back: boolean): number;
  /** z del frente (≥ 0) y de la espalda (≤ 0). */
  zFront(x: number, y: number): number;
  zBack(x: number, y: number): number;
  armpit: Vec2;
  shoulder: Vec2;
  cuffTop: Vec2;
  cuffBottom: Vec2;
  sleeveUp: Vec2; // dirección de la manga, del puño hacia el hombro
  sleeveAcross: Vec2; // del borde de abajo al de arriba de la boca
  /** Curva de la costura de sisa (del hombro a la axila). */
  armhole: Vec2[];
}

function makePattern(fit: Fit): Pattern {
  const hemY = -fit.length / 2;
  const topY = fit.length / 2;
  const N: Vec2 = [fit.neckW, topY];
  const S: Vec2 = [fit.shoulderX, topY - (fit.shoulderX - fit.neckW) * Math.tan(THREE.MathUtils.degToRad(fit.shoulderSlope))];
  const A: Vec2 = [fit.chest, S[1] - fit.armpitDrop];
  const th = THREE.MathUtils.degToRad(fit.sleeveAngle);
  const ax: Vec2 = [Math.cos(th), -Math.sin(th)]; // del hombro al puño
  const out: Vec2 = [Math.sin(th), Math.cos(th)]; // perpendicular, hacia arriba-afuera
  const CT: Vec2 = [S[0] + ax[0] * fit.sleeveLen, S[1] + ax[1] * fit.sleeveLen];
  const CB: Vec2 = [CT[0] - out[0] * fit.cuff, CT[1] - out[1] * fit.cuff];

  // Costado: tabla (y, medio ancho). Es la verdad tanto para el contorno
  // como para `widthAt`, así los dobladillos caen exactos sobre el borde.
  const SIDE_N = 40;
  const side: Vec2[] = [];
  for (let i = 0; i <= SIDE_N; i++) {
    const t = i / SIDE_N;
    // Entalle mínimo + un vaivén leve: un costado recto como regla delata el 3D.
    side.push([lerp(fit.hem, fit.chest, t) - fit.waistDip * Math.sin(Math.PI * t) ** 2 + 0.0022 * Math.sin(t * 9.4 + 0.6) * Math.sin(Math.PI * t), lerp(hemY, A[1], t)]);
  }
  const widthAt = (y: number) => {
    const f = clamp((y - hemY) / (A[1] - hemY), 0, 1) * SIDE_N;
    const i = Math.min(SIDE_N - 1, Math.floor(f));
    return lerp(side[i][0], side[i + 1][0], f - i);
  };

  // Manga: borde de abajo (apenas cóncavo) y de arriba (apenas combado).
  // Los últimos 3 cm de cada borde son rectos para que el dobladillo del
  // puño siga el borde sin error.
  const tail = 0.03;
  const under0: Vec2 = [CB[0] - ax[0] * tail, CB[1] - ax[1] * tail];
  const underMid: Vec2 = [lerp(A[0], under0[0], 0.5) - out[0] * 0.004, lerp(A[1], under0[1], 0.5) - out[1] * 0.004];
  const underside: Vec2[] = [A, ...quad(A, underMid, under0, 10), CB];
  const top0: Vec2 = [CT[0] - ax[0] * tail, CT[1] - ax[1] * tail];
  // Hombro → manga con la esquina redondeada (la tela no quiebra en punta).
  const sh: Vec2 = [(N[0] - S[0]) / Math.hypot(N[0] - S[0], N[1] - S[1]), (N[1] - S[1]) / Math.hypot(N[0] - S[0], N[1] - S[1])];
  const r1 = 0.034;
  const r2 = 0.044;
  const S1: Vec2 = [S[0] + ax[0] * r2, S[1] + ax[1] * r2];
  const S2: Vec2 = [S[0] + sh[0] * r1, S[1] + sh[1] * r1];
  const topMid: Vec2 = [lerp(S1[0], top0[0], 0.5) + out[0] * 0.005, lerp(S1[1], top0[1], 0.5) + out[1] * 0.005];
  // De la boca de manga hacia el cuello.
  const sleeveTop: Vec2[] = [CT, top0, ...quad(top0, topMid, S1, 10), ...quad(S1, S, S2, 8)];
  const shoulderLine: Vec2[] = [];
  for (let i = 1; i <= 8; i++) shoulderLine.push([lerp(S2[0], N[0], i / 8), lerp(S2[1], N[1], i / 8)]);

  // Ruedo: no es una regla; cuelga unos mm al centro (más adelante, donde
  // empuja el pecho). Frente y espalda sólo coinciden en la costura lateral.
  const hemYAt = (xn: number, back: boolean) => hemY - (back ? 0.004 : 0.009) * (1 - Math.min(1, xn * xn)) ** 1.5;
  const hemLine = (back: boolean): Vec2[] => {
    const pts: Vec2[] = [];
    const n = 28;
    for (let i = 0; i < n; i++) pts.push([(fit.hem * i) / n, hemYAt(i / n, back)]);
    return pts;
  };

  const neckY = (x: number, back: boolean) => {
    const p = back ? 2 : 2.12;
    const drop = back ? fit.dropBack : fit.dropFront;
    return topY - drop * Math.pow(Math.max(0, 1 - Math.pow(Math.min(1, Math.abs(x) / fit.neckW), p)), 1 / p);
  };
  const neckline = (back: boolean): Vec2[] => {
    const pts: Vec2[] = [];
    const n = 36;
    for (let i = 1; i <= n; i++) {
      const x = fit.neckW * Math.cos((i / n) * (Math.PI / 2));
      pts.push([i === n ? 0 : x, neckY(x, back)]);
    }
    return pts;
  };
  const half = (back: boolean): Vec2[] => [...hemLine(back), ...side, ...underside.slice(1), ...sleeveTop, ...shoulderLine, ...neckline(back)];

  // Bordes CERRADOS (costuras) con su radio de redondeo: la superficie llega
  // a z = 0 sobre ellos con perfil de superelipse de ese radio.
  //   grupo 0: costado · 1: manga por abajo · 2: manga por arriba + hombro
  const segs: number[] = []; // ax, ay, bx, by, ra, rb, grupo
  const addRun = (pts: Vec2[], group: number, rAt: (i: number, n: number) => number) => {
    for (let i = 0; i < pts.length - 1; i++) segs.push(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], rAt(i, pts.length - 1), rAt(i + 1, pts.length - 1), group);
  };
  const rSide = fit.chest * 0.62;
  const rArm = Math.hypot(S[0] - A[0], S[1] - A[1]) * 0.5;
  const rCuff = fit.cuff * 0.5;
  addRun(side, 0, () => rSide);
  addRun(underside, 1, (i, n) => lerp(rArm, rCuff, i / n));
  const topRun = [...sleeveTop, ...shoulderLine];
  const nSleeve = sleeveTop.length - 8;
  addRun(topRun, 2, (i, n) => (i <= nSleeve ? lerp(rCuff, rArm * 0.92, i / nSleeve) : lerp(rArm * 0.92, 0.1, sstep(0, 1, (i - nSleeve) / (n - nSleeve)))));

  const P = 2.3;
  const q3 = [0, 0, 0];
  /** Distancia normalizada (dist / radio) al borde cerrado más cercano, con
   *  mínimo suave entre grupos para que no quede cresta en la bisectriz. */
  const edgeQ = (x: number, y: number): number => {
    x = Math.abs(x);
    q3[0] = q3[1] = q3[2] = 9;
    for (let s = 0; s < segs.length; s += 7) {
      const dx = segs[s + 2] - segs[s];
      const dy = segs[s + 3] - segs[s + 1];
      const t = clamp(((x - segs[s]) * dx + (y - segs[s + 1]) * dy) / (dx * dx + dy * dy), 0, 1);
      const d = Math.hypot(x - (segs[s] + dx * t), y - (segs[s + 1] + dy * t)) / lerp(segs[s + 4], segs[s + 5], t);
      const g = segs[s + 6];
      if (d < q3[g]) q3[g] = d;
    }
    const smin = (a: number, b: number, k: number) => {
      const h = Math.max(k - Math.abs(a - b), 0) / k;
      return Math.min(a, b) - h * h * k * 0.25;
    };
    const m = Math.min(q3[0], q3[1], q3[2]);
    return m < 1e-7 ? 0 : Math.max(0, smin(smin(q3[0], q3[1], 0.12), q3[2], 0.3));
  };
  // Perfil de superelipse. Pegado al punto donde el escote llega al hombro
  // el exponente baja a ~1 (cresta en carpa): con el perfil redondo la z
  // sube como una raíz a lo largo del borde abierto y la malla, más gruesa,
  // no lo sigue: quedaba una rendija contra el ribete.
  const prof = (q: number, p: number) => (q <= 0 ? 0 : q >= 1 ? 1 : Math.pow(1 - Math.pow(1 - q, p), 1 / p));
  const profP = (x: number, y: number) => lerp(1.06, P, sstep(0.012, 0.07, Math.hypot(Math.abs(x) - N[0], y - N[1])));

  // Volumen del torso (t = 0 ruedo … 1 hombro): pecho adelante, omóplatos atrás.
  const dFront = keyCurve([[0, 0.07], [0.3, 0.076], [0.58, 0.092], [0.72, 0.098], [0.86, 0.084], [1, 0.06]]);
  const dBack = keyCurve([[0, 0.064], [0.35, 0.068], [0.68, 0.088], [0.86, 0.084], [1, 0.062]]);
  const depthAt = (x: number, y: number, back: boolean): number => {
    const a = Math.abs(x);
    const t = (y - hemY) / fit.length;
    const torso = (back ? dBack(t) : dFront(t)) * fit.depth;
    // Peso "manga": pasando la sisa manda el tubo de la manga.
    const armX = lerp(A[0], S[0], clamp((y - A[1]) / (S[1] - A[1]), 0, 1));
    let sl = sstep(armX - 0.07, armX + 0.035, a);
    sl *= 1 - (1 - sstep(A[1] - 0.02, A[1] + 0.05, y)) * (1 - sstep(A[0] - 0.004, A[0] + 0.014, a));
    return lerp(torso, fit.sleeveDepth, sl);
  };

  // Pliegues: caída general, tirones desde la axila y ondas del ruedo. Todo
  // en z y apagado sobre las costuras para que el borde siga cerrado.
  const folds = (x: number, y: number, back: boolean): number => {
    const seed = back ? 31 : 7;
    const a = Math.abs(x);
    const sx = x < 0 ? -1 : 1;
    const lower = 1 - sstep(hemY + 0.04, hemY + 0.4, y);
    const sleeve = sstep(A[0] - 0.005, A[0] + 0.045, a);
    // La zona de estampa queda más calma (un estampado arrugado se ve mal).
    const calm = sstep(0.09, 0.18, a) + (1 - sstep(-0.21, -0.1, y - (back ? fit.printYBack : fit.printY)));
    const quiet = lerp(0.42, 1, clamp(calm, 0, 1));
    let z = fbm3(x / 0.19 + 3.1, y / 0.36, back ? 2.7 : 0.4, 3, seed) * 0.0076 * lerp(0.6, 1, lower) * quiet * (1 - sleeve);
    // Tirones diagonales desde la axila hacia el pecho / la cintura.
    const ox = A[0] - 0.012;
    const oy = A[1] + 0.012;
    const vx = a - ox;
    const vy = y - oy;
    const r = Math.hypot(vx, vy);
    const dirs = back ? [[200, 0.2, 0.0056], [232, 0.27, 0.0074], [262, 0.23, 0.0054]] : [[196, 0.19, 0.0058], [224, 0.28, 0.0082], [254, 0.25, 0.0062], [152, 0.13, 0.0038]];
    for (const [deg, len, amp] of dirs) {
      const ang = THREE.MathUtils.degToRad(deg + sx * (back ? 5 : -4));
      const along = vx * Math.cos(ang) + vy * Math.sin(ang);
      if (along <= 0) continue;
      const perp = (-vx * Math.sin(ang) + vy * Math.cos(ang)) / (0.011 + along * 0.085);
      const e = Math.exp(-perp * perp);
      z += amp * (1 - 1.6 * perp * perp) * e * sstep(0.012, 0.06, r) * (1 - sstep(len * 0.45, len, r)) * (sx > 0 ? 1 : 0.8);
    }
    // Ondas verticales que nacen a media altura y se abren hacia el ruedo.
    const ph = fbm3(x / 0.3, y / 0.5, 1.7, 2, seed + 3) * 2.6;
    const wave = Math.sin((x / (back ? 0.124 : 0.139)) * Math.PI * 2 + ph + (back ? 1.1 : 0.2));
    z += wave * 0.0076 * Math.pow(1 - sstep(hemY + 0.04, hemY + 0.5, y), 1.5) * (0.55 + 0.45 * fbm3(x / 0.16, 0.3, 4.2, 2, seed + 9)) * sstep(-0.02, 0.05, fit.chest - a);
    // Caída desde el pecho: un valle blando a cada lado de la estampa (con su
    // lomo al lado) que baja hasta el ruedo. Es lo que más "viste" la prenda.
    const fall = sstep(0, 0.17, A[1] - 0.015 - y) * lerp(1, 0.55, sstep(hemY + 0.12, hemY, y));
    if (fall > 0) {
      const xv = (back ? 0.158 : 0.172) + (sx > 0 ? 0 : 0.011) + 0.013 * Math.sin(y * 8.5 + seed) + 0.03 * sstep(A[1] - 0.2, A[1], y);
      const g = (c: number, w: number) => Math.exp(-(((a - c) / w) ** 2));
      z += (-0.0066 * g(xv, 0.027) + 0.0036 * g(xv + 0.052, 0.03) + 0.002 * g(xv - 0.05, 0.03)) * fall * (sx > 0 ? 1 : 0.82);
    }
    // Manga: pliegues largos que cuelgan del hombro.
    if (sleeve > 0) {
      const lx = a - S[0];
      const ly = y - S[1];
      const along = lx * ax[0] + ly * ax[1];
      const across = lx * out[0] + ly * out[1];
      z += fbm3(along / 0.16 + (back ? 5 : 1), across / 0.05, sx * 1.3, 2, seed + 21) * 0.0056 * sleeve;
    }
    return z;
  };

  const zAt = (x: number, y: number, back: boolean): number => {
    const q = edgeQ(x, y);
    if (q <= 0) return 0;
    return depthAt(x, y, back) * prof(q, profP(x, y)) + folds(x, y, back) * sstep(0, 0.3, q);
  };

  // Sisa: del hombro a la axila, entrando un poco hacia el pecho.
  const armhole = quad(S, [lerp(S[0], A[0], 0.5) - 0.034, lerp(S[1], A[1], 0.62)], A, 40, false);

  return {
    fit,
    hemY,
    topY,
    front: mirrorOutline(half(false)),
    back: mirrorOutline(half(true)),
    widthAt,
    hemYAt,
    neckY,
    zFront: (x, y) => zAt(x, y, false),
    zBack: (x, y) => -zAt(x, y, true),
    armpit: A,
    shoulder: S,
    cuffTop: CT,
    cuffBottom: CB,
    sleeveUp: [-ax[0], -ax[1]],
    sleeveAcross: out,
    armhole,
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

const STITCH = 0.0028; // largo de puntada

/** Sección del dobladillo: tela doblada hacia adentro (se ve el canto con
 *  espesor) y dos pespuntes paralelos hundidos, con el relieve de cada puntada. */
function hemSection(f: Frame): Vec2[] {
  const H = HEM_BAND;
  const T = 0.00085;
  const hole = (0.5 + 0.5 * Math.cos((f.s / STITCH) * Math.PI * 2)) ** 2;
  const g = 0.00042 * (0.3 + 0.7 * hole);
  const row = (h: number): Vec2[] => [[h - 0.001, T], [h - 0.0005, T - g * 0.55], [h, T - g], [h + 0.0005, T - g * 0.55], [h + 0.001, T]];
  return [
    [H + 0.0012, 0.0003],
    [H, -T * 0.8],
    [H * 0.5, -T],
    [0.0012, -T],
    [0.0003, -T * 0.72],
    [-0.0004, 0],
    [0.0003, T * 0.72],
    [0.0012, T],
    [H * 0.3, T],
    ...row(H - 0.0088),
    ...row(H - 0.0036),
    [H - 0.0012, T],
    [H - 0.0003, T * 0.6],
    [H + 0.0012, -0.0004],
  ];
}

/** Sección del pespunte del escote (sólo la cara de afuera). */
function neckSeamSection(f: Frame): Vec2[] {
  const T = 0.00045;
  const hole = (0.5 + 0.5 * Math.cos((f.s / STITCH) * Math.PI * 2)) ** 2;
  const g = 0.00034 * (0.3 + 0.7 * hole);
  const h = 0.0034;
  return [[-0.0006, 0.0002], [0.0008, T], [h - 0.001, T], [h - 0.0005, T - g * 0.55], [h, T - g], [h + 0.0005, T - g * 0.55], [h + 0.001, T], [0.0062, T * 0.9], [0.0078, T * 0.35], [0.009, -0.0003]];
}

const KNIT = 44; // jersey fino: columnas de ~1,1 mm
const RIB = 0.003; // paso del canalé

/** Sección del ribete del cuello: banda doble, apenas abombada, con canalé. */
function collarSection(f: Frame): Vec2[] {
  const H = COLLAR_H;
  const rib = 1 + 0.15 * Math.cos((f.s / RIB) * Math.PI * 2);
  const hs = [0.0002, 0.0014, H * 0.2, H * 0.4, H * 0.6, H * 0.8, H - 0.0014, H - 0.0003];
  const outer: Vec2[] = hs.map((h) => [h, (0.00115 + 0.0007 * Math.sin((Math.PI * h) / H)) * rib * (h < 0.001 || h > H - 0.001 ? 0.7 : 1)]);
  const inner: Vec2[] = hs.map((h) => [h, -(0.00105 + 0.0004 * Math.sin((Math.PI * h) / H)) * rib * (h < 0.001 || h > H - 0.001 ? 0.7 : 1)] as Vec2).reverse();
  return [...outer, [H + 0.0002, 0], ...inner, [-0.0004, 0]];
}

// ------------------------------------------------------------ producto ----

const FABRIC_SWATCHES = [
  '#ecebe7', // blanco
  '#ece4d2', // natural / crudo
  '#18181a', // negro
  '#3b3e44', // gris plomo
  '#a3a6aa', // gris
  '#1c2740', // azul marino
  '#2452a6', // azul francia
  '#9cc3e2', // celeste
  '#b3202c', // rojo
  '#6b1a2b', // bordó
  '#1f4a36', // verde inglés
  '#4d5438', // verde militar
  '#d8c7a4', // arena
  '#d9a21f', // mostaza
  '#e5632a', // naranja
  '#f0b6c6', // rosa
  '#5b3b8c', // violeta
  '#5c4233', // chocolate
];

/** En telas oscuras el sheen del kit las agrisa y, con la luz cálida del
 *  estudio, un negro sale marrón: se lo baja según la luminancia y se lo
 *  enfría un poco, como la pelusa de un algodón negro de verdad. */
function tuneSheen(mat: THREE.MeshPhysicalMaterial, hex: string): void {
  const c = new THREE.Color(hex);
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; // lineal
  const dark = 1 - sstep(0.01, 0.2, lum);
  mat.sheen = lerp(0.55, 0.34, dark);
  mat.sheenColor.lerp(new THREE.Color(0.2, 0.225, 0.27), dark * 0.85);
}

const darken = (hex: string, k: number): string => `#${new THREE.Color(hex).multiplyScalar(k).getHexString()}`;

function areas(): PrintArea[] {
  const guide = (label: string) => (ctx: CanvasRenderingContext2D, w: number, h: number) => {
    const cm = w / (PRINT_W * 100);
    ctx.save();
    ctx.lineWidth = Math.max(1.5, w / 600);
    // Zona segura (1,5 cm) y eje central.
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
  const cmArea = { w: 30, h: 40 };
  // Altura de axilas: debajo de esta línea el estampado ya cae sobre la panza.
  const guides: GuideLine[] = [
    { id: 'armpit', label: 'Línea de axilas', axis: 'y', pos: 13 / 40 },
  ];
  // Medidas habituales de estampado. El "izquierdo" es el de quien la usa:
  // de frente queda a la derecha.
  const front = placementsCm(cmArea, [
    { id: 'crest', label: 'Escudo', x: 17.5, y: 3, w: 9, h: 9 },
    { id: 'crest-r', label: 'Escudo derecho', x: 3.5, y: 3, w: 9, h: 9 },
    { id: 'chest', label: 'Pecho centro', x: 5, y: 3, w: 20, h: 9 },
    { id: 'big', label: 'Estampa grande', x: 2, y: 3, w: 26, h: 30 },
    { id: 'hem', label: 'Ruedo', x: 17.5, y: 32, w: 9, h: 6 },
  ]);
  const back = placementsCm(cmArea, [
    { id: 'nape', label: 'Nuca', x: 11, y: 1.5, w: 8, h: 4 },
    { id: 'upper', label: 'Espalda alta', x: 3, y: 3, w: 24, h: 9 },
    { id: 'big', label: 'Espalda grande', x: 2, y: 3, w: 26, h: 33 },
  ]);
  return [
    { id: 'front', label: 'Frente', width: 1536, height: 2048, physicalCm: cmArea, drawGuide: guide('Frente · 30 × 40 cm'), placements: front, guides },
    { id: 'back', label: 'Espalda', width: 1536, height: 2048, physicalCm: cmArea, drawGuide: guide('Espalda · 30 × 40 cm'), placements: back, guides },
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

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const f = fitOf(o);
  // Caja aproximada de la prenda (la real la mide el motor).
  const xm = f.shoulderX + Math.cos(THREE.MathUtils.degToRad(f.sleeveAngle)) * f.sleeveLen + 0.004;
  const box = new THREE.Box3(new THREE.Vector3(-xm, -f.length / 2 - 0.011, -0.088 * f.depth - 0.012), new THREE.Vector3(xm, f.length / 2 + 0.015, 0.098 * f.depth + 0.014));
  const target = new THREE.Vector3(0, -0.022, 0);
  // Tele corto (24°): comprime la perspectiva como una foto de catálogo y
  // deja ver la prenda más grande en el cuadro que un gran angular.
  const FOV = 24;
  const general = (id: string, label: string, x: number, y: number, z: number): CameraView => {
    const dir = new THREE.Vector3(x, y, z).normalize();
    const p = target.clone().addScaledVector(dir, frameDistance(dir, target, box, FOV, 0.835));
    return { id, label, position: [p.x, p.y, p.z], target: [target.x, target.y, target.z], fov: FOV };
  };
  return [
    general('front', 'Frente', 0, 0.03, 1),
    general('three-quarter', 'Tres cuartos', 0.6, 0.1, 1),
    general('back', 'Espalda', 0, 0.03, -1),
    { id: 'detail-chest', label: 'Detalle del pecho', position: [0.21, f.length / 2 - 0.085, 0.72], target: [0.015, f.length / 2 - 0.155, 0.06], fov: 32 },
  ];
}

const DEFAULTS: Record<string, OptionValue> = { fit: 'regular' };

const def: ProductDef = {
  id: 'tshirt',
  name: 'Remera',
  category: 'indumentaria',
  description: 'Remera de algodón manga corta, cuello redondo. Frente y espalda de 30 × 40 cm.',
  order: 10,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M17 7 5 13l4 9 5-2v21h20V20l5 2 4-9-12-6c-1 3.4-3.6 5-7 5s-6-1.600-7-5Z"/>' +
    '<path d="M19 22h10v9H19z" stroke-dasharray="2.2 2.6" stroke-width="1.4"/></svg>',
  placement: 'floating',
  printAreas: areas(),
  options: [
    { id: 'color', label: 'Color de la tela', type: 'color', default: '#ecebe7', swatches: FABRIC_SWATCHES },
    { id: 'ringer', label: 'Cuello a contraste', type: 'toggle', default: false },
    { id: 'collarColor', label: 'Color del cuello', type: 'color', default: '#18181a', swatches: FABRIC_SWATCHES },
    {
      id: 'fit',
      label: 'Calce',
      type: 'select',
      default: 'regular',
      choices: [
        { value: 'regular', label: 'Regular' },
        { value: 'oversize', label: 'Oversize' },
      ],
    },
    {
      id: 'technique',
      label: 'Técnica de estampa',
      type: 'select',
      default: 'dtf',
      choices: [
        { value: 'dtf', label: 'DTF / vinilo' },
        { value: 'dtg', label: 'Sublimado / DTG' },
      ],
    },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const o = ctx.options;
    const fit = fitOf(o);
    const pat = makePattern(fit);
    let fabric = String(o.color ?? '#ecebe7');
    let ringer = o.ringer === true;
    let collarColor = String(o.collarColor ?? '#18181a');
    const finish = o.technique === 'dtg' ? 'ink' : 'vinyl';
    const root = new THREE.Group();

    // --- Cuerpo: `inflate` como mallador, z analítica ------------------
    const meshOpts = { depth: 0.01, rim: 0.016, rimRings: 8, cell: 0.0068, smooth: 0 };
    const mf = inflate(pat.front, meshOpts);
    const mb = inflate(pat.back, meshOpts);
    mf.back.dispose();
    mb.front.dispose();
    const front = mf.front;
    const back = mb.back;
    const setZ = (geo: THREE.BufferGeometry, zf: (x: number, y: number) => number) => {
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) pos.setZ(i, zf(pos.getX(i), pos.getY(i)));
      pos.needsUpdate = true;
    };
    fixSlivers(front);
    fixSlivers(back);
    setZ(front, pat.zFront);
    setZ(back, pat.zBack);
    recomputeNormals([front, back]);
    front.computeBoundingBox();
    front.computeBoundingSphere();
    back.computeBoundingBox();
    back.computeBoundingSphere();
    setArtUvPlanar(front, { facing: '+z', center: [0, fit.printY, 0], width: PRINT_W, height: PRINT_H });
    setArtUvPlanar(back, { facing: '-z', center: [0, fit.printYBack, 0], width: PRINT_W, height: PRINT_H });

    const printMat = (area: string, fin: 'ink' | 'vinyl') => {
      const m = ctx.kit.printable('cotton', ctx.art[area], { color: fabric, finish: fin, detailScale: KNIT });
      tuneSheen(m, fabric);
      return m;
    };
    let frontMat = printMat('front', finish);
    let backMat = printMat('back', finish);
    // El revés: mismas mallas vistas por dentro, sin estampa y más oscuras
    // (adentro casi no entra luz y no hay oclusión ambiental que lo resuelva).
    const INNER = 0.6;
    const innerMat = ctx.kit.surface('cotton', { color: darken(fabric, INNER), side: THREE.BackSide, detailScale: KNIT });
    // En las costuras derecho y revés coinciden: el revés va un pelo atrás.
    innerMat.polygonOffset = true;
    innerMat.polygonOffsetFactor = 1;
    innerMat.polygonOffsetUnits = 2;
    const trimMat = ctx.kit.surface('cotton', { color: fabric, detailScale: KNIT });
    const collarMat = ctx.kit.surface('cotton', { color: ringer ? collarColor : fabric, detailScale: 60 });
    const paint = (mat: THREE.MeshPhysicalMaterial, hex: string) => {
      ctx.kit.setColor(mat, hex);
      tuneSheen(mat, hex);
    };
    paint(trimMat, fabric);
    paint(innerMat, darken(fabric, INNER));
    paint(collarMat, ringer ? collarColor : fabric);
    const frontMesh = new THREE.Mesh(front, frontMat);
    const backMesh = new THREE.Mesh(back, backMat);
    root.add(frontMesh, backMesh);
    const innerMeshes = [new THREE.Mesh(front, innerMat), new THREE.Mesh(back, innerMat)];
    root.add(...innerMeshes);

    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

    // --- Dobladillo del ruedo -----------------------------------------
    const hemPoint = (u: number, h: number) => {
      const c = -Math.cos(u * Math.PI * 2);
      const x = pat.widthAt(pat.hemY + h) * c;
      const y = pat.hemYAt(c, u >= 0.5) + h;
      return V(x, y, u < 0.5 ? pat.zFront(x, y) : pat.zBack(x, y));
    };
    const hem = loopFrames(hemPoint, STITCH / 4, STITCH);
    root.add(new THREE.Mesh(bandGeometry(hem.frames, hemSection, false, hemPoint), trimMat));

    // --- Dobladillos de manga -------------------------------------------
    const cm: Vec2 = [(pat.cuffTop[0] + pat.cuffBottom[0]) / 2, (pat.cuffTop[1] + pat.cuffBottom[1]) / 2];
    const cuffPoint = (side: number) => (u: number, h: number) => {
      // Del lado izquierdo el lazo se recorre al revés para que la normal
      // siga apuntando hacia afuera.
      const uu = side > 0 ? u : 1 - u;
      const c = -Math.cos(uu * Math.PI * 2) * (fit.cuff / 2);
      const x = cm[0] + pat.sleeveAcross[0] * c + pat.sleeveUp[0] * h;
      const y = cm[1] + pat.sleeveAcross[1] * c + pat.sleeveUp[1] * h;
      return V(x * side, y, uu < 0.5 ? pat.zFront(x, y) : pat.zBack(x, y));
    };
    for (const side of [1, -1]) {
      const at = cuffPoint(side);
      const cuff = loopFrames(at, STITCH / 4, STITCH);
      root.add(new THREE.Mesh(bandGeometry(cuff.frames, hemSection, false, at), trimMat));
    }

    // --- Ribete del cuello ------------------------------------------------
    const neckPoint = (u: number) => {
      const c = -Math.cos(u * Math.PI * 2);
      const x = fit.neckW * c;
      const isBack = u >= 0.5;
      const y = pat.neckY(x, isBack);
      return V(x, y, isBack ? pat.zBack(x, y) : pat.zFront(x, y));
    };
    // El ribete es un cono alrededor del eje del cuello: casi parado contra
    // el pecho y la nuca, bien volcado hacia adentro sobre los hombros.
    const zc = (pat.zFront(0, pat.neckY(0, false)) + pat.zBack(0, pat.neckY(0, true))) / 2;
    const neckDir = (p: THREE.Vector3) => {
      const rho = V(p.x, 0, p.z - zc).normalize();
      const sideW = rho.x * rho.x;
      const lean = THREE.MathUtils.degToRad(lerp(rho.z > 0 ? 20 : 26, 52, sideW));
      return V(-rho.x * Math.sin(lean), Math.cos(lean), -rho.z * Math.sin(lean));
    };
    const neck = loopFrames(neckPoint, RIB / 4, RIB, neckDir);
    root.add(new THREE.Mesh(bandGeometry(neck.frames, collarSection, true), collarMat));

    // --- Pespunte del escote: 9 mm de tela "exacta" pegada a la costura del
    // cuello, apenas levantada y con su fila de puntadas. Además tapa la
    // rendija que deja la malla del cuerpo (más gruesa) contra el ribete
    // justo donde el escote llega al hombro.
    const neckSeamPoint = (u: number, h: number) => {
      const uu = 1 - u; // al revés: acá h crece hacia la tela, no hacia el hueco
      const c = -Math.cos(uu * Math.PI * 2);
      const x0 = fit.neckW * c;
      const isBack = uu >= 0.5;
      const drop = isBack ? fit.dropBack : fit.dropFront;
      const y0 = pat.neckY(x0, isBack);
      let gx = x0 / (fit.neckW * fit.neckW);
      let gy = (y0 - pat.topY) / (drop * drop);
      const gl = Math.hypot(gx, gy) || 1;
      gx /= gl;
      gy = gy / gl - 0.31 * Math.abs(gx); // sobre el hombro, seguir su pendiente
      const l = Math.hypot(gx, gy) || 1;
      const x = x0 + (gx / l) * h;
      const y = y0 + (gy / l) * h;
      return V(x, y, isBack ? pat.zBack(x, y) : pat.zFront(x, y));
    };
    const neckSeam = loopFrames(neckSeamPoint, STITCH / 4, STITCH);
    root.add(new THREE.Mesh(bandGeometry(neckSeam.frames, neckSeamSection, false, neckSeamPoint), trimMat));

    // --- Costuras de sisa: un cordón chato apoyado sobre la tela ---------
    for (const side of [1, -1]) {
      for (const isBack of [false, true]) {
        const pts = pat.armhole.slice(2, -2).map(([x, y]) => V(x * side, y, isBack ? pat.zBack(x, y) - 0.0002 : pat.zFront(x, y) + 0.0002));
        const seam = tubeAlong(pts, { radius: 0.0017, radiusY: 0.00042, up: [0, 0, 1], tubularSegments: 90, radialSegments: 8, caps: false });
        root.add(new THREE.Mesh(seam, trimMat));
      }
    }

    // --- Etiqueta de talle, cosida por dentro en la nuca ------------------
    const lw = 0.028;
    const lh = 0.034;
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
        // Cuelga apenas despegada de la tela y se comba un poco.
        pos.setXYZ(i, x, y, pat.zBack(x, y) + 0.0012 + 0.0035 * down * down + 0.9 * x * x);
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
      g.fillText(fit === FITS.oversize ? 'XL' : 'L', 112, 112);
      g.font = '600 21px system-ui, sans-serif';
      g.fillText('100% ALGODÓN', 112, 196);
      g.fillRect(40, 222, 144, 3);
    }
    const labelTex = new THREE.CanvasTexture(labelCanvas);
    labelTex.colorSpace = THREE.SRGBColorSpace;
    labelTex.anisotropy = 4;
    const labelMat = ctx.kit.printable('canvas', labelTex, { color: '#f3f1ea', finish: 'ink', detailScale: 90, side: THREE.DoubleSide });
    const labelMesh = new THREE.Mesh(labelGeo, labelMat);
    root.add(labelMesh);

    setShadows(root);
    // El revés no proyecta sombra propia (es la misma malla que el derecho).
    for (const m of innerMeshes) m.castShadow = m.receiveShadow = false;

    return {
      object: root,
      setOption(id, value) {
        // Colores y técnica en vivo; el calce cambia la geometría y reconstruye.
        if (id === 'color') {
          fabric = String(value);
          paint(frontMat, fabric);
          paint(backMat, fabric);
          paint(trimMat, fabric);
          paint(innerMat, darken(fabric, INNER));
          if (!ringer) paint(collarMat, fabric);
        } else if (id === 'collarColor') {
          collarColor = String(value);
          if (ringer) paint(collarMat, collarColor);
        } else if (id === 'ringer') {
          ringer = value === true;
          paint(collarMat, ringer ? collarColor : fabric);
        } else if (id === 'technique') {
          // Sólo cambia el acabado de la tinta: materiales nuevos, misma malla.
          const fin = value === 'dtg' ? 'ink' : 'vinyl';
          frontMat.dispose();
          backMat.dispose();
          frontMesh.material = frontMat = printMat('front', fin);
          backMesh.material = backMat = printMat('back', fin);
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
