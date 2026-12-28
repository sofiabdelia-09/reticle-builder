// TARJETAS PERSONALES 9 × 5 cm — una pila apenas desordenada con el frente arriba y una
// tarjeta de dorso recostada contra ella, un abanico sobre la mesa o dos tarjetas
// flotando. Cada tarjeta es una placa de cartulina de espesor real con las
// dos caras imprimibles; todas las visibles comparten las zonas `front` y
// `back`.
//
// Las tarjetas no se ubican "a ojo": cada una se apoya sobre las anteriores
// (ver `settle`), así ninguna atraviesa a otra ni queda flotando.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, mergeGeometries, roundedPlate, setArtUvPlanar, setShadows } from '../geo';

const W = 0.09; // ancho de la tarjeta (m)
const D = 0.05; // alto de la tarjeta, acostada queda en Z
const T = 0.0004; // cartulina de ~350 g
const AIR = 0.00003; // aire entre tarjetas apiladas
const ROUND_R = 0.0035;

type Composition = 'stack' | 'fan' | 'float';
type Pivot = 'front' | 'left' | 'right';

interface Placed {
  matrix: THREE.Matrix4;
  /** Variante de tono del canto (para que en la pila se lea cada tarjeta). */
  tone: number;
}

interface Layout {
  cards: Placed[];
  min: THREE.Vector3;
  max: THREE.Vector3;
  /** Vista de detalle, ya en coordenadas finales. */
  detail: { position: [number, number, number]; target: [number, number, number] };
}

const rad = THREE.MathUtils.degToRad;

/** Cámara de detalle: mira a `target` desde un azimut/elevación a `dist` m. */
function aim(target: [number, number, number], az: number, el: number, dist: number): Layout['detail'] {
  const a = rad(az);
  const e = rad(el);
  return {
    target,
    position: [target[0] + Math.sin(a) * Math.cos(e) * dist, target[1] + Math.sin(e) * dist, target[2] + Math.cos(a) * Math.cos(e) * dist],
  };
}

/** PRNG determinista: el "desorden" tiene que ser el mismo en cada build. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Da vuelta la tarjeta sobre su eje vertical (queda el dorso arriba). */
const FLIP = new THREE.Matrix4().makeTranslation(0, T, 0).multiply(new THREE.Matrix4().makeRotationZ(Math.PI));

/** Tarjeta acostada: centro (x, z), base a altura y, giro en planta `yaw`. */
function flat(x: number, y: number, z: number, yaw: number, flipped = false): THREE.Matrix4 {
  const m = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);
  return flipped ? m.multiply(FLIP) : m;
}

/** Puntos de apoyo (mundo) que ofrece una tarjeta ya ubicada. */
function supportPoints(m: THREE.Matrix4, out: THREE.Vector3[]): void {
  const nx = 18;
  const nz = 10;
  for (let i = 0; i <= nx; i++) {
    for (let j = 0; j <= nz; j++) {
      const x = (i / nx - 0.5) * W;
      const z = (j / nz - 0.5) * D;
      out.push(new THREE.Vector3(x, 0, z).applyMatrix4(m), new THREE.Vector3(x, T, z).applyMatrix4(m));
    }
  }
}

/** Apoya una tarjeta: un borde (`pivot`) descansa en el piso con su punto
 *  medio en (px, pz) y el resto se inclina lo justo para quedar sobre las
 *  tarjetas ya ubicadas. Es lo que hace que la escena se lea "física". */
function settle(placed: Placed[], px: number, pz: number, yaw: number, pivot: Pivot, flipped: boolean): THREE.Matrix4 {
  const xf = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const zf = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  // e = dirección del borde apoyado; n = hacia adentro de la tarjeta.
  const e = pivot === 'front' ? xf : zf;
  const n = pivot === 'front' ? zf.clone().negate() : pivot === 'left' ? xf.clone() : xf.clone().negate();
  const half = pivot === 'front' ? W / 2 : D / 2;
  const reach = pivot === 'front' ? D : W;
  const P = new THREE.Vector3(px, 0, pz);

  const pts: THREE.Vector3[] = [];
  for (const c of placed) supportPoints(c.matrix, pts);
  let theta = 0;
  const rel = new THREE.Vector3();
  for (const p of pts) {
    rel.subVectors(p, P);
    const d = rel.x * n.x + rel.z * n.z;
    const s = rel.x * e.x + rel.z * e.z;
    // Muy cerca del borde apoyado un apoyo daría un ángulo absurdo: se ignora.
    if (Math.abs(s) > half || d < 0.004 || d > reach) continue;
    theta = Math.max(theta, Math.atan2(p.y, d));
  }
  theta = Math.min(theta, 0.6) + (theta > 0 ? 0.0025 : 0);

  // Centro de la tarjeta acostada con el borde `pivot` pasando por P.
  const c = P.clone().addScaledVector(n, reach / 2);
  const m = flat(c.x, 0, c.z, yaw, flipped);
  if (theta > 0) {
    const axis = new THREE.Vector3(-n.z, 0, n.x); // n × arriba
    const rot = new THREE.Matrix4()
      .makeTranslation(P.x, 0, P.z)
      .multiply(new THREE.Matrix4().makeRotationAxis(axis, theta))
      .multiply(new THREE.Matrix4().makeTranslation(-P.x, 0, -P.z));
    m.premultiply(rot);
  }
  return m;
}

function layoutOf(comp: Composition): Layout {
  const cards: Placed[] = [];
  const rand = rng(comp === 'fan' ? 11 : 7);
  const jitter = (amp: number) => (rand() * 2 - 1) * amp;
  let detail: Layout['detail'];

  if (comp === 'stack') {
    // Pila con el frente arriba: casi alineada, con un par corridas de más y
    // la de arriba girada, como quedan al apoyarlas con la mano.
    const cx = 0.02;
    const cz = -0.014;
    const base = rad(-9);
    const n = 22;
    for (let i = 0; i < n; i++) {
      const loose = i === 4 || i === 11 || i === 17;
      const top = i === n - 1;
      const yaw = base + (top ? rad(4.5) : jitter(rad(loose ? 4.5 : 1.3)) + (loose ? rad(2.5) : 0));
      cards.push({
        matrix: flat(cx + jitter(loose ? 0.002 : 0.0006), i * (T + AIR), cz + jitter(loose ? 0.0016 : 0.0005), yaw),
        tone: i % 3,
      });
    }
    // Dorso: borde delantero en la mesa y recostada contra la pila, inclinada
    // hacia la cámara. Tapa sólo una esquina del frente de arriba.
    cards.push({ matrix: settle(cards, -0.04, 0.054, rad(21), 'front', true), tone: 1 });
    detail = aim([0.05, 0.005, 0.012], 47, 26, 0.088);
  } else if (comp === 'fan') {
    // Abanico: cada tarjeta monta sobre la anterior, corrida y girada.
    const n = 5;
    const mid = (n - 1) / 2;
    for (let k = 0; k < n; k++) {
      const u = k - mid;
      const yaw = rad(-u * 9);
      const x = u * 0.024;
      const z = -0.014 + u * u * 0.0034;
      // Centro pedido → punto medio del borde derecho, que es el que apoya.
      const px = x + (Math.cos(yaw) * W) / 2;
      const pz = z - (Math.sin(yaw) * W) / 2;
      cards.push({ matrix: k === 0 ? flat(x, 0, z, yaw) : settle(cards, px, pz, yaw, 'right', false), tone: k % 3 });
    }
    // Dorso: adelante a la izquierda, recostada sobre el arranque del abanico
    // (tapa sólo franjas que ya estaban tapadas a medias).
    cards.push({ matrix: settle(cards, -0.058, 0.058, rad(14), 'front', true), tone: 0 });
    detail = aim([0.03, 0, 0], 28, 32, 0.165);
  } else {
    // Flotando: frente adelante, dorso atrás y más arriba, las dos hacia la cámara.
    const hover = (x: number, y: number, z: number, yaw: number, pitch: number, roll: number, flipped: boolean) => {
      const m = new THREE.Matrix4()
        .makeTranslation(x, y, z)
        .multiply(new THREE.Matrix4().makeRotationY(yaw))
        .multiply(new THREE.Matrix4().makeRotationZ(roll))
        .multiply(new THREE.Matrix4().makeRotationX(pitch))
        .multiply(new THREE.Matrix4().makeTranslation(0, -T / 2, 0));
      return flipped ? m.multiply(FLIP) : m;
    };
    cards.push({ matrix: hover(-0.022, 0.042, 0.018, rad(16), rad(62), rad(-7), false), tone: 0 });
    cards.push({ matrix: hover(0.026, 0.07, -0.024, rad(-14), rad(68), rad(9), true), tone: 1 });
    detail = aim([-0.005, 0.03, 0.022], 38, -12, 0.1);
  }

  // Caja envolvente y recentrado en X/Z (el contrato pide el producto centrado).
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const v = new THREE.Vector3();
  for (const c of cards) {
    for (let i = 0; i < 8; i++) {
      v.set(i & 1 ? W / 2 : -W / 2, i & 2 ? T : 0, i & 4 ? D / 2 : -D / 2).applyMatrix4(c.matrix);
      min.min(v);
      max.max(v);
    }
  }
  min.y = 0;
  const ox = -(min.x + max.x) / 2;
  const oz = -(min.z + max.z) / 2;
  const shift = new THREE.Matrix4().makeTranslation(ox, 0, oz);
  for (const c of cards) c.matrix.premultiply(shift);
  min.x += ox;
  max.x += ox;
  min.z += oz;
  max.z += oz;
  detail.target[0] += ox;
  detail.target[2] += oz;
  detail.position[0] += ox;
  detail.position[2] += oz;
  return { cards, min, max, detail };
}

const compOf = (o: Record<string, OptionValue>): Composition => {
  const c = String(o.composition);
  return c === 'fan' || c === 'float' ? c : 'stack';
};

const REF_ASPECT = 1.5; // el motor encuadra pensando en 3:2

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const comp = compOf(o);
  const L = layoutOf(comp);
  const floating = comp === 'float';
  // Flotando también se apunta al centro de la caja (que llega al piso): las
  // tarjetas quedan en la mitad de arriba y la sombra entra en cuadro.
  const cy = L.max.y / 2;
  const target = new THREE.Vector3(0, cy, 0);
  /** Cámara orbitando el centro, a la distancia en que la caja envolvente
   *  ocupa `fill` del cuadro (en perspectiva, igual que lo mide el motor). */
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = rad(az);
    const e = rad(el);
    const dir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
    const fwd = dir.clone().negate();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd);
    const tanV = Math.tan(rad(35) / 2);
    const rel = new THREE.Vector3();
    const coverage = (dist: number): number => {
      let c = 0;
      for (let i = 0; i < 8; i++) {
        rel.set(i & 1 ? L.max.x : L.min.x, i & 2 ? L.max.y : 0, i & 4 ? L.max.z : L.min.z).sub(target).addScaledVector(dir, -dist);
        const depth = rel.dot(fwd);
        if (depth < 1e-5) return 1e3;
        c = Math.max(c, Math.abs(rel.dot(right)) / (depth * tanV * REF_ASPECT), Math.abs(rel.dot(up)) / (depth * tanV));
      }
      return c;
    };
    let lo = 0.02;
    let hi = 3;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (coverage(mid) > fill) lo = mid;
      else hi = mid;
    }
    const p = target.clone().addScaledVector(dir, hi);
    return { id, label, position: [p.x, p.y, p.z], target: [0, cy, 0] };
  };
  return [
    orbit('three-quarter', 'Tres cuartos', floating ? 12 : 10, floating ? 14 : 50, 0.95),
    orbit('top', 'Cenital', 0, floating ? 55 : 88, 0.9),
    orbit('low', 'Rasante', floating ? -26 : -30, floating ? 3 : comp === 'fan' ? 26 : 17, 0.95),
    { id: 'detail', label: 'Detalle', position: L.detail.position, target: L.detail.target, fov: 28 },
  ];
}

const AREA_W = 2048;
const AREA_H = 1138; // 9:5

/** Guía: corte, zona segura (3 mm) y dónde cae el redondeo de las esquinas. */
function drawGuide(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const mm = w / 90;
  const r = (ROUND_R * 1000) * mm;
  ctx.save();
  ctx.lineWidth = Math.max(1.5, w / 700);
  // Corte recto y, punteado fino, el corte con esquinas redondeadas.
  ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
  ctx.strokeRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(34, 211, 238, .55)';
  ctx.setLineDash([w / 260, w / 200]);
  ctx.beginPath();
  ctx.roundRect(0, 0, w, h, r);
  ctx.stroke();
  // Zona segura: texto y logos adentro.
  const inset = 3 * mm;
  ctx.setLineDash([w / 90, w / 130]);
  ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
  ctx.beginPath();
  ctx.roundRect(inset, inset, w - inset * 2, h - inset * 2, Math.max(0, r - inset * 0.4));
  ctx.stroke();
  ctx.restore();
}

const AREAS: PrintArea[] = [
  { id: 'front', label: 'Frente', width: AREA_W, height: AREA_H, physicalCm: { w: 9, h: 5 }, drawGuide },
  { id: 'back', label: 'Dorso', width: AREA_W, height: AREA_H, physicalCm: { w: 9, h: 5 }, drawGuide },
];

interface Paper {
  label: string;
  face: string;
  /** Alma de la cartulina, lo que se ve en el canto. */
  core: string;
  kind: 'matte-paper' | 'cardboard';
}

const PAPERS: Record<string, Paper> = {
  white: { label: 'Blanco mate', face: '#fafaf6', core: '#f1efe8', kind: 'matte-paper' },
  black: { label: 'Negro', face: '#18181b', core: '#1d1d20', kind: 'matte-paper' },
  kraft: { label: 'Kraft', face: '#b4936d', core: '#a3845f', kind: 'cardboard' },
};

const DEFAULTS: Record<string, OptionValue> = { paper: 'white', rounded: false, gloss: false, composition: 'stack' };

const def: ProductDef = {
  id: 'cards',
  name: 'Tarjetas personales',
  category: 'papeleria',
  description: 'Tarjetas 9 × 5 cm en pila, abanico o flotando, con frente y dorso.',
  order: 60,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M9 33.5h27a2 2 0 0 0 2-2V30"/><path d="M6.5 30h27a2 2 0 0 0 2-2v-1.5"/>' +
    '<rect x="10" y="9" width="32" height="18" rx="2" transform="rotate(-8 26 18)"/>' +
    '<path d="M16.5 17.5l8-1.1M17.3 22.2l13-1.8" stroke-width="1.6"/><circle cx="35" cy="13.6" r="2" stroke-width="1.6"/></svg>',
  placement: 'ground',
  printAreas: AREAS,
  options: [
    {
      id: 'composition',
      label: 'Composición',
      type: 'select',
      default: 'stack',
      choices: [
        { value: 'stack', label: 'Pila' },
        { value: 'fan', label: 'Abanico' },
        { value: 'float', label: 'Flotando' },
      ],
    },
    {
      id: 'paper',
      label: 'Papel',
      type: 'select',
      default: 'white',
      choices: Object.entries(PAPERS).map(([value, p]) => ({ value, label: p.label })),
    },
    { id: 'rounded', label: 'Esquinas redondeadas', type: 'toggle', default: false },
    { id: 'gloss', label: 'Laminado brillante', type: 'toggle', default: false },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const comp = compOf(ctx.options);
    const paper = PAPERS[String(ctx.options.paper)] ?? PAPERS.white;
    const rounded = ctx.options.rounded === true;
    const gloss = ctx.options.gloss === true;
    const root = new THREE.Group();

    // Una tarjeta: cara de arriba (frente), canto y cara de abajo (dorso).
    // Ni el corte recto es un filo perfecto: lleva un radio mínimo.
    const plate = roundedPlate({
      width: W,
      depth: D,
      thickness: T,
      cornerRadius: rounded ? ROUND_R : 0.0002,
      topEdge: 0.00005,
      bottomEdge: 0.00005,
      cornerSegments: rounded ? 16 : 3,
      edgeSegments: 2,
    });
    setArtUvPlanar(plate.top, { facing: '+y', width: W, height: D });
    // El dorso se lee al dar vuelta la tarjeta como una página (eje vertical):
    // mismo borde superior que el frente, derecha e izquierda invertidas.
    setArtUvPlanar(plate.bottom, { facing: '-y', width: W, height: D, rotation: Math.PI });

    const L = layoutOf(comp);
    const fronts: THREE.BufferGeometry[] = [];
    const backs: THREE.BufferGeometry[] = [];
    const edges: THREE.BufferGeometry[][] = [[], [], []];
    for (const c of L.cards) {
      fronts.push(plate.top.clone().applyMatrix4(c.matrix));
      backs.push(plate.bottom.clone().applyMatrix4(c.matrix));
      edges[c.tone].push(plate.side.clone().applyMatrix4(c.matrix));
    }

    // Con laminado, el kraft conserva su fibra; blanco y negro pasan a ilustración.
    const faceKind = gloss && paper.kind === 'matte-paper' ? 'glossy-paper' : paper.kind;
    // Trama más fina que la del kit: una tarjeta se mira de muy cerca. El
    // laminado, al revés: ondulación amplia y casi plana, o el reflejo parece
    // papel de aluminio arrugado.
    const glossy = faceKind === 'glossy-paper';
    const faceOpts = {
      color: paper.face,
      finish: gloss ? ('gloss' as const) : ('ink' as const),
      detailScale: glossy ? 6 : paper.kind === 'cardboard' ? 44 : 48,
      ...(glossy ? { roughness: 0.14 } : {}),
    };
    const front = ctx.kit.printable(faceKind, ctx.art.front, faceOpts);
    const back = ctx.kit.printable(faceKind, ctx.art.back, faceOpts);
    for (const m of [front, back]) {
      m.normalScale.multiplyScalar(glossy ? 0.3 : gloss ? 0.5 : 0.7);
      // Brillo contenido: que el laminado refleje sin velar el arte de gris.
      if (glossy) {
        m.specularIntensity = 0.55;
        m.clearcoat = 0.3;
      }
    }
    const add = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!list.length) return;
      root.add(new THREE.Mesh(mergeGeometries(list), mat));
      for (const g of list) g.dispose();
    };
    add(fronts, front);
    add(backs, back);
    // Cantos: tres tonos apenas distintos del alma del papel, alternados, para
    // que en la pila se distinga cada tarjeta (como pasa con la guillotina).
    const EDGE_TONES = [1, 0.94, 0.88];
    const edgeColor = (pp: Paper, k: number) => `#${new THREE.Color(pp.core).multiplyScalar(k).getHexString()}`;
    const edgeMats = EDGE_TONES.map((k, i) => {
      const mat = ctx.kit.surface(paper.kind, { color: edgeColor(paper, k), detailScale: 40 });
      // Menos relieve en el canto: a 0,4 mm el brillo de la trama titila.
      mat.normalScale.multiplyScalar(0.4);
      add(edges[i], mat);
      return mat;
    });
    plate.top.dispose();
    plate.side.dispose();
    plate.bottom.dispose();

    if (comp === 'float') {
      // Ancla invisible en el piso: sin ella el motor apoyaría la esquina más
      // baja en y = 0 y las tarjetas dejarían de flotar.
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1e-5, 0, 0, 0, 0, 1e-5]), 3));
      const anchor = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ visible: false }));
      anchor.name = 'anchor';
      root.add(anchor);
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // El color del papel va en vivo mientras no cambie la fibra (blanco ↔
        // negro); kraft, laminado, esquinas y composición reconstruyen.
        const next = id === 'paper' ? PAPERS[String(value)] : undefined;
        if (!next || next.kind !== paper.kind) return false;
        ctx.kit.setColor(front, next.face);
        ctx.kit.setColor(back, next.face);
        edgeMats.forEach((mat, i) => ctx.kit.setColor(mat, edgeColor(next, EDGE_TONES[i])));
        return true;
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
