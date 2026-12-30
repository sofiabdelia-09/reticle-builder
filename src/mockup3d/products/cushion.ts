// ALMOHADÓN — funda de tela rellena, parada en el piso y apenas recostada.
//
// La silueta es la de una funda real ya rellena: las puntas quedan donde
// estaban (40 cm) y los lados se meten un poco hacia adentro; el relleno
// tira de las esquinas y deja pliegues radiales. La costura perimetral va
// en el plano medio (z = 0), con vivo opcional de otro color.
// Zonas `front` y `back`: toda la cara, a sangre.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef, SurfaceKind } from '../types';
import { disposeTree, fbm3, inflate, recomputeNormals, setArtUvPlanar, setShadows, tubeAlong } from '../geo';
import type { Vec2 } from '../geo';

interface Shape {
  label: string;
  w: number; // metros, de punta a punta (la funda en plano)
  h: number;
  depth: number; // grosor de cada cara desde la costura
}

const SHAPES: Record<string, Shape> = {
  square: { label: 'Cuadrado · 40 × 40 cm', w: 0.4, h: 0.4, depth: 0.076 },
  rect: { label: 'Rectangular · 50 × 30 cm', w: 0.5, h: 0.3, depth: 0.064 },
};

const TILT = 0.2; // rad que se recuesta hacia atrás
const CORNER_R = 0.026; // largo de tangente del redondeo de las puntas (radio ≈ 0,7 × esto)
const PIPING_R = 0.0029;
// Franja de anillos de malla pegada a la costura. Menor que el radio de las
// puntas: si no, los anillos se apilan sobre la bisectriz y dejan astillas.
const RIM = 0.015;
const FOLD_BAND = 0.03; // hasta dónde llega el fruncido de la costura
const SEAM_R = 0.0013;
const MESH_SKEW = 0.23; // rad

const shapeOf = (o: Record<string, OptionValue>): Shape => SHAPES[String(o.shape)] ?? SHAPES.square;
/** Cuánto se mete el medio de cada lado (el relleno "come" tela). */
const bowOf = (s: Shape): number => Math.min(s.w, s.h) * 0.034;

/** Contorno antihorario: lados combados hacia adentro y puntas suaves. */
function outlineOf(s: Shape): Vec2[] {
  const hw = s.w / 2;
  const hh = s.h / 2;
  const corners: Vec2[] = [
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
    [-hw, -hh],
  ];
  // Punto del lado i (de la esquina i a la i+1), t en 0..1.
  const sidePoint = (i: number, t: number): Vec2 => {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    // Normal interior (contorno antihorario → a la izquierda del recorrido).
    const nx = -dy / len;
    const ny = dx / len;
    const k = sideBow(s, i, t);
    return [a[0] + dx * t + nx * k, a[1] + dy * t + ny * k];
  };
  const pts: Vec2[] = [];
  const N = 40;
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const t0 = CORNER_R / len;
    for (let k = 0; k <= N; k++) pts.push(sidePoint(i, t0 + (1 - 2 * t0) * (k / N)));
    // Punta: Bézier cuadrática con el control en la esquina verdadera.
    const from = pts[pts.length - 1];
    const next = (i + 1) % 4;
    const lenN = Math.hypot(corners[(next + 1) % 4][0] - b[0], corners[(next + 1) % 4][1] - b[1]);
    const to = sidePoint(next, CORNER_R / lenN);
    for (let k = 1; k < 9; k++) {
      const t = k / 9;
      const u = 1 - t;
      pts.push([u * u * from[0] + 2 * u * t * b[0] + t * t * to[0], u * u * from[1] + 2 * u * t * b[1] + t * t * to[1]]);
    }
  }
  return pts;
}

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const s = shapeOf(o);
  const k = 2048 / Math.max(s.w, s.h);
  const width = Math.round(s.w * k);
  const height = Math.round(s.h * k);
  const outline = outlineOf(s);
  const drawGuide = (ctx: CanvasRenderingContext2D, w: number, h: number): void => {
    const px = w / s.w; // px por metro
    const trace = (inset: number): void => {
      // Contorno escalado hacia el centro: alcanza para marcar la zona segura.
      const fx = 1 - (inset * 2) / s.w;
      const fy = 1 - (inset * 2) / s.h;
      ctx.beginPath();
      outline.forEach(([x, y], i) => {
        const cx = w / 2 + x * fx * px;
        const cy = h / 2 - y * fy * px;
        if (i) ctx.lineTo(cx, cy);
        else ctx.moveTo(cx, cy);
      });
      ctx.closePath();
    };
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1.5, w / 700);
    // Borde real: la costura. Lo de afuera no se ve.
    ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
    trace(0);
    ctx.stroke();
    // Zona segura: a 4 cm de la costura la tela ya dobla hacia el canto.
    ctx.setLineDash([w / 90, w / 110]);
    ctx.strokeStyle = 'rgba(51, 255, 136, .8)';
    trace(0.04);
    ctx.stroke();
    ctx.restore();
  };
  const physicalCm = { w: s.w * 100, h: s.h * 100 };
  return [
    { id: 'front', label: 'Frente', width, height, physicalCm, drawGuide },
    { id: 'back', label: 'Dorso', width, height, physicalCm, drawGuide },
  ];
}

// Extensión horizontal / vertical visible a distancia 1 con fov 35° y aspecto 3:2.
const H_SPAN = 0.945;
const V_SPAN = 0.63;

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const s = shapeOf(o);
  const top = s.h * Math.cos(TILT);
  const cy = top * 0.5;
  const cz = -Math.sin(TILT) * s.h * 0.5; // el centro queda corrido hacia atrás
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const across = s.w * Math.abs(Math.cos(a)) + 0.2 * Math.abs(Math.sin(a));
    const dist = Math.max(across / H_SPAN, (top + 0.03) / V_SPAN) / fill;
    return {
      id,
      label,
      position: [Math.sin(a) * Math.cos(e) * dist, cy + Math.sin(e) * dist, cz + Math.cos(a) * Math.cos(e) * dist],
      target: [0, cy, cz],
    };
  };
  // Detalle: la punta de arriba a la derecha (costura, vivo y pliegues).
  const px = s.w / 2 - 0.05;
  const py = top - 0.055;
  const pz = -Math.sin(TILT) * s.h + 0.03;
  return [
    orbit('three-quarter', 'Tres cuartos', 28, 10, 0.84),
    orbit('front', 'Frente', 0, 5, 0.8),
    orbit('back', 'Dorso', 180, 8, 0.8),
    orbit('side', 'Perfil', 80, 8, 0.8),
    { id: 'detail', label: 'Detalle de la punta', position: [px + 0.11, py + 0.03, pz + 0.24], target: [px, py, pz], fov: 30 },
  ];
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const PROFILE_A = 2.2; // >2 = panza más chata al centro
const PROFILE_B = 0.6; // <1 = sube empinado desde la costura
const SEAM_CLOSE = 0.006;
const SAG = 0.1; // el relleno se asienta: más panza abajo que arriba
const RIPPLE = 0.0045; // amplitud de las ondas de la costura (m)
const CREASE = 0.011; // ídem, pliegues radiales de las puntas

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Pliegues de la tela: tensión radial desde las puntas, fruncido corto
 *  contra la costura y una irregularidad amplia. Devuelve el desplazamiento
 *  en z (m) para un punto (x, y) de la cara. */
function foldAt(s: Shape, x: number, y: number, edge: number, seed: number): number {
  const hw = s.w / 2;
  const hh = s.h / 2;
  let d = 0;
  // 1. Pliegues radiales: surcos que nacen en cada punta y se abren en abanico.
  for (let c = 0; c < 4; c++) {
    const cx = c === 0 || c === 3 ? hw : -hw;
    const cyy = c < 2 ? hh : -hh;
    const rx = x - cx;
    const ry = y - cyy;
    const r = Math.hypot(rx, ry);
    const reach = Math.min(s.w, s.h) * 0.62;
    if (r > reach) continue;
    const ang = Math.atan2(ry, rx);
    const wob = fbm3(x * 9, y * 9, c * 3.1, 2, seed) * 1.6;
    const fan = Math.cos(ang * 9 + c * 1.9 + seed + wob);
    // Lomo ancho y surco angosto (sin quiebres: una derivada infinita deja
    // triángulos marcados): se lee como tela tirante y no como onda.
    const valley = 0.5 - 0.5 * fan;
    const crease = (0.4 - valley * Math.sqrt(valley)) * 1.1;
    const env = smooth(0.012, 0.06, r) * (1 - smooth(reach * 0.3, reach, r));
    // Más flojo sobre la franja donde la malla pasa de anillos a grilla.
    d += crease * env * (0.35 + 0.65 * smooth(FOLD_BAND, FOLD_BAND * 2, edge)) * CREASE;
  }
  // 2. Ondas de tensión contra la costura: lomos perpendiculares al borde,
  //    más marcados cerca de las puntas. Arrancan pasada la franja donde la
  //    malla cambia de anillos a grilla. Cada par de lados aporta lo suyo con
  //    su propia distancia: elegir "el lado más cercano" corta en seco sobre
  //    la diagonal de cada punta y deja un escalón serruchado. En la punta
  //    misma se apagan (cruzadas dan un escocés) y mandan los radiales.
  const dX = hw - Math.abs(x);
  const dY = hh - Math.abs(y);
  const sides: [number, number, number, number, number][] = [
    [dX, dY, y, hh, Math.sign(x) * 2],
    [dY, dX, x, hw, Math.sign(y)],
  ];
  for (const [dist, other, along, half, side] of sides) {
    if (dist > FOLD_BAND * 2.6) continue;
    // Ruido en vez de seno: una onda pareja se lee como chapa acanalada.
    const ripple = fbm3(along * 62, side * 5.3 + dist * 9, seed, 2, seed + 3);
    const toCorner = smooth(0.2, 0.95, Math.abs(along) / half);
    d += ripple * smooth(0.02, 0.036, dist) * (1 - smooth(0.04, FOLD_BAND * 2.6, dist)) * (0.2 + 0.8 * toCorner) * smooth(0.045, 0.11, other) * RIPPLE;
  }
  // 3. Irregularidad amplia: que no quede un globo perfecto.
  d += fbm3(x * 6.5, y * 6.5, seed * 1.7, 3, seed + 7) * smooth(0.02, 0.09, edge) * 0.005;
  return d * smooth(0, 0.012, edge);
}

/** Cuánto se mete el lado `i` (0 der, 1 arriba, 2 izq, 3 abajo) en t = 0..1. */
function sideBow(s: Shape, i: number, t: number): number {
  const len = i % 2 ? s.w : s.h;
  // Ponderada por el largo: el lado corto de un rectangular se mete menos.
  // El de abajo queda recto: el peso lo aplasta contra el piso.
  return i === 3 ? 0 : bowOf(s) * (len / Math.max(s.w, s.h)) * 4 * t * (1 - t);
}

/** Relieve de la funda rellena. `inflate` da un perfil según la distancia al
 *  borde (puntas gordas, como un globo); un almohadón de verdad es un
 *  producto de dos arcos: panza al centro y puntas chatas, en "oreja". */
function pillowHeight(s: Shape, x: number, y: number, edge: number): number {
  const hw = s.w / 2;
  const hh = s.h / 2;
  const tx = clamp01((x + hw) / s.w);
  const ty = clamp01((y + hh) / s.h);
  const xs = hw - sideBow(s, 0, ty);
  const yt = hh - sideBow(s, 1, tx);
  const yb = -hh + sideBow(s, 3, tx);
  const u = Math.min(1, Math.abs(x) / xs);
  const v = Math.min(1, Math.abs(2 * y - yt - yb) / (yt - yb));
  const arc = (q: number): number => Math.pow(1 - Math.pow(q, PROFILE_A), PROFILE_B);
  // En el redondeo de la punta u y v no llegan a 1: se cierra contra la costura.
  const e = 1 - clamp01(edge / SEAM_CLOSE);
  const close = Math.sqrt(1 - e * e);
  return s.depth * arc(u) * arc(v) * close * (1 - SAG * (y / hh));
}

/** Distancia aproximada al borde (exacta lejos de las puntas): alcanza para
 *  las envolventes de los pliegues cuando se evalúa fuera de un vértice. */
function edgeApprox(s: Shape, x: number, y: number): number {
  const hw = s.w / 2;
  const hh = s.h / 2;
  const tx = clamp01((x + hw) / s.w);
  const ty = clamp01((y + hh) / s.h);
  return Math.max(0, Math.min(hw - sideBow(s, 0, ty) - Math.abs(x), hh - sideBow(s, 1, tx) - y, y + hh));
}

/** Altura final de la cara (panza + pliegues) sobre el plano de la costura. */
function reliefAt(s: Shape, x: number, y: number, edge: number, seed: number): number {
  const thick = pillowHeight(s, x, y, edge);
  // Las orejas son finas: un surco no puede comerse más que parte del
  // grosor. Tope suave (tanh): uno en seco deja un quiebre que se marca.
  const lim = 0.3 * thick + 1e-6;
  const raw = foldAt(s, x, y, edge, seed) * smooth(0, 0.028, thick);
  return thick + (raw < 0 ? -lim * Math.tanh(-raw / lim) : raw);
}

function applyRelief(geo: THREE.BufferGeometry, s: Shape, sign: 1 | -1, seed: number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const edge = geo.getAttribute('edgeDist') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) pos.setZ(i, sign * reliefAt(s, pos.getX(i), pos.getY(i), edge.getX(i), seed));
  pos.needsUpdate = true;
}

/** Normales analíticas (derivada del relieve) lejos de la costura. Las que
 *  salen de promediar caras copian el patrón de la malla y los pliegues se
 *  ven "pixelados"; contra la costura, donde la pendiente se va a infinito,
 *  quedan las de la malla (ahí los anillos son regulares). */
function smoothNormals(geo: THREE.BufferGeometry, s: Shape, sign: 1 | -1, seed: number): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
  const edge = geo.getAttribute('edgeDist') as THREE.BufferAttribute;
  const E = 0.0016;
  const at = (x: number, y: number): number => reliefAt(s, x, y, edgeApprox(s, x, y), seed);
  for (let i = 0; i < pos.count; i++) {
    const w = smooth(0.009, 0.02, edge.getX(i));
    if (w <= 0) continue;
    const x = pos.getX(i);
    const y = pos.getY(i);
    const gx = (at(x + E, y) - at(x - E, y)) / (2 * E);
    const gy = (at(x, y + E) - at(x, y - E)) / (2 * E);
    const inv = 1 / Math.hypot(gx, gy, 1);
    const nx = nor.getX(i) * (1 - w) - gx * inv * w;
    const ny = nor.getY(i) * (1 - w) - gy * inv * w;
    const nz = nor.getZ(i) * (1 - w) + sign * inv * w;
    const l = Math.hypot(nx, ny, nz) || 1;
    nor.setXYZ(i, nx / l, ny / l, nz / l);
  }
  nor.needsUpdate = true;
}

const DEFAULTS: Record<string, OptionValue> = { shape: 'square' };

const def: ProductDef = {
  id: 'cushion',
  name: 'Almohadón',
  category: 'hogar',
  description: 'Almohadón mullido con funda estampable de los dos lados y vivo opcional.',
  order: 25,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M7 7c6 2.4 28 2.4 34 0-2.4 6-2.4 28 0 34-6-2.4-28-2.4-34 0 2.4-6 2.4-28 0-34z"/>' +
    '<path d="M12.5 12.5l5 5M35.5 12.5l-5 5M12.5 35.5l5-5M35.5 35.5l-5-5" stroke-width="1.5"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'shape',
      label: 'Forma',
      type: 'select',
      default: 'square',
      choices: Object.entries(SHAPES).map(([value, s]) => ({ value, label: s.label })),
    },
    {
      id: 'fabric',
      label: 'Tela',
      type: 'select',
      default: 'canvas',
      choices: [
        { value: 'canvas', label: 'Lona' },
        { value: 'cotton', label: 'Jersey de algodón' },
      ],
    },
    {
      id: 'color',
      label: 'Color de la tela',
      type: 'color',
      default: '#efe9dc',
      // Natural, blanco, arena, salvia, terracota, rosa viejo, mostaza, azul noche, grafito.
      swatches: ['#efe9dc', '#fbfaf6', '#d8c7a8', '#9aa79a', '#c9624a', '#d8a8a0', '#e3b23c', '#2f4a63', '#26282c'],
    },
    { id: 'piping', label: 'Vivo en el borde', type: 'toggle', default: true },
    {
      id: 'pipingColor',
      label: 'Color del vivo',
      type: 'color',
      default: '#26282c',
      swatches: ['#26282c', '#efe9dc', '#fbfaf6', '#c9624a', '#e3b23c', '#2f4a63', '#9aa79a'],
    },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const s = shapeOf(ctx.options);
    const kind: SurfaceKind = ctx.options.fabric === 'cotton' ? 'cotton' : 'canvas';
    const color = String(ctx.options.color ?? '#efe9dc');
    const piping = ctx.options.piping !== false;
    const root = new THREE.Group();

    // La malla se genera con el contorno girado y después se endereza: con
    // un lado paralelo a la grilla interior (el de abajo es recto), la
    // franja entre anillos y grilla queda con grietas que dejan ver el fondo.
    const rot = (pts: Vec2[], a: number): Vec2[] => {
      const c = Math.cos(a);
      const n = Math.sin(a);
      return pts.map(([x, y]) => [x * c - y * n, x * n + y * c] as Vec2);
    };
    const inf = inflate(rot(outlineOf(s), MESH_SKEW), {
      depth: s.depth,
      rim: RIM,
      cell: Math.max(s.w, s.h) / 150,
      rimRings: 7,
      cornerAngle: 60,
      smooth: 0,
    });
    const seam = rot(inf.outline, -MESH_SKEW);
    for (const [g, sign] of [[inf.front, 1], [inf.back, -1]] as const) {
      g.rotateZ(-MESH_SKEW);
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const uv = g.getAttribute('uv') as THREE.BufferAttribute;
      // `uv` en metros, otra vez alineado a los lados (el dorso, espejado).
      for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) * sign, pos.getY(i));
    }
    // De `inflate` se usa la malla (anillos + grilla); el relieve es propio.
    // Cada cara con su semilla: el dorso no es un calco del frente.
    applyRelief(inf.front, s, 1, 2);
    applyRelief(inf.back, s, -1, 5);
    recomputeNormals([inf.front, inf.back]);
    smoothNormals(inf.front, s, 1, 2);
    smoothNormals(inf.back, s, -1, 5);
    // El arte se proyecta de frente sobre la funda de punta a punta.
    setArtUvPlanar(inf.front, { facing: '+z', center: [0, 0, 0], width: s.w, height: s.h });
    setArtUvPlanar(inf.back, { facing: '-z', center: [0, 0, 0], width: s.w, height: s.h });

    // Pose: recostado hacia atrás, apoyado sobre la costura de abajo, que es
    // recta: toca el piso de punta a punta. (Aplastar la malla contra el
    // piso dejaba un alero de tela asomando por delante del vivo.)
    const tilt = new THREE.Matrix4().makeRotationX(-TILT);
    inf.front.applyMatrix4(tilt);
    inf.back.applyMatrix4(tilt);

    // Costura: un cordón sobre el contorno. Con vivo es grueso y de otro
    // color; sin vivo, apenas el lomo de la costura en el color de la tela.
    const path = seam.map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(tilt));
    const edgeGeo = tubeAlong(path, {
      radius: piping ? PIPING_R : SEAM_R,
      closed: true,
      tubularSegments: 520,
      radialSegments: piping ? 12 : 8,
    });

    const all = [inf.front, inf.back, edgeGeo];
    let floor = Infinity;
    for (const g of all) {
      g.computeBoundingBox();
      floor = Math.min(floor, g.boundingBox!.min.y);
    }
    for (const g of all) {
      g.translate(0, -floor, 0);
      g.computeBoundingSphere();
    }

    // Trama mucho más fina que la lona de tote: es tela de decoración, y con
    // hilos de más de ~0,5 mm el detalle del kit hace moiré a media distancia.
    const detailScale = kind === 'canvas' ? 130 : 100;
    const front = ctx.kit.printable(kind, ctx.art.front, { color, finish: 'ink', detailScale });
    const back = ctx.kit.printable(kind, ctx.art.back, { color, finish: 'ink', detailScale });
    const edgeMat = ctx.kit.surface('cotton', {
      color: piping ? String(ctx.options.pipingColor ?? '#26282c') : color,
      detailScale: 60,
    });
    root.add(new THREE.Mesh(inf.front, front), new THREE.Mesh(inf.back, back), new THREE.Mesh(edgeGeo, edgeMat));

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; forma, tela y vivo cambian geometría o material.
        if (id === 'color') {
          ctx.kit.setColor(front, String(value));
          ctx.kit.setColor(back, String(value));
          if (!piping) ctx.kit.setColor(edgeMat, String(value));
        } else if (id === 'pipingColor') {
          if (piping) ctx.kit.setColor(edgeMat, String(value));
        } else return false;
        return true;
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
