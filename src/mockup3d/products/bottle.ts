// BOTELLA TÉRMICA — acero de doble pared, 500 ml, y variante vaso térmico
// (tumbler recto con tapa a presión y sorbete de acero).
//
// Todo es torneado (`lathe`) alrededor del eje Y: pie de acero, cuerpo
// pintado (la pieza imprimible), hombro, cuello, anillo y tapa. La zona
// `wrap` da toda la vuelta al tramo recto del cuerpo: el centro del lienzo
// cae en el frente (+Z) y la unión queda atrás.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, filletProfile, lathe, recomputeNormals, roundedPlate, setArtUvCylindrical, setShadows, tubeAlong } from '../geo';

type Opts = Record<string, OptionValue>;
type Profile = [number, number, number?][];

interface Spec {
  r: number; // radio del cuerpo recto (m)
  yMin: number; // rango de altura de la zona imprimible
  yMax: number;
  top: number; // punto más alto del producto (para encuadrar)
}

const SPECS: Record<string, Spec> = {
  // 500 ml: Ø 70 mm × 246 mm con tapa (proporción de botella tipo "bala":
  // hombro largo, cuello angosto y tapa chica).
  bottle: { r: 0.035, yMin: 0.012, yMax: 0.14, top: 0.246 },
  // Vaso recto de 600 ml: Ø 73 mm × 208 mm, más el sorbete.
  tumbler: { r: 0.0365, yMin: 0.012, yMax: 0.19, top: 0.274 },
};

const isTumbler = (o: Opts): boolean => String(o.style) === 'tumbler';
const capOf = (o: Opts): 'natural' | 'color' | 'loop' => (o.cap === 'color' || o.cap === 'loop' ? o.cap : 'natural');
/** Tope del asa de la tapa deportiva (sólo botella). */
const LOOP_TOP = 0.261;
const specOf = (o: Opts): Spec => {
  if (isTumbler(o)) return SPECS.tumbler;
  return capOf(o) === 'loop' ? { ...SPECS.bottle, top: LOOP_TOP } : SPECS.bottle;
};

// Geometría de la botella (m): fin del tramo recto, cuello y tapa.
const Y_SHOULDER = 0.142;
const Y_NECK = 0.2;
const R_NECK = 0.0185;
const Y_CAP = 0.2081;

/** Hombro: Bézier cúbica con tangentes verticales en las dos puntas (empalma
 *  sin arista con el cuerpo y con el cuello). El tirador de abajo es largo
 *  (domo convexo tendido) y el de arriba corto (entrada cerrada al cuello). */
function shoulder(r0: number, y0: number, r1: number, y1: number, n: number): [number, number][] {
  const h = y1 - y0;
  const ya = y0 + h * 0.62;
  const yb = y1 - h * 0.3;
  const out: [number, number][] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const b1 = 3 * u * u * t;
    const b2 = 3 * u * t * t;
    const b3 = t * t * t;
    out.push([(u * u * u + b1) * r0 + (b2 + b3) * r1, u * u * u * y0 + b1 * ya + b2 * yb + b3 * y1]);
  }
  return out;
}

const STEEL = '#eceef1';

function areasFor(o: Opts): PrintArea[] {
  const s = specOf(o);
  const wM = Math.PI * 2 * s.r; // desarrollo = circunferencia
  const hM = s.yMax - s.yMin;
  return [
    {
      id: 'wrap',
      label: 'Envolvente',
      width: 2048,
      height: Math.round((2048 * hM) / wM),
      physicalCm: { w: Math.round(wM * 1000) / 10, h: Math.round(hM * 1000) / 10 },
      drawGuide(ctx, w, h) {
        const px = w / (wM * 1000); // px por mm
        const lw = Math.max(1.5, w / 700);
        ctx.save();
        ctx.lineWidth = lw;
        // Zona segura: 4 mm arriba y abajo, 5 mm a cada lado de la unión.
        const mx = 5 * px;
        const my = 4 * px;
        ctx.setLineDash([w / 90, w / 130]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
        ctx.strokeRect(mx, my, w - mx * 2, h - my * 2);
        // Lo que se ve de frente (media vuelta) y el eje del frente.
        ctx.strokeStyle = 'rgba(34, 211, 238, .8)';
        for (const u of [0.25, 0.75]) {
          ctx.beginPath();
          ctx.moveTo(w * u, 0);
          ctx.lineTo(w * u, h);
          ctx.stroke();
        }
        ctx.setLineDash([w / 300, w / 200]);
        ctx.beginPath();
        ctx.moveTo(w / 2, 0);
        ctx.lineTo(w / 2, h);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(34, 211, 238, .95)';
        ctx.font = `600 ${Math.round(w / 64)}px system-ui, sans-serif`;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'center';
        const ty = my + w / 160;
        ctx.fillText('FRENTE', w / 2, ty);
        ctx.fillText('lado izq.', w * 0.125, ty);
        ctx.fillText('lado der.', w * 0.875, ty);
        ctx.textAlign = 'left';
        ctx.fillText('unión (atrás)', mx + w / 160, h - my - w / 40);
        ctx.restore();
      },
    },
  ];
}

// Alto visible a distancia 1 con fov 35° (el encuadre lo manda la altura).
const V_SPAN = 0.63;

function viewsFor(o: Opts): CameraView[] {
  const s = specOf(o);
  const tumbler = isTumbler(o);
  const cy = s.top / 2;
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const dist = (s.top * Math.cos(e) + s.r * 2 * Math.sin(e)) / V_SPAN / fill;
    return {
      id,
      label,
      position: [Math.sin(a) * Math.cos(e) * dist, cy + Math.sin(e) * dist, Math.cos(a) * Math.cos(e) * dist],
      target: [0, cy, 0],
    };
  };
  // Detalle: la tapa, el anillo y el hombro (o la tapa y el sorbete).
  // Con la tapa deportiva se sube y se aleja un poco para que entre el asa.
  const loop = !tumbler && capOf(o) === 'loop';
  const dy = tumbler ? 0.206 : loop ? 0.224 : 0.212;
  return [
    orbit('three-quarter', 'Tres cuartos', 20, 11, 0.84),
    orbit('front', 'Frente', 0, 3, 0.86),
    orbit('back', 'Dorso', 180, 8, 0.86),
    orbit('high', 'Desde arriba', -22, 40, 0.8),
    { id: 'detail', label: tumbler ? 'Detalle de la tapa' : 'Detalle de la rosca', position: loop ? [0.098, dy + 0.05, 0.23] : [0.085, dy + 0.045, 0.2], target: [0, dy - 0.012, 0], fov: 30 },
  ];
}

/** Estrías verticales (agarre de la tapa): hunde el radio en `count` canales
 *  entre yMin e yMax, apagándose hacia los extremos. Cantidad entera → cierra. */
function flute(geo: THREE.BufferGeometry, yMin: number, yMax: number, count: number, depth: number, rMin: number): void {
  const pos = geo.getAttribute('position');
  const fade = (yMax - yMin) * 0.12;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (y <= yMin || y >= yMax || r < rMin) continue;
    const k = THREE.MathUtils.smoothstep(Math.min(y - yMin, yMax - y), 0, fade);
    const c = 0.5 - 0.5 * Math.cos(Math.atan2(x, z) * count);
    // canal angosto, lomo ancho
    const f = 1 - (depth * k * c * c) / r;
    pos.setXYZ(i, x * f, y, z * f);
  }
  pos.needsUpdate = true;
  recomputeNormals(geo);
}

/** Parte los tramos largos del perfil: el torno sólo pone anillos en los
 *  puntos, y las estrías necesitan vértices a lo largo de la pared. */
function densify(profile: [number, number][], step: number): [number, number][] {
  const out: [number, number][] = [profile[0]];
  for (let i = 1; i < profile.length; i++) {
    const [ar, ay] = profile[i - 1];
    const [br, by] = profile[i];
    const n = Math.max(1, Math.ceil(Math.hypot(br - ar, by - ay) / step));
    for (let k = 1; k <= n; k++) out.push([ar + ((br - ar) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
}

/** Disco plano mirando a +Y, mallado como grilla (cuadrado → círculo). */
function gridDisc(radius: number, n: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * 2 - 1;
      const b = (j / n) * 2 - 1;
      const x = a * Math.sqrt(1 - (b * b) / 2) * radius;
      const z = b * Math.sqrt(1 - (a * a) / 2) * radius;
      pos.push(x, 0, z);
      nor.push(0, 1, 0);
      uv.push(x, -z);
    }
  }
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * (n + 1) + i;
      idx.push(k, k + n + 1, k + 1, k + 1, k + n + 1, k + n + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

const DEFAULTS: Opts = { style: 'bottle', coating: 'powder', color: '#f3f2ee', cap: 'natural', capColor: '#1b1c1f', printFinish: 'ink' };

const def: ProductDef = {
  id: 'bottle',
  name: 'Botella térmica',
  category: 'hogar',
  description: 'Botella de acero de 500 ml o vaso térmico con sorbete, con estampa envolvente.',
  order: 34,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M19.5 5.5h9v6h-9z"/><path d="M19 11.5h10"/>' +
    '<path d="M20 11.5v3c0 2.5-4 3.5-4 8V40a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V22.5c0-4.5-4-5.5-4-8v-3"/>' +
    '<rect x="19.5" y="25" width="9" height="11" rx="1.5" stroke-dasharray="2.2 2.6" stroke-width="1.4"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'style',
      label: 'Estilo',
      type: 'select',
      default: 'bottle',
      choices: [
        { value: 'bottle', label: 'Botella 500 ml' },
        { value: 'tumbler', label: 'Vaso térmico con sorbete' },
      ],
    },
    {
      id: 'coating',
      label: 'Terminación',
      type: 'select',
      default: 'powder',
      choices: [
        { value: 'powder', label: 'Pintura en polvo mate' },
        { value: 'gloss', label: 'Esmalte brillante' },
        { value: 'steel', label: 'Acero cepillado' },
      ],
    },
    {
      id: 'color',
      label: 'Color',
      type: 'color',
      default: '#f3f2ee',
      swatches: ['#f3f2ee', '#1b1c1f', '#22344f', '#2f5d4b', '#9bb09a', '#8a2f3a', '#d9603a', '#e3b04b', '#e9c3c6', '#9cc3d5', '#8f86b8', '#b9b4aa'],
    },
    {
      id: 'cap',
      label: 'Tapa',
      type: 'select',
      default: 'natural',
      choices: [
        { value: 'natural', label: 'Original (acero · transparente en el vaso)' },
        { value: 'color', label: 'De color' },
        { value: 'loop', label: 'Deportiva con asa (botella)' },
      ],
    },
    {
      id: 'capColor',
      label: 'Color de tapa',
      type: 'color',
      default: '#1b1c1f',
      swatches: ['#1b1c1f', '#f3f2ee', '#22344f', '#2f5d4b', '#8a2f3a', '#d9603a', '#e3b04b', '#e9c3c6', '#9cc3d5'],
    },
    {
      id: 'printFinish',
      label: 'Acabado de estampa',
      type: 'select',
      default: 'ink',
      choices: [
        { value: 'ink', label: 'Sublimado / UV mate' },
        { value: 'vinyl', label: 'Vinilo' },
        { value: 'gloss', label: 'UV brillante' },
      ],
    },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const o = ctx.options;
    const s = specOf(o);
    const tumbler = isTumbler(o);
    const coating = String(o.coating ?? 'powder');
    const color = String(o.color ?? DEFAULTS.color);
    const capColor = String(o.capColor ?? DEFAULTS.capColor);
    const finish = (['ink', 'vinyl', 'gloss'] as const).find((f) => f === o.printFinish) ?? 'ink';
    const R = s.r;
    const RN = R_NECK;
    const root = new THREE.Group();
    const addPts = (pts: [number, number][], mat: THREE.Material, segments = 128, step = 0): THREE.Mesh => {
      const mesh = new THREE.Mesh(lathe(step > 0 ? densify(pts, step) : pts, { segments }), mat);
      root.add(mesh);
      return mesh;
    };
    const add = (profile: Profile, mat: THREE.Material, segments = 128, fillet = 8, step = 0): THREE.Mesh =>
      addPts(filletProfile(profile, fillet), mat, segments, step);

    const steel = ctx.kit.surface('chrome', { color: STEEL, roughness: 0.2 });
    // Tapa "natural": acero en la botella, transparente en el vaso. La
    // deportiva con asa sólo existe en la botella (en el vaso cae a "de color").
    const capKind = capOf(o);
    const capNatural = capKind === 'natural';
    const loopCap = capKind === 'loop' && !tumbler;
    const cap = !capNatural
      ? ctx.kit.surface(tumbler ? 'plastic' : 'soft-plastic', { color: capColor, roughness: tumbler ? 0.3 : 0.5, detailScale: 90 })
      : tumbler
        ? ctx.kit.surface('glass', { color: '#eef3f5', roughness: 0.08 })
        : ctx.kit.surface('chrome', { color: STEEL, roughness: 0.24 });

    // Cuerpo: pintura en polvo (grano fino mate), esmalte, o el acero a la vista.
    const body =
      coating === 'steel'
        ? ctx.kit.printable('metal', ctx.art.wrap, { color: '#e6e8eb', roughness: 0.36, detailScale: 22, finish })
        : coating === 'gloss'
          ? ctx.kit.printable('plastic', ctx.art.wrap, { color, finish })
          : ctx.kit.printable('soft-plastic', ctx.art.wrap, { color, roughness: 0.58, detailScale: 95, finish });

    // Pie de acero: fondo apenas rehundido y un escalón donde arranca la pintura.
    add(
      [
        [0, 0.0026],
        [R - 0.0125, 0.0026, 0.0012],
        [R - 0.0105, 0, 0.0008],
        [R - 0.0042, 0, 0.003],
        [R - 0.0009, 0.0036, 0.0018],
        [R - 0.0009, 0.0054],
      ],
      steel,
    );

    // Cuerpo pintado (la única pieza imprimible).
    const bodyPts = filletProfile(
      [
        [R - 0.0013, 0.005],
        [R, 0.0063, 0.0011],
        [R, tumbler ? 0.1976 : Y_SHOULDER],
      ],
      24,
    );
    if (!tumbler) bodyPts.push(...shoulder(R, Y_SHOULDER, RN, Y_NECK, 56), [RN, Y_NECK + 0.0034]);
    // Malla densa: el anisótropo del acero cepillado delata cualquier faceta.
    const bodyMesh = addPts(bodyPts, body, 320, 0.003);
    setArtUvCylindrical(bodyMesh.geometry, { thetaCenter: 0, thetaLength: Math.PI * 2, yMin: s.yMin, yMax: s.yMax });

    if (!tumbler) {
      // Anillo de acero al pie de la rosca, con una línea de sombra hasta la tapa.
      add(
        [
          [RN - 0.002, Y_NECK + 0.003],
          [RN + 0.0017, Y_NECK + 0.003, 0.0007],
          [RN + 0.0017, Y_CAP - 0.0006, 0.0007],
          [RN - 0.002, Y_CAP - 0.0006],
        ],
        steel,
      );
      if (loopCap) {
        // Tapa deportiva: tambor bajo con estrías y un asa en arco, de frente.
        const Rc = RN + 0.0034;
        const yT = 0.2305;
        const drum = add(
          [
            [RN - 0.002, Y_CAP],
            [Rc, Y_CAP, 0.001],
            [Rc, yT, 0.0028],
            [0, yT],
          ],
          cap,
          360,
          10,
          0.0012,
        );
        flute(drum.geometry, Y_CAP + 0.003, yT - 0.0045, 40, 0.0005, RN);
        // Asa: dos patas rectas y un arco de medio punto (puntos densos para
        // que la spline no lo afine en la clave).
        const hw = 0.0148;
        const yA = LOOP_TOP - 0.0028 - hw;
        const path: THREE.Vector3[] = [new THREE.Vector3(-hw, yT - 0.004, 0), new THREE.Vector3(-hw, (yT + yA) / 2, 0)];
        for (let i = 0; i <= 24; i++) {
          const a = Math.PI * (1 - i / 24);
          path.push(new THREE.Vector3(Math.cos(a) * hw, yA + Math.sin(a) * hw, 0));
        }
        path.push(new THREE.Vector3(hw, (yT + yA) / 2, 0), new THREE.Vector3(hw, yT - 0.004, 0));
        const strap = new THREE.Mesh(
          tubeAlong(path, { radius: 0.0028, radiusY: 0.0058, up: [0, 0, 1], tubularSegments: 96, radialSegments: 20 }),
          cap,
        );
        root.add(strap);
      } else {
        // Tapa chica, apenas cónica y con el canto de arriba bien redondeado.
        const Rc = RN + 0.0022;
        const Rt = Rc - 0.0009;
        const yT = SPECS.bottle.top;
        const capMesh = add(
          [
            [RN - 0.002, Y_CAP],
            [Rc, Y_CAP, 0.0009],
            [Rt, yT, 0.0052],
            [0.0102, yT, 0.0004],
            [0.0098, yT - 0.0006],
          ],
          cap,
          capNatural ? 160 : 432,
          12,
          capNatural ? 0 : 0.0012,
        );
        // El acero va liso (torneado); la tapa pintada lleva estrías.
        if (!capNatural) flute(capMesh.geometry, Y_CAP + 0.004, yT - 0.0085, 48, 0.00055, 0.016);
        // Disco central aparte, sin polo y con uv plano: en un abanico el
        // cepillado converge en el centro y dibuja una estrella.
        const disc = new THREE.Mesh(gridDisc(0.0098, 24), cap);
        disc.position.y = yT - 0.0006;
        root.add(disc);
      }
    } else {
      // Borde de acero a la vista, apenas rolado.
      add(
        [
          [R - 0.0002, 0.1979],
          [R - 0.0002, 0.2004, 0.0011],
          [R - 0.0026, 0.2004, 0.0011],
          [R - 0.0026, 0.196],
        ],
        steel,
      );
      // Interior de acero: se ve a través de la tapa transparente.
      if (capNatural)
        add(
          [
            [R - 0.0026, 0.1962],
            [R - 0.0034, 0.03, 0.012],
            [0, 0.03],
          ],
          ctx.kit.surface('chrome', { color: '#cfd3d8', roughness: 0.3 }),
          96,
        );
      // Tapa a presión: aro levantado y cubierta rehundida.
      add(
        [
          [R - 0.003, 0.2007],
          [R + 0.0004, 0.2007, 0.0008],
          [R + 0.0004, 0.2078, 0.0022],
          [R - 0.0046, 0.2078, 0.0014],
          [R - 0.0066, 0.2038, 0.0016],
          [0, 0.2038],
        ],
        cap,
        160,
        10,
      );
      // Sorbete de acero, corrido hacia atrás y apenas inclinado; con su
      // arandela de silicona y la corredera del pico adelante.
      const dark = ctx.kit.surface('rubber', { color: '#1b1c1f' });
      const sz = -0.011;
      const rs = 0.0042;
      const straw = new THREE.Mesh(
        lathe(
          filletProfile(
            [
              [rs, -0.004],
              [rs, 0.07, 0.0004],
              [rs - 0.0007, 0.07, 0.0003],
              [rs - 0.0007, 0.02],
            ],
            4,
          ),
          { segments: 40 },
        ),
        ctx.kit.surface('chrome', { color: '#d9dce0', roughness: 0.16 }),
      );
      straw.position.set(0, 0.2038, sz);
      straw.rotation.x = -0.07;
      root.add(straw);
      const grommet = new THREE.Mesh(
        lathe(
          filletProfile(
            [
              [rs + 0.0001, 0],
              [rs + 0.0026, 0, 0.0005],
              [rs + 0.0026, 0.0016, 0.0008],
              [rs + 0.0001, 0.0016],
            ],
            5,
          ),
          { segments: 40 },
        ),
        dark,
      );
      grommet.position.set(0, 0.2038, sz);
      root.add(grommet);
      const slider = roundedPlate({ width: 0.02, depth: 0.0095, thickness: 0.0022, cornerRadius: 0.0045, topEdge: 0.0007, bottomEdge: 0.0002, cornerSegments: 10, edgeSegments: 4 });
      for (const g of [slider.top, slider.side]) {
        const m = new THREE.Mesh(g, dark);
        m.position.set(0, 0.2038 + 0.0011, 0.0165);
        root.add(m);
      }
      slider.bottom.dispose();
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        if (id === 'color') {
          // En acero cepillado el color no aplica.
          if (coating !== 'steel') ctx.kit.setColor(body, String(value));
          return true;
        }
        if (id === 'capColor') {
          if (!capNatural) ctx.kit.setColor(cap, String(value));
          return true;
        }
        return false;
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
