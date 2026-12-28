// LAPTOP — notebook genérica de aluminio (sin marcas), 14" con pantalla 16:10.
//
// Base unibody con el teclado en un pozo fresado (teclas instanciadas por
// tamaño), trackpad, patas de goma y un rebaje trasero donde vive el barril
// de la bisagra; tapa fina con vidrio negro de borde a borde y la pantalla
// emisiva. Dos zonas: `screen` (pantalla) y `lid` (dorso de la tapa, para
// logo / sticker; arranca vacía). La tapa cuelga de
// un grupo que gira sobre el eje de la bisagra, así el ángulo se cambia en
// vivo. Frente (+Z) = donde se sienta el usuario.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, filletProfile, lathe, mergeGeometries, roundedBox, roundedPlate, roundedRectOutline, setArtUvPlanar, setShadows, setUvBox } from '../geo';
import type { Vec2, Vec3 } from '../geo';

// ------------------------------------------------------------- medidas ----

const W = 0.3126; // ancho del equipo
const SCREEN_W = 0.302; // área activa 16:10
const SCREEN_H = 0.18875;
const CHIN = 0.0138; // marco inferior de la tapa
const BASE_T = 0.0108; // espesor de la base
const FOOT_H = 0.0012; // lo que levantan las patas
const DECK_Y = FOOT_H + BASE_T;
const LID_T = 0.0038;
const GLASS_T = 0.0004;
const RIM = 0.0012; // aro de aluminio que rodea el vidrio
const CORNER = 0.0115;
// Bisagra: eje apenas sobre la cubierta; la tapa arranca un poco más arriba
// para que sus puntas no toquen la base en ningún ángulo.
const HINGE_R = 0.0048;
const HINGE_INSET = 0.0056; // del borde trasero al eje
const LID_Y0 = 0.0034; // del eje al canto inferior de la tapa
const LID_BACK = -0.0026; // z local del dorso de la tapa (el eje está en z = 0)
const BARREL_MARGIN = 0.029; // de cada costado al barril
const CUT_DEPTH = HINGE_INSET + HINGE_R + 0.0011;
// Teclado: unidad de tecla y separación.
const U = 0.0188;
const KEY_GAP = 0.0027;
const KEY_H = 0.0011;
const WELL_DEPTH = 0.00125; // pozo fresado: las teclas quedan al ras de la cubierta
const KB_W = 14.5 * U;
const FN_H = 0.56; // alto de la fila de funciones, en unidades
const KB_D = (5 + FN_H) * U;
const WELL_PAD = 0.0019;
const WELL_REAR = 0.0182; // del borde trasero al pozo del teclado
const PAD_W = 0.126;
const PAD_D = 0.0745;
const SCREEN_R = 0.0024; // esquinas redondeadas del área activa

const topBezel = (notch: boolean): number => (notch ? 0.0044 : 0.0066);
const lidHeight = (notch: boolean): number => CHIN + SCREEN_H + topBezel(notch);
/** Fondo de la base: la tapa cerrada la cubre justa. */
const baseDepth = (notch: boolean): number => lidHeight(notch) + LID_Y0 + 0.0006;

const angleOf = (o: Record<string, OptionValue>): number => THREE.MathUtils.clamp(Number(o.angle) || 105, 60, 130);
const notchOf = (o: Record<string, OptionValue>): boolean => o.notch === true;
const NOTCH_W = 0.033;
const NOTCH_H = 0.0056; // cuánto baja sobre la pantalla

// ------------------------------------------------------------ geometría ----

/** Polígono cerrado (antihorario) con cada esquina `[x, y, radio]` redondeada. */
function filletLoop(corners: [number, number, number][], segsPer90 = 8): Vec2[] {
  const n = corners.length;
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const [px, py, rad] = corners[i];
    const [ax, ay] = corners[(i + n - 1) % n];
    const [bx, by] = corners[(i + 1) % n];
    const l1 = Math.hypot(ax - px, ay - py);
    const l2 = Math.hypot(bx - px, by - py);
    const u1: Vec2 = [(ax - px) / l1, (ay - py) / l1];
    const u2: Vec2 = [(bx - px) / l2, (by - py) / l2];
    const phi = Math.acos(THREE.MathUtils.clamp(u1[0] * u2[0] + u1[1] * u2[1], -1, 1));
    const tan = Math.tan(phi / 2);
    const t = Math.min(rad / tan, l1 * 0.5, l2 * 0.5);
    const r = t * tan;
    const bl = Math.hypot(u1[0] + u2[0], u1[1] + u2[1]);
    const cd = r / Math.sin(phi / 2);
    const cx = px + ((u1[0] + u2[0]) / bl) * cd;
    const cy = py + ((u1[1] + u2[1]) / bl) * cd;
    const a0 = Math.atan2(py + u1[1] * t - cy, px + u1[0] * t - cx);
    let da = Math.atan2(py + u2[1] * t - cy, px + u2[0] * t - cx) - a0;
    da -= Math.round(da / (Math.PI * 2)) * Math.PI * 2;
    const steps = Math.max(2, Math.round(segsPer90 * (Math.abs(da) / (Math.PI / 2))));
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (da * s) / steps;
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  return out;
}

interface Slab {
  top: THREE.BufferGeometry;
  side: THREE.BufferGeometry;
  bottom: THREE.BufferGeometry;
}

/** Placa de contorno ARBITRARIO (puede ser cóncavo: el rebaje de la bisagra)
 *  con cantos redondeados; misma convención que `roundedPlate` de geo.ts:
 *  contorno en (x, −z), antihorario visto de arriba, apoyada en y = 0. */
function slab(outline: Vec2[], T: number, topEdge: number, bottomEdge: number, es = 4, topHoles: Vec2[][] = []): Slab {
  const N = outline.length;
  const nrm: Vec2[] = [];
  const perim: number[] = [0];
  for (let i = 0; i < N; i++) {
    const p = outline[i];
    const a = outline[(i + N - 1) % N];
    const b = outline[(i + 1) % N];
    const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const l2 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const tx = (p[0] - a[0]) / l1 + (b[0] - p[0]) / l2;
    const ty = (p[1] - a[1]) / l1 + (b[1] - p[1]) / l2;
    const tl = Math.hypot(tx, ty) || 1;
    nrm.push([ty / tl, -tx / tl]);
    perim.push(perim[i] + l2);
  }
  interface B { pos: number[]; nor: number[]; uv: number[]; idx: number[] }
  const mk = (): B => ({ pos: [], nor: [], uv: [], idx: [] });
  const ring = (b: B, inset: number, y: number, ny: number, nh: number, wall: boolean): number => {
    const start = b.pos.length / 3;
    const cols = wall ? N + 1 : N;
    for (let j = 0; j < cols; j++) {
      const i = j % N;
      const x = outline[i][0] - nrm[i][0] * inset;
      const py = outline[i][1] - nrm[i][1] * inset;
      b.pos.push(x, y, -py);
      b.nor.push(nrm[i][0] * nh, ny, -nrm[i][1] * nh);
      if (wall) b.uv.push(perim[j], y);
      else b.uv.push(x, py);
    }
    return start;
  };
  const strip = (b: B, r0: number, r1: number, cols: number, closed: boolean, ccw: boolean) => {
    const m = closed ? cols : cols - 1;
    for (let j = 0; j < m; j++) {
      const a = r0 + j;
      const a2 = r0 + ((j + 1) % cols);
      const c = r1 + j;
      const c2 = r1 + ((j + 1) % cols);
      if (ccw) b.idx.push(a, a2, c, a2, c2, c);
      else b.idx.push(a, c, a2, a2, c, c2);
    }
  };
  /** Tapa plana triangulada (earcut) sobre el último anillo. */
  const cap = (b: B, ringStart: number, inset: number, up: boolean, holes: Vec2[][] = []) => {
    const contour = outline.map((p, i) => new THREE.Vector2(p[0] - nrm[i][0] * inset, p[1] - nrm[i][1] * inset));
    // Los agujeros (pozo del teclado) suman sus vértices después del anillo.
    const holeStart = b.pos.length / 3;
    for (const h of holes) {
      for (const [x, py] of h) {
        b.pos.push(x, up ? T : 0, -py);
        b.nor.push(0, up ? 1 : -1, 0);
        b.uv.push(x, py);
      }
    }
    const at = (i: number): number => (i < N ? ringStart + i : holeStart + i - N);
    const tris = THREE.ShapeUtils.triangulateShape(contour, holes.map((h) => h.map((q) => new THREE.Vector2(q[0], q[1]))));
    for (const [i0, i1, i2] of tris) {
      if (up) b.idx.push(at(i0), at(i1), at(i2));
      else b.idx.push(at(i0), at(i2), at(i1));
    }
  };
  const finish = (b: B): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.nor), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b.uv), 2));
    g.setIndex(b.idx);
    return g;
  };

  const top = mk();
  let prev = -1;
  const ts = topEdge > 0 ? es : 0;
  for (let s = 0; s <= ts; s++) {
    const a = ts ? (s / ts) * (Math.PI / 2) : Math.PI / 2;
    const cur = ring(top, topEdge * (1 - Math.cos(a)), T - topEdge + topEdge * Math.sin(a), Math.sin(a), Math.cos(a), false);
    if (prev >= 0) strip(top, prev, cur, N, true, true);
    prev = cur;
  }
  cap(top, prev, topEdge, true, topHoles);

  const side = mk();
  const w0 = ring(side, 0, bottomEdge, 0, 1, true);
  const w1 = ring(side, 0, T - topEdge, 0, 1, true);
  strip(side, w0, w1, N + 1, false, true);

  const bottom = mk();
  prev = -1;
  const bs = bottomEdge > 0 ? es : 0;
  for (let s = 0; s <= bs; s++) {
    const a = bs ? (s / bs) * (Math.PI / 2) : Math.PI / 2;
    const cur = ring(bottom, bottomEdge * (1 - Math.cos(a)), bottomEdge - bottomEdge * Math.sin(a), -Math.sin(a), Math.cos(a), false);
    if (prev >= 0) strip(bottom, prev, cur, N, true, false);
    prev = cur;
  }
  cap(bottom, prev, bottomEdge, false);
  return { top: finish(top), side: finish(side), bottom: finish(bottom) };
}

/** Pared interior de un pozo: baja `depth` desde `yTop` siguiendo el contorno
 *  (en x, −z, antihorario) y mira hacia adentro. */
function pitWall(points: Vec2[], normals: Vec2[], yTop: number, depth: number): THREE.BufferGeometry {
  const n = points.length;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let run = 0;
  for (let j = 0; j <= n; j++) {
    const i = j % n;
    if (j > 0) run += Math.hypot(points[i][0] - points[(j - 1) % n][0], points[i][1] - points[(j - 1) % n][1]);
    for (const y of [yTop - depth, yTop]) {
      pos.push(points[i][0], y, -points[i][1]);
      nor.push(-normals[i][0], 0, normals[i][1]);
      uv.push(run, y);
    }
    if (j < n) idx.push(j * 2, j * 2 + 1, j * 2 + 2, j * 2 + 2, j * 2 + 1, j * 2 + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return g;
}

/** Las cuatro esquinas del área activa: cuñas negras (cuadrado menos cuarto
 *  de círculo) que le redondean las puntas a la imagen, como un panel real. */
function cornerMasks(cx: number, cy: number, w: number, h: number, r: number, z: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const over = 0.0003; // tapa también el borde suavizado del arte
  const steps = 10;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const start = pos.length / 3;
      const kx = cx + (sx * w) / 2;
      const ky = cy + (sy * h) / 2;
      pos.push(kx + sx * over, ky + sy * over, z);
      for (let s = 0; s <= steps; s++) {
        const a = (s / steps) * (Math.PI / 2);
        // De la tangente sobre el lado vertical a la del lado horizontal.
        const px = kx - sx * r + sx * r * Math.cos(a);
        const py = ky - sy * r + sy * r * Math.sin(a);
        pos.push(s === 0 ? px + sx * over : px, s === steps ? py + sy * over : py, z);
      }
      for (let s = 0; s < steps; s++) {
        // El sentido del abanico cambia con el cuadrante: siempre de cara a +Z.
        if (sx * sy > 0) idx.push(start, start + 2 + s, start + 1 + s);
        else idx.push(start, start + 1 + s, start + 2 + s);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return setUvBox(g);
}

/** Para una placa (contorno en x / alto) mirando a +Z, con el dorso en z = 0. */
function stand(g: THREE.BufferGeometry, z: number): THREE.BufferGeometry {
  return g.rotateX(Math.PI / 2).translate(0, 0, z);
}

// -------------------------------------------------------------- teclado ----

interface Key {
  x: number; // centro, en metros, relativo al centro del teclado
  z: number;
  w: number; // tamaño de la tecla
  d: number;
  legend: string;
  small: boolean; // leyenda de modificador (chica, abajo a la izquierda)
}

function keyLayout(): Key[] {
  const keys: Key[] = [];
  let zTop = -KB_D / 2;
  const row = (h: number, items: [string, number, boolean?][]) => {
    let x = -KB_W / 2;
    for (const [legend, w, small] of items) {
      keys.push({ x: x + (w * U) / 2, z: zTop + (h * U) / 2, w: w * U - KEY_GAP, d: h * U - KEY_GAP, legend, small: small === true });
      x += w * U;
    }
    zTop += h * U;
  };
  const fw = 14.5 / 14;
  type Item = [string, number, boolean?];
  const chars = (s: string): Item[] => [...s].map((l): Item => [l, 1]);
  row(FN_H, ['esc', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', '◯'].map((l): Item => [l, fw, true]));
  row(1, [...chars("|1234567890'¿"), ['borrar', 1.5, true]]);
  row(1, [['tab', 1.5, true], ...chars('QWERTYUIOP´+}')]);
  row(1, [['mayús', 1.75, true], ...chars('ASDFGHJKLÑ{'), ['enter', 1.75, true]]);
  row(1, [['shift', 2.25, true], ...chars('ZXCVBNM,.-'), ['shift', 2.25, true]]);
  const zArrows = zTop;
  row(1, [['fn', 1, true], ['ctrl', 1, true], ['alt', 1, true], ['meta', 1.25, true], ['', 5], ['meta', 1.25, true], ['alt gr', 1, true]]);
  // Flechas en "T invertida": media altura, las de arriba/abajo apiladas.
  const ax = -KB_W / 2 + 11.5 * U;
  const half = U / 2;
  const arrow = (col: number, upper: boolean, legend: string) =>
    keys.push({ x: ax + (col + 0.5) * U, z: zArrows + (upper ? half * 0.5 : half * 1.5), w: U - KEY_GAP, d: half - KEY_GAP * 0.6, legend, small: false });
  arrow(0, false, '<');
  arrow(1, true, '^');
  arrow(1, false, 'v');
  arrow(2, false, '>');
  return keys;
}

/** Leyendas del teclado en una sola textura (va en un plano sobre las teclas). */
function legendTexture(keys: Key[]): THREE.CanvasTexture {
  const cw = 4096; // ~15 px/mm: las leyendas aguantan el detalle del teclado
  const k = cw / KB_W; // px por metro
  const q = cw / 2048; // los tamaños de abajo están pensados a 2048
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = Math.round(KB_D * k);
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#fff';
  c.strokeStyle = '#fff';
  const font = (px: number, weight = 500) => `${weight} ${px}px "Helvetica Neue", "Segoe UI", Inter, Arial, sans-serif`;
  for (const key of keys) {
    const cx = (key.x + KB_W / 2) * k;
    const cy = (key.z + KB_D / 2) * k;
    const kw = key.w * k;
    const kd = key.d * k;
    if ('<>^v'.includes(key.legend) && key.legend) {
      // Flechas dibujadas (no dependen de que la fuente traiga el glifo).
      const s = 7 * q;
      const dir = { '<': [-1, 0], '>': [1, 0], '^': [0, -1], v: [0, 1] }[key.legend as '<' | '>' | '^' | 'v'];
      c.beginPath();
      c.moveTo(cx + dir[0] * s, cy + dir[1] * s);
      c.lineTo(cx - dir[0] * s * 0.7 + dir[1] * s, cy - dir[1] * s * 0.7 + dir[0] * s);
      c.lineTo(cx - dir[0] * s * 0.7 - dir[1] * s, cy - dir[1] * s * 0.7 - dir[0] * s);
      c.closePath();
      c.fill();
    } else if (key.legend === '◯') {
      c.lineWidth = 2.2 * q;
      c.beginPath();
      c.arc(cx, cy, 10 * q, 0, Math.PI * 2);
      c.stroke();
    } else if (key.small) {
      const fnRow = key.d < U * 0.7;
      c.font = font((fnRow ? 17 : 19) * q);
      c.textBaseline = 'alphabetic';
      if (fnRow) {
        c.textAlign = 'center';
        c.fillText(key.legend, cx, cy + 6 * q);
      } else {
        // Como en los teclados reales: a la izquierda las de la izquierda, a la derecha las otras.
        const right = key.x > 0;
        c.textAlign = right ? 'right' : 'left';
        c.fillText(key.legend, cx + (right ? 1 : -1) * (kw / 2 - 13 * q), cy + kd / 2 - 14 * q);
      }
    } else if (key.legend) {
      c.font = font(40 * q, 400);
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText(key.legend, cx, cy + 3 * q);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Baldosa repetible con dos perforaciones al tresbolillo (grilla de parlante). */
function grilleTexture(): THREE.CanvasTexture {
  const n = 64;
  const canvas = document.createElement('canvas');
  canvas.width = n;
  canvas.height = n;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#060607';
  for (const [x, y] of [[n / 4, n / 4], [(n * 3) / 4, (n * 3) / 4]]) {
    c.beginPath();
    c.arc(x, y, n * 0.15, 0, Math.PI * 2);
    c.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

// ---------------------------------------------------------------- zonas ----

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const notch = notchOf(o);
  return [
    {
      id: 'screen',
      label: 'Pantalla',
      width: 2048,
      height: 1280,
      physicalCm: { w: SCREEN_W * 100, h: SCREEN_H * 100 },
      drawGuide(ctx, w, h) {
        const px = w / (SCREEN_W * 1000); // px por mm
        ctx.save();
        ctx.lineWidth = Math.max(1.5, w / 700);
        // Zona segura: lejos del marco, donde una interfaz no queda apretada.
        const inset = 5 * px;
        ctx.setLineDash([w / 90, w / 130]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
        ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
        if (notch) {
          // El notch tapa esta parte del arte.
          const nw = NOTCH_W * 1000 * px;
          const nh = NOTCH_H * 1000 * px;
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(0, 0, 0, .78)';
          ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
          ctx.beginPath();
          ctx.roundRect(w / 2 - nw / 2, -nh, nw, nh * 2, 2 * px);
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
      },
    },
    {
      // Dorso de la tapa: logo grabado, sticker o skin. Arranca vacío.
      id: 'lid',
      label: 'Tapa',
      width: 2048,
      height: Math.round((2048 * lidHeight(notch)) / W),
      physicalCm: { w: W * 100, h: lidHeight(notch) * 100 },
      drawGuide(ctx, w, h) {
        const px = w / (W * 1000); // px por mm
        ctx.save();
        ctx.lineWidth = Math.max(1.5, w / 700);
        // Borde real de la tapa (arriba, esquinas amplias; abajo, la bisagra).
        ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
        ctx.beginPath();
        ctx.roundRect(0, 0, w, h, [CORNER * 1000 * px, CORNER * 1000 * px, 3.2 * px, 3.2 * px]);
        ctx.stroke();
        // Zona segura y cruz de centro (donde suele ir un logo).
        const inset = 12 * px;
        ctx.setLineDash([w / 90, w / 130]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
        ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(w / 2 - 6 * px, h / 2);
        ctx.lineTo(w / 2 + 6 * px, h / 2);
        ctx.moveTo(w / 2, h / 2 - 6 * px);
        ctx.lineTo(w / 2, h / 2 + 6 * px);
        ctx.stroke();
        ctx.restore();
      },
    },
  ];
}

// --------------------------------------------------------------- vistas ----

const ASPECT = 1.5; // el motor asume vistas pensadas para 3:2

/** Cámara en órbita (azimut / elevación en grados) encuadrada sobre la
 *  SILUETA real (`pts`), no sobre la caja: con la tapa abierta la caja tiene
 *  esquinas vacías que descentran el equipo. `box` son las esquinas de la
 *  caja: el motor aleja la cámara si la caja pasa de 0.96 del cuadro, así
 *  que se la deja justo por debajo para aprovechar todo el cuadro. */
function frame(id: string, label: string, pts: Vec3[], box: Vec3[], azim: number, elev: number, fill: number, fov = 35): CameraView {
  const a = THREE.MathUtils.degToRad(azim);
  const e = THREE.MathUtils.degToRad(elev);
  const d = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
  const fwd = d.clone().negate();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, fwd);
  const tanV = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  const tanH = tanV * ASPECT;
  const target = new THREE.Vector3();
  for (const p of pts) target.add(new THREE.Vector3(...p));
  target.multiplyScalar(1 / pts.length);
  let dist = 0.6;
  const rel = new THREE.Vector3();
  const cam = new THREE.Vector3();
  const span = (list: Vec3[]): [number, number, number, number] => {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of list) {
      rel.set(p[0], p[1], p[2]).sub(cam);
      const z = Math.max(1e-4, rel.dot(fwd));
      const x = rel.dot(right) / (z * tanH);
      const y = rel.dot(up) / (z * tanV);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    return [x0, x1, y0, y1];
  };
  for (let i = 0; i < 8; i++) {
    cam.copy(target).addScaledVector(d, dist);
    const [x0, x1, y0, y1] = span(pts);
    target.addScaledVector(right, ((x0 + x1) / 2) * tanH * dist).addScaledVector(up, ((y0 + y1) / 2) * tanV * dist);
    dist *= Math.max((x1 - x0) / 2, (y1 - y0) / 2) / fill;
  }
  for (let i = 0; i < 4; i++) {
    cam.copy(target).addScaledVector(d, dist);
    const [x0, x1, y0, y1] = span(box);
    const c = Math.max(-x0, x1, -y0, y1);
    if (c <= 0.95) break;
    dist *= c / 0.945;
  }
  cam.copy(target).addScaledVector(d, dist);
  return { id, label, position: [cam.x, cam.y, cam.z], target: [target.x, target.y, target.z], fov };
}

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const notch = notchOf(o);
  const D = baseDepth(notch);
  const tilt = THREE.MathUtils.degToRad(angleOf(o) - 90); // inclinación hacia atrás
  const ay = DECK_Y + 0.0008;
  const az = -D / 2 + HINGE_INSET;
  const reach = LID_Y0 + lidHeight(notch);
  const topY = ay + reach * Math.cos(tilt);
  const topZ = az - reach * Math.sin(tilt);
  const hx = W / 2;
  // Silueta: las cuatro esquinas de la base (abajo y arriba) y el borde superior de la tapa.
  const pts: Vec3[] = [];
  for (const x of [-hx, hx]) {
    for (const z of [-D / 2, D / 2]) pts.push([x, 0, z], [x, DECK_Y, z]);
    pts.push([x, topY, topZ], [x, ay, az]);
  }
  const yMax = Math.max(DECK_Y, topY);
  const zMin = Math.min(-D / 2, topZ);
  const zMax = Math.max(D / 2, topZ);
  const box: Vec3[] = [];
  for (const x of [-hx, hx]) for (const y of [0, yMax]) for (const z of [zMin, zMax]) box.push([x, y, z]);
  // Centro de la pantalla y su normal, ya con la tapa inclinada.
  const ys = LID_Y0 + CHIN + SCREEN_H / 2;
  const sc: [number, number, number] = [0, ay + ys * Math.cos(tilt), az - ys * Math.sin(tilt)];
  const n: [number, number, number] = [0, Math.sin(tilt), Math.cos(tilt)];
  const kbZ = -D / 2 + WELL_REAR + KB_D * 0.62;
  return [
    // Focal larga (26°): menos deformación, más foto de catálogo.
    frame('three-quarter', 'Tres cuartos', pts, box, 30, 15, 0.8, 26),
    frame('front', 'Frente', pts, box, 0, 8, 0.8, 26),
    // Teleobjetivo: de cerca la perspectiva muestra la cubierta y deja de ser un perfil.
    frame('side', 'Perfil', pts, box, 90, 3, 0.74, 16),
    frame('back', 'Dorso', pts, box, 210, 12, 0.68, 26),
    {
      id: 'detail-screen',
      label: 'Detalle de pantalla',
      // El marco superior (cámara / notch) tiene que entrar en el cuadro.
      position: [sc[0] + 0.1, sc[1] + n[1] * 0.44 + 0.024, sc[2] + n[2] * 0.44],
      target: [sc[0] + 0.012, sc[1] + 0.012, sc[2]],
      fov: 30,
    },
    {
      id: 'detail-keyboard',
      label: 'Detalle del teclado',
      position: [-0.135, DECK_Y + 0.1, kbZ + 0.2],
      target: [-0.05, DECK_Y, kbZ],
      fov: 30,
    },
  ];
}

const DEFAULTS: Record<string, OptionValue> = { color: '#c6c9ce', angle: 105, brightness: 100, notch: false };

// ------------------------------------------------------------- producto ----

const def: ProductDef = {
  id: 'laptop',
  name: 'Laptop',
  category: 'dispositivos',
  description: 'Notebook de aluminio de 14" con pantalla 16:10 de bisel fino y tapa personalizable.',
  order: 60,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="9" y="10" width="30" height="20" rx="2.5"/>' +
    '<path d="M4 34h40l-1.6 2.6a3 3 0 0 1-2.6 1.4H8.2a3 3 0 0 1-2.6-1.4z"/>' +
    '<path d="M20 34.2h8" stroke-width="1.6"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    { id: 'color', label: 'Color', type: 'color', default: '#c6c9ce', swatches: ['#c6c9ce', '#85888e', '#2b2c30', '#dad0c0', '#46566b'] },
    { id: 'angle', label: 'Apertura (°)', type: 'range', default: 105, min: 60, max: 130, step: 1 },
    { id: 'brightness', label: 'Brillo de pantalla (%)', type: 'range', default: 100, min: 20, max: 100, step: 5 },
    { id: 'notch', label: 'Notch de cámara', type: 'toggle', default: false },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const notch = notchOf(ctx.options);
    const D = baseDepth(notch);
    const LH = lidHeight(notch);
    const color = String(ctx.options.color ?? DEFAULTS.color);
    const root = new THREE.Group();

    // Aluminio anodizado: satinado parejo, no cepillado. Se achica el grano
    // y se apaga la anisotropía del kit (que estira los reflejos en vetas).
    // El anodizado microgranallado no tiene vetas: se apagan el cepillado y
    // la anisotropía del kit. Metalness medio a propósito: con un metal puro
    // el color depende sólo del entorno (el dorso salía casi negro y los
    // tonos oscuros no se distinguían); así el tono elegido se lee en
    // cualquier escena y el reflejo sigue siendo metálico.
    const anodized = (roughness: number, art?: THREE.Texture): THREE.MeshPhysicalMaterial => {
      const o = { color, roughness, metalness: 0.6 };
      // Con arte: vinilo / grabado sobre el aluminio (dorso de la tapa).
      const m = art ? ctx.kit.printable('metal', art, { ...o, finish: 'vinyl' }) : ctx.kit.surface('metal', o);
      m.anisotropy = 0;
      m.normalMap = null;
      m.roughnessMap = null;
      return m;
    };
    const body = anodized(0.46);
    const lidBack = ctx.art.lid ? anodized(0.46, ctx.art.lid) : body;
    // El trackpad es vidrio esmerilado del mismo tono: un poco más liso.
    const padMat = anodized(0.37);
    const dark = ctx.kit.surface('soft-plastic', { color: '#0d0e10', roughness: 0.7 });
    const keyMat = ctx.kit.surface('soft-plastic', { color: '#17181b', roughness: 0.58, detailScale: 70 });
    const rubber = ctx.kit.surface('rubber', { color: '#1b1c1e' });
    const hingeMat = ctx.kit.surface('plastic', { color: '#18191c', roughness: 0.42 });
    const blackGlass = ctx.kit.surface('screen');
    const display = ctx.kit.printable('screen', ctx.art.screen, { finish: 'emissive' });
    // Vidrio con antirreflejo: si no, con la tapa muy abierta el reflejo de
    // la luz cenital lava la imagen.
    // Panel con antirreflejo (mate fino): un vidrio espejado, con la tapa
    // muy abierta, refleja la luz cenital y lava la imagen.
    display.clearcoat = 0;
    display.specularIntensity = 0.09;
    display.roughness = 0.24;
    display.envMapIntensity = 0.35;
    // Va pegado al vidrio (esquinas del panel, notch).
    blackGlass.polygonOffset = true;
    blackGlass.polygonOffsetFactor = -2;
    blackGlass.polygonOffsetUnits = -2;

    // ---- base: placa con el rebaje trasero para el barril de la bisagra ----
    const cutX = W / 2 - BARREL_MARGIN + 0.0012;
    const kbZ = -D / 2 + WELL_REAR + WELL_PAD + KB_D / 2;
    const wellRect = roundedRectOutline(KB_W + WELL_PAD * 2, KB_D + WELL_PAD * 2, 0.003, 8);
    const wellPts = wellRect.points.map(([x, y]): Vec2 => [x, y - kbZ]);
    const base = slab(
      filletLoop([
        [-W / 2, -D / 2, CORNER],
        [W / 2, -D / 2, CORNER],
        [W / 2, D / 2, CORNER],
        [cutX, D / 2, 0.003],
        [cutX, D / 2 - CUT_DEPTH, 0.0022],
        [-cutX, D / 2 - CUT_DEPTH, 0.0022],
        [-cutX, D / 2, 0.003],
        [-W / 2, D / 2, CORNER],
      ], 10),
      BASE_T,
      0.0007,
      0.0028,
      4,
      [wellPts],
    );
    for (const g of [base.top, base.side, base.bottom]) {
      const m = new THREE.Mesh(g, body);
      m.position.y = FOOT_H;
      root.add(m);
    }
    // Fondo del rebaje (tapa el hueco que quedaría bajo el barril).
    const fillH = BASE_T - 0.0046;
    const fill = new THREE.Mesh(roundedBox(cutX * 2 + 0.001, fillH, CUT_DEPTH, 0.0006, 2), dark);
    fill.position.set(0, FOOT_H + 0.0004 + fillH / 2, -D / 2 + CUT_DEPTH / 2 + 0.0007);
    root.add(fill);

    // ---- puertos: dos USB-C a la izquierda; uno más y el jack a la derecha ----
    const portY = FOOT_H + 0.0028 + (BASE_T - 0.0035) / 2;
    const port = (side: number, z: number, len: number) => {
      // Placa mínima pegada a la pared lateral: se lee como la boca del puerto.
      const pl = roundedPlate({ width: 0.0027, depth: len, thickness: 0.0003, cornerRadius: 0.00135, topEdge: 0, bottomEdge: 0, cornerSegments: 8 });
      const m = new THREE.Mesh(pl.top.translate(0, -0.0003, 0).rotateZ((-side * Math.PI) / 2), dark);
      m.position.set(side * (W / 2 + 0.00006), portY, z);
      root.add(m);
      pl.side.dispose();
      pl.bottom.dispose();
    };
    port(-1, -D / 2 + 0.034, 0.0086);
    port(-1, -D / 2 + 0.05, 0.0086);
    port(1, -D / 2 + 0.034, 0.0086);
    port(1, -D / 2 + 0.052, 0.0027);

    // ---- patas de goma ----
    const footGeo = lathe(filletProfile([[0, 0], [0.0068, 0, 0.0007], [0.0068, 0.0017], [0, 0.0017]], 4), { segments: 40 });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const f = new THREE.Mesh(footGeo, rubber);
        f.position.set(sx * (W / 2 - 0.024), 0, sz * (D / 2 - 0.021));
        root.add(f);
      }
    }

    // ---- teclado: pozo oscuro + teclas instanciadas por tamaño + leyendas ----
    // El pozo está fresado de verdad en la cubierta (agujero en la tapa de
    // la base + pared + piso): las teclas quedan al ras, no apoyadas encima.
    const keyY = DECK_Y - WELL_DEPTH;
    const well = roundedPlate({ width: KB_W + WELL_PAD * 2 + 0.0004, depth: KB_D + WELL_PAD * 2 + 0.0004, thickness: 0.0004, cornerRadius: 0.0032, topEdge: 0, bottomEdge: 0 });
    const wellMesh = new THREE.Mesh(well.top, dark);
    wellMesh.position.set(0, keyY - 0.0004, kbZ);
    root.add(wellMesh);
    well.side.dispose();
    well.bottom.dispose();
    root.add(new THREE.Mesh(pitWall(wellPts, wellRect.normals, DECK_Y, WELL_DEPTH + 0.0001), dark));

    const keys = keyLayout();
    const bySize = new Map<string, Key[]>();
    for (const key of keys) {
      const id = `${key.w.toFixed(5)}x${key.d.toFixed(5)}`;
      if (!bySize.has(id)) bySize.set(id, []);
      bySize.get(id)!.push(key);
    }
    const mtx = new THREE.Matrix4();
    for (const group of bySize.values()) {
      const { w, d } = group[0];
      const cap = roundedPlate({ width: w, depth: d, thickness: KEY_H, cornerRadius: 0.0017, topEdge: 0.00038, bottomEdge: 0, cornerSegments: 5, edgeSegments: 3 });
      const geo = mergeGeometries([cap.top, cap.side]);
      cap.top.dispose();
      cap.side.dispose();
      cap.bottom.dispose();
      const inst = new THREE.InstancedMesh(geo, keyMat, group.length);
      group.forEach((key, i) => inst.setMatrixAt(i, mtx.makeTranslation(key.x, keyY, kbZ + key.z)));
      inst.instanceMatrix.needsUpdate = true;
      root.add(inst);
    }
    const legends = legendTexture(keys);
    const legendMat = new THREE.MeshStandardMaterial({
      map: legends,
      color: '#d4d8dc',
      roughness: 0.7,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const legendMesh = new THREE.Mesh(new THREE.PlaneGeometry(KB_W, KB_D).rotateX(-Math.PI / 2), legendMat);
    legendMesh.position.set(0, keyY + KEY_H + 0.00006, kbZ);
    root.add(legendMesh);

    // ---- parlantes: grilla de microperforaciones a los lados del teclado ----
    const grille = grilleTexture();
    const grilleW = 0.0088;
    const grilleD = KB_D - 0.012;
    grille.repeat.set(Math.round(grilleW / 0.0011), Math.round(grilleD / 0.0011));
    const grilleMat = new THREE.MeshStandardMaterial({
      map: grille,
      roughness: 0.85,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const grilleGeo = new THREE.PlaneGeometry(grilleW, grilleD).rotateX(-Math.PI / 2);
    const grilles = [-1, 1].map((sx) => {
      const m = new THREE.Mesh(grilleGeo, grilleMat);
      m.position.set(sx * (KB_W / 2 + WELL_PAD + (W / 2 - KB_W / 2 - WELL_PAD) / 2), DECK_Y + 0.00005, kbZ);
      root.add(m);
      return m;
    });

    // ---- trackpad: ranura oscura + placa apenas hundida ----
    const padZ = kbZ + KB_D / 2 + WELL_PAD + 0.0062 + PAD_D / 2;
    const slot = roundedPlate({ width: PAD_W + 0.0013, depth: PAD_D + 0.0013, thickness: 0.0003, cornerRadius: 0.0046, topEdge: 0, bottomEdge: 0 });
    const slotMesh = new THREE.Mesh(slot.top, dark);
    slotMesh.position.set(0, DECK_Y - 0.00015, padZ);
    root.add(slotMesh);
    slot.side.dispose();
    slot.bottom.dispose();
    const pad = roundedPlate({ width: PAD_W, depth: PAD_D, thickness: 0.0004, cornerRadius: 0.004, topEdge: 0.00012, bottomEdge: 0, cornerSegments: 10 });
    const padMesh = new THREE.Mesh(pad.top, padMat);
    padMesh.position.set(0, DECK_Y - 0.0001, padZ);
    root.add(padMesh);
    pad.side.dispose();
    pad.bottom.dispose();

    // ---- bisagra: barril oscuro en el rebaje ----
    const axisY = DECK_Y + 0.0008;
    const axisZ = -D / 2 + HINGE_INSET;
    const bl = W / 2 - BARREL_MARGIN;
    const barrel = new THREE.Mesh(
      lathe(filletProfile([[0, -bl], [HINGE_R, -bl, 0.0009], [HINGE_R, bl, 0.0009], [0, bl]], 4), { segments: 40 }).rotateZ(Math.PI / 2),
      hingeMat,
    );
    barrel.position.set(0, axisY, axisZ);
    root.add(barrel);

    // ---- tapa: cuelga de un grupo con origen en el eje de la bisagra ----
    const lid = new THREE.Group();
    lid.position.set(0, axisY, axisZ);
    const y0 = LID_Y0;
    const y1 = LID_Y0 + LH;
    const shell = slab(
      filletLoop([
        [-W / 2, y0, 0.0032],
        [W / 2, y0, 0.0032],
        [W / 2, y1, CORNER],
        [-W / 2, y1, CORNER],
      ], 12),
      LID_T,
      0.0007,
      0.0013,
    );
    for (const g of [shell.top, shell.side]) lid.add(new THREE.Mesh(stand(g, LID_BACK), body));
    // El dorso es la zona imprimible «Tapa» (se mira desde atrás: −Z).
    const backGeo = stand(shell.bottom, LID_BACK);
    setArtUvPlanar(backGeo, { facing: '-z', center: [0, (y0 + y1) / 2, 0], width: W, height: LH });
    lid.add(new THREE.Mesh(backGeo, lidBack));

    // Vidrio negro de borde a borde; la pantalla es la zona imprimible adentro.
    const glassZ = LID_BACK + LID_T - 0.0001;
    const glass = slab(
      filletLoop([
        [-W / 2 + RIM, y0 + RIM, 0.0022],
        [W / 2 - RIM, y0 + RIM, 0.0022],
        [W / 2 - RIM, y1 - RIM, CORNER - RIM],
        [-W / 2 + RIM, y1 - RIM, CORNER - RIM],
      ], 12),
      GLASS_T,
      0.00012,
      0,
      2,
    );
    const screenY = y0 + CHIN + SCREEN_H / 2;
    const glassGeo = stand(mergeGeometries([glass.top, glass.side]), glassZ);
    glass.top.dispose();
    glass.side.dispose();
    glass.bottom.dispose();
    setArtUvPlanar(glassGeo, { facing: '+z', center: [0, screenY, 0], width: SCREEN_W, height: SCREEN_H });
    lid.add(new THREE.Mesh(glassGeo, display));
    const frontZ = glassZ + GLASS_T;

    // Atenuador: un velo negro sobre el área activa baja el brillo (el kit
    // no expone la intensidad emisiva). Transparente → no bloquea el clic.
    const dimMat = new THREE.MeshPhysicalMaterial({
      color: '#000000',
      roughness: 0.24,
      specularIntensity: 0.09,
      envMapIntensity: 0.35,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const dim = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN_W, SCREEN_H), dimMat);
    dim.position.set(0, screenY, frontZ + 0.00008);
    lid.add(dim);
    const setBrightness = (v: OptionValue) => {
      const b = THREE.MathUtils.clamp((Number(v) || 100) / 100, 0.05, 1);
      // La percepción es ~gamma: 50 % tiene que verse a media luz, no casi apagado.
      dimMat.opacity = 1 - Math.pow(b, 1.6);
      dim.visible = b < 0.995;
    };
    setBrightness(ctx.options.brightness ?? 100);

    // Esquinas redondeadas del panel (opacas, pero sólo tapan la puntita).
    lid.add(new THREE.Mesh(cornerMasks(0, screenY, SCREEN_W, SCREEN_H, SCREEN_R, frontZ + 0.0001), blackGlass));

    // Cámara: en el marco superior o dentro del notch.
    const lensY = notch ? screenY + SCREEN_H / 2 - NOTCH_H * 0.42 : y1 - RIM - (topBezel(false) - RIM) / 2;
    let lensZ = frontZ + 0.00006;
    if (notch) {
      const top = screenY + SCREEN_H / 2;
      const tab = slab(
        filletLoop([
          [-NOTCH_W / 2, top - NOTCH_H, 0.002],
          [NOTCH_W / 2, top - NOTCH_H, 0.002],
          [NOTCH_W / 2, top + 0.0012, 0.0004],
          [-NOTCH_W / 2, top + 0.0012, 0.0004],
        ], 8),
        0.0002,
        0,
        0,
      );
      lid.add(new THREE.Mesh(stand(tab.top, frontZ - 0.00004), blackGlass));
      tab.side.dispose();
      tab.bottom.dispose();
      lensZ = frontZ + 0.00022;
    }
    const lensMat = ctx.kit.surface('plastic', { color: '#10142a', roughness: 0.08 });
    const ringMat = ctx.kit.surface('plastic', { color: '#1c1d21', roughness: 0.3 });
    const lensRing = new THREE.Mesh(setUvBox(new THREE.CircleGeometry(0.0017, 28)), ringMat);
    lensRing.position.set(0, lensY, lensZ);
    const lens = new THREE.Mesh(setUvBox(new THREE.CircleGeometry(0.00095, 24)), lensMat);
    lens.position.set(0, lensY, lensZ + 0.00005);
    lid.add(lensRing, lens);

    const setAngle = (v: OptionValue) => {
      lid.rotation.x = -THREE.MathUtils.degToRad(angleOf({ angle: v }) - 90);
    };
    setAngle(ctx.options.angle ?? 105);
    root.add(lid);

    setShadows(root);
    // Los planos transparentes no proyectan sombra (oscurecerían lo que cubren).
    legendMesh.castShadow = false;
    for (const m of grilles) m.castShadow = false;
    dim.castShadow = false;
    dim.receiveShadow = false;

    return {
      object: root,
      setOption(id, value) {
        if (id === 'color') {
          ctx.kit.setColor(body, String(value));
          if (lidBack !== body) ctx.kit.setColor(lidBack, String(value));
          ctx.kit.setColor(padMat, String(value));
        } else if (id === 'angle') setAngle(value);
        else if (id === 'brightness') setBrightness(value);
        else return false; // el notch cambia la geometría
        return true;
      },
      dispose() {
        legends.dispose();
        grille.dispose();
        disposeTree(root);
      },
    };
  },
};

export default def;
