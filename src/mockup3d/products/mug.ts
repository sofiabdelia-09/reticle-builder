// TAZA — cerámica de 11 oz (Ø 8,2 × 9,6 cm) para sublimar.
//
// Cuerpo torneado de una sola pieza (pared con espesor real, labio redondo,
// fondo interior con radio, pie sin esmaltar) y asa en C de sección ovalada.
// El FRENTE (+Z) es el centro de la zona envolvente; el asa queda atrás (−Z),
// en el hueco que la zona `wrap` deja libre.

import * as THREE from 'three';
import type { CameraView, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, filletProfile, lathe, recomputeNormals, setArtUvCylindrical, setShadows, tubeAlong } from '../geo';
import type { Vec2 } from '../geo';

// Medidas reales, en metros.
const R = 0.041; // radio exterior
const H = 0.096; // alto
const WALL = 0.004; // espesor de pared
const LIP = WALL / 2; // el labio es un medio círculo del espesor de la pared
const FLOOR = 0.0078; // altura del fondo interior
const FOOT_R = 0.0372; // hasta acá llega el pie sin esmaltar

// Zona envolvente: 20 × 9 cm sobre la pared, centrada al frente.
const WRAP_W = 0.2;
const WRAP_H = 0.09;
const WRAP_Y0 = (H - WRAP_H) / 2;
const WRAP_SPAN = WRAP_W / R; // rad (≈ 279°): el resto es el hueco del asa

// Asa: eje en el plano X = 0, del lado −Z. `[salida desde la pared, altura]`.
const HANDLE_PATH: Vec2[] = [
  [-0.003, 0.0766],
  [0.005, 0.0773],
  [0.0135, 0.0765],
  [0.0216, 0.0714],
  [0.0269, 0.0623],
  [0.0283, 0.0515],
  [0.0262, 0.0407],
  [0.0206, 0.0311],
  [0.0122, 0.0244],
  [0.0042, 0.0213],
  [-0.003, 0.0204],
];
const HANDLE_T = 0.0046; // medio espesor (en el plano del asa)
const HANDLE_W = 0.0072; // medio ancho (a lo largo de X)
const HANDLE_FLARE = 0.003; // cuánto engorda la raíz al llegar a la pared
const HANDLE_FLARE_LEN = 0.0085; // …y a lo largo de cuánto
const HANDLE_TS = 220; // anillos a lo largo: densos para que el fillet tenga curva
const HANDLE_RS = 28;

/** Asa en C. La raíz engorda al acercarse a la pared con un perfil cóncavo
 *  (como el pegado con barbotina). Se mide por la distancia de cada vértice a
 *  la pared, así la unión acompaña la curva de la taza. Un cuarto de círculo
 *  exacto quedaba como ventosa: a esta escala se lee como un reborde. */
function buildHandle(): THREE.BufferGeometry {
  const path = HANDLE_PATH.map(([d, y]) => new THREE.Vector3(0, y, -(R + d)));
  const curve = new THREE.CatmullRomCurve3(path, false, 'centripetal');
  const geo = tubeAlong(curve, {
    radius: HANDLE_T,
    radiusY: HANDLE_W,
    up: [1, 0, 0],
    tubularSegments: HANDLE_TS,
    radialSegments: HANDLE_RS,
    caps: false,
  });
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const cols = HANDLE_RS + 1;
  const c = new THREE.Vector3();
  const v = new THREE.Vector3();
  const tan = new THREE.Vector3();
  for (let i = 0; i <= HANDLE_TS; i++) {
    curve.getPointAt(i / HANDLE_TS, c);
    curve.getTangentAt(i / HANDLE_TS, tan);
    for (let j = 0; j < cols; j++) {
      const k = i * cols + j;
      v.fromBufferAttribute(pos, k);
      const d = Math.hypot(v.x, v.z) - R; // cuánto sobresale de la pared
      if (d >= HANDLE_FLARE_LEN) continue;
      const dd = Math.max(0, d);
      // Hacia afuera de la sección (sin componente a lo largo del asa).
      v.sub(c).addScaledVector(tan, -v.dot(tan));
      const l = v.length() || 1;
      // La raíz crece más en vertical (sobre la pared) que a lo ancho.
      const across = (v.x / l) ** 2;
      const grow = HANDLE_FLARE * (1 - 0.45 * across) * (1 - dd / HANDLE_FLARE_LEN) ** 2.7;
      pos.setXYZ(k, pos.getX(k) + (v.x / l) * grow, pos.getY(k) + (v.y / l) * grow, pos.getZ(k) + (v.z / l) * grow);
    }
  }
  pos.needsUpdate = true;
  recomputeNormals(geo);
  return geo;
}

/** Oclusión pintada por vértice para el interior: el fondo de una taza
 *  siempre es más oscuro que la boca (la luz entra sólo por arriba). */
function paintInnerAo(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const depth = THREE.MathUtils.clamp((H - pos.getY(i)) / (H - FLOOR), 0, 1);
    const r = Math.hypot(pos.getX(i), pos.getZ(i)) / (R - WALL);
    // La pared se apaga hacia abajo; el rincón del fondo es lo más oscuro y
    // el centro del piso recupera algo (ve más cielo).
    const k = 1 - 0.34 * depth ** 1.5 + (depth > 0.97 ? 0.1 * (1 - r) : 0);
    col[i * 3] = k;
    col[i * 3 + 1] = k * 0.985;
    col[i * 3 + 2] = k * 0.96; // la luz rebotada adentro es apenas cálida
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

type Part = 'outer' | 'rim' | 'inner' | 'foot';

/** Parte el cuerpo torneado en piezas por material SIN tocar las normales:
 *  como salen del mismo torno, entre pieza y pieza no queda costura de luz. */
function splitBody(geo: THREE.BufferGeometry): Record<Part, THREE.BufferGeometry> {
  const src = geo.toNonIndexed();
  const pos = src.getAttribute('position');
  const tris = pos.count / 3;
  const cls: Part[] = [];
  for (let t = 0; t < tris; t++) {
    let r = 0;
    let y = 0;
    for (let k = 0; k < 3; k++) {
      const i = t * 3 + k;
      r += Math.hypot(pos.getX(i), pos.getZ(i)) / 3;
      y += pos.getY(i) / 3;
    }
    if (y > H - LIP) cls.push('rim');
    else if (y < 0.002 && r < FOOT_R) cls.push('foot');
    else if (r < R - WALL / 2) cls.push('inner');
    else cls.push('outer');
  }
  const make = (want: Part) => {
    const g = new THREE.BufferGeometry();
    const n = cls.filter((c) => c === want).length;
    for (const name of Object.keys(src.attributes)) {
      const at = src.getAttribute(name) as THREE.BufferAttribute;
      const span = 3 * at.itemSize;
      const arr = new Float32Array(n * span);
      let o = 0;
      for (let t = 0; t < tris; t++) {
        if (cls[t] !== want) continue;
        for (let k = 0; k < span; k++) arr[o++] = (at.array as ArrayLike<number>)[t * span + k];
      }
      g.setAttribute(name, new THREE.BufferAttribute(arr, at.itemSize));
    }
    return g;
  };
  const out = { outer: make('outer'), rim: make('rim'), inner: make('inner'), foot: make('foot') };
  src.dispose();
  return out;
}

// Teleobjetivo corto (≈ 90 mm): la taza sale con los lados paralelos, como
// en una foto de catálogo, y entra más grande en cuadro sin deformarse.
const LENS = 22;

interface OrbitOpts {
  /** Fracción del alto del cuadro que ocupa la taza. */
  fill?: number;
  fov?: number;
  target?: [number, number, number];
  dist?: number;
}

/** Cámara orbitando la taza. Azimut 0 = frente; positivo hacia +X. */
function orbit(id: string, label: string, az: number, el: number, o: OrbitOpts = {}): CameraView {
  const a = THREE.MathUtils.degToRad(az);
  const e = THREE.MathUtils.degToRad(el);
  const fov = o.fov ?? LENS;
  const t = o.target ?? [0, H * 0.5, 0];
  const dist = o.dist ?? H / (o.fill ?? 0.72) / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
  return {
    id,
    label,
    position: [t[0] + Math.sin(a) * Math.cos(e) * dist, t[1] + Math.sin(e) * dist, t[2] + Math.cos(a) * Math.cos(e) * dist],
    target: t,
    fov,
  };
}

// Tres cuartos: el arte está centrado en el frente (opuesto al asa), así que
// cuanto más se gira para mostrar el asa, más se escorza un logo centrado.
// A 38° el asa todavía asoma (recién aparece pasados los ~34°) y el centro
// del arte queda del lado visible; a 51° un logo salía cortado contra el borde.
const QUARTER_AZ = 38;
// El motor encuadra por la caja del producto: con 0.52 la taza ocupa ~60 % del
// alto y, en un visor casi cuadrado, el asa no queda bajo los controles.
// Con el asa a la vista el bulto queda corrido hacia atrás: se apunta un poco
// detrás del eje para que no quede aire de un solo lado.
const QUARTER: OrbitOpts = { target: [0, H * 0.48, -0.01], fill: 0.52 };

/** Centro (en cm sobre el envolvente) de la cara a ±90° del frente. */
const FACE_CM = (side: -1 | 1): number => (0.5 + (side * (Math.PI / 2)) / WRAP_SPAN) * WRAP_W * 100;

function drawWrapGuide(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const pxCm = w / (WRAP_W * 100);
  const lw = Math.max(1.5, w / 900);
  const font = Math.max(11, w / 62);
  ctx.save();
  ctx.lineWidth = lw;
  ctx.font = `600 ${font}px system-ui, sans-serif`;
  ctx.textBaseline = 'top';

  // Zona segura: 5 mm por lado (el sublimado no llega parejo al borde).
  const inset = 0.5 * pxCm;
  ctx.setLineDash([w / 110, w / 160]);
  ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
  ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);

  // Ejes de cada cara: el centro mira al frente; a ±90° queda lo que se ve
  // con el asa a un costado (la foto típica de taza).
  const quarter = Math.PI / 2 / WRAP_SPAN;
  const marks: [number, string, string][] = [
    [0.5, 'Frente (opuesto al asa)', 'rgba(34, 211, 238, .95)'],
    [0.5 - quarter, 'Cara con asa a la izquierda', 'rgba(34, 211, 238, .6)'],
    [0.5 + quarter, 'Cara con asa a la derecha', 'rgba(34, 211, 238, .6)'],
  ];
  ctx.setLineDash([w / 220, w / 220]);
  ctx.textAlign = 'center';
  for (const [u, label, color] of marks) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(u * w, inset);
    ctx.lineTo(u * w, h - inset);
    ctx.stroke();
    const tw = ctx.measureText(label).width + font * 0.9;
    ctx.fillStyle = 'rgba(7, 11, 9, .82)';
    ctx.fillRect(u * w - tw / 2, inset + font * 0.35, tw, font * 1.5);
    ctx.fillStyle = color;
    ctx.fillText(label, u * w, inset + font * 0.62);
  }

  // El asa cae justo afuera de los dos bordes laterales.
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(255, 190, 70, .95)';
  ctx.fillStyle = 'rgba(255, 190, 70, .95)';
  ctx.lineWidth = lw * 2.2;
  const y0 = (1 - (HANDLE_PATH[0][1] - WRAP_Y0) / WRAP_H) * h;
  const y1 = (1 - (HANDLE_PATH[HANDLE_PATH.length - 1][1] - WRAP_Y0) / WRAP_H) * h;
  const bulge = 1.1 * pxCm;
  for (const side of [0, 1]) {
    const x = side * w;
    const dir = side === 0 ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.bezierCurveTo(x + dir * bulge, y0, x + dir * bulge, y1, x, y1);
    ctx.stroke();
    ctx.textAlign = side === 0 ? 'left' : 'right';
    ctx.fillText(side === 0 ? '← asa' : 'asa →', x + dir * (bulge + font * 0.4), (y0 + y1) / 2 - font / 2);
  }
  ctx.restore();
}

// Los colores que de verdad se consiguen en tazas para sublimar (y bicolor).
const WHITE = '#f6f5f0';
const SWATCHES = [WHITE, '#18191c', '#c5202e', '#1b3f94', '#f0b310', '#1c7a5a', '#ef6a1a', '#f1a3b6', '#8fc7e8', '#8b8f96'];

const def: ProductDef = {
  id: 'mug',
  name: 'Taza',
  category: 'hogar',
  description: 'Taza de cerámica de 11 oz con impresión envolvente, bicolor opcional.',
  order: 20,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M9 12h23v21a5 5 0 0 1-5 5H14a5 5 0 0 1-5-5z"/>' +
    '<path d="M32 17h3.5a6 6 0 0 1 0 12H32"/>' +
    '<ellipse cx="20.5" cy="12" rx="11.5" ry="2.6" stroke-width="1.6"/></svg>',
  placement: 'ground',
  printAreas: [
    {
      id: 'wrap',
      label: 'Envolvente',
      width: 2048,
      height: Math.round((2048 * WRAP_H) / WRAP_W),
      physicalCm: { w: WRAP_W * 100, h: WRAP_H * 100 },
      drawGuide: drawWrapGuide,
      // Las tres caras que se fotografían: el frente (opuesto al asa) y los
      // dos costados, a ±90°.
      placements: placementsCm({ w: WRAP_W * 100, h: WRAP_H * 100 }, [
        { id: 'front', label: 'Frente', x: WRAP_W * 50 - 3.75, y: 0.75, w: 7.5, h: 7.5 },
        { id: 'left', label: 'Cara con asa a la izquierda', x: FACE_CM(-1) - 3.25, y: 0.75, w: 6.5, h: 7.5 },
        { id: 'right', label: 'Cara con asa a la derecha', x: FACE_CM(1) - 3.25, y: 0.75, w: 6.5, h: 7.5 },
        { id: 'both', label: 'Envolvente', x: 0.5, y: 0.5, w: WRAP_W * 100 - 1, h: WRAP_H * 100 - 1 },
      ]),
    },
  ],
  options: [
    {
      id: 'bodyColor',
      label: 'Color exterior',
      type: 'color',
      default: WHITE,
      swatches: SWATCHES,
    },
    {
      id: 'innerColor',
      label: 'Color interior',
      type: 'color',
      default: WHITE,
      swatches: SWATCHES,
    },
    {
      id: 'accentColor',
      label: 'Color de asa y borde',
      type: 'color',
      default: WHITE,
      swatches: SWATCHES,
    },
    {
      id: 'finish',
      label: 'Acabado',
      type: 'select',
      default: 'gloss',
      choices: [
        { value: 'gloss', label: 'Brillante' },
        { value: 'matte', label: 'Mate' },
      ],
    },
    { id: 'coffee', label: 'Con café', type: 'toggle', default: false },
  ],
  views: [
    orbit('three-quarter', 'Tres cuartos con asa', QUARTER_AZ, 12, QUARTER),
    orbit('front', 'Frente', 0, 10, { fill: 0.66 }),
    orbit('opposite', 'Lado opuesto', -QUARTER_AZ, 12, QUARTER),
    orbit('top', 'Desde arriba', 42, 44, { target: [0, H * 0.54, -0.013], fill: 0.68 }),
    orbit('detail-handle', 'Detalle del asa', 122, 16, { target: [0, 0.052, -0.046], dist: 0.2, fov: 26 }),
  ],

  build(ctx) {
    const root = new THREE.Group();
    const o = ctx.options;
    const matte = o.finish === 'matte';
    const bodyColor = String(o.bodyColor ?? WHITE);
    const innerColor = String(o.innerColor ?? WHITE);
    const accentColor = String(o.accentColor ?? WHITE);

    // ---- cuerpo: un solo perfil, de abajo por afuera y bajando por adentro.
    const profile = filletProfile(
      [
        [0, 0.0017],
        [0.0296, 0.0017, 0.001], // fondo rehundido
        [0.0312, 0, 0.0007], // aro del pie
        [R, 0, 0.0036], // encuentro pared–base, bien redondo
        [R, H, LIP],
        [R - WALL, H, LIP],
        [R - WALL, FLOOR, 0.0085],
        [0, FLOOR],
      ],
      12,
    );
    const whole = lathe(profile, { segments: 192, creaseAngle: 60 });
    const body = splitBody(whole);
    whole.dispose();
    paintInnerAo(body.inner);
    setArtUvCylindrical(body.outer, { thetaCenter: 0, thetaLength: WRAP_SPAN, yMin: WRAP_Y0, yMax: WRAP_Y0 + WRAP_H });

    // El mate es engobe: sin capa de barniz y con la tinta metida en la pasta.
    const glaze = (m: THREE.MeshPhysicalMaterial) => {
      if (matte) {
        m.roughness = 0.62;
        m.clearcoat = 0.06;
        m.clearcoatRoughness = 0.5;
      }
      return m;
    };
    const outerMat = glaze(ctx.kit.printable('ceramic', ctx.art.wrap, { color: bodyColor, finish: matte ? 'ink' : 'gloss' }));
    const innerMat = glaze(ctx.kit.surface('ceramic', { color: innerColor }));
    innerMat.vertexColors = true;
    const accentMat = glaze(ctx.kit.surface('ceramic', { color: accentColor }));
    // Pie sin esmaltar: bizcocho crudo, áspero.
    const footMat = ctx.kit.surface('ceramic', { color: '#e9e3d6', roughness: 0.9 });
    footMat.clearcoat = 0;

    root.add(
      new THREE.Mesh(body.outer, outerMat),
      new THREE.Mesh(body.inner, innerMat),
      new THREE.Mesh(body.rim, accentMat),
      new THREE.Mesh(body.foot, footMat),
    );

    // ---- asa
    root.add(new THREE.Mesh(buildHandle(), accentMat));

    // ---- café: disco con menisco que trepa por la pared y un filo de crema
    // (más claro) donde el líquido toca la cerámica.
    if (o.coffee === true) {
      const ri = R - WALL;
      const level = H - 0.0125;
      // De la pared hacia el centro: así la cara queda mirando para arriba.
      const pts: Vec2[] = [];
      for (let i = 14; i >= 0; i--) {
        const r = ri - 0.007 + (0.0073 * i) / 14;
        pts.push([r, level + 0.0011 * Math.exp(-(ri - r) / 0.0011)]);
      }
      pts.push([ri * 0.5, level], [0, level]);
      const liquid = lathe(pts, { segments: 96 });
      const lp = liquid.getAttribute('position');
      const col = new Float32Array(lp.count * 3);
      for (let i = 0; i < lp.count; i++) {
        const edge = Math.exp(-(ri - Math.hypot(lp.getX(i), lp.getZ(i))) / 0.0016);
        const k = 0.16 + 0.84 * edge;
        col[i * 3] = k;
        col[i * 3 + 1] = k * (0.8 + 0.2 * edge);
        col[i * 3 + 2] = k * (0.62 + 0.38 * edge);
      }
      liquid.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const coffeeMat = ctx.kit.surface('plastic', { color: '#8a5a2e', roughness: 0.07 });
      coffeeMat.vertexColors = true;
      coffeeMat.normalMap = null; // un líquido en reposo es un espejo, sin piel de naranja
      coffeeMat.clearcoat = 1;
      coffeeMat.clearcoatRoughness = 0.04;
      const mesh = new THREE.Mesh(liquid, coffeeMat);
      root.add(mesh);
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Colores en vivo; acabado y café reconstruyen.
        if (id === 'bodyColor') ctx.kit.setColor(outerMat, String(value));
        else if (id === 'innerColor') ctx.kit.setColor(innerMat, String(value));
        else if (id === 'accentColor') ctx.kit.setColor(accentMat, String(value));
        else return false;
        return true;
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
