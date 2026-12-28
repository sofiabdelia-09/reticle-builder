// CUADERNO A5 (14,8 × 21 cm) — dos encuadernaciones:
//  · `wire`: anillado metálico doble (wire-o 3:1, 23 perforaciones reales en
//    tapas y bloque, dos aros por perforación).
//  · `hard`: tapa dura con lomo, canaleta de bisagra, elástico y señalador.
// Se modela ACOSTADO (tapa mirando a +Y, lomo en −X, cabeza de la hoja en −Z)
// y la pose «parado» lo gira entero. La zona `cover` es toda la tapa, a sangre.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, setArtUvPlanar, setShadows, setUvBox, splitByFacing } from '../geo';

type Opts = Record<string, OptionValue>;
type P2 = [number, number];

const W = 0.148;
const D = 0.21;

// --- anillado ---
const WIRE = {
  back: 0.0012, // cartón de contratapa
  block: 0.0085, // ~85 hojas
  front: 0.0009,
  pitch: 0.008467, // paso 3:1 (3 perforaciones por pulgada)
  count: 23,
  wireR: 0.00055, // alambre de Ø1,1 mm: el que lleva un aro de media pulgada
  loopOver: 0.0013, // cuánto asoma el aro por encima de la tapa (a eje del alambre)
  twin: 0.00115, // medio paso entre los dos alambres de una misma perforación
  holeZ: 0.004,
  cornerOut: 0.006,
  cornerIn: 0.0012,
};
const wireT = WIRE.back + WIRE.block + WIRE.front;
const loopR = wireT / 2 + WIRE.loopOver;
const loopX = -W / 2 + 0.0004; // eje de los aros
// La perforación abarca todo el arco del alambre dentro del cuaderno.
const holeX0 = loopX + 0.0032;
const holeX1 = loopX + loopR + WIRE.wireR + 0.0006;

// --- tapa dura ---
const HARD = {
  board: 0.0021,
  block: 0.0112,
  overhang: 0.003,
  arm: 0.0048, // cuánto del lomo dobla sobre cada tapa
  groove: 0.003, // canaleta de la bisagra
  spineR: 0.0036,
  corner: 0.007,
  bandW: 0.0075,
  bandT: 0.0007,
  bandInset: 0.0145, // eje del elástico desde el canto derecho
};
const hardT = HARD.board * 2 + HARD.block;

const isHard = (o: Opts): boolean => String(o.binding) === 'hard';
const isStanding = (o: Opts): boolean => String(o.pose) === 'standing';
const thicknessOf = (o: Opts): number => (isHard(o) ? hardT : wireT);

// ------------------------------------------------------------ geometría ----

/** Rectángulo con radio por esquina, antihorario en (x, y). Radios en orden
 *  [abajo-der, arriba-der, arriba-izq, abajo-izq]. */
function cornerRect(x0: number, x1: number, y0: number, y1: number, radii: [number, number, number, number], seg = 10): P2[] {
  const out: P2[] = [];
  const c: [number, number, number][] = [
    [x1, y0, -Math.PI / 2],
    [x1, y1, 0],
    [x0, y1, Math.PI / 2],
    [x0, y0, Math.PI],
  ];
  c.forEach(([x, y, a0], i) => {
    const r = radii[i];
    if (r <= 1e-7) {
      out.push([x, y]);
      return;
    }
    const cx = x + (i === 0 || i === 1 ? -r : r);
    const cy = y + (i === 0 || i === 3 ? r : -r);
    for (let s = 0; s <= seg; s++) {
      const a = a0 + (s / seg) * (Math.PI / 2);
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  });
  return out;
}

const toShape = (pts: P2[]): THREE.Shape => new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
const toPath = (pts: P2[]): THREE.Path => new THREE.Path(pts.map(([x, y]) => new THREE.Vector2(x, y)));

/** Normales suaves con ángulo de quiebre para una extrusión (eje Z): las
 *  tapas quedan planas (si no, los triángulos enormes del earcut arrastran
 *  el sombreado del bisel) y el resto se suaviza soldando por posición. */
function creaseNormals(geo: THREE.BufferGeometry, creaseDeg: number): void {
  const pos = geo.getAttribute('position');
  const tris = pos.count / 3;
  const fn: THREE.Vector3[] = [];
  const raw: THREE.Vector3[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let t = 0; t < tris; t++) {
    a.fromBufferAttribute(pos, t * 3);
    b.fromBufferAttribute(pos, t * 3 + 1);
    c.fromBufferAttribute(pos, t * 3 + 2);
    const n = b.clone().sub(a).cross(c.clone().sub(a)); // largo = 2 × área
    raw.push(n);
    fn.push(n.clone().normalize());
  }
  const key = (i: number) => `${Math.round(pos.getX(i) * 1e6)},${Math.round(pos.getY(i) * 1e6)},${Math.round(pos.getZ(i) * 1e6)}`;
  const isCap = (t: number) => Math.abs(fn[t].z) > 0.999;
  const at = new Map<string, number[]>();
  for (let i = 0; i < pos.count; i++) {
    const t = (i / 3) | 0;
    if (isCap(t)) continue;
    const k = key(i);
    const l = at.get(k);
    if (l) l.push(t);
    else at.set(k, [t]);
  }
  const cos = Math.cos(THREE.MathUtils.degToRad(creaseDeg));
  const nor = new Float32Array(pos.count * 3);
  const sum = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const t = (i / 3) | 0;
    sum.copy(fn[t]);
    if (!isCap(t)) {
      sum.set(0, 0, 0);
      for (const o of at.get(key(i)) ?? []) if (fn[o].dot(fn[t]) >= cos) sum.add(raw[o]);
      sum.normalize();
    }
    nor[i * 3] = sum.x;
    nor[i * 3 + 1] = sum.y;
    nor[i * 3 + 2] = sum.z;
  }
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
}

/** Extruye un contorno (con agujeros) con canto redondeado, sin agrandarlo. */
function extrude(shape: THREE.Shape, depth: number, bevel: number, bevelSegments = 3): THREE.BufferGeometry {
  const raw = new THREE.ExtrudeGeometry(shape, {
    depth: depth - bevel * 2,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments,
  });
  const geo = raw.index ? raw.toNonIndexed() : raw;
  if (geo !== raw) raw.dispose();
  geo.translate(0, 0, bevel);
  creaseNormals(geo, 50);
  return geo;
}

/** Cartón acostado: contorno en (x, y = −z), grosor hacia +Y desde `y0`. */
function board(shape: THREE.Shape, y0: number, thickness: number, bevel: number, bevelSegments = 3): THREE.BufferGeometry {
  const geo = extrude(shape, thickness, bevel, bevelSegments);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, y0, 0);
  return setUvBox(geo);
}

interface Builder {
  pos: number[];
  nor: number[];
  uv: number[];
  col: number[];
}

/** Pared vertical siguiendo un contorno cerrado (x, y = −z), en franjas
 *  horizontales con su propio tono y retiro: son las hojas vistas de canto. */
function wall(b: Builder, pts: P2[], rows: { y0: number; y1: number; inset: number; shade: number }[], inward = false): void {
  const n = pts.length;
  const en: P2[] = [];
  const len: number[] = [0];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const l = Math.hypot(dx, dy) || 1;
    en.push([dy / l, -dx / l]);
    len.push(len[i] + l);
  }
  // Normal del vértice visto desde el tramo `e`: suave salvo en esquinas vivas.
  const vn = (i: number, e: number): P2 => {
    const prev = en[(i - 1 + n) % n];
    const next = en[i % n];
    if (prev[0] * next[0] + prev[1] * next[1] < 0.75) return en[e];
    const x = prev[0] + next[0];
    const y = prev[1] + next[1];
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  const s = inward ? -1 : 1;
  for (const r of rows) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const na = vn(i, i);
      const nb = vn(j, i);
      const ax = pts[i][0] - na[0] * r.inset * s;
      const az = -(pts[i][1] - na[1] * r.inset * s);
      const bx = pts[j][0] - nb[0] * r.inset * s;
      const bz = -(pts[j][1] - nb[1] * r.inset * s);
      const v: [number, number, number, P2, number][] = [
        [ax, r.y0, az, na, len[i]],
        [bx, r.y0, bz, nb, len[i + 1]],
        [bx, r.y1, bz, nb, len[i + 1]],
        [ax, r.y1, az, na, len[i]],
      ];
      const order = inward ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3];
      for (const k of order) {
        const [x, y, z, nn, u] = v[k];
        b.pos.push(x, y, z);
        b.nor.push(nn[0] * s, 0, -nn[1] * s);
        b.uv.push(u, y);
        b.col.push(r.shade, r.shade, r.shade);
      }
    }
  }
}

function finish(b: Builder): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b.pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.nor), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b.uv), 2));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(b.col), 3));
  return g;
}

/** Aleatorio determinista: el cuaderno no cambia de aspecto al reconstruir. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Textura del canto de hojas: una línea por hoja, con la sombra entre
 *  pliegos cada tanto. Va en textura (y no en geometría) para que el mipmap
 *  la promedie: franjas de menos de un píxel titilan al girar. */
function pageEdgeTexture(sheets: number, seed: number): THREE.CanvasTexture {
  const rand = rng(seed);
  const cw = 256;
  const ch = 512;
  const cv = document.createElement('canvas');
  cv.width = cw;
  cv.height = ch;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, cw, ch);
  const step = ch / sheets;
  let nextSig = 4 + Math.floor(rand() * 6);
  for (let i = 0; i < sheets; i++) {
    const y = i * step;
    const tone = Math.round(255 * (0.9 + rand() * 0.1));
    g.fillStyle = `rgb(${tone},${tone},${tone})`;
    g.fillRect(0, y, cw, step + 1);
    // La rendija entre hojas: más marcada entre pliegos.
    const sig = i === nextSig;
    if (sig) nextSig += 7 + Math.floor(rand() * 7);
    const gap = sig ? 0.62 + rand() * 0.1 : 0.8 + rand() * 0.12;
    const t = Math.round(255 * gap);
    g.fillStyle = `rgb(${t},${t},${t})`;
    g.fillRect(0, y, cw, sig ? Math.max(1.5, step * 0.34) : Math.max(1, step * 0.2));
    // Hojas que asoman o se meten un pelo: tramos apenas más claros u oscuros.
    for (let k = 0; k < 2; k++) {
      const x = rand() * cw;
      const w = 70 + rand() * 150;
      g.fillStyle = rand() < 0.5 ? 'rgba(255,255,255,.12)' : 'rgba(0,0,0,.035)';
      g.fillRect(x, y + step * 0.3, w, step * 0.7);
      if (x + w > cw) g.fillRect(x - cw, y + step * 0.3, w, step * 0.7); // tesela en u
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Cinta plana (sección rectangular) a lo largo de una poligonal; el ancho
 *  va siempre en X. Para el elástico y el señalador. */
function ribbon(path: THREE.Vector3[], width: number, thickness: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const X = new THREE.Vector3(1, 0, 0);
  const hw = width / 2;
  const ht = thickness / 2;
  const frames = path.map((p, i) => {
    const t = path[Math.min(i + 1, path.length - 1)].clone().sub(path[Math.max(i - 1, 0)]).normalize();
    return { p, n: X.clone().cross(t).normalize() };
  });
  let s = 0;
  const tmp = new THREE.Vector3();
  const put = (f: { p: THREE.Vector3; n: THREE.Vector3 }, side: number, lift: number, normal: THREE.Vector3, u: number, v: number) => {
    tmp.copy(f.p).addScaledVector(X, side * hw).addScaledVector(f.n, lift * ht);
    pos.push(tmp.x, tmp.y, tmp.z);
    nor.push(normal.x, normal.y, normal.z);
    uv.push(u, v);
  };
  const neg = (v: THREE.Vector3) => v.clone().negate();
  for (let i = 0; i < frames.length - 1; i++) {
    const f = frames[i];
    const g = frames[i + 1];
    const s1 = s + f.p.distanceTo(g.p);
    // cara de afuera
    put(f, -1, 1, f.n, s, 0); put(f, 1, 1, f.n, s, width); put(g, 1, 1, g.n, s1, width);
    put(f, -1, 1, f.n, s, 0); put(g, 1, 1, g.n, s1, width); put(g, -1, 1, g.n, s1, 0);
    // cara de adentro
    put(f, -1, -1, neg(f.n), s, 0); put(g, 1, -1, neg(g.n), s1, width); put(f, 1, -1, neg(f.n), s, width);
    put(f, -1, -1, neg(f.n), s, 0); put(g, -1, -1, neg(g.n), s1, 0); put(g, 1, -1, neg(g.n), s1, width);
    // cantos
    put(f, 1, -1, X, s, 0); put(g, 1, -1, X, s1, 0); put(f, 1, 1, X, s, thickness);
    put(f, 1, 1, X, s, thickness); put(g, 1, -1, X, s1, 0); put(g, 1, 1, X, s1, thickness);
    const nx = neg(X);
    put(f, -1, -1, nx, s, 0); put(f, -1, 1, nx, s, thickness); put(g, -1, -1, nx, s1, 0);
    put(f, -1, 1, nx, s, thickness); put(g, -1, 1, nx, s1, thickness); put(g, -1, -1, nx, s1, 0);
    s = s1;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  return geo;
}

/** Poligonal (y, z) con las esquinas redondeadas, puesta en el plano x = `x`. */
function filletedYZ(pts: P2[], radius: number, x: number, seg = 8): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const v = (y: number, z: number) => new THREE.Vector3(x, y, z);
  pts.forEach(([y, z], i) => {
    if (i === 0 || i === pts.length - 1) {
      out.push(v(y, z));
      return;
    }
    const [py, pz] = pts[i - 1];
    const [ny, nz] = pts[i + 1];
    const d0 = new THREE.Vector2(py - y, pz - z);
    const d1 = new THREE.Vector2(ny - y, nz - z);
    const r = Math.min(radius, d0.length() / 2, d1.length() / 2);
    d0.normalize();
    d1.normalize();
    // Esquinas a 90°: el arco arranca y termina a `r` del vértice.
    const a = new THREE.Vector2(y, z).addScaledVector(d0, r);
    const e = new THREE.Vector2(y, z).addScaledVector(d1, r);
    const c = new THREE.Vector2(y, z).addScaledVector(d0, r).addScaledVector(d1, r);
    for (let s = 0; s <= seg; s++) {
      const t = (s / seg) * (Math.PI / 2);
      const p = c.clone().addScaledVector(a.clone().sub(c), Math.cos(t)).addScaledVector(e.clone().sub(c), Math.sin(t));
      out.push(v(p.x, p.y));
    }
  });
  return out;
}

// ---------------------------------------------------------- zona y vistas ----

const holeCentersZ = (): number[] => Array.from({ length: WIRE.count }, (_, i) => (i - (WIRE.count - 1) / 2) * WIRE.pitch);

function areasFor(o: Opts): PrintArea[] {
  const hard = isHard(o);
  const k = 2048 / D;
  return [
    {
      id: 'cover',
      label: 'Tapa',
      width: Math.round(W * k),
      height: 2048,
      physicalCm: { w: W * 100, h: D * 100 },
      drawGuide(ctx, w, h) {
        const mm = w / (W * 1000); // px por mm
        const lw = Math.max(1.5, w / 600);
        ctx.save();
        ctx.lineWidth = lw;
        ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
        // Borde real de la tapa (esquinas redondeadas del lado de afuera).
        const rOut = (hard ? HARD.corner : WIRE.cornerOut) * 1000 * mm;
        const rIn = (hard ? 0 : WIRE.cornerIn) * 1000 * mm;
        ctx.beginPath();
        ctx.roundRect(0, 0, w, h, [rIn, rOut, rOut, rIn]);
        ctx.stroke();
        let safeLeft: number;
        if (hard) {
          // Canaleta de la bisagra y elástico (tapan/deforman el arte).
          const g0 = HARD.arm * 1000 * mm;
          const g1 = (HARD.arm + HARD.groove) * 1000 * mm;
          ctx.fillStyle = 'rgba(34, 211, 238, .16)';
          ctx.fillRect(g0, 0, g1 - g0, h);
          const bx = w - (HARD.bandInset + HARD.bandW / 2) * 1000 * mm;
          ctx.fillStyle = 'rgba(255, 255, 255, .14)';
          ctx.fillRect(bx, 0, HARD.bandW * 1000 * mm, h);
          ctx.setLineDash([lw * 5, lw * 4]);
          ctx.strokeStyle = 'rgba(255, 255, 255, .75)';
          ctx.strokeRect(bx, 0, HARD.bandW * 1000 * mm, h);
          safeLeft = g1 + 4 * mm;
        } else {
          // Perforaciones del anillado.
          ctx.fillStyle = 'rgba(7, 11, 9, .55)';
          const x0 = (holeX0 + W / 2) * 1000 * mm;
          const hw = (holeX1 - holeX0) * 1000 * mm;
          const hh = WIRE.holeZ * 1000 * mm;
          for (const z of holeCentersZ()) {
            const y = (z + D / 2) * 1000 * mm - hh / 2;
            ctx.beginPath();
            ctx.roundRect(x0, y, hw, hh, 0.8 * mm);
            ctx.fill();
            ctx.stroke();
          }
          safeLeft = x0 + hw + 4 * mm;
        }
        // Zona segura.
        const m = 5 * mm;
        ctx.setLineDash([lw * 5, lw * 4]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .8)';
        ctx.strokeRect(safeLeft, m, w - m - safeLeft, h - m * 2);
        ctx.restore();
      },
    },
  ];
}

// Mitad del campo visual: fov 35° y aspecto de referencia 3:2.
const TAN_V = Math.tan(THREE.MathUtils.degToRad(35) / 2);
const TAN_H = TAN_V * 1.5;

function viewsFor(o: Opts): CameraView[] {
  const T = thicknessOf(o);
  const hard = isHard(o);
  const standing = isStanding(o);
  // Caja del producto ya ubicado (build centra el cuerpo en X/Z y lo apoya en
  // y = 0). Los aros asoman por el lomo y en alto; el señalador, por el pie.
  const ringD = (loopR + WIRE.wireR) * 2;
  const hx = (W + (hard ? 0 : loopR + WIRE.wireR - 0.0004)) / 2;
  const thick = hard ? T : ringD;
  const min = new THREE.Vector3(-hx, 0, standing ? -thick / 2 : -D / 2);
  const max = new THREE.Vector3(hx, standing ? D : thick, standing ? thick / 2 : D / 2 + (hard ? 0.034 : 0));
  /** Cámara mirando desde (az, el): centra la proyección de la caja en el
   *  cuadro y se acerca hasta que ocupa `fill`. Centrar importa: en
   *  perspectiva la esquina cercana pesa más y el producto quedaba chico y
   *  corrido. */
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const dir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
    const right = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
    const up = new THREE.Vector3().crossVectors(dir, right);
    const t = min.clone().add(max).multiplyScalar(0.5);
    const rel = new THREE.Vector3();
    let dist = 0.5;
    for (let it = 0; it < 12; it++) {
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (const x of [min.x, max.x])
        for (const y of [min.y, max.y])
          for (const z of [min.z, max.z]) {
            rel.set(x, y, z).sub(t);
            const depth = dist - rel.dot(dir);
            const sx = rel.dot(right) / (depth * TAN_H);
            const sy = rel.dot(up) / (depth * TAN_V);
            x0 = Math.min(x0, sx);
            x1 = Math.max(x1, sx);
            y0 = Math.min(y0, sy);
            y1 = Math.max(y1, sy);
          }
      t.addScaledVector(right, ((x0 + x1) / 2) * dist * TAN_H).addScaledVector(up, ((y0 + y1) / 2) * dist * TAN_V);
      dist *= Math.max((x1 - x0) / 2, (y1 - y0) / 2) / fill;
    }
    return { id, label, position: [t.x + dir.x * dist, t.y + dir.y * dist, t.z + dir.z * dist], target: [t.x, t.y, t.z] };
  };
  let detail: CameraView;
  if (standing) {
    detail = hard
      ? { id: 'detail', label: 'Detalle', position: [W / 2 + 0.05, 0.1, 0.2], target: [W / 2 - 0.03, 0.045, T / 2], fov: 30 }
      : { id: 'detail', label: 'Detalle', position: [-W / 2 - 0.05, D + 0.035, 0.13], target: [-W / 2 + 0.022, D - 0.032, 0], fov: 30 };
    return [orbit('three-quarter', 'Tres cuartos', -30, 10, 0.84), orbit('front', 'Frente', 0, 3, 0.84), orbit('edge', 'Canto', 62, 8, 0.84), detail];
  }
  detail = hard
    ? { id: 'detail', label: 'Detalle', position: [W / 2 + 0.03, T + 0.062, D / 2 + 0.085], target: [W / 2 - 0.024, T * 0.6, D / 2 - 0.02], fov: 30 }
    : { id: 'detail', label: 'Detalle', position: [-W / 2 - 0.04, T + 0.062, D / 2 + 0.07], target: [-W / 2 + 0.016, T * 0.6, D / 2 - 0.03], fov: 30 };
  return [orbit('three-quarter', 'Tres cuartos', -24, 50, 0.9), orbit('front', 'Frente', 0, 88, 0.86), orbit('edge', 'Canto', 38, 14, 0.9), detail];
}

const DEFAULTS: Opts = { binding: 'wire', pose: 'flat', finish: 'matte' };

// ------------------------------------------------------------- producto ----

const def: ProductDef = {
  id: 'notebook',
  name: 'Cuaderno',
  category: 'papeleria',
  description: 'Cuaderno A5 anillado o de tapa dura con elástico, con la tapa impresa a sangre.',
  order: 60,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M13 7h20a4 4 0 0 1 4 4v26a4 4 0 0 1-4 4H13z"/>' +
    '<path d="M9 13h7M9 19h7M9 25h7M9 31h7M9 37h7" stroke-width="2.2"/>' +
    '<path d="M22 16h9M22 21h6" stroke-width="1.6"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'binding',
      label: 'Encuadernación',
      type: 'select',
      default: 'wire',
      choices: [
        { value: 'wire', label: 'Anillado metálico' },
        { value: 'hard', label: 'Tapa dura con elástico' },
      ],
    },
    {
      id: 'pose',
      label: 'Posición',
      type: 'select',
      default: 'flat',
      choices: [
        { value: 'flat', label: 'Apoyado' },
        { value: 'standing', label: 'Parado' },
      ],
    },
    {
      id: 'finish',
      label: 'Acabado de la tapa',
      type: 'select',
      default: 'matte',
      choices: [
        { value: 'matte', label: 'Mate' },
        { value: 'gloss', label: 'Brillante' },
      ],
    },
    { id: 'coverColor', label: 'Color de la tapa', type: 'color', default: '#f4f1ea', swatches: ['#f4f1ea', '#17181b', '#b88e62', '#1f3a5f', '#7a1f2b', '#2f5d50', '#e9c46a', '#d8a7a0'] },
    { id: 'accentColor', label: 'Color del anillado / elástico', type: 'color', default: '#1b1c1f', swatches: ['#1b1c1f', '#c9ccd1', '#f2f2ee', '#c9a24b', '#e11d48', '#33ff88'] },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const hard = isHard(ctx.options);
    const standing = isStanding(ctx.options);
    const gloss = String(ctx.options.finish) === 'gloss';
    const coverColor = String(ctx.options.coverColor ?? '#f4f1ea');
    const accentColor = String(ctx.options.accentColor ?? '#1b1c1f');
    const T = thicknessOf(ctx.options);

    const kind = gloss ? 'glossy-paper' : 'matte-paper';
    const printed = ctx.kit.printable(kind, ctx.art.cover, { color: coverColor, finish: gloss ? 'gloss' : 'ink' });
    const coverMat = ctx.kit.surface(kind, { color: coverColor });
    // Tapa laminada: el grano del papel del kit a pleno parece cartulina de
    // acuarela en macro. Se deja apenas insinuado.
    for (const m of [printed, coverMat]) m.normalScale.setScalar(gloss ? 0.5 : 0.3);
    // Hojas: líneas de página por textura; el color de vértice sólo oscurece
    // el interior de las perforaciones.
    const paper = ctx.kit.surface('matte-paper', { color: '#f6f2e8' });
    paper.vertexColors = true;
    paper.normalScale.setScalar(0.25);
    const blockT = hard ? HARD.block : WIRE.block;
    const blockY0 = hard ? HARD.board : WIRE.back;
    const pages = pageEdgeTexture(Math.round(blockT / 0.000105), hard ? 11 : 7);
    pages.repeat.set(1 / 0.09, 1 / blockT);
    pages.offset.set(0, -blockY0 / blockT);
    paper.map = pages;
    const accents: THREE.MeshPhysicalMaterial[] = [];

    // Todo se arma acostado en `book`; la pose lo acomoda al final.
    const book = new THREE.Group();
    /** Agrega una pieza de tapa: lo que mira hacia arriba se imprime. */
    const addCover = (geo: THREE.BufferGeometry, print: boolean) => {
      if (!print) {
        book.add(new THREE.Mesh(geo, coverMat));
        return;
      }
      const parts = splitByFacing(geo, '+y', 0.2);
      geo.dispose();
      setArtUvPlanar(parts.facing, { facing: '+y', center: [0, 0, 0], width: W, height: D });
      // La proyección atraviesa la pieza: lo que mira hacia arriba pero está
      // en la mitad de abajo (la cara interna del lomo) no lleva arte.
      const ap = parts.facing.getAttribute('position');
      const au = parts.facing.getAttribute('artUv');
      for (let i = 0; i < ap.count; i++) if (ap.getY(i) < T / 2) au.setXY(i, -1, -1);
      book.add(new THREE.Mesh(parts.facing, printed), new THREE.Mesh(parts.rest, coverMat));
    };

    if (!hard) {
      // ---- anillado ----
      const radii: [number, number, number, number] = [WIRE.cornerOut, WIRE.cornerOut, WIRE.cornerIn, WIRE.cornerIn];
      const zs = holeCentersZ();
      const hole = (z: number, grow = 0): P2[] =>
        cornerRect(holeX0 - grow, holeX1 + grow, -z - WIRE.holeZ / 2 - grow, -z + WIRE.holeZ / 2 + grow, [0.0009, 0.0009, 0.0009, 0.0009], 4);
      const coverShape = () => {
        const s = toShape(cornerRect(-W / 2, W / 2, -D / 2, D / 2, radii));
        for (const z of zs) s.holes.push(toPath(hole(z)));
        return s;
      };
      addCover(board(coverShape(), 0, WIRE.back, 0.00025), false);
      addCover(board(coverShape(), WIRE.back + WIRE.block, WIRE.front, 0.0002), true);

      // Bloque de hojas: canto por franjas + paredes de las perforaciones
      // (oscurecidas: adentro casi no entra luz).
      const b: Builder = { pos: [], nor: [], uv: [], col: [] };
      const m = 0.0006;
      const blockRadii = radii.map((r) => Math.max(0, r - m)) as [number, number, number, number];
      wall(b, cornerRect(-W / 2 + m, W / 2 - m, -D / 2 + m, D / 2 - m, blockRadii), [{ y0: WIRE.back, y1: WIRE.back + WIRE.block, inset: 0, shade: 1 }]);
      for (const z of zs) wall(b, hole(z, 0.00005), [{ y0: WIRE.back, y1: WIRE.back + WIRE.block, inset: 0, shade: 0.42 }], true);
      book.add(new THREE.Mesh(finish(b), paper));

      // Aros: dos por perforación (wire-o), instanciados.
      const wire = ctx.kit.surface('metal', { color: accentColor, roughness: 0.3 });
      accents.push(wire);
      const torus = new THREE.TorusGeometry(loopR, WIRE.wireR, 12, 72);
      const rings = new THREE.InstancedMesh(torus, wire, zs.length * 2);
      const mtx = new THREE.Matrix4();
      zs.forEach((z, i) => {
        rings.setMatrixAt(i * 2, mtx.makeTranslation(loopX, T / 2, z - WIRE.twin));
        rings.setMatrixAt(i * 2 + 1, mtx.makeTranslation(loopX, T / 2, z + WIRE.twin));
      });
      rings.instanceMatrix.needsUpdate = true;
      book.add(rings);
    } else {
      // ---- tapa dura ----
      const xl = -W / 2;
      const xs = xl + HARD.arm; // fin del lomo
      const xb = xs + HARD.groove; // arranque del cartón
      const tb = HARD.board;
      const boardShape = () => toShape(cornerRect(xb, W / 2, -D / 2, D / 2, [HARD.corner, HARD.corner, 0, 0], 14));
      addCover(board(boardShape(), 0, tb, 0.0006, 4), false);
      addCover(board(boardShape(), T - tb, tb, 0.0006, 4), true);

      // Lomo + canaletas de bisagra en UNA sola sección en «C», extruida a lo
      // largo: la tela baja a la canaleta y muere contra el canto del cartón.
      // (Con la canaleta como pieza aparte, en cabeza y pie se leían tres
      // piezas con un escalón.)
      const r = HARD.spineR;
      const ri = Math.max(0.0004, r - tb);
      const dip = 0.0008; // hundimiento de la canaleta
      const xe = xb + 0.0005; // se mete apenas bajo el canto del cartón
      const sec: P2[] = [];
      const arc = (cx: number, cy: number, rad: number, a0: number, a1: number, seg = 12) => {
        for (let s = 0; s <= seg; s++) {
          const a = a0 + ((a1 - a0) * s) / seg;
          sec.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
        }
      };
      /** Profundidad de la canaleta: 0 en el lomo, `dip` contra el cartón. */
      const grooveAt = (x: number) => {
        const u = THREE.MathUtils.clamp((x - xs) / ((xb - xs) * 0.55), 0, 1);
        return dip * u * u * (3 - 2 * u);
      };
      const H = Math.PI / 2;
      const GS = 9;
      sec.push([xe, dip], [xe, tb]);
      arc(xl + tb + ri, tb + ri, ri, -H, -2 * H); // por adentro, subiendo
      arc(xl + tb + ri, T - tb - ri, ri, 2 * H, H);
      sec.push([xe, T - tb], [xe, T - dip]);
      for (let i = GS; i >= 0; i--) {
        const x = xs + ((xb - xs) * i) / GS;
        sec.push([x, T - grooveAt(x)]);
      }
      arc(xl + r, T - r, r, H, 2 * H); // por afuera, bajando
      arc(xl + r, r, r, 2 * H, 3 * H);
      for (let i = 0; i <= GS; i++) {
        const x = xs + ((xb - xs) * i) / GS;
        sec.push([x, grooveAt(x)]);
      }
      const spine = extrude(toShape(sec), D, 0.0004, 3);
      spine.translate(0, 0, -D / 2);
      addCover(setUvBox(spine), true);

      // Bloque de hojas, metido 3 mm respecto de las tapas.
      const b: Builder = { pos: [], nor: [], uv: [], col: [] };
      const o = HARD.overhang;
      const br = HARD.corner - o;
      wall(b, cornerRect(xl + tb + 0.0004, W / 2 - o, -D / 2 + o, D / 2 - o, [br, br, 0, 0]), [{ y0: tb, y1: T - tb, inset: 0, shade: 1 }]);
      book.add(new THREE.Mesh(finish(b), paper));

      // Cabezadas: el cordoncito que remata el lomo del bloque en cabeza y pie.
      const headband = ctx.kit.surface('canvas', { color: accentColor, detailScale: 160, roughness: 0.7 });
      accents.push(headband);
      for (const sg of [1, -1]) {
        const hb = new THREE.CylinderGeometry(0.0009, 0.0009, HARD.block - 0.0004, 10);
        hb.translate(xl + tb + 0.0011, T / 2, sg * (D / 2 - o - 0.0002));
        book.add(new THREE.Mesh(hb, headband));
      }

      // Elástico: tenso de canto a canto de las tapas. Acostado termina al
      // ras del piso; parado sigue unos mm sobre la contratapa, como el real
      // (entra por dos ojales).
      const band = ctx.kit.surface('canvas', { color: accentColor, detailScale: 90, roughness: 0.8 });
      accents.push(band);
      const off = HARD.bandT / 2 + 0.00008;
      const zf = D / 2 + off;
      const loop: P2[] = [
        [0.0001, zf],
        [T + off, zf],
        [T + off, -zf],
        [0.0001, -zf],
      ];
      if (standing) {
        loop[0] = [-off, zf];
        loop[3] = [-off, -zf];
        loop.unshift([-off, zf - 0.016]);
        loop.push([-off, -zf + 0.016]);
      }
      const bandX = W / 2 - HARD.bandInset;
      if (standing) {
        // Ojales: la ranura por donde el elástico entra a la contratapa.
        const slit = ctx.kit.surface('rubber', { color: '#0b0b0c' });
        for (const sg of [1, -1]) {
          const e = new THREE.BoxGeometry(HARD.bandW + 0.002, 0.0004, 0.0018);
          e.translate(bandX, -0.00012, sg * (zf - 0.016));
          book.add(new THREE.Mesh(setUvBox(e), slit));
        }
      }
      book.add(new THREE.Mesh(ribbon(filletedYZ(loop, 0.0011, bandX), HARD.bandW, HARD.bandT), band));

    }

    // ---- pose ----
    const root = new THREE.Group();
    const pose = new THREE.Group();
    pose.add(book);
    root.add(pose);
    if (standing) {
      // Tapa hacia +Z, cabeza de la hoja arriba, apoyado en el pie.
      pose.rotation.x = Math.PI / 2;
    } else if (!hard) {
      // Los aros son más altos que el cuaderno: apoya en ellos y en el canto
      // opuesto, así que queda apenas inclinado (como el de verdad).
      const drop = loopR + WIRE.wireR - T / 2;
      book.position.x = -W / 2;
      pose.position.x = W / 2;
      pose.rotation.z = -Math.atan2(drop, W / 2 - loopX);
    }
    // Apoyar en y = 0 y centrar en X/Z según lo que realmente ocupa.
    const box = new THREE.Box3().setFromObject(root);
    root.children[0].position.x -= (box.min.x + box.max.x) / 2;
    root.children[0].position.y -= box.min.y;
    root.children[0].position.z -= (box.min.z + box.max.z) / 2;

    // Señalador: sale entre las hojas por el pie y cae al piso. Se agrega
    // después de centrar para que no corra el cuaderno de su eje.
    if (hard && !standing) {
      const x = -0.012;
      const y = HARD.board + HARD.block * 0.56;
      const curve = new THREE.CatmullRomCurve3(
        [
          new THREE.Vector3(x, y, D / 2 - 0.012),
          new THREE.Vector3(x, y, D / 2 - 0.001),
          new THREE.Vector3(x + 0.0005, y - 0.0025, D / 2 + 0.005),
          new THREE.Vector3(x + 0.002, 0.0012, D / 2 + 0.012),
          new THREE.Vector3(x + 0.005, 0.0002, D / 2 + 0.022),
          new THREE.Vector3(x + 0.0075, 0.0002, D / 2 + 0.034),
        ],
        false,
        'centripetal',
      );
      const mark = ctx.kit.surface('canvas', { color: accentColor, detailScale: 120, roughness: 0.55 });
      accents.push(mark);
      book.add(new THREE.Mesh(ribbon(curve.getPoints(40), 0.006, 0.00025), mark));
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; encuadernación, pose y acabado reconstruyen.
        if (id === 'coverColor') {
          ctx.kit.setColor(printed, String(value));
          ctx.kit.setColor(coverMat, String(value));
        } else if (id === 'accentColor') {
          for (const m of accents) ctx.kit.setColor(m, String(value));
        } else return false;
        return true;
      },
      dispose: () => {
        disposeTree(root);
        pages.dispose(); // disposeTree no toca texturas, y ésta es propia
      },
    };
  },
};

export default def;
