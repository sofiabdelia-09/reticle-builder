// PÓSTER ENMARCADO — cuadro apoyado en el piso, inclinado contra una pared
// implícita (o parado). De adelante hacia atrás: moldura (perfil barrido con
// ingletes reales), vidrio, paspartú con bisel a 45°, lámina y tapa de MDF
// con pestañas y colgador.
//
// La moldura se modela de pie y centrada (frente en z = 0, fondo en z = −D) y
// después todo el conjunto se inclina y se apoya: `place()` es la única
// fuente de verdad de esa transformación (la usan `build` y las vistas).
//
// Zona `art`:
// - con paspartú = la ventana (lo que se ve);
// - sin paspartú = la lámina entera (formato nominal); el marco pisa 4 mm por
//   lado, como en un cuadro real, y la guía del editor lo marca.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef, SurfaceKind } from '../types';
import { disposeTree, mergeGeometries, setArtUvPlanar, setShadows, setUvBox, tubeAlong } from '../geo';

type Opts = Record<string, OptionValue>;

// ------------------------------------------------------------ medidas ----

const FORMATS: Record<string, { label: string; w: number; h: number }> = {
  '50x70': { label: '50 × 70 cm', w: 0.5, h: 0.7 },
  '30x40': { label: '30 × 40 cm', w: 0.3, h: 0.4 },
  a3: { label: 'A3 · 29,7 × 42 cm', w: 0.297, h: 0.42 },
  sq50: { label: 'Cuadrado · 50 × 50 cm', w: 0.5, h: 0.5 },
};

/** Cuánto pisa el labio del marco a la lámina / paspartú, por lado. */
const LIP_OVERLAP = 0.004;
const GLASS_THICK = 0.002;
const MAT_THICK = 0.0024;
/** Tangente de la inclinación de la normal del vidrio en las esquinas. */
const GLASS_BOW = 0.13;
const LEAN_DEG = 7;
/** Grano fino: con la escala por defecto, bajo una luz rasante el papel se
 *  ve ondulado en manchones de 2 cm. */
const PAPER_DETAIL = 48;

/** Punto del perfil de la moldura: `a` = distancia hacia adentro desde el
 *  borde exterior, `z` = profundidad (0 = frente), `r` = radio del redondeo. */
type ProfilePoint = [a: number, z: number, r?: number];

interface Moulding {
  label: string;
  face: number; // ancho visto de frente
  depth: number;
  /** Del canto exterior (atrás) al labio interior (donde apoya el vidrio). */
  front: ProfilePoint[];
}

const MOULDINGS: Record<string, Moulding> = {
  // Galería: fino y profundo, vidrio bien hundido.
  slim: {
    label: 'Galería · fino',
    face: 0.014,
    depth: 0.03,
    front: [
      [0, 0, 0.0012],
      [0.014, 0, 0.0009],
      [0.014, -0.009],
    ],
  },
  // Clásico: filete exterior, caída suave y labio interior.
  classic: {
    label: 'Clásico · con bisel',
    face: 0.026,
    depth: 0.022,
    front: [
      [0, 0, 0.0022],
      [0.008, 0, 0.004],
      [0.02, -0.0055, 0.004],
      [0.026, -0.0055, 0.0009],
      [0.026, -0.0095],
    ],
  },
  // Ancho: chaflán exterior, plano generoso y doble escalón interior.
  wide: {
    label: 'Ancho · escalonado',
    face: 0.042,
    depth: 0.026,
    front: [
      [0, -0.006, 0.0015],
      [0.006, 0, 0.002],
      [0.024, 0, 0.0025],
      [0.031, -0.006, 0.003],
      [0.036, -0.006, 0.0008],
      [0.036, -0.0085, 0.0008],
      [0.042, -0.0085, 0.0008],
      [0.042, -0.0125],
    ],
  },
};

interface Finish {
  label: string;
  kind: SurfaceKind;
  color: string;
  roughness?: number;
  metalness?: number;
  detailScale?: number;
}

const FINISHES: Record<string, Finish> = {
  black: { label: 'Negro', kind: 'soft-plastic', color: '#161617', roughness: 0.42, detailScale: 40 },
  white: { label: 'Blanco', kind: 'soft-plastic', color: '#f3f1ec', roughness: 0.46, detailScale: 40 },
  oak: { label: 'Roble', kind: 'wood', color: '#cfa873', detailScale: 11 },
  walnut: { label: 'Nogal', kind: 'wood', color: '#6f4a2f', detailScale: 11 },
  // Pan de oro: más pálido y liso que un amarillo saturado, que se lee mostaza.
  gold: { label: 'Dorado', kind: 'metal', color: '#e7c583', roughness: 0.27, metalness: 1, detailScale: 14 },
};

interface Layout {
  sheetW: number; // lámina (formato nominal ya orientado)
  sheetH: number;
  outerW: number;
  outerH: number;
  sightW: number; // abertura del marco
  sightH: number;
  mat: boolean;
  matBorder: number; // ancho visible del paspartú
  artW: number; // zona imprimible
  artH: number;
  moulding: Moulding;
  lean: number; // radianes
}

function layoutOf(o: Opts): Layout {
  const f = FORMATS[String(o.format)] ?? FORMATS['50x70'];
  const landscape = o.orientation === 'landscape';
  const sheetW = landscape ? f.h : f.w;
  const sheetH = landscape ? f.w : f.h;
  const moulding = MOULDINGS[String(o.profile)] ?? MOULDINGS.classic;
  const sightW = sheetW - LIP_OVERLAP * 2;
  const sightH = sheetH - LIP_OVERLAP * 2;
  const mat = o.mat !== false;
  // ~12 % del lado corto, redondeado a medio centímetro (6 cm en un 50 × 70).
  const matBorder = Math.round(Math.min(sheetW, sheetH) * 0.12 * 200) / 200;
  return {
    sheetW,
    sheetH,
    outerW: sightW + moulding.face * 2,
    outerH: sightH + moulding.face * 2,
    sightW,
    sightH,
    mat,
    matBorder,
    artW: mat ? sightW - matBorder * 2 : sheetW,
    artH: mat ? sightH - matBorder * 2 : sheetH,
    moulding,
    lean: o.pose === 'upright' ? 0 : THREE.MathUtils.degToRad(LEAN_DEG),
  };
}

/** Del sistema "de pie" (centro del cuadro en el origen, frente en z = 0) al
 *  del producto ya inclinado, apoyado en y = 0 y centrado en Z. */
function place(L: Layout): { offset: THREE.Vector3; at: (x: number, y: number, z: number) => THREE.Vector3 } {
  const c = Math.cos(L.lean);
  const s = Math.sin(L.lean);
  const hh = L.outerH / 2;
  const D = L.moulding.depth;
  const yMin = -hh * c - D * s; // arista trasera de abajo
  const zMin = -hh * s - D * c;
  const zMax = hh * s;
  const offset = new THREE.Vector3(0, -yMin, -(zMin + zMax) / 2);
  return { offset, at: (x, y, z) => new THREE.Vector3(x, y * c + z * s + offset.y, -y * s + z * c + offset.z) };
}

// ----------------------------------------------------------- geometría ----

interface ProfileSeg {
  a0: number;
  z0: number;
  a1: number;
  z1: number;
  n0: [number, number]; // normal (a, z) en cada extremo
  n1: [number, number];
  s0: number; // longitud de arco acumulada
  s1: number;
}

/** Polilínea con esquinas redondeadas → tramos con normales analíticas. Los
 *  planos llevan la misma normal en ambos extremos (si se promediara con el
 *  arco vecino, la cara plana entera saldría con un degradé falso). La normal
 *  queda a la izquierda del sentido de avance. */
function buildProfile(points: ProfilePoint[], arcSegments = 6): ProfileSeg[] {
  const segs: ProfileSeg[] = [];
  let s = 0;
  const push = (a0: number, z0: number, a1: number, z1: number, n0: [number, number], n1: [number, number]) => {
    const len = Math.hypot(a1 - a0, z1 - z0);
    if (len < 1e-7) return;
    segs.push({ a0, z0, a1, z1, n0, n1, s0: s, s1: s + len });
    s += len;
  };
  let cur: [number, number] = [points[0][0], points[0][1]];
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    const prev = points[i - 1];
    const d0x = p[0] - prev[0];
    const d0z = p[1] - prev[1];
    const l0 = Math.hypot(d0x, d0z);
    const t0: [number, number] = [d0x / l0, d0z / l0];
    const n0: [number, number] = [-t0[1], t0[0]];
    const next = points[i + 1];
    const r = p[2] ?? 0;
    if (!next || r <= 0) {
      push(cur[0], cur[1], p[0], p[1], n0, n0);
      cur = [p[0], p[1]];
      continue;
    }
    const d1x = next[0] - p[0];
    const d1z = next[1] - p[1];
    const l1 = Math.hypot(d1x, d1z);
    const t1: [number, number] = [d1x / l1, d1z / l1];
    const cross = t0[0] * t1[1] - t0[1] * t1[0];
    const phi = Math.atan2(cross, t0[0] * t1[0] + t0[1] * t1[1]); // giro con signo
    // El redondeo no puede comerse más de la mitad de cada tramo vecino.
    const cut = Math.min(r * Math.tan(Math.abs(phi) / 2), l0 * 0.48, l1 * 0.48);
    const rad = cut / Math.tan(Math.abs(phi) / 2);
    const side = phi > 0 ? 1 : -1; // centro a la izquierda si gira a la izquierda
    const tx = p[0] - t0[0] * cut;
    const tz = p[1] - t0[1] * cut;
    push(cur[0], cur[1], tx, tz, n0, n0);
    const cx = tx + side * rad * n0[0];
    const cz = tz + side * rad * n0[1];
    const steps = Math.max(2, Math.round((arcSegments * Math.abs(phi)) / (Math.PI / 2)));
    let pa = tx;
    let pz = tz;
    let pn = n0;
    for (let k = 1; k <= steps; k++) {
      const ang = (phi * k) / steps;
      const cs = Math.cos(ang);
      const sn = Math.sin(ang);
      const n: [number, number] = [n0[0] * cs - n0[1] * sn, n0[0] * sn + n0[1] * cs];
      const qa = cx - side * rad * n[0];
      const qz = cz - side * rad * n[1];
      push(pa, pz, qa, qz, pn, n);
      pa = qa;
      pz = qz;
      pn = n;
    }
    cur = [pa, pz];
  }
  return segs;
}

/** Barre un perfil por los cuatro lados de un rectángulo `w × h` (medidas
 *  exteriores, `a` hacia adentro) con cortes a inglete. Cada lado es una
 *  pieza aparte: las normales no se promedian en la esquina y la veta cambia
 *  de dirección, como en una moldura cortada a 45°. `uv` en metros: v a lo
 *  largo del listón (la veta de `wood`), u a través; `grainAlongU` los
 *  intercambia (el cepillado de `metal` corre por u). */
function sweepRect(w: number, h: number, profile: ProfileSeg[], grainAlongU = false): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  // [a lo largo], [hacia adentro], medio largo, medio ancho
  const sides: [[number, number], [number, number], number, number][] = [
    [[1, 0], [0, 1], w / 2, h / 2],
    [[0, 1], [-1, 0], h / 2, w / 2],
    [[-1, 0], [0, -1], w / 2, h / 2],
    [[0, -1], [1, 0], h / 2, w / 2],
  ];
  sides.forEach(([al, inw, hl, ha], k) => {
    // Cada listón sale de otra parte de la tabla: la veta no continúa.
    const shift = k * 0.173;
    for (const sg of profile) {
      const base = pos.length / 3;
      const ends: [number, number, [number, number], number][] = [
        [sg.a0, sg.z0, sg.n0, sg.s0],
        [sg.a1, sg.z1, sg.n1, sg.s1],
      ];
      for (const [a, z, n, s] of ends) {
        for (const e of [-1, 1]) {
          const t = e * (hl - a);
          const across = -(ha - a);
          pos.push(al[0] * t + inw[0] * across, al[1] * t + inw[1] * across, z);
          nor.push(inw[0] * n[0], inw[1] * n[0], n[1]);
          if (grainAlongU) uv.push(t + shift, s + shift);
          else uv.push(s + shift, t + shift);
        }
      }
      idx.push(base, base + 1, base + 3, base, base + 3, base + 2);
    }
  });
  // El sentido de los triángulos depende del sentido del perfil: se decide
  // contra la normal del primer triángulo no degenerado.
  const P = (i: number) => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  for (let t = 0; t < idx.length; t += 3) {
    const a = P(idx[t]);
    const g = P(idx[t + 1]).sub(a).cross(P(idx[t + 2]).sub(a));
    if (g.lengthSq() < 1e-16) continue;
    const i = idx[t];
    if (g.dot(new THREE.Vector3(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2])) < 0) {
      for (let q = 0; q < idx.length; q += 3) {
        const tmp = idx[q + 1];
        idx[q + 1] = idx[q + 2];
        idx[q + 2] = tmp;
      }
    }
    break;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/** Rectángulo plano en z, mirando a +Z o −Z, con `uv` en metros. */
function quad(w: number, h: number, z: number, back = false): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(w, h);
  if (back) geo.rotateY(Math.PI);
  geo.translate(0, 0, z);
  const p = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) * (back ? -1 : 1), p.getY(i));
  return geo;
}

/** Vidrio: plano con las normales apenas combadas (como si la hoja pandeara
 *  un par de milímetros). En un plano perfecto el reflejo del ambiente es un
 *  velo uniforme que no se lee; combado, barre un tramo del ambiente y deja
 *  un degradé que se mueve con la cámara, que es lo que delata al vidrio. */
function glassPane(w: number, h: number, z: number): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(w, h, 20, 20);
  geo.translate(0, 0, z);
  const p = geo.getAttribute('position');
  const n = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  const half = Math.hypot(w, h) / 2;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    v.set((x / half) * GLASS_BOW, (y / half) * GLASS_BOW, 1).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
    uv.setXY(i, x, y);
  }
  return geo;
}

/** Sombra de contacto falsa: un aro negro que se desvanece hacia adentro,
 *  apoyado sobre la capa de abajo. El mapa de sombras no resuelve escalones
 *  de 2–10 mm, y sin esa penumbra el paspartú y la lámina se ven pegados al
 *  marco, como una calcomanía. */
function contactRing(w: number, h: number, width: number, z: number, strength: number): THREE.BufferGeometry {
  // La luz viene de arriba en todas las escenas: el labio de arriba sombrea
  // más que los costados y el de abajo casi nada. Pareja en los cuatro lados
  // se leía como un filete dibujado. Orden de `sweepRect`: abajo, der., arriba, izq.
  const bySide = [0.3, 0.62, 1, 0.62];
  const falloff = [1, 0.56, 0.26, 0.08, 0];
  const pts: ProfilePoint[] = falloff.map((_, i) => [(width * i) / (falloff.length - 1), z]);
  const geo = sweepRect(w, h, buildProfile(pts));
  const n = geo.getAttribute('position').count;
  // Gris que MULTIPLICA lo de abajo (1 = sin sombra).
  const col = new Float32Array(n * 3);
  // sweepRect emite, por lado y por tramo, 2 vértices del inicio y 2 del final.
  for (let v = 0; v < n; v++) {
    const seg = Math.floor(v / 4) % (falloff.length - 1);
    const side = Math.floor(v / (4 * (falloff.length - 1)));
    col.fill(1 - strength * bySide[side] * falloff[seg + (v % 4 >= 2 ? 1 : 0)], v * 3, v * 3 + 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** Cajita (herrajes del dorso) con `uv` en metros. */
function box(w: number, h: number, d: number, x: number, y: number, z: number, rotZ = 0): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(w, h, d);
  if (rotZ) geo.rotateZ(rotZ);
  geo.translate(x, y, z);
  return setUvBox(geo);
}

// ------------------------------------------------------- zonas y vistas ----

function areasFor(o: Opts): PrintArea[] {
  const L = layoutOf(o);
  const k = 2048 / Math.max(L.artW, L.artH);
  return [
    {
      id: 'art',
      label: 'Lámina',
      width: Math.round(L.artW * k),
      height: Math.round(L.artH * k),
      physicalCm: { w: Math.round(L.artW * 1000) / 10, h: Math.round(L.artH * 1000) / 10 },
      drawGuide(ctx, w, h) {
        const px = w / (L.artW * 1000); // px por mm
        ctx.save();
        ctx.lineWidth = Math.max(1.5, Math.max(w, h) / 700);
        if (!L.mat) {
          // Lo que queda debajo del labio del marco.
          const hid = LIP_OVERLAP * 1000 * px;
          ctx.fillStyle = 'rgba(244, 63, 94, .16)';
          ctx.beginPath();
          ctx.rect(0, 0, w, h);
          ctx.rect(hid, hid, w - hid * 2, h - hid * 2);
          ctx.fill('evenodd');
          ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
          ctx.strokeRect(hid, hid, w - hid * 2, h - hid * 2);
        }
        // Zona segura: 10 mm hacia adentro de lo visible.
        const safe = ((L.mat ? 0 : LIP_OVERLAP) + 0.01) * 1000 * px;
        ctx.setLineDash([ctx.lineWidth * 5, ctx.lineWidth * 4]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .7)';
        ctx.strokeRect(safe, safe, w - safe * 2, h - safe * 2);
        ctx.restore();
      },
    },
  ];
}

// Teleobjetivo: con 35° la cámara queda a un metro de un cuadro de 70 cm y
// las verticales fugan como en una foto de celular. Con 22° el cuadro se ve
// "de catálogo", con los lados casi paralelos.
const VIEW_FOV = 22;
const V_SPAN = 2 * Math.tan(THREE.MathUtils.degToRad(VIEW_FOV) / 2); // alto visible a distancia 1
const H_SPAN = V_SPAN * 1.5; // aspecto 3:2

function viewsFor(o: Opts): CameraView[] {
  const L = layoutOf(o);
  const D = L.moulding.depth;
  const pl = place(L);
  const c = pl.at(0, 0, -D / 2);
  /** Cámara orbitando el centro del cuadro (azimut / elevación en grados). */
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const depthZ = D + L.outerH * Math.sin(L.lean);
    const across = L.outerW * Math.abs(Math.cos(a)) + depthZ * Math.abs(Math.sin(a));
    const tall = L.outerH + depthZ * Math.abs(Math.sin(e));
    const dist = Math.max(across / H_SPAN, tall / V_SPAN) / fill;
    return {
      id,
      label,
      position: [c.x + Math.sin(a) * Math.cos(e) * dist, c.y + Math.sin(e) * dist, c.z + Math.cos(a) * Math.cos(e) * dist],
      target: [c.x, c.y, c.z],
      fov: VIEW_FOV,
    };
  };
  // Detalle: la esquina de arriba a la derecha, donde se leen el inglete, el
  // perfil de la moldura y el bisel del paspartú.
  const k = L.moulding.face + (L.mat ? L.matBorder : 0.02);
  const corner = pl.at(L.outerW / 2 - k * 0.55, L.outerH / 2 - k * 0.55, -0.004);
  const reach = Math.max(0.16, k * 2.6);
  const leanDeg = THREE.MathUtils.radToDeg(L.lean);
  return [
    orbit('three-quarter', 'Tres cuartos', 24, 4, 0.84),
    // De frente = perpendicular a la lámina (acompaña la inclinación).
    orbit('front', 'Frente', 0, leanDeg, 0.84),
    orbit('left', 'Tres cuartos izq.', -36, 8, 0.82),
    {
      id: 'detail',
      label: 'Detalle de esquina',
      position: [corner.x + reach * 0.62, corner.y + reach * 0.42, corner.z + reach * 1.05],
      target: [corner.x, corner.y, corner.z],
      fov: 30,
    },
    orbit('back', 'Dorso', 154, 8, 0.82),
  ];
}

const DEFAULTS: Opts = {
  format: '50x70',
  orientation: 'portrait',
  frame: 'oak',
  profile: 'classic',
  mat: true,
  matColor: '#f6f3ec',
  glass: true,
  pose: 'lean',
};

const def: ProductDef = {
  id: 'poster',
  name: 'Póster enmarcado',
  category: 'hogar',
  description: 'Cuadro con moldura real, paspartú biselado y vidrio, apoyado contra la pared.',
  order: 30,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="9" y="4" width="30" height="40" rx="1.5"/>' +
    '<rect x="15" y="10" width="18" height="28" stroke-width="1.5"/>' +
    '<path d="M9 4l6 6M39 4l-6 6M9 44l6-6M39 44l-6-6" stroke-width="1.3"/>' +
    '<path d="M18.5 32l4.5-6 3 3.5 2-2.5 2.5 5M21 17.5a1.6 1.6 0 1 0 .01 0" stroke-width="1.4"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'format',
      label: 'Formato',
      type: 'select',
      default: '50x70',
      choices: Object.entries(FORMATS).map(([value, f]) => ({ value, label: f.label })),
    },
    {
      id: 'orientation',
      label: 'Orientación',
      type: 'select',
      default: 'portrait',
      choices: [
        { value: 'portrait', label: 'Vertical' },
        { value: 'landscape', label: 'Horizontal' },
      ],
    },
    {
      id: 'frame',
      label: 'Marco',
      type: 'select',
      default: 'oak',
      choices: Object.entries(FINISHES).map(([value, f]) => ({ value, label: f.label })),
    },
    {
      id: 'profile',
      label: 'Moldura',
      type: 'select',
      default: 'classic',
      choices: Object.entries(MOULDINGS).map(([value, m]) => ({ value, label: m.label })),
    },
    { id: 'mat', label: 'Paspartú', type: 'toggle', default: true },
    { id: 'matColor', label: 'Color del paspartú', type: 'color', default: '#f6f3ec', swatches: ['#f6f3ec', '#e9e1d0', '#b9bcc0', '#2a2c30', '#141416', '#1f3a34'] },
    { id: 'glass', label: 'Vidrio', type: 'toggle', default: true },
    {
      id: 'pose',
      label: 'Posición',
      type: 'select',
      default: 'lean',
      choices: [
        { value: 'lean', label: 'Apoyado contra la pared' },
        { value: 'upright', label: 'Parado' },
      ],
    },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const o = ctx.options;
    const L = layoutOf(o);
    const M = L.moulding;
    const D = M.depth;
    let fin = FINISHES[String(o.frame)] ?? FINISHES.oak;
    const withGlass = o.glass !== false;
    const root = new THREE.Group();
    const body = new THREE.Group(); // el cuadro "de pie"; se inclina entero
    root.add(body);

    // --- Moldura. Perfil: rebaje trasero → dorso → canto exterior → frente → labio.
    const rabbetA = M.face - 0.0065; // hasta dónde llega la madera por detrás
    const first = M.front[0];
    const profile = buildProfile([
      [rabbetA, -D + 0.0045],
      [rabbetA, -D, 0.0006],
      [0, -D, 0.0012],
      ...(first[1] < 0 ? ([[0, first[1], first[2]]] as ProfilePoint[]) : []),
      ...(first[1] < 0 ? M.front.slice(1) : M.front),
      // La pared del labio sigue hasta pasar el vidrio y el paspartú: si
      // termina justo donde apoya el vidrio queda una ranura de décimas de
      // milímetro que a distancia titila como una línea de puntos.
      [M.face, M.front[M.front.length - 1][1] - 0.0055],
    ]);
    const zLip = M.front[M.front.length - 1][1];
    const frameMat = ctx.kit.surface(fin.kind, { color: fin.color, roughness: fin.roughness, metalness: fin.metalness, detailScale: fin.detailScale });
    // Laca: sin la pelusa del TPU, que a contraluz blanquea las caras rasantes.
    if (fin.kind === 'soft-plastic') frameMat.sheen = 0;
    body.add(new THREE.Mesh(sweepRect(L.outerW, L.outerH, profile, fin.kind === 'metal'), frameMat));

    // --- Capas, de adelante hacia atrás. Todas se meten en el rebaje.
    const innerW = L.sheetW + 0.002;
    const innerH = L.sheetH + 0.002;
    let z = zLip - 0.00015;

    const overlays: THREE.Mesh[] = []; // vidrio y penumbras: sin sombras propias
    // Paspartú y lámina no reciben el mapa de sombras: la sombra del labio
    // (1 cm) cae en un puñado de texels y sale como un serrucho. De eso se
    // encargan las penumbras falsas.
    const unshadowed: THREE.Mesh[] = [];
    const shade = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      blending: THREE.MultiplyBlending,
      premultipliedAlpha: true,
      depthWrite: false,
      toneMapped: false,
      // A 0,1 mm de la capa de abajo: desde lejos el z-buffer no las separa.
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -6,
    });
    const addShade = (w: number, h: number, width: number, zAt: number, strength: number) => {
      const m = new THREE.Mesh(contactRing(w, h, width, zAt + 0.0001, strength), shade);
      overlays.push(m);
      body.add(m);
    };

    if (withGlass) {
      // Sólo el reflejo: negro + mezcla aditiva deja pasar la lámina intacta
      // (la transmisión real la re-renderiza y la ablanda) y suma el brillo
      // especular del ambiente, que es lo único que se ve de un vidrio limpio.
      const glassMat = ctx.kit.surface('glass', { color: '#000000', roughness: 0.02 });
      glassMat.transmission = 0;
      glassMat.transparent = true;
      glassMat.blending = THREE.AdditiveBlending;
      glassMat.depthWrite = false;
      glassMat.ior = 1.85; // algo más reflectante que un float real: si no, no se lee
      glassMat.envMapIntensity = 2;
      const glass = new THREE.Mesh(glassPane(innerW, innerH, z), glassMat);
      glass.renderOrder = 2;
      overlays.push(glass);
      body.add(glass);
      z -= GLASS_THICK;
    }
    // Penumbra del labio del marco sobre lo que tenga debajo.
    const lipDrop = zLip - z + (L.mat ? 0 : 0.0002);
    addShade(L.sightW, L.sightH, 0.006 + lipDrop * 2.2, z - (L.mat ? 0 : 0.0002), 0.9);

    let matFace: THREE.MeshPhysicalMaterial | null = null;
    if (L.mat) {
      // Cartón con ventana: la cara y el bisel a 45° que deja ver el alma blanca.
      const border = (innerW - L.artW) / 2; // del borde del cartón a la ventana (atrás)
      const faceProfile = buildProfile([
        [0, z],
        [border - MAT_THICK, z],
      ]);
      const bevelProfile = buildProfile([
        [border - MAT_THICK, z],
        [border, z - MAT_THICK],
      ]);
      // Normal más frontal que la geométrica: el bisel de arriba mira al piso
      // y sin el rebote de la lámina (que acá no existe) sale casi negro.
      for (const sg of bevelProfile) sg.n0 = sg.n1 = [0.3, 0.954];
      matFace = ctx.kit.surface('matte-paper', { color: String(o.matColor ?? '#f6f3ec'), detailScale: 45 });
      const core = ctx.kit.surface('matte-paper', { color: '#fdfcf8', roughness: 0.8, detailScale: 30 });
      const matMesh = new THREE.Mesh(sweepRect(innerW, innerH, faceProfile), matFace);
      unshadowed.push(matMesh);
      body.add(matMesh);
      const bevel = new THREE.Mesh(sweepRect(innerW, innerH, bevelProfile), core);
      overlays.push(bevel); // 2 mm: el mapa de sombras sólo le mete acné
      body.add(bevel);
      z -= MAT_THICK;
    }

    // --- Lámina. Bajo vidrio el papel se lee más liso y saturado.
    z -= 0.0002;
    const sheet = quad(innerW, innerH, z);
    setArtUvPlanar(sheet, { facing: '+z', center: [0, 0, z], width: L.artW, height: L.artH });
    const paper = withGlass
      ? ctx.kit.printable('glossy-paper', ctx.art.art, { color: '#f7f5ef', finish: 'gloss', detailScale: PAPER_DETAIL })
      : ctx.kit.printable('matte-paper', ctx.art.art, { color: '#f7f5ef', finish: 'ink', detailScale: PAPER_DETAIL });
    const sheetMesh = new THREE.Mesh(sheet, paper);
    unshadowed.push(sheetMesh);
    body.add(sheetMesh);
    if (L.mat) addShade(L.artW, L.artH, 0.006, z, 0.8);

    // --- Dorso de taller de marcos: tapa de fibra, pestañas flexibles,
    // pitones con alambre para colgar, etiqueta y topes de fieltro.
    const zBack = -D + 0.004;
    const backW = L.outerW - rabbetA * 2 - 0.001;
    const backH = L.outerH - rabbetA * 2 - 0.001;
    // Fibra prensada lisa: el moteado de `cardboard` a este tamaño deja
    // manchones (o, achicado, un patrón que se repite a la vista).
    const board = ctx.kit.surface('matte-paper', { color: '#a98862', roughness: 0.86, detailScale: 30 });
    body.add(new THREE.Mesh(quad(backW, backH, zBack, true), board));

    const hardware: THREE.BufferGeometry[] = [];
    const tab = (x: number, y: number, vertical: boolean) =>
      hardware.push(box(0.017, 0.0065, 0.0008, x, y, zBack - 0.0004, vertical ? Math.PI / 2 : 0));
    const spread = (len: number) => {
      const n = Math.max(2, Math.round(len / 0.16));
      return Array.from({ length: n }, (_, i) => (-0.5 + (i + 0.5) / n) * len);
    };
    for (const x of spread(backW)) {
      tab(x, backH / 2 - 0.004, true);
      tab(x, -backH / 2 + 0.004, true);
    }
    for (const y of spread(backH)) {
      tab(backW / 2 - 0.004, y, false);
      tab(-backW / 2 + 0.004, y, false);
    }
    // Pitones a un tercio de la altura, atornillados a los listones laterales,
    // y el alambre trenzado entre los dos (flojo: cuelga apenas).
    const ringY = L.outerH / 2 - L.outerH * 0.3;
    const ringX = L.outerW / 2 - rabbetA / 2;
    const plateW = Math.min(0.009, rabbetA * 0.7);
    const zHw = -D - 0.0005;
    for (const sx of [-1, 1]) {
      hardware.push(box(plateW, 0.03, 0.001, sx * ringX, ringY, zHw));
      for (const dy of [-0.009, 0.009]) {
        const screw = new THREE.CylinderGeometry(0.0021, 0.0021, 0.0012, 12).rotateX(Math.PI / 2);
        hardware.push(setUvBox(screw.translate(sx * ringX, ringY + dy, zHw - 0.0008)));
      }
      // La argolla en D asoma hacia adentro.
      const ring = new THREE.TorusGeometry(0.0055, 0.0009, 8, 20, Math.PI).rotateZ(sx * (Math.PI / 2));
      hardware.push(setUvBox(ring.translate(sx * (ringX - plateW / 2), ringY, zHw - 0.0006)));
    }
    const steel = ctx.kit.surface('metal', { color: '#c9ccd1', roughness: 0.4 });
    body.add(new THREE.Mesh(mergeGeometries(hardware), steel));
    for (const g of hardware) g.dispose();

    const wireX = ringX - plateW / 2 - 0.005;
    const sag = L.outerW * 0.035;
    const wire = tubeAlong(
      Array.from({ length: 9 }, (_, i) => {
        const t = i / 8;
        const k = 1 - (2 * t - 1) ** 2; // parábola: 0 en los pitones, 1 al medio
        return new THREE.Vector3(-wireX + 2 * wireX * t, ringY - sag * k, zHw - 0.0012 - 0.001 * k);
      }),
      { radius: 0.001, radialSegments: 6, tubularSegments: 40 },
    );
    body.add(new THREE.Mesh(wire, ctx.kit.surface('metal', { color: '#9a9da3', roughness: 0.55, detailScale: 400 })));

    // Etiqueta del taller, abajo a la derecha (vista desde atrás).
    const labelW = Math.min(0.075, backW * 0.3);
    const label = quad(labelW, labelW * 0.6, zBack - 0.0003, true);
    label.translate(-(backW / 2 - labelW / 2 - 0.03), -(backH / 2 - labelW * 0.3 - 0.03), 0);
    body.add(new THREE.Mesh(label, ctx.kit.surface('matte-paper', { color: '#efe9dc', detailScale: 30 })));

    // Topes de fieltro en las esquinas de abajo: separan el marco de la pared.
    const bumpers: THREE.BufferGeometry[] = [];
    const bumpR = Math.min(0.006, rabbetA * 0.42);
    for (const sx of [-1, 1]) {
      const b = new THREE.CylinderGeometry(bumpR, bumpR, 0.0018, 20).rotateX(Math.PI / 2);
      bumpers.push(setUvBox(b.translate(sx * (L.outerW / 2 - rabbetA / 2), -L.outerH / 2 + rabbetA / 2 + 0.004, -D - 0.0009)));
    }
    body.add(new THREE.Mesh(mergeGeometries(bumpers), ctx.kit.surface('rubber', { color: '#26262a' })));
    for (const g of bumpers) g.dispose();

    // --- Inclinación y apoyo.
    const pl = place(L);
    body.rotation.x = -L.lean;
    body.position.copy(pl.offset);

    setShadows(root);
    for (const m of overlays) {
      // El vidrio no tiene que oscurecer la lámina con su propia sombra.
      m.castShadow = false;
      m.receiveShadow = false;
    }
    for (const m of unshadowed) m.receiveShadow = false;

    return {
      object: root,
      setOption(id, value) {
        if (id === 'matColor') {
          if (matFace) ctx.kit.setColor(matFace, String(value));
          return true; // sin paspartú no hay nada que pintar
        }
        if (id === 'frame') {
          // Mismo material base (laca ↔ laca, madera ↔ madera): alcanza con
          // repintar. Si cambia el tipo (o el sentido del cepillado), reconstruir.
          const next = FINISHES[String(value)];
          if (!next || next.kind !== fin.kind) return false;
          ctx.kit.setColor(frameMat, next.color);
          if (next.roughness !== undefined) frameMat.roughness = next.roughness;
          fin = next;
          return true;
        }
        return false; // todo lo demás cambia geometría o tipo de material
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
