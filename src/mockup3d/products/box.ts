// CAJA DE ENVÍO — mailer de cartón corrugado (tipo FEFCO 0427).
//
// Bandeja con frente y laterales de DOBLE pared (el cartón sube, se enrolla
// arriba y baja por adentro: por eso el canto superior es redondo y no un
// corte), fondo de pared simple y tapa abisagrada atrás que cae ENTRE las
// paredes, con solapa frontal y dos orejas que se meten adentro. Todo se arma
// con paneles de espesor real (`roundedPlate`) para que cada unión deje su
// ranura de sombra, como en una caja de verdad.
//
// Ancho en X, fondo en Z, alto en Y. El frente mira a +Z, la bisagra va atrás.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, roundedPlate, setArtUvPlanar, setShadows } from '../geo';

type Opts = Record<string, OptionValue>;

interface Size {
  label: string;
  w: number; // metros, medidas exteriores
  d: number;
  h: number;
}

const SIZES: Record<string, Size> = {
  s: { label: 'S · 20 × 15 × 6 cm', w: 0.2, d: 0.15, h: 0.06 },
  m: { label: 'M · 25 × 20 × 8 cm', w: 0.25, d: 0.2, h: 0.08 },
  l: { label: 'L · 35 × 25 × 10 cm', w: 0.35, d: 0.25, h: 0.1 },
};

const T = 0.003; // espesor del cartón (onda B)
const GAP = 0.0008; // luz entre la tapa y las paredes (ranura de sombra)
const KRAFT = '#a9875f'; // kraft sin blanquear: marrón apagado, no naranja
const OPEN_ANGLE = THREE.MathUtils.degToRad(108);
const FLUTE_PITCH = 0.0058; // paso de la onda (B)
const LINER_TILE = FLUTE_PITCH * 16; // lado del tile de las texturas del liner
const LINER_BUMP = 0.00016; // relieve total del liner, en metros
const FOLD = 0.0013; // radio de un pliegue hendido (doble pared, esquinas)
const TAPE_W = 0.048;
const TAPE_TOP = 0.06; // cuánto entra la cinta sobre la tapa
const TAPE_FRONT = 0.045; // cuánto baja por el frente

const sizeOf = (o: Opts): Size => SIZES[String(o.size)] ?? SIZES.m;
const isOpen = (o: Opts): boolean => o.open === true || o.open === 'true';
const hasTape = (o: Opts): boolean => o.tape === true || o.tape === 'true';

/** Medidas de la tapa: cae entre los laterales (doble pared) y detrás del frente. */
const HINGE = 0.0004; // marca del pliegue entre el fondo y la tapa
const lidOf = (s: Size) => ({ w: s.w - 4 * T - 2 * GAP, d: s.d - 3 * T - GAP - HINGE });

// ------------------------------------------------------------ zonas ----

function areasFor(o: Opts): PrintArea[] {
  const s = sizeOf(o);
  const lid = lidOf(s);
  const tape = hasTape(o) && !isOpen(o);
  const px = (w: number, h: number) => {
    const k = 2048 / Math.max(w, h);
    return { width: Math.round(w * k), height: Math.round(h * k) };
  };
  /** Borde real (cian) + zona segura punteada (verde), en mm. */
  const frame = (ctx: CanvasRenderingContext2D, w: number, h: number, mm: number, radiusMm: number, safeMm: number) => {
    const k = w / mm; // px por mm
    ctx.lineWidth = Math.max(1.5, w / 700);
    ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, radiusMm * k);
    ctx.stroke();
    ctx.setLineDash([w / 90, w / 130]);
    ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
    ctx.beginPath();
    ctx.roundRect(safeMm * k, safeMm * k, w - safeMm * k * 2, h - safeMm * k * 2, Math.max(0, radiusMm - safeMm) * k);
    ctx.stroke();
    ctx.setLineDash([]);
    return k;
  };
  const tapeBand = (ctx: CanvasRenderingContext2D, w: number, k: number, y0: number, y1: number) => {
    const half = (TAPE_W * 1000 * k) / 2;
    ctx.fillStyle = 'rgba(245, 158, 11, .16)';
    ctx.strokeStyle = 'rgba(245, 158, 11, .8)';
    ctx.setLineDash([w / 120, w / 160]);
    ctx.beginPath();
    ctx.rect(w / 2 - half, y0, half * 2, y1 - y0);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
  };
  return [
    {
      id: 'top',
      label: 'Tapa',
      ...px(lid.w, lid.d),
      physicalCm: { w: lid.w * 100, h: lid.d * 100 },
      drawGuide(ctx, w, h) {
        ctx.save();
        const k = frame(ctx, w, h, lid.w * 1000, 2, 6);
        // La cinta entra desde el frente (abajo del lienzo).
        if (tape) tapeBand(ctx, w, k, h - TAPE_TOP * 1000 * k, h);
        ctx.restore();
      },
    },
    {
      id: 'front',
      label: 'Frente',
      ...px(s.w, s.h),
      physicalCm: { w: s.w * 100, h: s.h * 100 },
      drawGuide(ctx, w, h) {
        ctx.save();
        // El canto enrollado se come ~3 mm arriba y en las esquinas.
        const k = frame(ctx, w, h, s.w * 1000, T * 1000, 7);
        if (tape) tapeBand(ctx, w, k, 0, TAPE_FRONT * 1000 * k);
        ctx.restore();
      },
    },
    {
      id: 'inside',
      label: 'Interior de la tapa',
      ...px(lid.w, lid.d),
      physicalCm: { w: lid.w * 100, h: lid.d * 100 },
      drawGuide(ctx, w, h) {
        ctx.save();
        frame(ctx, w, h, lid.w * 1000, 2, 6);
        ctx.restore();
      },
    },
  ];
}

// ------------------------------------------------------------ vistas ----

// Extensión horizontal / vertical visible a distancia 1 con fov 35° y aspecto 3:2.
const H_SPAN = 0.945;
const V_SPAN = 0.63;

function viewsFor(o: Opts): CameraView[] {
  const s = sizeOf(o);
  const lid = lidOf(s);
  const open = isOpen(o);
  // Caja envolvente: abierta, la tapa sube y se va un poco hacia atrás.
  const min: [number, number, number] = [-s.w / 2, 0, -s.d / 2];
  const max: [number, number, number] = [s.w / 2, s.h, s.d / 2];
  if (open) {
    max[1] = s.h + lid.d * Math.sin(OPEN_ANGLE) + 0.012;
    min[2] = -s.d / 2 + lid.d * Math.cos(OPEN_ANGLE) - 0.004;
  }
  const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  /** Cámara orbitando el centro, a la distancia justa para que la caja
   *  envolvente ocupe `fill` del cuadro (proyectando sus 8 esquinas). */
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const dir = [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
    const right = [Math.cos(a), 0, -Math.sin(a)];
    const up = [-Math.sin(a) * Math.sin(e), Math.cos(e), -Math.cos(a) * Math.sin(e)];
    let dist = 0;
    for (let i = 0; i < 8; i++) {
      const p = [(i & 1 ? max : min)[0] - c[0], (i & 2 ? max : min)[1] - c[1], (i & 4 ? max : min)[2] - c[2]];
      const dot = (v: number[]) => p[0] * v[0] + p[1] * v[1] + p[2] * v[2];
      const depth = dot(dir);
      dist = Math.max(dist, depth + Math.abs(dot(right)) / ((fill * H_SPAN) / 2), depth + Math.abs(dot(up)) / ((fill * V_SPAN) / 2));
    }
    return { id, label, position: [c[0] + dir[0] * dist, c[1] + dir[1] * dist, c[2] + dir[2] * dist], target: [c[0], c[1], c[2]] };
  };
  // Detalle: la esquina delantera derecha (canto enrollado, ranura de la tapa).
  const cx = s.w / 2 - 0.022;
  const cz = s.d / 2 - 0.02;
  return [
    orbit('three-quarter', 'Tres cuartos', 30, open ? 24 : 30, 0.76),
    orbit('top', 'Tapa desde arriba', 0, open ? 62 : 88, 0.8),
    orbit('front', 'Frente', 0, open ? 10 : 9, 0.78),
    orbit('back', 'Tres cuartos atrás', 148, 26, 0.74),
    { id: 'detail', label: 'Detalle de la esquina', position: [cx + 0.075, s.h + 0.062, cz + 0.115], target: [cx, s.h - 0.012, cz], fov: 30 },
  ];
}

// --------------------------------------------------------- geometría ----

interface PanelGeo {
  out: THREE.BufferGeometry; // cara exterior (+Z) con su canto
  edge: THREE.BufferGeometry | null; // corte del cartón (null si el canto es todo redondo)
  inn: THREE.BufferGeometry; // cara interior (−Z)
}

/** Panel de cartón PARADO: ancho en X, alto en Y, centrado; la cara exterior
 *  queda en z = 0 mirando a +Z y el espesor va hacia −Z. `edge` es el radio
 *  del canto: 0.3 mm = corte de troquel, t/2 = pliegue enrollado. */
function panel(w: number, h: number, t: number, corner: number, edge: number): PanelGeo {
  const e = Math.min(edge, t / 2);
  const plate = roundedPlate({
    width: w,
    depth: h,
    thickness: t,
    cornerRadius: Math.max(corner, e),
    topEdge: e,
    bottomEdge: e,
    cornerSegments: 10,
    edgeSegments: e > 0.001 ? 8 : 3,
  });
  // roundedPlate viene acostada (cara de arriba en +Y): se para y se corre
  // para que la cara exterior quede en z = 0.
  const m = new THREE.Matrix4().makeTranslation(0, 0, -t).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
  for (const g of [plate.top, plate.side, plate.bottom]) g.applyMatrix4(m);
  const hasEdge = t - 2 * e > 1e-5;
  if (!hasEdge) plate.side.dispose();
  return { out: plate.top, edge: hasEdge ? plate.side : null, inn: plate.bottom };
}

/** Polígono convexo con esquinas redondeadas: `[x, y, radio]` por vértice,
 *  en sentido antihorario. Radio 0 = esquina viva (la línea de pliegue). */
function roundedPoly(verts: [number, number, number][], segments = 8): [number, number][] {
  const out: [number, number][] = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = verts[(i + n - 1) % n];
    const [bx, by, r] = verts[i];
    const [cx, cy] = verts[(i + 1) % n];
    if (r <= 0) {
      out.push([bx, by]);
      continue;
    }
    const la = Math.hypot(ax - bx, ay - by);
    const lc = Math.hypot(cx - bx, cy - by);
    const u = [(ax - bx) / la, (ay - by) / la];
    const v = [(cx - bx) / lc, (cy - by) / lc];
    const half = Math.acos(THREE.MathUtils.clamp(u[0] * v[0] + u[1] * v[1], -1, 1)) / 2;
    const d = r / Math.tan(half);
    const bl = Math.hypot(u[0] + v[0], u[1] + v[1]);
    const k = r / Math.sin(half) / bl;
    const ox = bx + (u[0] + v[0]) * k;
    const oy = by + (u[1] + v[1]) * k;
    const a0 = Math.atan2(by + u[1] * d - oy, bx + u[0] * d - ox);
    let da = Math.atan2(by + v[1] * d - oy, bx + v[0] * d - ox) - a0;
    while (da > Math.PI) da -= Math.PI * 2;
    while (da < -Math.PI) da += Math.PI * 2;
    for (let j = 0; j <= segments; j++) out.push([ox + Math.cos(a0 + (da * j) / segments) * r, oy + Math.sin(a0 + (da * j) / segments) * r]);
  }
  return out;
}

/** Como `panel` pero con contorno libre (solapas troqueladas): contorno
 *  antihorario en XY, cara exterior en z = 0, canto de corte con un chaflán
 *  mínimo que agarra la luz. Devuelve afuera / corte / adentro. */
function sheet(outline: [number, number][], t: number, bevel = 0.0004): PanelGeo {
  const n = outline.length;
  const nrm = outline.map((_, i) => {
    const a = outline[(i + n - 1) % n];
    const b = outline[(i + 1) % n];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
  });
  const perim = [0];
  for (let i = 0; i < n; i++) {
    const a = outline[i];
    const b = outline[(i + 1) % n];
    perim.push(perim[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const inset = outline.map(([x, y], i) => new THREE.Vector2(x - nrm[i][0] * bevel, y - nrm[i][1] * bevel));
  const tris = THREE.ShapeUtils.triangulateShape(inset, []);
  const S = Math.SQRT1_2;
  const make = (pos: number[], nor: number[], uv: number[], idx: number[]) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
    g.setIndex(idx);
    return g;
  };
  /** Tapa plana + chaflán de una cara (dir = +1 afuera, −1 adentro). */
  const face = (dir: number) => {
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    const zf = dir > 0 ? 0 : -t;
    const ze = dir > 0 ? -bevel : -t + bevel;
    for (const p of inset) {
      pos.push(p.x, p.y, zf);
      nor.push(0, 0, dir);
      uv.push(p.x * dir, p.y);
    }
    for (const [a, b, c] of tris) idx.push(a, dir > 0 ? b : c, dir > 0 ? c : b);
    // Chaflán: anillo de la cara y anillo del canto, con normal a 45°.
    for (let j = 0; j <= n; j++) {
      const i = j % n;
      pos.push(inset[i].x, inset[i].y, zf, outline[i][0], outline[i][1], ze);
      nor.push(nrm[i][0] * S, nrm[i][1] * S, dir * S, nrm[i][0] * S, nrm[i][1] * S, dir * S);
      uv.push(inset[i].x * dir, inset[i].y, outline[i][0] * dir, outline[i][1]);
      if (j < n) {
        const a = n + j * 2;
        if (dir > 0) idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
        else idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
      }
    }
    return make(pos, nor, uv, idx);
  };
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= n; j++) {
    const i = j % n;
    pos.push(outline[i][0], outline[i][1], -bevel, outline[i][0], outline[i][1], -t + bevel);
    nor.push(nrm[i][0], nrm[i][1], 0, nrm[i][0], nrm[i][1], 0);
    uv.push(perim[j], t - bevel, perim[j], bevel);
    if (j < n) {
      const a = j * 2;
      idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  return { out: face(1), edge: make(pos, nor, uv, idx), inn: face(-1) };
}

/** Textura del canto corrugado: dos liners y la onda en el medio. Un período
 *  por repetición en u; en v cubre el espesor (uv de pared = arco, altura). */
function fluteTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 64;
  cv.height = 32;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#4a321d'; // hueco entre ondas, en sombra
  g.fillRect(0, 0, 64, 32);
  g.strokeStyle = '#a57d52';
  g.lineWidth = 4.5;
  g.beginPath();
  for (let x = -4; x <= 68; x++) {
    const y = 16 + 9.5 * Math.sin((x / 64) * Math.PI * 2);
    if (x === -4) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.stroke();
  g.fillStyle = '#c69c6d';
  g.fillRect(0, 0, 64, 5.5);
  g.fillRect(0, 26.5, 64, 5.5);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.repeat.set(1 / FLUTE_PITCH, 1 / T);
  tex.anisotropy = 4;
  return tex;
}

/** Texturas propias del LINER (la cara lisa del cartón). El detalle
 *  `cardboard` del kit lee como papel arrugado y, en blanco, como manchado;
 *  acá va lo que tiene un mailer de verdad: fibra fina peinada en el sentido
 *  de máquina, un moteado muy suave y el «washboard» (las ondas de adentro
 *  que se marcan apenas en la cara). Tilea: todo el ruido es periódico. */
function linerTextures(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const N = 512;
  const hash = (x: number, y: number, seed: number) => {
    const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return n - Math.floor(n);
  };
  /** Ruido de valor periódico: `fx`×`fy` celdas en el tile. */
  const noise = (u: number, v: number, fx: number, fy: number, seed: number) => {
    const x = u * fx;
    const y = v * fy;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = x - x0;
    const ty = y - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const at = (i: number, j: number) => hash(((i % fx) + fx) % fx, ((j % fy) + fy) % fy, seed);
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return a + (b - a) * sy;
  };
  const mk = () => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = N;
    const g = cv.getContext('2d')!;
    return { cv, g, img: g.createImageData(N, N) };
  };
  const alb = mk();
  const bmp = mk();
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const u = i / N;
      const v = j / N;
      // Fibras: ruido muy estirado a lo largo de v (sentido de máquina).
      const fiber = noise(u, v, 256, 40, 1) * 0.55 + noise(u, v, 128, 72, 2) * 0.45 - 0.5;
      const grain = noise(u, v, 256, 256, 3) - 0.5;
      const mottle = noise(u, v, 5, 4, 4) * 0.65 + noise(u, v, 11, 9, 5) * 0.35 - 0.5;
      const wave = Math.cos(u * 16 * Math.PI * 2); // 16 ondas por tile
      const a = 0.955 + 0.032 * fiber + 0.03 * grain + 0.035 * mottle + 0.004 * wave;
      const k = (j * N + i) * 4;
      const c = Math.round(THREE.MathUtils.clamp(a, 0, 1) * 255);
      alb.img.data[k] = c;
      alb.img.data[k + 1] = c;
      alb.img.data[k + 2] = Math.round(c * (1 + 0.03 * fiber)); // la fibra oscura tira al marrón
      alb.img.data[k + 3] = 255;
      const h = 0.5 + 0.1 * wave + 0.16 * fiber + 0.18 * grain + 0.1 * mottle;
      const hc = Math.round(THREE.MathUtils.clamp(h, 0, 1) * 255);
      bmp.img.data[k] = bmp.img.data[k + 1] = bmp.img.data[k + 2] = hc;
      bmp.img.data[k + 3] = 255;
    }
  }
  const tex = (m: ReturnType<typeof mk>, srgb: boolean) => {
    m.g.putImageData(m.img, 0, 0);
    const t = new THREE.CanvasTexture(m.cv);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1 / LINER_TILE, 1 / LINER_TILE);
    t.anisotropy = 8;
    return t;
  };
  return { albedo: tex(alb, true), bump: tex(bmp, false) };
}

/** Cinta de embalar: una tira que viene por la tapa, dobla sobre el canto
 *  enrollado del frente y baja. Perfil en (z, y), extruido en X. */
function tapeGeometry(s: Size): THREE.BufferGeometry {
  const lift = 0.00025;
  const r = T + lift; // mismo radio que el canto del frente
  const zf = s.d / 2;
  const prof: [number, number][] = [];
  const n0 = 6;
  for (let i = 0; i <= n0; i++) prof.push([zf - TAPE_TOP + ((TAPE_TOP - T) * i) / n0, s.h + lift]);
  const arc = 10;
  for (let i = 1; i <= arc; i++) {
    const a = (i / arc) * (Math.PI / 2);
    prof.push([zf - T + Math.sin(a) * r, s.h - T + Math.cos(a) * r]);
  }
  for (let i = 1; i <= n0; i++) prof.push([zf + lift, s.h - T - ((TAPE_FRONT - T) * i) / n0]);
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let len = 0;
  prof.forEach(([z, y], i) => {
    if (i) len += Math.hypot(z - prof[i - 1][0], y - prof[i - 1][1]);
    pos.push(-TAPE_W / 2, y, z, TAPE_W / 2, y, z);
    uv.push(0, len, TAPE_W, len);
    if (i) {
      const a = (i - 1) * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ---------------------------------------------------------- producto ----

const DEFAULTS: Opts = { open: false, size: 'm', color: KRAFT, inner: 'kraft', tape: false };

const def: ProductDef = {
  id: 'box',
  name: 'Caja de envío',
  category: 'packaging',
  description: 'Caja mailer de cartón corrugado con tapa, para abrir y mostrar por dentro.',
  order: 60,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M6 20l18-7 18 7v15l-18 7-18-7z"/><path d="M6 20l18 7 18-7"/><path d="M24 27v15"/>' +
    '<path d="M15 16.5l18 7v6" stroke-width="1.5"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    { id: 'open', label: 'Abierta', type: 'toggle', default: false },
    {
      id: 'size',
      label: 'Tamaño',
      type: 'select',
      default: 'm',
      choices: Object.entries(SIZES).map(([value, s]) => ({ value, label: s.label })),
    },
    { id: 'color', label: 'Color del cartón', type: 'color', default: KRAFT, swatches: [KRAFT, '#f4f2ec', '#1c1b1a', '#e8c9c1', '#9db3a0', '#27324a'] },
    {
      id: 'inner',
      label: 'Interior',
      type: 'select',
      default: 'kraft',
      choices: [
        { value: 'kraft', label: 'Kraft natural' },
        { value: 'match', label: 'Igual al exterior' },
      ],
    },
    { id: 'tape', label: 'Cinta de embalar', type: 'toggle', default: false },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const s = sizeOf(ctx.options);
    const lid = lidOf(s);
    const open = isOpen(ctx.options);
    const outerColor = String(ctx.options.color ?? KRAFT);
    const innerColorOf = (mode: OptionValue | undefined, outer: string) => (mode === 'match' ? outer : KRAFT);
    const root = new THREE.Group();

    // La cara "de afuera" de la plancha lleva el color elegido; la de adentro,
    // kraft (o el mismo color). Ojo: en la doble pared el cartón se enrolla,
    // así que el lado interior del frente y los laterales es cara de AFUERA.
    // El liner de un mailer es papel LISO: se reemplaza el detalle del kit
    // por texturas propias (ver `linerTextures`).
    const linerTex = linerTextures();
    const liner = (m: THREE.MeshPhysicalMaterial): THREE.MeshPhysicalMaterial => {
      // Los mapas del kit quedan en su caché (no se disponen acá).
      m.map = linerTex.albedo;
      m.normalMap = null;
      m.bumpMap = linerTex.bump;
      m.bumpScale = LINER_BUMP;
      m.roughness = 0.9;
      return m;
    };
    const innerColor = innerColorOf(ctx.options.inner, outerColor);
    const matTop = liner(ctx.kit.printable('cardboard', ctx.art.top, { color: outerColor, finish: 'ink' }));
    const matFront = liner(ctx.kit.printable('cardboard', ctx.art.front, { color: outerColor, finish: 'ink' }));
    const matOuter = liner(ctx.kit.surface('cardboard', { color: outerColor }));
    const matInner = liner(ctx.kit.surface('cardboard', { color: innerColor }));
    const matInside = liner(ctx.kit.printable('cardboard', ctx.art.inside, { color: innerColor, finish: 'ink' }));
    const flute = fluteTexture();
    const matEdge = new THREE.MeshStandardMaterial({ map: flute, roughness: 0.92, metalness: 0 });

    /** Arma un panel como grupo de 2–3 mallas (afuera / corte / adentro). */
    const add = (
      parent: THREE.Object3D,
      p: PanelGeo,
      outMat: THREE.Material,
      innMat: THREE.Material,
      edgeMat: THREE.Material = matEdge, // corte de troquel; en un pliegue va el liner
    ): THREE.Group => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(p.out, outMat), new THREE.Mesh(p.inn, innMat));
      if (p.edge) g.add(new THREE.Mesh(p.edge, edgeMat));
      parent.add(g);
      return g;
    };

    // --- Bandeja ---
    // Frente: doble pared, canto enrollado. Es la zona `front`.
    // El enrollado real no es un medio caño: son dos hendidos con un lomo
    // plano entre medio. Radio chico + lomo de liner = silueta nítida.
    const front = panel(s.w, s.h, 2 * T, FOLD * 1.2, FOLD);
    setArtUvPlanar(front.out, { facing: '+z', width: s.w, height: s.h });
    add(root, front, matFront, matOuter, matOuter).position.set(0, s.h / 2, s.d / 2);

    // Fondo: pared simple hasta arriba; su canto redondo es el pliegue de la
    // bisagra (la tapa nace justo detrás, sin mostrar corte).
    const backH = s.h;
    const back = add(root, panel(s.w, backH, T, T * 0.8, T * 0.48), matOuter, matInner);
    back.rotation.y = Math.PI;
    back.position.set(0, backH / 2, -s.d / 2);

    // Laterales: doble pared entre el fondo y el frente. Se meten un poco en
    // ambos para que la unión sea una ranura fina y no un surco.
    const bite = T * 0.55;
    const z0 = -s.d / 2 + T - bite;
    const z1 = s.d / 2 - 2 * T + bite;
    for (const sx of [1, -1]) {
      const side = add(root, panel(z1 - z0, s.h, 2 * T, FOLD * 1.2, FOLD), matOuter, matOuter, matOuter);
      side.rotation.y = (sx * Math.PI) / 2;
      side.position.set((sx * s.w) / 2, s.h / 2, (z0 + z1) / 2);
    }

    // Piso (por adentro de las paredes).
    const floor = add(root, panel(s.w - 2 * T, s.d - 2 * T, T, T, 0.0003), matInner, matOuter);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, T, 0);

    // --- Tapa (pivota sobre su arista interior de atrás: al abrir, el corte
    // queda escondido dentro del pliegue del fondo) ---
    const lidPivot = new THREE.Group();
    lidPivot.position.set(0, s.h - T, -s.d / 2 + T + HINGE);
    // Cerrada sin cinta queda apenas levantada adelante (el cartón tiene memoria).
    lidPivot.rotation.x = open ? -OPEN_ANGLE : hasTape(ctx.options) ? 0 : -THREE.MathUtils.degToRad(0.28);
    root.add(lidPivot);

    // Los cuatro bordes de la tapa son PLIEGUES (bisagra, solapa y orejas), no
    // cortes: canto redondo de liner. La onda sólo asoma en solapas y orejas.
    const lidGeo = panel(lid.w, lid.d, T, 0.0022, T * 0.46);
    setArtUvPlanar(lidGeo.out, { facing: '+z', width: lid.w, height: lid.d });
    // Interior: abierta, se mira desde el frente con el borde delantero de la
    // tapa arriba → el lienzo va girado 180° respecto de la cara de afuera.
    setArtUvPlanar(lidGeo.inn, { facing: '-z', width: lid.w, height: lid.d, rotation: Math.PI });
    const lidMesh = add(lidPivot, lidGeo, matTop, matInside, matOuter);
    lidMesh.rotation.x = -Math.PI / 2;
    lidMesh.position.set(0, T, lid.d / 2);

    // Solapa frontal: cuelga del borde delantero y entra detrás del frente.
    // Abierta se relaja hacia afuera, como el cartón que conserva el pliegue.
    const flapH = s.h - 2 * T - 0.003;
    const flapW = lid.w - 0.003;
    const flapPivot = new THREE.Group();
    flapPivot.position.set(0, 0, lid.d);
    flapPivot.rotation.x = open ? -THREE.MathUtils.degToRad(26) : 0;
    lidPivot.add(flapPivot);
    const flapR = Math.min(0.012, flapH * 0.3);
    const flapShape = roundedPoly([
      [flapW / 2, 0, 0],
      [-flapW / 2, 0, 0],
      [-flapW / 2 + 0.004, -flapH, flapR],
      [flapW / 2 - 0.004, -flapH, flapR],
    ]);
    add(flapPivot, sheet(flapShape, T), matOuter, matInner);

    // Orejas laterales: bajan por adentro de los laterales. Troqueladas en
    // trapecio con las puntas redondeadas, para que entren sin trabarse.
    const earH = s.h - 2 * T - 0.005;
    const earL = lid.d - 0.012;
    const earR = Math.min(0.014, earH * 0.3);
    const earSlope = Math.min(0.02, earH * 0.4);
    const earShape = roundedPoly([
      [earL / 2, 0, 0],
      [-earL / 2, 0, 0],
      [-earL / 2 + earSlope, -earH, earR],
      [earL / 2 - earSlope, -earH, earR],
    ]);
    for (const sx of [1, -1]) {
      const earPivot = new THREE.Group();
      earPivot.position.set((sx * lid.w) / 2, 0, lid.d * 0.5);
      earPivot.rotation.z = open ? sx * THREE.MathUtils.degToRad(14) : 0;
      lidPivot.add(earPivot);
      add(earPivot, sheet(earShape, T), matOuter, matInner).rotation.y = (sx * Math.PI) / 2;
    }

    setShadows(root);

    // --- Cinta (sólo cerrada: abierta ya está cortada) ---
    // Film transparente en dos pasadas: un tinte ámbar muy leve y, encima, el
    // brillo sumado (base negra + blending aditivo = sólo reflejo). Con una sola
    // malla translúcida el reflejo se multiplica por la opacidad y queda un
    // parche lechoso en vez de una cinta.
    if (hasTape(ctx.options) && !open) {
      const tapeGeo = tapeGeometry(s);
      const tint = new THREE.MeshBasicMaterial({ color: '#c79a5a', transparent: true, opacity: 0.17, depthWrite: false });
      const gloss = new THREE.MeshPhysicalMaterial({
        color: 0x000000,
        roughness: 0.16,
        metalness: 0,
        specularIntensity: 1,
        ior: 1.6,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      // transparente: no proyecta sombra ni frena el clic sobre el arte
      const tintMesh = new THREE.Mesh(tapeGeo, tint);
      tintMesh.renderOrder = 2;
      const glossMesh = new THREE.Mesh(tapeGeo, gloss);
      glossMesh.renderOrder = 3;
      root.add(tintMesh, glossMesh);
    }

    let inner = ctx.options.inner;
    let outer = outerColor;
    const paint = () => {
      for (const m of [matTop, matFront, matOuter]) ctx.kit.setColor(m, outer);
      for (const m of [matInner, matInside]) ctx.kit.setColor(m, innerColorOf(inner, outer));
    };

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; abrir, tamaño y cinta cambian la geometría.
        if (id === 'color') outer = String(value);
        else if (id === 'inner') inner = value;
        else return false;
        paint();
        return true;
      },
      dispose() {
        disposeTree(root);
        // texturas propias (no son del kit ni del motor)
        flute.dispose();
        linerTex.albedo.dispose();
        linerTex.bump.dispose();
      },
    };
  },
};

export default def;
