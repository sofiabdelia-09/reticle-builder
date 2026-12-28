// FUNDA DE CELULAR — slim, vista principalmente de atrás.
//
// El lado impreso (dorso de la funda) mira a +Z: es la cara "hero" del
// producto. La pantalla del teléfono mira a −Z. Visto desde +Z, la isla de
// cámaras queda arriba a la izquierda (como en un teléfono real de espaldas),
// el botón de encendido a la izquierda (−X) y el volumen a la derecha (+X).
//
// Piezas: carcasa barrida a lo largo del contorno (canto trasero redondeado,
// pared, labio que sube sobre la pantalla), dorso plano con el recorte de
// cámaras y su aro protector, teléfono adentro (marco, vidrio, pantalla),
// isla con tres lentes, flash y sensor, botones y recortes inferiores.
//
// Truco de ubicación: `placement` es 'ground' y la altura la maneja este
// archivo (un ancla invisible en y = 0), porque la pose «Apoyada» tiene que
// tocar el piso de verdad y la pose «Flotando» no.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import type { Vec2 } from '../geo';
import { disposeTree, filletProfile, lathe, mergeGeometries, roundedPlate, roundedRectOutline, setArtUvPlanar, setShadows } from '../geo';

// ------------------------------------------------------------- medidas ----

const WALL = 0.0019; // espesor de la pared lateral
const BACK_T = 0.0016; // espesor del dorso de la funda
const PHONE_T = 0.0079; // grosor del teléfono
const LIP_H = 0.001; // cuánto sube el labio sobre la pantalla
const LIP_OVER = 0.0007; // cuánto pisa el labio el borde de la pantalla
const CASE_W = 0.0754;
const CASE_H = 0.1548;
const CASE_R = 0.0136; // radio de esquina en planta
const DEPTH = BACK_T + PHONE_T + LIP_H;
const ZB = DEPTH / 2; // plano del dorso (cara impresa)
const Z_PHONE_BACK = ZB - BACK_T;
const Z_SCREEN = Z_PHONE_BACK - PHONE_T;
const Z_MID = (Z_PHONE_BACK + Z_SCREEN) / 2;
const R_BACK = 0.003; // radio del canto trasero
const R_FRONT = 0.0012; // radio del canto del labio

const PHONE_W = CASE_W - WALL * 2;
const PHONE_H = CASE_H - WALL * 2;
const PHONE_R = CASE_R - WALL;

// Isla de cámaras (del teléfono) y recorte de la funda.
const ISLAND = 0.0372;
const ISLAND_R = 0.0104;
const ISLAND_T = 0.0009;
const ISLAND_MARGIN = 0.0056; // de la isla al borde del teléfono
const ISLAND_X = -PHONE_W / 2 + ISLAND_MARGIN + ISLAND / 2;
const ISLAND_Y = PHONE_H / 2 - ISLAND_MARGIN - ISLAND / 2;
const CUT_GAP = 0.0011; // luz entre la isla y la pared del recorte
const CUT = ISLAND + CUT_GAP * 2;
const CUT_R = ISLAND_R + CUT_GAP;
const RIM_W = 0.0017; // ancho del aro protector del recorte
const RIM_H = 0.0008; // cuánto sobresale del dorso
const LENS_R = 0.0079;
const LENS_H = 0.001;

const FLOAT_GAP = 0.012; // altura del punto más bajo en la pose flotando
const BTN_PROUD = 0.00055; // cuánto sobresalen los botones de la pared

type Opts = Record<string, OptionValue>;
type Pose = 'float' | 'lying';
const poseOf = (o: Opts): Pose => (o.pose === 'lying' ? 'lying' : 'float');

/** Transformación de la pose (rotación + altura). La usan `build` y las
 *  vistas, para que la cámara de detalle siga a la isla. */
function poseMatrix(pose: Pose): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (pose === 'lying') {
    // Boca abajo sobre la mesa: el dorso impreso mira al techo y la parte de
    // arriba del teléfono queda lejos (se lee derecho desde el frente).
    m.makeRotationFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    m.setPosition(0, ZB, 0);
    return m;
  }
  // Flotando: apenas ladeada y recostada, como en una foto de catálogo.
  m.makeRotationFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(-5), THREE.MathUtils.degToRad(-6), THREE.MathUtils.degToRad(-7), 'YXZ'));
  let minY = Infinity;
  const v = new THREE.Vector3();
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    v.set((sx * CASE_W) / 2, (sy * CASE_H) / 2, sz * ZB).applyMatrix4(m);
    minY = Math.min(minY, v.y);
  }
  m.setPosition(0, FLOAT_GAP - minY, 0);
  return m;
}

// --------------------------------------------------------------- barrido ----

interface ProfPt {
  o: number; // desplazamiento sobre la normal del contorno (+ = afuera)
  z: number;
  no: number; // normal de la superficie: componente sobre la normal del contorno
  nz: number;
}

/** Arco de perfil con centro (co, cz): ángulo 0 = hacia afuera, 90° = +z. */
function arc(co: number, cz: number, r: number, deg0: number, deg1: number, steps: number): ProfPt[] {
  const out: ProfPt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = THREE.MathUtils.degToRad(deg0 + ((deg1 - deg0) * i) / steps);
    out.push({ o: co + Math.cos(a) * r, z: cz + Math.sin(a) * r, no: Math.cos(a), nz: Math.sin(a) });
  }
  return out;
}

interface Outline {
  points: Vec2[];
  normals: Vec2[];
}

function offsetOutline(base: Outline, dx: number, dy: number): Outline {
  return { points: base.points.map(([x, y]) => [x + dx, y + dy] as Vec2), normals: base.normals };
}

/** Barre un perfil (o, z) a lo largo de un contorno cerrado del plano XY.
 *  Normales analíticas: dos barridos que comparten un punto de perfil se
 *  unen sin costura de luz. `uv` en metros (largo del contorno × perfil). */
function sweep(outline: Outline, prof: ProfPt[]): THREE.BufferGeometry {
  const N = outline.points.length;
  const M = prof.length;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const along: number[] = [0];
  for (let i = 0; i < N; i++) {
    const a = outline.points[i];
    const b = outline.points[(i + 1) % N];
    along.push(along[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const across: number[] = [0];
  for (let j = 1; j < M; j++) across.push(across[j - 1] + Math.hypot(prof[j].o - prof[j - 1].o, prof[j].z - prof[j - 1].z));
  for (let c = 0; c <= N; c++) {
    const i = c % N;
    const [px, py] = outline.points[i];
    const [nx, ny] = outline.normals[i];
    for (let j = 0; j < M; j++) {
      const p = prof[j];
      pos.push(px + nx * p.o, py + ny * p.o, p.z);
      nor.push(nx * p.no, ny * p.no, p.nz);
      uv.push(along[c], across[j]);
    }
  }
  // El sentido de los triángulos sale de comparar con la normal analítica.
  const P = (k: number) => new THREE.Vector3(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
  const mid = Math.floor(M / 2) - (M > 2 ? 1 : 0);
  const a0 = P(mid);
  const face = P(M + mid).sub(a0).cross(P(mid + 1).sub(a0));
  const ccw = face.dot(new THREE.Vector3(nor[mid * 3], nor[mid * 3 + 1], nor[mid * 3 + 2])) >= 0;
  for (let c = 0; c < N; c++) {
    for (let j = 0; j < M - 1; j++) {
      const a = c * M + j;
      const b = (c + 1) * M + j;
      if (ccw) idx.push(a, b, a + 1, b, b + 1, a + 1);
      else idx.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// ---------------------------------------------------------------- piezas ----

/** Placa chica con la cara redondeada mirando a `dir` (botones, recortes). */
function sideBump(len: number, zSize: number, proud: number, edge: number, dir: '+x' | '-x' | '-y', at: number): THREE.BufferGeometry {
  const plate = roundedPlate({ width: len, depth: zSize, thickness: proud * 2, cornerRadius: zSize / 2, topEdge: edge, cornerSegments: 10, edgeSegments: 4 });
  const geo = mergeGeometries([plate.top, plate.side]);
  plate.top.dispose();
  plate.side.dispose();
  plate.bottom.dispose();
  if (dir === '+x') geo.rotateZ(-Math.PI / 2).translate(CASE_W / 2 - proud, at, Z_MID);
  else if (dir === '-x') geo.rotateZ(Math.PI / 2).translate(-CASE_W / 2 + proud, at, Z_MID);
  else geo.rotateX(Math.PI).translate(at, -CASE_H / 2 + proud, Z_MID);
  return geo;
}

/** Torneado con el eje apuntando a +Z, ubicado en (x, y, z). */
function turned(profile: Vec2[], x: number, y: number, z: number, segments = 56): THREE.BufferGeometry {
  return lathe(profile, { segments }).rotateX(Math.PI / 2).translate(x, y, z);
}

function mergeAndDispose(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const out = mergeGeometries(geos);
  for (const g of geos) g.dispose();
  return out;
}

// ------------------------------------------------------- zonas y vistas ----

const PX_H = 2048;
const PX_W = Math.round((PX_H * CASE_W) / CASE_H);

const AREAS: PrintArea[] = [
  {
    id: 'back',
    label: 'Dorso',
    width: PX_W,
    height: PX_H,
    physicalCm: { w: CASE_W * 100, h: CASE_H * 100 },
    drawGuide(ctx, w, h) {
      const k = w / CASE_W; // px por metro
      const lw = Math.max(1.5, w / 420);
      ctx.save();
      // Silueta real de la funda.
      ctx.lineWidth = lw;
      ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
      ctx.beginPath();
      ctx.roundRect(lw / 2, lw / 2, w - lw, h - lw, CASE_R * k);
      ctx.stroke();
      // Zona segura: adentro del canto redondeado.
      const inset = 0.0045 * k;
      ctx.setLineDash([w / 50, w / 75]);
      ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
      ctx.beginPath();
      ctx.roundRect(inset, inset, w - inset * 2, h - inset * 2, Math.max(0, CASE_R * k - inset));
      ctx.stroke();
      ctx.setLineDash([]);
      // Recorte de cámaras (arriba a la izquierda): ahí no hay funda.
      const cw = CUT * k;
      const cx = (ISLAND_X + CASE_W / 2) * k - cw / 2;
      const cy = (CASE_H / 2 - ISLAND_Y) * k - cw / 2;
      ctx.fillStyle = 'rgba(7, 11, 9, .62)';
      ctx.beginPath();
      ctx.roundRect(cx, cy, cw, cw, CUT_R * k);
      ctx.fill();
      ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
      ctx.stroke();
      // Aro protector: el arte lo cubre, pero en relieve.
      const rw = RIM_W * k;
      ctx.setLineDash([w / 90, w / 110]);
      ctx.strokeStyle = 'rgba(34, 211, 238, .55)';
      ctx.beginPath();
      ctx.roundRect(cx - rw, cy - rw, cw + rw * 2, cw + rw * 2, (CUT_R + RIM_W) * k);
      ctx.stroke();
      ctx.setLineDash([]);
      // Lentes, para ubicarse.
      ctx.strokeStyle = 'rgba(255, 255, 255, .4)';
      const ccx = cx + cw / 2;
      const ccy = cy + cw / 2;
      for (const [lx, ly] of LENSES) {
        ctx.beginPath();
        ctx.arc(ccx + lx * k, ccy - ly * k, LENS_R * k, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(255, 255, 255, .8)';
      ctx.font = `600 ${Math.round(w / 26)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Cámaras', ccx, cy + cw + rw + w / 22);
      ctx.restore();
    },
  },
];

// Centro de cada lente respecto del centro de la isla (x a la derecha visto de atrás).
const LENSES: Vec2[] = [
  [-0.0089, 0.0089],
  [-0.0089, -0.0089],
  [0.0086, 0],
];

/** Caja del producto ya ubicado (como la mide el motor: incluye el piso). */
function poseBox(m: THREE.Matrix4): THREE.Box3 {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const hx = CASE_W / 2 + BTN_PROUD;
  for (const x of [-hx, hx]) for (const y of [-CASE_H / 2, CASE_H / 2]) for (const z of [-ZB, ZB + RIM_H]) box.expandByPoint(v.set(x, y, z).applyMatrix4(m));
  box.expandByPoint(v.set(0, 0, 0)); // el ancla del piso
  return box;
}

/** Distancia a la que la caja llena `cover` del cuadro 3:2 (misma cuenta que
 *  hace el motor). Con `cover` < 0,96 el motor respeta la vista tal cual, así
 *  que el encuadre lo decide este archivo y no depende del aire bajo la funda. */
function fitDistance(box: THREE.Box3, target: THREE.Vector3, dir: THREE.Vector3, fov: number, cover: number): number {
  const fwd = dir.clone().negate();
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, fwd);
  const tanV = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  const rel = new THREE.Vector3();
  let d = 0.3;
  for (let it = 0; it < 12; it++) {
    let c = 0;
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      rel.set(x, y, z).sub(target).addScaledVector(dir, -d);
      const depth = Math.max(1e-4, rel.dot(fwd));
      c = Math.max(c, Math.abs(rel.dot(right)) / (depth * tanV * 1.5), Math.abs(rel.dot(up)) / (depth * tanV));
    }
    if (Math.abs(c - cover) < 0.002) break;
    d *= c / cover;
  }
  return d;
}

function viewsFor(o: Opts): CameraView[] {
  const pose = poseOf(o);
  const m = poseMatrix(pose);
  const box = poseBox(m);
  const c = box.getCenter(new THREE.Vector3());
  const orbit = (id: string, label: string, az: number, el: number, cover: number, fov = 35): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const dir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
    const dist = fitDistance(box, c, dir, fov, cover);
    return { id, label, position: [c.x + dir.x * dist, c.y + dir.y * dist, c.z + dir.z * dist], target: [c.x, c.y, c.z], fov };
  };
  // Detalle: la isla de cámaras, mirada en diagonal para que se lea el relieve.
  const isl = new THREE.Vector3(ISLAND_X + 0.006, ISLAND_Y - 0.005, ZB).applyMatrix4(m);
  const dir = new THREE.Vector3(0.46, 0.2, 1).normalize().transformDirection(m);
  if (pose === 'lying') dir.set(0.3, 0.72, 0.62).normalize();
  const detail: CameraView = {
    id: 'detail-camera',
    label: 'Detalle de cámaras',
    position: [isl.x + dir.x * 0.118, isl.y + dir.y * 0.118, isl.z + dir.z * 0.118],
    target: [isl.x, isl.y, isl.z],
    fov: 30,
  };
  if (pose === 'lying') {
    // Nada de cenital puro: mirando recto hacia abajo el laminado espeja la
    // luz de arriba y lava el arte. A ~57° se lee como «de arriba» sin velo.
    return [
      orbit('three-quarter', 'Tres cuartos', 26, 44, 0.74, 30),
      orbit('back', 'Dorso', 0, 57, 0.8, 30),
      orbit('front', 'Frente', -30, 47, 0.76, 30),
      orbit('side', 'Perfil', 64, 13, 0.8, 30),
      detail,
    ];
  }
  return [
    orbit('three-quarter', 'Tres cuartos', 30, 7, 0.87, 30),
    orbit('back', 'Dorso', 0, 2, 0.87, 30),
    orbit('front', 'Frente', 207, 5, 0.87, 30),
    orbit('side', 'Perfil', 68, 4, 0.87, 30),
    detail,
  ];
}

/** Fondo de bloqueo para la pantalla encendida: degradé + hora. Se dibuja
 *  con el marco negro incluido (el lienzo cubre toda la cara del teléfono). */
function lockScreenTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = Math.round((W * PHONE_H) / PHONE_W);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  const k = W / PHONE_W; // px por metro
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  const bz = 0.0017 * k; // marco negro alrededor del panel
  g.save();
  g.beginPath();
  g.roundRect(bz, bz, W - bz * 2, H - bz * 2, (PHONE_R - 0.0017) * k);
  g.clip();
  const bg = g.createLinearGradient(0, 0, W * 0.35, H);
  bg.addColorStop(0, '#0a1030');
  bg.addColorStop(0.45, '#2b1d6b');
  bg.addColorStop(0.78, '#c2416b');
  bg.addColorStop(1, '#ff9a4a');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  const blob = (x: number, y: number, r: number, color: string) => {
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, color);
    rg.addColorStop(1, 'rgba(0, 0, 0, 0)');
    g.fillStyle = rg;
    g.fillRect(0, 0, W, H);
  };
  blob(W * 0.92, H * 0.3, W * 0.75, 'rgba(34, 211, 238, .42)');
  blob(W * 0.05, H * 0.62, W * 0.8, 'rgba(120, 70, 255, .5)');
  blob(W * 0.7, H * 1.02, W * 0.9, 'rgba(255, 196, 92, .6)');
  g.fillStyle = 'rgba(255, 255, 255, .96)';
  g.textAlign = 'center';
  g.font = `500 ${Math.round(W * 0.05)}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
  g.fillText('lunes 14 de abril', W / 2, H * 0.155);
  g.font = `600 ${Math.round(W * 0.27)}px system-ui, -apple-system, 'Segoe UI', sans-serif`;
  g.fillText('9:41', W / 2, H * 0.275);
  // Accesos de la pantalla de bloqueo y barra de inicio.
  g.fillStyle = 'rgba(20, 20, 30, .42)';
  for (const x of [W * 0.17, W * 0.83]) {
    g.beginPath();
    g.arc(x, H * 0.915, W * 0.062, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = 'rgba(255, 255, 255, .9)';
  g.beginPath();
  g.roundRect(W * 0.32, H * 0.972, W * 0.36, W * 0.011, W * 0.006);
  g.fill();
  g.restore();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

const DEFAULTS: Opts = { pose: 'float' };

const mixHex = (a: string, b: string, t: number): string => `#${new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString()}`;

// ---------------------------------------------------------------- producto ----

const def: ProductDef = {
  id: 'phone-case',
  name: 'Funda de celular',
  category: 'accesorios',
  description: 'Funda slim con labio y recorte de cámaras, rígida, de silicona o transparente.',
  order: 45,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="13" y="4" width="22" height="40" rx="5.5"/>' +
    '<rect x="16.5" y="7.5" width="9.5" height="9.5" rx="3" stroke-width="1.6"/>' +
    '<circle cx="19.6" cy="10.6" r="1.1" stroke-width="1.3"/><circle cx="19.6" cy="14" r="1.1" stroke-width="1.3"/><circle cx="23" cy="12.3" r="1.1" stroke-width="1.3"/>' +
    '<path d="M35 15v4M35 21.5v4M13 18v6" stroke-width="2.6"/></svg>',
  placement: 'ground',
  printAreas: AREAS,
  options: [
    {
      id: 'caseColor',
      label: 'Color de la funda',
      type: 'color',
      default: '#f3f2ee',
      swatches: ['#f3f2ee', '#15161a', '#e9d8c8', '#f4b8c5', '#b7d7c4', '#a9c4e6', '#d6362f', '#1f3b73', '#f2c230'],
    },
    {
      id: 'material',
      label: 'Material',
      type: 'select',
      default: 'gloss',
      choices: [
        { value: 'gloss', label: 'Rígida brillante' },
        { value: 'matte', label: 'Silicona mate' },
        { value: 'clear', label: 'Transparente' },
      ],
    },
    {
      id: 'phoneColor',
      label: 'Color del teléfono',
      type: 'color',
      default: '#3b3c40',
      swatches: ['#3b3c40', '#17181b', '#e8e6e1', '#b9b2a6', '#42506b', '#d8c7b0', '#5b6b5a'],
    },
    {
      id: 'pose',
      label: 'Pose',
      type: 'select',
      default: 'float',
      choices: [
        { value: 'float', label: 'Flotando' },
        { value: 'lying', label: 'Apoyada' },
      ],
    },
    { id: 'screenOn', label: 'Pantalla encendida', type: 'toggle', default: true },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const { kit } = ctx;
    const material = String(ctx.options.material ?? 'gloss');
    const clear = material === 'clear';
    let caseColor = String(ctx.options.caseColor ?? '#f3f2ee');
    let phoneColor = String(ctx.options.phoneColor ?? '#3b3c40');

    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    // ------------------------------------------------------- carcasa ----
    const outer = roundedRectOutline(CASE_W, CASE_H, CASE_R, 26, 1);
    const cutBase = roundedRectOutline(CUT, CUT, CUT_R, 20, 1);
    const cut = offsetOutline(cutBase, ISLAND_X, ISLAND_Y);

    // Dorso plano con el agujero del recorte (hasta donde arranca el aro).
    const shape = new THREE.Shape(outer.points.map(([x, y], i) => new THREE.Vector2(x - outer.normals[i][0] * R_BACK, y - outer.normals[i][1] * R_BACK)));
    shape.holes.push(new THREE.Path(cut.points.map(([x, y], i) => new THREE.Vector2(x + cut.normals[i][0] * RIM_W, y + cut.normals[i][1] * RIM_W))));
    const backFace = new THREE.ShapeGeometry(shape).translate(0, 0, ZB);

    // Canto trasero (se imprime: el arte envuelve el canto).
    const backFillet = sweep(outer, arc(-R_BACK, ZB - R_BACK, R_BACK, 90, 12, 9));
    // Pared + labio delantero + bajada hasta la pantalla.
    const lipW = WALL + LIP_OVER;
    const lipR = 0.00045;
    const wall = sweep(outer, [
      ...arc(-R_BACK, ZB - R_BACK, R_BACK, 12, 0, 2),
      ...arc(-R_FRONT, -ZB + R_FRONT, R_FRONT, 0, -90, 8),
      ...arc(-lipW + lipR, -ZB + lipR, lipR, -90, -180, 5),
      { o: -lipW, z: Z_SCREEN + 0.0001, no: -1, nz: 0 },
    ]);

    // Aro protector del recorte: rampa suave desde el dorso, lomo y caída al hueco.
    const rampW = RIM_W * 0.62;
    const rimTop = 0.00042; // radio del lomo
    const ramp: ProfPt[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const s = t * t * (3 - 2 * t);
      const ds = 6 * t * (1 - t); // derivada del smoothstep
      const len = Math.hypot(RIM_H * ds, rampW);
      ramp.push({ o: RIM_W - rampW * t, z: ZB + RIM_H * s, no: (RIM_H * ds) / len, nz: rampW / len });
    }
    const rimOuter = sweep(cut, [...ramp, ...arc(rimTop, ZB + RIM_H - rimTop, rimTop, 90, 150, 4)]);
    const rimInner = sweep(cut, [...arc(rimTop, ZB + RIM_H - rimTop, rimTop, 150, 180, 2), { o: 0, z: Z_PHONE_BACK, no: -1, nz: 0 }]);

    const printGeo = mergeAndDispose([backFace, backFillet, rimOuter]);
    setArtUvPlanar(printGeo, { facing: '+z', center: [0, 0, 0], width: CASE_W, height: CASE_H });

    // Botones en relieve (misma pieza que la pared).
    const top = CASE_H / 2;
    const trimGeo = mergeAndDispose([
      wall,
      rimInner,
      sideBump(0.0165, 0.0034, BTN_PROUD, 0.0005, '-x', top - 0.05), // encendido
      sideBump(0.0062, 0.0034, BTN_PROUD, 0.0005, '+x', top - 0.0305), // botón de acción
      sideBump(0.0108, 0.0034, BTN_PROUD, 0.0005, '+x', top - 0.0455), // volumen +
      sideBump(0.0108, 0.0034, BTN_PROUD, 0.0005, '+x', top - 0.0595), // volumen −
    ]);

    // Materiales de la funda según la terminación.
    const caseMats: THREE.MeshPhysicalMaterial[] = [];
    // Transparente: el color sólo tiñe (si no, un color oscuro la vuelve opaca).
    const shellColor = () => (clear ? mixHex(caseColor, '#ffffff', 0.72) : caseColor);
    if (clear) {
      const glass = kit.surface('glass', { color: shellColor(), roughness: 0.06 });
      glass.thickness = 0.0022;
      caseMats.push(glass);
      body.add(new THREE.Mesh(printGeo, glass), new THREE.Mesh(trimGeo, glass));
      // La tinta va en una capa aparte, visible sólo donde hay arte: sobre
      // vidrio con transmisión el color difuso no se ve.
      const ink = kit.printable('plastic', ctx.art.back, { color: '#ffffff', finish: 'gloss' });
      const innerCompile = ink.onBeforeCompile;
      const innerKey = ink.customProgramCacheKey;
      ink.onBeforeCompile = (shader, renderer) => {
        innerCompile.call(ink, shader, renderer);
        if (shader.fragmentShader.includes('mkArt')) {
          shader.fragmentShader = shader.fragmentShader.replace('#include <alphamap_fragment>', 'diffuseColor.a *= mkArt.a;\n#include <alphamap_fragment>');
        }
      };
      ink.customProgramCacheKey = () => `${innerKey.call(ink)}:alpha`;
      ink.transparent = true;
      ink.depthWrite = false;
      ink.polygonOffset = true;
      ink.polygonOffsetFactor = -1;
      ink.polygonOffsetUnits = -2;
      const inkMesh = new THREE.Mesh(printGeo, ink);
      inkMesh.renderOrder = 2;
      body.add(inkMesh);
    } else {
      const kind = material === 'matte' ? 'soft-plastic' : 'plastic';
      const printMat = kit.printable(kind, ctx.art.back, { color: caseColor, finish: material === 'matte' ? 'ink' : 'gloss' });
      const trimMat = kit.surface(kind, { color: caseColor });
      caseMats.push(printMat, trimMat);
      body.add(new THREE.Mesh(printGeo, printMat), new THREE.Mesh(trimGeo, trimMat));
    }

    // Recortes inferiores (puerto y parlantes): hundidos, se leen oscuros.
    const holes = mergeAndDispose([
      sideBump(0.0112, 0.0038, 0.00006, 0, '-y', 0),
      sideBump(0.0098, 0.0022, 0.00006, 0, '-y', -0.0185),
      sideBump(0.0098, 0.0022, 0.00006, 0, '-y', 0.0185),
    ]);
    body.add(new THREE.Mesh(holes, kit.surface('rubber', { color: '#060607', roughness: 0.95 })));

    // ------------------------------------------------------ teléfono ----
    const phone = roundedPlate({
      width: PHONE_W,
      depth: PHONE_H,
      thickness: PHONE_T,
      cornerRadius: PHONE_R,
      topEdge: 0.0011,
      bottomEdge: 0.0011,
      cornerSegments: 20,
      edgeSegments: 5,
    });
    // La placa viene acostada con la cara de arriba en +Y: la paro con esa
    // cara (la pantalla) mirando a −Z.
    for (const g of [phone.top, phone.side, phone.bottom]) g.rotateX(-Math.PI / 2).translate(0, 0, Z_PHONE_BACK);
    const frameMat = kit.surface('metal', { color: phoneColor, roughness: 0.34 });
    const backGlassMat = kit.surface('plastic', { color: phoneColor, roughness: 0.42 });
    // Pantalla: apagada (vidrio negro) o encendida con un fondo de bloqueo.
    let wallpaper: THREE.CanvasTexture | null = null;
    let screenMat: THREE.MeshPhysicalMaterial;
    if (ctx.options.screenOn ?? true) {
      wallpaper = lockScreenTexture();
      setArtUvPlanar(phone.top, { facing: '-z', center: [0, 0, 0], width: PHONE_W, height: PHONE_H });
      screenMat = kit.printable('screen', wallpaper, { finish: 'emissive' });
    } else {
      screenMat = kit.surface('screen');
    }
    body.add(new THREE.Mesh(phone.top, screenMat), new THREE.Mesh(phone.side, frameMat), new THREE.Mesh(phone.bottom, backGlassMat));

    // Isla dinámica + lente frontal: lo poco que se ve en una pantalla apagada.
    const pill = roundedPlate({ width: 0.0205, depth: 0.0058, thickness: 0.00008, cornerRadius: 0.0029, cornerSegments: 10 });
    const pillGeo = mergeAndDispose([pill.top, pill.side]);
    pill.bottom.dispose();
    pillGeo.rotateX(-Math.PI / 2).translate(0, PHONE_H / 2 - 0.0098, Z_SCREEN);
    body.add(new THREE.Mesh(pillGeo, kit.surface('rubber', { color: '#000000', roughness: 0.5 })));

    // Isla de cámaras: placa de vidrio elevada sobre el dorso del teléfono.
    const isl = roundedPlate({ width: ISLAND, depth: ISLAND, thickness: ISLAND_T, cornerRadius: ISLAND_R, topEdge: 0.0007, cornerSegments: 18, edgeSegments: 5 });
    const islGeo = mergeAndDispose([isl.top, isl.side]);
    isl.bottom.dispose();
    islGeo.rotateX(Math.PI / 2).translate(ISLAND_X, ISLAND_Y, Z_PHONE_BACK);
    const islandMat = kit.surface('plastic', { color: phoneColor, roughness: 0.2 });
    body.add(new THREE.Mesh(islGeo, islandMat));

    // Lentes: aro metálico, vidrio negro, barril y elemento con brillo azulado.
    const zI = Z_PHONE_BACK + ISLAND_T;
    const rings: THREE.BufferGeometry[] = [];
    const covers: THREE.BufferGeometry[] = [];
    const barrels: THREE.BufferGeometry[] = [];
    const elements: THREE.BufferGeometry[] = [];
    const pupils: THREE.BufferGeometry[] = [];
    const R = LENS_R;
    const yC = LENS_H - 0.0003; // plano del vidrio, hundido en el aro
    for (const [lx, ly] of LENSES) {
      const x = ISLAND_X + lx;
      const y = ISLAND_Y + ly;
      rings.push(
        turned(
          filletProfile(
            [
              [R, -0.0002],
              [R, LENS_H, 0.00038],
              [R - 0.00115, LENS_H, 0.00018],
              [R - 0.0015, yC],
            ],
            5,
          ),
          x,
          y,
          zI,
        ),
      );
      // Vidrio de protección: disco negro espejado que cubre todo el aro.
      covers.push(turned([[R - 0.0015, yC], [0, yC]], x, y, zI));
      // Lo que se adivina debajo del vidrio (calcos apenas levantados): el
      // barril de la óptica y el elemento frontal con su tratamiento azulado.
      barrels.push(turned([[R * 0.62, yC + 0.00003], [R * 0.53, yC + 0.00003]], x, y, zI), turned([[R * 0.45, yC + 0.00003], [R * 0.4, yC + 0.00003]], x, y, zI));
      const dome: Vec2[] = [];
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        dome.push([R * 0.4 * (1 - t), yC + 0.00003 + 0.00016 * Math.sin((t * Math.PI) / 2)]);
      }
      elements.push(turned(dome, x, y, zI));
      pupils.push(turned([[R * 0.15, yC + 0.00021], [0, yC + 0.00021]], x, y, zI, 28));
    }
    const ringMat = kit.surface('chrome', { color: mixHex(phoneColor, '#ffffff', 0.35), roughness: 0.16 });
    const coverMat = kit.surface('screen', { color: '#020203', roughness: 0.05 });
    const barrelMat = kit.surface('metal', { color: '#3b3e46', roughness: 0.3 });
    // Casi negro: el azul sólo aparece en el reflejo, como en un lente real.
    const elementMat = kit.surface('chrome', { color: '#0a1024', roughness: 0.1 });
    const pupilMat = kit.surface('screen', { color: '#000000', roughness: 0.04 });
    body.add(
      new THREE.Mesh(mergeAndDispose(rings), ringMat),
      new THREE.Mesh(mergeAndDispose(covers), coverMat),
      new THREE.Mesh(mergeAndDispose(barrels), barrelMat),
      new THREE.Mesh(mergeAndDispose(elements), elementMat),
      new THREE.Mesh(mergeAndDispose(pupils), pupilMat),
    );

    // Flash (difusor claro con aro) y sensor (disco negro), a la derecha.
    const fx = ISLAND_X + 0.0105;
    const fy = ISLAND_Y + 0.0116;
    const flashRing = turned(filletProfile([[0.0029, -0.0001], [0.0029, 0.00028, 0.00012], [0.0023, 0.00028], [0.0023, 0.00016]], 4), fx, fy, zI, 32);
    const flash = turned([[0.0023, 0.00016], [0.0012, 0.00022], [0, 0.00024]], fx, fy, zI, 32);
    const sensor = turned(filletProfile([[0.0026, -0.0001], [0.0026, 0.00012, 0.00008], [0, 0.00012]], 4), fx, ISLAND_Y - 0.0116, zI, 32);
    const mic = turned([[0.00055, 0.00003], [0, 0.00003]], ISLAND_X + 0.0006, ISLAND_Y + 0.0002, zI, 16);
    body.add(
      new THREE.Mesh(flashRing, ringMat),
      new THREE.Mesh(flash, kit.surface('plastic', { color: '#f4e7bd', roughness: 0.28 })),
      new THREE.Mesh(mergeAndDispose([sensor, mic]), coverMat),
    );

    body.applyMatrix4(poseMatrix(poseOf(ctx.options)));
    setShadows(root);

    // Ancla invisible en el piso: el motor apoya el bounding box, y así la
    // altura de la pose flotante la decide este archivo.
    const anchorGeo = new THREE.BufferGeometry();
    anchorGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
    const anchorMat = new THREE.MeshBasicMaterial({ visible: false });
    const anchor = new THREE.Mesh(anchorGeo, anchorMat);
    anchor.castShadow = false;
    anchor.receiveShadow = false;
    root.add(anchor);

    return {
      object: root,
      setOption(id, value) {
        if (id === 'caseColor') {
          caseColor = String(value);
          for (const m of caseMats) kit.setColor(m, shellColor());
          return true;
        }
        if (id === 'phoneColor') {
          phoneColor = String(value);
          kit.setColor(frameMat, phoneColor);
          kit.setColor(backGlassMat, phoneColor);
          kit.setColor(islandMat, phoneColor);
          kit.setColor(ringMat, mixHex(phoneColor, '#ffffff', 0.35));
          return true;
        }
        return false; // material y pose cambian mallas / ubicación
      },
      dispose: () => {
        disposeTree(root);
        wallpaper?.dispose(); // es propia (no del motor ni del kit)
      },
    };
  },
};

export default def;
