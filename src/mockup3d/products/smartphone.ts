// CELULAR — smartphone genérico (sin marcas) para mostrar diseños de apps.
//
// Marco de metal cepillado con cantos redondeados, vidrio frontal y trasero
// apenas sobresalidos (se ve la junta), pantalla emisiva con esquinas
// redondeadas, isla o perforación de cámara, botones, bandas de antena,
// puerto y parlantes abajo, y módulo de tres cámaras atrás.
// El teléfono se arma parado: ancho en X, alto en Y, pantalla hacia +Z.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, filletProfile, lathe, mergeGeometries, roundedBox, roundedPlate, roundedRectOutline, setArtUvPlanar, setShadows } from '../geo';

// Medidas reales (m) de un 6,1" actual.
const W = 0.0716;
const H = 0.1496;
const T = 0.0083;
const R = 0.0112; // radio de esquina en planta
const EDGE = 0.0013; // canto redondeado del marco
const RIM = 0.001; // marco visible de frente antes del vidrio
const BEZEL = 0.0024; // del borde exterior a la imagen
const GLASS_PROUD = 0.00012; // cuánto sobresale el vidrio del marco
const DW = W - BEZEL * 2; // pantalla visible
const DH = H - BEZEL * 2;
const DR = R - BEZEL;
const Z_FRONT = T / 2 + GLASS_PROUD;

// Isla / perforación, medidas desde el borde superior de la pantalla.
const ISLAND = { w: 0.0196, h: 0.0058, top: 0.0034 };
const PUNCH = { r: 0.0019, top: 0.0032 };

// Módulo de cámaras (visto de atrás queda arriba a la izquierda = +X).
const CAM = { size: 0.038, r: 0.0108, h: 0.0011, cx: W / 2 - 0.0037 - 0.019, cy: H / 2 - 0.0037 - 0.019 };

type Opts = Record<string, OptionValue>;
type Cutout = 'island' | 'punch' | 'none';
const cutoutOf = (o: Opts): Cutout => (o.cutout === 'punch' || o.cutout === 'none' ? o.cutout : 'island');

function areasFor(o: Opts): PrintArea[] {
  const cutout = cutoutOf(o);
  return [
    {
      id: 'screen',
      label: 'Pantalla',
      width: 945,
      height: 2048,
      physicalCm: { w: DW * 100, h: DH * 100 },
      drawGuide(ctx, w, h) {
        const px = h / DH; // px por metro
        const lw = Math.max(1.5, w / 420);
        ctx.save();
        // Recorte real de la pantalla (esquinas redondeadas).
        ctx.lineWidth = lw;
        ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
        ctx.beginPath();
        ctx.roundRect(lw / 2, lw / 2, w - lw, h - lw, DR * px);
        ctx.stroke();
        // Isla o perforación: ahí no se ve nada.
        ctx.fillStyle = 'rgba(0, 0, 0, .78)';
        ctx.strokeStyle = 'rgba(255, 90, 90, .9)';
        let statusBar = 0.0075;
        if (cutout === 'island') {
          ctx.beginPath();
          ctx.roundRect(w / 2 - (ISLAND.w / 2) * px, ISLAND.top * px, ISLAND.w * px, ISLAND.h * px, (ISLAND.h / 2) * px);
          ctx.fill();
          ctx.stroke();
          statusBar = ISLAND.top + ISLAND.h + 0.0022;
        } else if (cutout === 'punch') {
          ctx.beginPath();
          ctx.arc(w / 2, (PUNCH.top + PUNCH.r) * px, PUNCH.r * px, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
          statusBar = PUNCH.top + PUNCH.r * 2 + 0.0022;
        }
        // Zona segura: barra de estado arriba, indicador de inicio abajo.
        const safeTop = statusBar * px;
        const safeBottom = h - 0.0058 * px;
        ctx.setLineDash([w / 40, w / 60]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
        ctx.beginPath();
        ctx.moveTo(0, safeTop);
        ctx.lineTo(w, safeTop);
        ctx.moveTo(0, safeBottom);
        ctx.lineTo(w, safeBottom);
        ctx.stroke();
        ctx.setLineDash([]);
        // Indicador de inicio (la rayita de abajo).
        ctx.fillStyle = 'rgba(51, 255, 136, .55)';
        ctx.beginPath();
        ctx.roundRect(w / 2 - 0.0115 * px, h - 0.0034 * px, 0.023 * px, 0.0009 * px, 0.00045 * px);
        ctx.fill();
        ctx.fillStyle = 'rgba(51, 255, 136, .9)';
        ctx.font = `600 ${Math.round(w / 30)}px system-ui, sans-serif`;
        ctx.textBaseline = 'bottom';
        ctx.fillText('Barra de estado', w * 0.05, safeTop - w / 110);
        ctx.restore();
      },
    },
  ];
}

// ------------------------------------------------------------ composición ----

interface Pose {
  position: [number, number, number];
  rotation: [number, number, number]; // Euler XYZ
}
interface Layout {
  phones: Pose[];
  /** Tamaño aparente (ancho, alto) para encuadrar. */
  span: [number, number];
  /** Cuál teléfono muestra el dorso (para la vista de detalle de cámaras). */
  backPhone: number;
  /** Azimut de la vista principal: acompaña el giro del teléfono. */
  heroAz: number;
  /** Azimut y elevación de la vista de dorso (sigue a la cara trasera). */
  back: [number, number];
}

const LAYOUTS: Record<string, Layout> = {
  // La vista principal mira desde la izquierda: es el canto que ilumina la
  // luz clave (y el que tiene tres botones).
  straight: { phones: [{ position: [0, 0, 0], rotation: [0, 0, 0] }], span: [W, H], backPhone: 0, heroAz: -30, back: [150, 8] },
  // De dorso: gira el teléfono (no la cámara) para que el dorso reciba la luz
  // clave; desde atrás siempre queda en sombra y se ve chato.
  reverse: { phones: [{ position: [0, 0, 0], rotation: [0.04, Math.PI - 0.5, 0.1] }], span: [0.088, 0.156], backPhone: 0, heroAz: 0, back: [180, 6] },
  tilted: { phones: [{ position: [0, 0, 0], rotation: [-0.1, 0.2, -0.17] }], span: [0.098, 0.158], backPhone: 0, heroAz: -18, back: [164, 4] },
  floating: { phones: [{ position: [0, 0, 0], rotation: [-0.5, 0.52, 0.3] }], span: [0.125, 0.15], backPhone: 0, heroAz: -14, back: [186, -14] },
  duo: {
    phones: [
      // La pantalla va adelante y a la derecha: la luz clave entra por la
      // izquierda y así su sombra no corta el dorso del otro por la mitad.
      { position: [0.031, -0.006, 0.024], rotation: [0, -0.3, 0] },
      { position: [-0.034, 0.007, -0.024], rotation: [0, Math.PI - 0.36, 0] },
    ],
    span: [0.142, 0.166],
    backPhone: 1,
    heroAz: -8,
    back: [190, 8],
  },
};
const layoutOf = (o: Opts): Layout => LAYOUTS[String(o.composition)] ?? LAYOUTS.straight;

// Extensión horizontal / vertical visible a distancia 1 con fov 35° y aspecto 3:2.
const H_SPAN = 0.945;
const V_SPAN = 0.63;

function viewsFor(o: Opts): CameraView[] {
  const lay = layoutOf(o);
  const [sw, sh] = lay.span;
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const dist = Math.max(sw / H_SPAN, sh / V_SPAN) / fill;
    return { id, label, position: [Math.sin(a) * Math.cos(e) * dist, Math.sin(e) * dist, Math.cos(a) * Math.cos(e) * dist], target: [0, 0, 0] };
  };
  // Los detalles se definen sobre el teléfono derecho y siguen su pose.
  const follow = (id: string, label: string, pose: Pose, position: [number, number, number], target: [number, number, number], fov: number): CameraView => {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...pose.position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...pose.rotation)), new THREE.Vector3(1, 1, 1));
    const p = new THREE.Vector3(...position).applyMatrix4(m);
    const t = new THREE.Vector3(...target).applyMatrix4(m);
    return { id, label, position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], fov };
  };
  return [
    orbit('three-quarter', 'Tres cuartos flotando', lay.heroAz, 9, 0.8),
    orbit('front', 'Frente', 0, 0, 0.84),
    // Sólo se mueve la cámara (el teléfono sigue suspendido): es un picado,
    // no una pose apoyada. El id queda por compatibilidad con sesiones guardadas.
    orbit('leaning', 'Picado', -26, 46, 0.86),
    orbit('back', 'Dorso', lay.back[0], lay.back[1], 0.8),
    follow('detail', 'Detalle de pantalla', lay.phones[0], [0.05, 0.088, 0.082], [0.012, 0.056, 0], 30),
    follow('detail-camera', 'Detalle de cámaras', lay.phones[lay.backPhone], [0.068, 0.082, -0.092], [0.01, 0.047, -0.004], 30),
  ];
}

// --------------------------------------------------------------- geometría ----

/** Polígono plano (contorno antihorario en XY) mirando a +Z, `uv` en metros. */
function flatShape(points: [number, number][]): THREE.BufferGeometry {
  return new THREE.ShapeGeometry(new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y))));
}
const pill = (w: number, h: number, r = Math.min(w, h) / 2): THREE.BufferGeometry => flatShape(roundedRectOutline(w, h, r, 12).points);
const disc = (r: number, segments = 40): THREE.BufferGeometry => new THREE.CircleGeometry(r, segments);

/** Banda de antena: una tira que abraza la sección del marco (pared + los
 *  dos cantos), apenas por fuera para que no pelee con el metal.
 *  `out` = hacia afuera del marco, `along` = a lo largo del marco. */
function antennaBand(out: THREE.Vector3, along: THREE.Vector3, half: number, at: number, width: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const zAxis = new THREE.Vector3(0, 0, 1);
  const steps = 9;
  const maxA = THREE.MathUtils.degToRad(76); // más allá lo tapa el vidrio
  const lift = 0.000025;
  const section: [number, number, number][] = []; // [afuera, z, ángulo]
  for (const s of [-1, 1]) {
    for (let i = 0; i <= steps; i++) {
      const a = s < 0 ? -maxA + (maxA * i) / steps : (maxA * i) / steps;
      section.push([half - EDGE + (EDGE + lift) * Math.cos(a), s * (T / 2 - EDGE) + (EDGE + lift) * Math.sin(a), a]);
    }
  }
  section.forEach(([o, z, a], i) => {
    for (const side of [-1, 1]) {
      const p = out.clone().multiplyScalar(o).addScaledVector(zAxis, z).addScaledVector(along, at + (side * width) / 2);
      const n = out.clone().multiplyScalar(Math.cos(a)).addScaledVector(zAxis, Math.sin(a));
      pos.push(p.x, p.y, p.z);
      nor.push(n.x, n.y, n.z);
      uv.push(side * width, z);
    }
    if (i > 0) {
      const b = (i - 1) * 2;
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(idx);
  return g;
}

/** Lleva a la cara trasera una pieza torneada (eje Y → −Z) y la ubica. `x`,
 *  `y` en coordenadas del dorso visto de atrás (x a la derecha del observador). */
function onBack(g: THREE.BufferGeometry, x: number, y: number, z: number): THREE.BufferGeometry {
  g.rotateX(-Math.PI / 2);
  g.translate(CAM.cx - x, CAM.cy + y, z);
  return g;
}

const mix = (a: string, b: string, t: number): string => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();

const DEFAULTS: Opts = { bodyColor: '#8f8a82', brightness: 1, composition: 'straight', cutout: 'island' };

const def: ProductDef = {
  id: 'smartphone',
  name: 'Celular',
  category: 'dispositivos',
  description: 'Smartphone de metal y vidrio para mostrar apps y pantallas.',
  order: 60,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="13" y="4" width="22" height="40" rx="5"/>' +
    '<rect x="16" y="7" width="16" height="34" rx="2.5" stroke-width="1.3"/>' +
    '<path d="M21.5 10.5h5" stroke-width="2.4"/><path d="M35 15v6M13 13v3M13 19v5" stroke-width="1.6"/></svg>',
  placement: 'floating',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'bodyColor',
      label: 'Color del cuerpo',
      type: 'color',
      default: '#8f8a82',
      // titanio natural, negro, plata, azul, desierto, verde
      swatches: ['#8f8a82', '#2b2c30', '#dcdde0', '#3d4a61', '#c2b29c', '#55614f'],
    },
    { id: 'brightness', label: 'Brillo de pantalla', type: 'range', default: 1, min: 0, max: 1.3, step: 0.05 },
    {
      id: 'composition',
      label: 'Composición',
      type: 'select',
      default: 'straight',
      choices: [
        { value: 'straight', label: 'Uno, derecho' },
        { value: 'tilted', label: 'Uno, de frente inclinado' },
        { value: 'floating', label: 'Flotando en perspectiva' },
        { value: 'reverse', label: 'Uno, de dorso' },
        { value: 'duo', label: 'Dos teléfonos (frente y dorso)' },
      ],
    },
    {
      id: 'cutout',
      label: 'Cámara frontal',
      type: 'select',
      default: 'island',
      choices: [
        { value: 'island', label: 'Isla' },
        { value: 'punch', label: 'Perforación' },
        { value: 'none', label: 'Sin recorte' },
      ],
    },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const kit = ctx.kit;
    const bodyColor = String(ctx.options.bodyColor ?? DEFAULTS.bodyColor);
    const cutout = cutoutOf(ctx.options);
    const lay = layoutOf(ctx.options);
    const phone = new THREE.Group();
    const add = (g: THREE.BufferGeometry, m: THREE.Material): THREE.Mesh => {
      const mesh = new THREE.Mesh(g, m);
      phone.add(mesh);
      return mesh;
    };

    // --- materiales -------------------------------------------------------
    // El color del cuerpo tiñe marco, botones y aros (metal) y el vidrio
    // trasero esmerilado, un toque más claro como en los equipos reales.
    // El dorso va un punto más saturado y oscuro que el marco: el esmerilado
    // lo aclara y lo agrisa solo, y si no el azul termina gris.
    const backTint = (c: string) => '#' + new THREE.Color(c).offsetHSL(0, 0.08, -0.03).getHexString();
    const bandTint = (c: string) => mix(c, '#6f7072', 0.3);
    const logoTint = (c: string) => mix(backTint(c), '#000000', 0.2);
    const frameMat = kit.surface('metal', { color: bodyColor, roughness: 0.38 });
    frameMat.normalScale.multiplyScalar(0.6); // cepillado fino, no veteado
    const buttonMat = kit.surface('metal', { color: bodyColor, roughness: 0.34 });
    const ringMat = kit.surface('chrome', { color: bodyColor, roughness: 0.16 });
    const backMat = kit.surface('plastic', { color: backTint(bodyColor), roughness: 0.4 });
    // Vidrio esmerilado: satinado, no espejo. Con más barniz el reflejo del
    // estudio le gana al color elegido (el azul salía gris); con menos, el
    // dorso queda un plano mate sin lectura de material.
    backMat.clearcoat = 0.3;
    backMat.clearcoatRoughness = 0.32;
    backMat.specularIntensity = 0.55;
    backMat.normalScale.multiplyScalar(0.25); // el vidrio no tiene piel de naranja
    // El módulo de cámaras es del mismo vidrio pero pulido: el contraste
    // mate / brillante es lo que hace que el dorso no parezca plástico.
    const plateauMat = kit.surface('plastic', { color: backTint(bodyColor), roughness: 0.1 });
    plateauMat.clearcoat = 1;
    plateauMat.clearcoatRoughness = 0.03;
    plateauMat.normalScale.setScalar(0);
    // Zafiro de los lentes: sólo el reflejo. Negro + mezcla aditiva suma el
    // especular sin tapar lo de abajo (y sin pagar transmisión).
    const coverMat = kit.surface('screen', { color: '#000000', roughness: 0.02 });
    coverMat.ior = 1.8;
    coverMat.transparent = true;
    coverMat.blending = THREE.AdditiveBlending;
    coverMat.depthWrite = false;
    const ledMat = kit.surface('plastic', { color: '#f2c84b', roughness: 0.35 });
    const bandMat = kit.surface('plastic', { color: bandTint(bodyColor), roughness: 0.55, side: THREE.DoubleSide });
    bandMat.clearcoat = 0; // plástico mate: sin barniz no toma el color del ambiente
    const glassMat = kit.surface('screen'); // vidrio negro del frente
    const blackMat = kit.surface('screen', { color: '#000000' });
    const lensMat = kit.surface('screen', { color: '#070a1a', roughness: 0.04 });
    const barrelMat = kit.surface('plastic', { color: '#0b0c0e', roughness: 0.3 });
    const holeMat = kit.surface('rubber', { color: '#050506' });
    const flashMat = kit.surface('plastic', { color: '#f3ead0', roughness: 0.22 });

    const screenMat = kit.printable('screen', ctx.art.screen, { finish: 'emissive' });
    screenMat.polygonOffset = true;
    screenMat.polygonOffsetFactor = -1;
    screenMat.polygonOffsetUnits = -1;
    // Brillo: el kit fija la luminancia de la pantalla; acá se le multiplica
    // un uniform propio para poder atenuarla en vivo.
    const bright = { value: Number(ctx.options.brightness ?? 1) };
    const kitCompile = screenMat.onBeforeCompile;
    const kitKey = screenMat.customProgramCacheKey;
    screenMat.onBeforeCompile = (shader, renderer) => {
      kitCompile.call(screenMat, shader, renderer);
      const re = /(totalEmissiveRadiance \+= mkArt\.rgb \* mkArt\.a \* [0-9.]+)\s*;/;
      if (!re.test(shader.fragmentShader)) {
        console.warn('[mk3d/smartphone] no se pudo enganchar el brillo de pantalla');
        return;
      }
      shader.uniforms.mkBright = bright;
      shader.fragmentShader = 'uniform float mkBright;\n' + shader.fragmentShader.replace(re, '$1 * mkBright;');
    };
    screenMat.customProgramCacheKey = () => `${kitKey.call(screenMat)}:bright`;

    // --- marco ------------------------------------------------------------
    const frame = roundedPlate({ width: W, depth: H, thickness: T, cornerRadius: R, topEdge: EDGE, bottomEdge: EDGE, cornerSegments: 28, edgeSegments: 9 });
    const frameGeo = mergeGeometries([frame.top, frame.side, frame.bottom]);
    [frame.top, frame.side, frame.bottom].forEach((g) => g.dispose());
    frameGeo.rotateX(Math.PI / 2).translate(0, 0, -T / 2);
    add(frameGeo, frameMat);

    // --- vidrios (frente y dorso), 2.5D: canto apenas redondeado ----------
    const GT = 0.0007;
    const glassPlate = () => {
      const p = roundedPlate({ width: W - RIM * 2, depth: H - RIM * 2, thickness: GT, cornerRadius: R - RIM, topEdge: 0.0004, cornerSegments: 28, edgeSegments: 6 });
      const g = mergeGeometries([p.top, p.side]);
      [p.top, p.side, p.bottom].forEach((x) => x.dispose());
      return g;
    };
    add(glassPlate().rotateX(Math.PI / 2).translate(0, 0, Z_FRONT - GT), glassMat);
    add(glassPlate().rotateX(-Math.PI / 2).translate(0, 0, -(Z_FRONT - GT)), backMat);

    // --- pantalla ---------------------------------------------------------
    const display = flatShape(roundedRectOutline(DW, DH, DR, 24).points);
    setArtUvPlanar(display, { facing: '+z', center: [0, 0, 0], width: DW, height: DH });
    display.translate(0, 0, Z_FRONT + 0.00002);
    add(display, screenMat);

    // Isla / perforación con el lente de la cámara frontal.
    const zCut = Z_FRONT + 0.00005;
    const frontLens = (x: number, y: number) => {
      add(disc(0.00155).translate(x, y, zCut + 0.00002), lensMat);
      add(new THREE.RingGeometry(0.00085, 0.00105, 32).translate(x, y, zCut + 0.00004), barrelMat);
    };
    if (cutout === 'island') {
      const y = DH / 2 - ISLAND.top - ISLAND.h / 2;
      add(pill(ISLAND.w, ISLAND.h).translate(0, y, zCut), blackMat);
      frontLens(ISLAND.w / 2 - ISLAND.h / 2, y);
    } else if (cutout === 'punch') {
      const y = DH / 2 - PUNCH.top - PUNCH.r;
      add(disc(PUNCH.r).translate(0, y, zCut), blackMat);
      frontLens(0, y);
    }
    // Ranura del auricular, entre el vidrio y el marco.
    add(pill(0.0105, 0.00055).translate(0, H / 2 - RIM - 0.00075, zCut), holeMat);

    // --- botones ----------------------------------------------------------
    // Derecha: encendido. Izquierda: acción + volumen. Cada uno con su
    // "caja" oscura debajo, que deja ver la junta alrededor.
    const button = (side: 1 | -1, y: number, len: number) => {
      const out = 0.00042;
      const depth = 0.0031;
      const cap = roundedBox(0.002, len, depth, 0.0007, 5).translate(side * (W / 2 + out - 0.001), y, 0);
      add(cap, buttonMat);
      const well = roundedBox(0.002, len + 0.0005, depth + 0.0005, 0.0009, 4).translate(side * (W / 2 + 0.00003 - 0.001), y, 0);
      add(well, holeMat);
    };
    button(1, 0.0215, 0.0172);
    button(-1, 0.0405, 0.0062);
    button(-1, 0.0262, 0.0108);
    button(-1, 0.0128, 0.0108);

    // --- bandas de antena -------------------------------------------------
    const X = new THREE.Vector3(1, 0, 0);
    const Y = new THREE.Vector3(0, 1, 0);
    const bands: THREE.BufferGeometry[] = [];
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) bands.push(antennaBand(X.clone().multiplyScalar(sx), Y, W / 2, sy * (H / 2 - 0.0152), 0.0009));
    }
    bands.push(antennaBand(Y, X, H / 2, 0.0185, 0.0009));
    bands.push(antennaBand(Y.clone().negate(), X, H / 2, -0.0235, 0.0009), antennaBand(Y.clone().negate(), X, H / 2, 0.0235, 0.0009));
    add(mergeGeometries(bands), bandMat);
    bands.forEach((g) => g.dispose());

    // --- canto inferior: puerto, parlantes, tornillos ---------------------
    const yBottom = -H / 2 - 0.00003;
    const down = (g: THREE.BufferGeometry, x: number, lift = 0) => g.rotateX(Math.PI / 2).translate(x, yBottom - lift, 0);
    const holes: THREE.BufferGeometry[] = [down(pill(0.0088, 0.0028), 0)];
    for (let i = 0; i < 5; i++) holes.push(down(disc(0.00072, 20), 0.0125 + i * 0.0023));
    for (let i = 0; i < 3; i++) holes.push(down(disc(0.00072, 20), -0.0125 - i * 0.0023));
    holes.push(down(disc(0.00045, 16), 0.0185).rotateZ(Math.PI)); // micrófono de arriba
    add(mergeGeometries(holes), holeMat);
    holes.forEach((g) => g.dispose());
    add(down(pill(0.0064, 0.0007), 0, 0.00002), barrelMat); // lengüeta del puerto
    const screws = [down(disc(0.00062, 20), -0.0068, 0.00001), down(disc(0.00062, 20), 0.0068, 0.00001)];
    add(mergeGeometries(screws), ringMat);
    screws.forEach((g) => g.dispose());

    // --- módulo de cámaras ------------------------------------------------
    const zBack = -Z_FRONT; // cara exterior del vidrio trasero
    const bump = roundedPlate({ width: CAM.size, depth: CAM.size + 0.001, thickness: CAM.h + 0.0003, cornerRadius: CAM.r, topEdge: CAM.h, cornerSegments: 24, edgeSegments: 10 });
    const bumpGeo = mergeGeometries([bump.top, bump.side]);
    [bump.top, bump.side, bump.bottom].forEach((g) => g.dispose());
    add(bumpGeo.rotateX(-Math.PI / 2).translate(CAM.cx, CAM.cy, zBack + 0.0003), plateauMat);
    const zBump = zBack - CAM.h; // tope del módulo

    const LR = 0.0081; // radio exterior del aro
    const LH = 0.002; // cuánto sobresale del módulo
    const lensAt: [number, number][] = [
      [-0.0088, 0.0092],
      [-0.0088, -0.0092],
      [0.009, 0],
    ];
    const rings: THREE.BufferGeometry[] = [];
    const barrels: THREE.BufferGeometry[] = [];
    const elements: THREE.BufferGeometry[] = [];
    const covers: THREE.BufferGeometry[] = [];
    for (const [x, y] of lensAt) {
      // Aro de metal pulido: sube, canto redondeado, bisel hacia adentro.
      const ring = filletProfile(
        [
          [LR, -0.0002],
          [LR, LH, 0.0005],
          [LR - 0.0012, LH, 0.0002],
          [LR - 0.0017, LH - 0.0005],
        ],
        6,
      );
      rings.push(onBack(lathe(ring, { segments: 72 }), x, y, zBump));
      // Barril: escalones concéntricos que bajan (lo que se ve tras el zafiro).
      const r0 = LR - 0.0017;
      const y0 = LH - 0.0005;
      barrels.push(
        onBack(
          lathe(
            [
              [r0, y0],
              [r0 - 0.0013, y0 - 0.00012],
              [r0 - 0.0015, y0 - 0.0006],
              [r0 - 0.0026, y0 - 0.0007],
              [r0 - 0.0028, y0 - 0.0011],
              [r0 - 0.0034, y0 - 0.00115],
            ],
            { segments: 72, creaseAngle: 20 },
          ),
          x,
          y,
          zBump,
        ),
      );
      // Elemento frontal: casquete convexo y brillante.
      const er = r0 - 0.0034;
      const dome: [number, number][] = [];
      for (let i = 0; i <= 8; i++) {
        const a = (i / 8) * (Math.PI / 2);
        dome.push([er * Math.cos(a), y0 - 0.00115 + 0.0005 * Math.sin(a)]);
      }
      elements.push(onBack(lathe(dome, { segments: 48, creaseAngle: 60 }), x, y, zBump));
      // Tapa plana de zafiro, apoyada en el bisel interior del aro.
      covers.push(
        disc(LR - 0.00135, 48)
          .rotateY(Math.PI)
          .translate(CAM.cx - x, CAM.cy + y, zBump - (LH - 0.00015)),
      );
    }
    const mergeAdd = (list: THREE.BufferGeometry[], m: THREE.Material) => {
      add(mergeGeometries(list), m);
      list.forEach((g) => g.dispose());
    };
    mergeAdd(rings, ringMat);
    mergeAdd(barrels, barrelMat);
    mergeAdd(elements, lensMat);
    const coverMesh = add(mergeGeometries(covers), coverMat);
    covers.forEach((g) => g.dispose());

    // Flash, sensor y micrófono sobre el módulo.
    const smallDome = (r: number, h: number): THREE.BufferGeometry => {
      const p: [number, number][] = [];
      for (let i = 0; i <= 6; i++) {
        const a = (i / 6) * (Math.PI / 2);
        p.push([r * Math.cos(a), h * Math.sin(a)]);
      }
      return lathe(p, { segments: 40, creaseAngle: 60 });
    };
    // Flash: aro de metal, difusor lechoso y el LED ámbar que se adivina abajo.
    const flashRing = filletProfile(
      [
        [0.0033, -0.0001],
        [0.0033, 0.0004, 0.00015],
        [0.0027, 0.0004, 0.0001],
        [0.0027, 0.0001],
      ],
      4,
    );
    add(onBack(lathe(flashRing, { segments: 48 }), 0.0098, 0.0122, zBump), ringMat);
    add(onBack(smallDome(0.0027, 0.0003), 0.0098, 0.0122, zBump + 0.00002), flashMat);
    add(onBack(smallDome(0.0011, 0.00008), 0.0098, 0.0122, zBump + 0.0003), ledMat);
    add(onBack(smallDome(0.0024, 0.00012), 0.0098, -0.0122, zBump + 0.00002), barrelMat);
    add(onBack(smallDome(0.00055, 0.00003), 0.0005, 0.0128, zBump + 0.00002), holeMat);

    // --- emblema del dorso ------------------------------------------------
    // Marca genérica (aro abierto + punto) pulida sobre el vidrio satinado,
    // tono sobre tono: sin algo que corte el plano, el dorso parece una caja.
    // Va un punto más oscura que el dorso para leerse aunque no le dé un
    // reflejo; en cromo espejaba el fondo oscuro y parecía una calcomanía.
    const logoMat = kit.surface('plastic', { color: logoTint(bodyColor), roughness: 0.12 });
    logoMat.clearcoat = 1;
    logoMat.clearcoatRoughness = 0.04;
    logoMat.normalScale.setScalar(0);
    const LOGO_Y = 0.006;
    const zLogo = zBack - 0.00003;
    const gapA = THREE.MathUtils.degToRad(52);
    const logo = [
      new THREE.RingGeometry(0.0049, 0.0066, 72, 1, Math.PI / 4 + gapA / 2, Math.PI * 2 - gapA),
      disc(0.00115, 28).translate(0.0058 * Math.SQRT1_2, 0.0058 * Math.SQRT1_2, 0),
    ];
    const logoMesh = add(mergeGeometries(logo).rotateY(Math.PI).translate(0, LOGO_Y, zLogo), logoMat);
    logo.forEach((g) => g.dispose());

    // --- composición ------------------------------------------------------
    setShadows(phone);
    logoMesh.castShadow = false; // está al ras: su sombra sólo daría acné
    coverMesh.castShadow = false; // es sólo un reflejo
    coverMesh.receiveShadow = false;
    const root = new THREE.Group();
    lay.phones.forEach((pose, i) => {
      // Los teléfonos extra comparten geometrías y materiales.
      const p = i === 0 ? phone : phone.clone();
      p.position.set(...pose.position);
      p.rotation.set(...pose.rotation);
      root.add(p);
    });

    return {
      object: root,
      setOption(id, value) {
        if (id === 'bodyColor') {
          const c = String(value);
          kit.setColor(frameMat, c);
          kit.setColor(buttonMat, c);
          kit.setColor(ringMat, c);
          kit.setColor(backMat, backTint(c));
          kit.setColor(plateauMat, backTint(c));
          kit.setColor(bandMat, bandTint(c));
          kit.setColor(logoMat, logoTint(c));
          return true;
        }
        if (id === 'brightness') {
          bright.value = Number(value);
          return true;
        }
        return false; // composición y recorte cambian la geometría
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
