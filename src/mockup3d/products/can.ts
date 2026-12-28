// LATA — lata de bebida de aluminio de dos piezas (cuerpo embutido + tapa
// engrafada). Todo el cuerpo es un perfil torneado en tres tramos: fondo
// (domo cóncavo + anillo de apoyo, aluminio crudo), pared pintada (cono de
// base, pared recta, hombro y cuello cónico) y tapa (doble engrafado, pared
// de la tapa, canal y panel). La tapa lleva anilla, remache y la boca
// marcada. La zona `wrap` envuelve los 360° de la pared recta; la unión del
// arte cae atrás.

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, filletProfile, lathe, roundedRectOutline, setArtUvCylindrical, setShadows, setUvBox, tubeAlong } from '../geo';

interface Size {
  label: string;
  R: number; // radio del cuerpo (m)
  H: number; // alto total (m)
  stand: number; // radio del anillo de apoyo
}

const SIZES: Record<string, Size> = {
  '473': { label: '473 ml · estándar', R: 0.0331, H: 0.157, stand: 0.0246 },
  '355': { label: '355 ml · slim', R: 0.029, H: 0.156, stand: 0.0218 },
};

// La tapa es la misma en los dos tamaños (tapa «202»: 54 mm de engrafado).
const SEAM_R = 0.027;
const NECK_R = 0.0262;
const PANEL_R = 0.0219;
const PANEL_DROP = 0.004; // el panel queda hundido respecto del borde
const BASE_Y = 0.0105; // donde el cono de la base alcanza el radio del cuerpo
const NECK_ANGLE = THREE.MathUtils.degToRad(33); // del cono del cuello, desde la vertical

const sizeOf = (o: Record<string, OptionValue>): Size => SIZES[String(o.size)] ?? SIZES['473'];
const isPair = (o: Record<string, OptionValue>): boolean => o.pair === true || o.pair === 'true';

/** Alturas clave del perfil: dónde arranca el hombro y la franja imprimible. */
function levels(s: Size) {
  const neckTop = s.H - 0.0048; // fin del cono, arranca el cuello recto
  const shoulder = neckTop - (s.R - NECK_R) / Math.tan(NECK_ANGLE);
  return { neckTop, shoulder, yMin: BASE_Y + 0.0045, yMax: shoulder - 0.0022 };
}

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const s = sizeOf(o);
  const { yMin, yMax } = levels(s);
  const w = Math.PI * 2 * s.R;
  const h = yMax - yMin;
  return [
    {
      id: 'wrap',
      label: 'Envolvente 360°',
      width: 2048,
      height: Math.round((2048 * h) / w),
      physicalCm: { w: Math.round(w * 1000) / 10, h: Math.round(h * 1000) / 10 },
      drawGuide(ctx, cw, ch) {
        const px = cw / (w * 1000); // px por mm
        const lw = Math.max(1.5, cw / 900);
        ctx.save();
        ctx.lineWidth = lw;
        // Zona segura: 3 mm arriba y abajo (hombro y cono de base) y 4 mm a
        // cada lado de la unión, que cae en el dorso.
        ctx.setLineDash([lw * 5, lw * 4]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
        ctx.strokeRect(4 * px, 3 * px, cw - 8 * px, ch - 6 * px);
        // Cuartos de vuelta: frente al centro, laterales, dorso en los bordes.
        ctx.strokeStyle = 'rgba(34, 211, 238, .75)';
        ctx.font = `600 ${Math.round(cw / 64)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(34, 211, 238, .95)';
        const marks: [number, string][] = [
          [0.25, 'Lateral izq.'],
          [0.5, 'Frente'],
          [0.75, 'Lateral der.'],
        ];
        for (const [u, text] of marks) {
          ctx.beginPath();
          ctx.moveTo(u * cw, 0);
          ctx.lineTo(u * cw, ch);
          ctx.stroke();
          ctx.fillText(text, u * cw, 4.5 * px);
        }
        // Lo que se ve de frente de una sola vez (~120° del cilindro).
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(34, 211, 238, .07)';
        ctx.fillRect(cw / 3, 0, cw / 3, ch);
        ctx.fillStyle = 'rgba(255, 90, 90, .9)';
        ctx.textAlign = 'left';
        ctx.fillText('Unión (dorso)', 5.5 * px, ch - 4.5 * px - cw / 64);
        ctx.textAlign = 'right';
        ctx.fillText('Unión (dorso)', cw - 5.5 * px, ch - 4.5 * px - cw / 64);
        ctx.restore();
      },
    },
  ];
}

// Extensión horizontal / vertical visible a distancia 1 con fov 35° y aspecto 3:2.
const H_SPAN = 0.945;
const V_SPAN = 0.63;

/** Dónde va cada lata: una centrada, o dos en diagonal (la de atrás girada
 *  para mostrar otra parte del arte). */
function layout(o: Record<string, OptionValue>): { x: number; z: number; rot: number }[] {
  const s = sizeOf(o);
  if (!isPair(o)) return [{ x: 0, z: 0, rot: 0 }];
  return [
    { x: s.R * 1.22, z: s.R * 0.42, rot: -0.22 },
    { x: -s.R * 1.22, z: -s.R * 0.42, rot: 2.15 },
  ];
}

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const s = sizeOf(o);
  const pair = isPair(o);
  const W = pair ? s.R * 4.6 : s.R * 2;
  const cy = s.H / 2;
  const orbit = (id: string, label: string, az: number, el: number, fill: number, fov = 35): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const k = Math.tan(THREE.MathUtils.degToRad(35 / 2)) / Math.tan(THREE.MathUtils.degToRad(fov / 2));
    const vert = s.H * Math.cos(e) + (pair ? W * 0.62 : W) * Math.sin(e);
    // + un radio: la cara de adelante está más cerca y en perspectiva se agranda.
    const dist = (Math.max(W / H_SPAN, vert / V_SPAN) / fill) * k + s.R;
    return {
      id,
      label,
      position: [Math.sin(a) * Math.cos(e) * dist, cy + Math.sin(e) * dist, Math.cos(a) * Math.cos(e) * dist],
      target: [0, cy, 0],
      fov,
    };
  };
  const zoom = pair ? 1.12 : 1;
  // Detalle: la tapa de la lata principal, con la anilla y el engrafado.
  const main = layout(o)[0];
  return [
    // Hero: cámara baja y tele, como una foto de producto (la lata se ve
    // alta y la tapa apenas asoma).
    orbit('three-quarter', 'Tres cuartos', 27, 11, 0.9 * zoom, 24),
    orbit('front', 'Frente', 0, 3, 0.86 * zoom, 22),
    orbit('top', 'Desde arriba', 16, 52, 0.84 * zoom),
    orbit('back', 'Dorso', 180, 8, 0.86 * zoom, 24),
    {
      id: 'detail-lid',
      label: 'Detalle de la tapa',
      position: [main.x + 0.03, s.H + 0.058, main.z + 0.082],
      target: [main.x, s.H - 0.012, main.z],
      fov: 30,
    },
  ];
}

/** Generador determinista (las gotas no cambian entre reconstrucciones). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Los tres tramos del perfil. Se cortan sobre tramos rectos, así los
 *  anillos de unión heredan la misma normal y no queda costura de luz. */
function profiles(s: Size) {
  const { neckTop, shoulder } = levels(s);
  const H = s.H;
  // Domo cóncavo: casquete esférico desde el centro hasta cerca del anillo.
  const domeH = 0.0102;
  const domeEdgeR = s.stand - 0.0031;
  const domeEdgeY = 0.0034;
  const sag = domeH - domeEdgeY;
  const sphere = (domeEdgeR * domeEdgeR + sag * sag) / (2 * sag);
  const dome: [number, number, number?][] = [];
  const DOME_STEPS = 16;
  for (let i = 0; i < DOME_STEPS; i++) {
    const r = (domeEdgeR * i) / DOME_STEPS;
    dome.push([r, domeH - (sphere - Math.sqrt(sphere * sphere - r * r))]);
  }
  // Base: del anillo de apoyo sube casi vertical, hace la contracurva y
  // sale en cono hasta la pared (la «S» de una lata real, no un chaflán).
  const ringOut: [number, number] = [s.stand + 0.0009, 0];
  const heel: [number, number] = [s.stand + 0.0016, 0.0028];
  const cut1: [number, number] = [heel[0] + (s.R - heel[0]) * 0.25, heel[1] + (BASE_Y - heel[1]) * 0.25];
  const cut2: [number, number] = [NECK_R, H - 0.0036];
  const py = H - PANEL_DROP;

  const bottom = filletProfile(
    [...dome, [domeEdgeR, domeEdgeY, 0.0022], [s.stand - 0.0009, 0, 0.0008], [ringOut[0], 0, 0.0009], [heel[0], heel[1], 0.0032], cut1],
    8,
  );
  // Hombro amplio y cuello con contracurva larga: radios grandes, sin quiebres.
  const body = filletProfile([cut1, [s.R, BASE_Y, 0.01], [s.R, shoulder, 0.019], [NECK_R, neckTop, 0.0085], cut2], 20);
  const lid = filletProfile(
    [
      cut2,
      [NECK_R, H - 0.003, 0.0002],
      [SEAM_R, H - 0.0026, 0.0003],
      [SEAM_R, H, 0.0007], // doble engrafado: canto redondo arriba
      [SEAM_R - 0.0016, H, 0.0006],
      [0.024, H - 0.0066, 0.0007], // pared de la tapa → canal
      [0.0229, H - 0.0066, 0.0007],
      [PANEL_R, py - 0.0001, 0.0008],
      [0.012, py],
      [0, py],
    ],
    6,
  );
  return { bottom, body, lid };
}

/** Tangentes de vértice alrededor del eje (dirección del cepillado). Sin
 *  esto la anisotropía del metal se calcula por triángulo y en los conos
 *  (cuello, tapa) aparecen gajos. `cols` = vértices por anillo del torno
 *  (para sacar el ángulo del índice, que en el polo no sale de la posición). */
function addRingTangents(geo: THREE.BufferGeometry, cols?: number): void {
  const pos = geo.getAttribute('position');
  const arr = new Float32Array(pos.count * 4);
  for (let i = 0; i < pos.count; i++) {
    const th = cols ? Math.PI + ((i % cols) / (cols - 1)) * Math.PI * 2 : Math.atan2(pos.getX(i), pos.getZ(i));
    arr[i * 4] = Math.cos(th);
    arr[i * 4 + 2] = -Math.sin(th);
    arr[i * 4 + 3] = 1;
  }
  geo.setAttribute('tangent', new THREE.BufferAttribute(arr, 4));
}

/** Anilla de apertura, remache y la boca marcada. Va en el sistema de la
 *  tapa: origen en el centro del panel, la boca hacia +Z. */
function lidDetails(): { tab: THREE.BufferGeometry[]; emboss: THREE.BufferGeometry[] } {
  const tab: THREE.BufferGeometry[] = [];
  const emboss: THREE.BufferGeometry[] = [];
  const LEN = 0.0238;
  const WID = 0.0152;
  const noseZ = 0.0068; // la nariz pisa el arranque de la boca
  const midZ = noseZ - LEN / 2;
  const webY = 0.00075; // la anilla va apenas despegada del panel
  // Contorno de la anilla: rectángulo redondeado que se afina hacia la nariz.
  const outline = roundedRectOutline(WID, LEN, 0.0066, 12, 4).points.map(([x, y]) => {
    const along = (y + LEN / 2) / LEN; // 0 = cola, 1 = nariz
    return new THREE.Vector2(x * (1 - 0.2 * along * along), y + midZ);
  });
  // Ojal para el dedo, en la cola.
  const holeZ = midZ - LEN * 0.21;
  const hole: THREE.Vector2[] = [];
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    hole.push(new THREE.Vector2(Math.cos(a) * 0.0047, holeZ + Math.sin(a) * 0.0041));
  }
  // Alma: chapa fina con el ojal calado.
  const shape = new THREE.Shape(outline);
  shape.holes.push(new THREE.Path(hole.slice().reverse()));
  const web = new THREE.ExtrudeGeometry(shape, { depth: 0.00034, bevelEnabled: false, curveSegments: 1 });
  // El shape está en XY (y = hacia la nariz): acostarlo con la nariz en +Z.
  web.rotateX(Math.PI / 2);
  web.translate(0, webY + 0.00034, 0);
  tab.push(setUvBox(web));
  // Borde rebordeado (la chapa se enrula hacia abajo) y reborde del ojal.
  const lift = (pts: THREE.Vector2[], y: number) => pts.map((p) => new THREE.Vector3(p.x, y, p.y));
  tab.push(
    tubeAlong(lift(outline, webY + 0.0002), { radius: 0.00072, radiusY: 0.00058, up: [0, 1, 0], closed: true, tubularSegments: 160, radialSegments: 10 }),
    tubeAlong(lift(hole, webY + 0.00022), { radius: 0.00052, radiusY: 0.00046, up: [0, 1, 0], closed: true, tubularSegments: 72, radialSegments: 8 }),
  );
  // Remache: botón formado desde el propio panel.
  const rivet = lathe(
    filletProfile(
      [
        [0.0031, 0],
        [0.0027, webY + 0.0003, 0.0003],
        [0.0022, webY + 0.00105, 0.0004],
        [0.0012, webY + 0.0013, 0.0005],
        [0, webY + 0.0013],
      ],
      5,
    ),
    { segments: 32 },
  );
  tab.push(rivet);
  // Nervio en U alrededor del remache (la bisagra de la anilla).
  const hinge: THREE.Vector3[] = [];
  for (let i = 0; i <= 20; i++) {
    const a = Math.PI * (0.08 + (0.84 * i) / 20);
    hinge.push(new THREE.Vector3(Math.cos(a) * 0.0041, webY + 0.00036, -Math.sin(a) * 0.0041 + 0.0006));
  }
  tab.push(tubeAlong(hinge, { radius: 0.00036, tubularSegments: 40, radialSegments: 8 }));

  // Boca: el contorno marcado (score) y un nervio interior, en relieve bajo.
  const mouth = (rx: number, rz: number, cz: number): THREE.Vector3[] => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      // Más ancha hacia el borde de la tapa que hacia el remache.
      const k = 1 + 0.13 * Math.sin(a);
      pts.push(new THREE.Vector3(Math.cos(a) * rx * k, 0, cz + Math.sin(a) * rz));
    }
    return pts;
  };
  emboss.push(
    tubeAlong(mouth(0.0096, 0.0079, 0.0112), { radius: 0.00042, radiusY: 0.00024, up: [0, 1, 0], closed: true, tubularSegments: 128, radialSegments: 8 }),
    tubeAlong(mouth(0.0071, 0.0054, 0.0116), { radius: 0.0006, radiusY: 0.00022, up: [0, 1, 0], closed: true, tubularSegments: 96, radialSegments: 8 }),
  );
  // Medialuna bajo la cola de la anilla (el hueco para meter la uña).
  const well: THREE.Vector3[] = [];
  for (let i = 0; i <= 28; i++) {
    const a = Math.PI * (1.5 + (-0.3 + (0.6 * i) / 28));
    well.push(new THREE.Vector3(Math.cos(a) * 0.0176, 0, Math.sin(a) * 0.0176));
  }
  emboss.push(tubeAlong(well, { radius: 0.0009, radiusY: 0.00026, up: [0, 1, 0], tubularSegments: 56, radialSegments: 8, radiusAt: (t) => Math.sin(Math.PI * t) ** 0.5 + 0.02 }));
  return { tab, emboss };
}

/** Gotas de condensación: casquetes aplastados sobre la pared. Muchas chicas, pocas grandes (las grandes, alargadas). */
function droplets(s: Size, material: THREE.Material, seed: number): THREE.Mesh {
  const { yMin, shoulder } = levels(s);
  const rand = rng(seed);
  const y0 = yMin - 0.002;
  const y1 = shoulder - 0.001;
  const placed: { th: number; y: number; r: number }[] = [];
  const TARGET = 1300;
  for (let tries = 0; tries < TARGET * 6 && placed.length < TARGET; tries++) {
    const big = rand();
    const r = big > 0.965 ? 0.0012 + rand() * 0.0008 : big > 0.7 ? 0.0006 + rand() * 0.0006 : 0.00025 + rand() * 0.00035;
    const th = rand() * Math.PI * 2;
    const y = y0 + rand() * (y1 - y0);
    let ok = true;
    for (const p of placed) {
      let d = Math.abs(p.th - th);
      if (d > Math.PI) d = Math.PI * 2 - d;
      const dx = d * s.R;
      const dy = p.y - y;
      const min = (p.r + r) * 1.15;
      if (dx * dx + dy * dy < min * min) {
        ok = false;
        break;
      }
    }
    if (ok) placed.push({ th, y, r });
  }
  // Una sola malla con todas las gotas ya transformadas (media esfera con el
  // polo hacia afuera): un draw call y sin el costo de instanciar.
  const unit = new THREE.SphereGeometry(1, 10, 4, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2);
  const uPos = unit.getAttribute('position');
  const uIdx = unit.getIndex()!;
  const position = new Float32Array(placed.length * uPos.count * 3);
  const normal = new Float32Array(placed.length * uPos.count * 3);
  const index = new Uint32Array(placed.length * uIdx.count);
  const v = new THREE.Vector3();
  placed.forEach((p, i) => {
    const sn = Math.sin(p.th);
    const cs = Math.cos(p.th);
    // Las grandes cuelgan: más altas que anchas.
    const sx = p.r;
    const sy = p.r * (p.r > 0.0011 ? 1.15 + rand() * 0.35 : 1 + rand() * 0.15);
    const sz = p.r * (0.42 + rand() * 0.14);
    const base = i * uPos.count;
    for (let k = 0; k < uPos.count; k++) {
      const x = uPos.getX(k);
      const y = uPos.getY(k);
      const z = uPos.getZ(k);
      // Ejes locales: x → tangente (cos, 0, -sen), y → arriba, z → normal de la pared.
      const o = (base + k) * 3;
      const out = s.R - 0.00003 + z * sz;
      position[o] = sn * out + cs * x * sx;
      position[o + 1] = p.y + y * sy;
      position[o + 2] = cs * out - sn * x * sx;
      // Normal del elipsoide: gradiente (x/sx, y/sy, z/sz) llevado a los mismos ejes.
      v.set(cs * (x / sx) + sn * (z / sz), y / sy, -sn * (x / sx) + cs * (z / sz)).normalize();
      normal[o] = v.x;
      normal[o + 1] = v.y;
      normal[o + 2] = v.z;
    }
    for (let k = 0; k < uIdx.count; k++) index[i * uIdx.count + k] = uIdx.getX(k) + base;
  });
  unit.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  const mesh = new THREE.Mesh(geo, material);
  mesh.userData.noShadow = true;
  return mesh;
}

/** Agua de las gotas. El `glass` del kit usa transmisión (un pase extra de
 *  toda la escena) y para mil gotas de décimas de milímetro no se justifica.
 *  Esto es una lente barata: el brillo especular es PBR de verdad (color
 *  negro = sin difuso) y encima se pinta lo que hace una gota real, que
 *  invierte la luz: sombra arriba y en el contorno, claridad abajo. Sale
 *  premultiplicado para que el brillo no se apague con la transparencia. */
function waterMaterial(): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0x000000,
    roughness: 0.05,
    metalness: 0,
    ior: 1.33,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    envMapIntensity: 1.4,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#include <opaque_fragment>
	{
		// normal en espacio de vista: y arriba, z hacia la cámara
		float mkTop = clamp( normal.y, 0.0, 1.0 );
		float mkBot = clamp( -normal.y, 0.0, 1.0 );
		float mkRim = 1.0 - clamp( normal.z, 0.0, 1.0 );
		float mkShade = 0.05 + 0.3 * mkTop * mkTop + 0.3 * mkRim * mkRim * mkRim;
		vec3 mkGlow = vec3( 0.34 * pow( mkBot, 1.6 ) * ( 1.0 - 0.6 * mkRim ) );
		gl_FragColor = vec4( outgoingLight * 1.6 + mkGlow, mkShade );
	}`,
    );
  };
  mat.customProgramCacheKey = () => 'mk3d-can-water';
  mat.name = 'mk3d:can-water';
  return mat;
}

/** En el acabado metalizado la tinta es traslúcida y deja ver el aluminio:
 *  se le devuelve parte del metal que el kit le quita a la zona impresa. */
function keepMetalUnderInk(mat: THREE.MeshPhysicalMaterial, keep: number): void {
  const compile = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey;
  mat.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      /(metalnessFactor \*= 1\.0 - mkArt\.a \* )[0-9.]+/,
      `$1${(1 - keep).toFixed(3)}`,
    );
  };
  mat.customProgramCacheKey = function () {
    return `${key.call(this)}:can-metal-${keep}`;
  };
}

const DEFAULTS: Record<string, OptionValue> = { size: '473', pair: false };

const def: ProductDef = {
  id: 'can',
  name: 'Lata',
  category: 'packaging',
  description: 'Lata de aluminio de 473 o 355 ml con arte envolvente 360°.',
  order: 30,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M17 6h14M17 6l-3 5v27l3 4h14l3-4V11l-3-5"/><path d="M14 11h20M14 38h20" stroke-width="1.4"/>' +
    '<ellipse cx="24" cy="6" rx="3.2" ry="1" stroke-width="1.4"/><path d="M19 18h10M19 23h10M19 28h6" stroke-width="1.4" stroke-dasharray="2.2 2.6"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'size',
      label: 'Tamaño',
      type: 'select',
      default: '473',
      choices: Object.entries(SIZES).map(([value, s]) => ({ value, label: s.label })),
    },
    {
      id: 'color',
      label: 'Color de la lata',
      type: 'color',
      default: '#e2e5ea',
      swatches: ['#e2e5ea', '#f4f4f1', '#15171b', '#d9b45a', '#c2410c', '#1d4ed8', '#0f766e', '#be123c'],
    },
    {
      id: 'finish',
      label: 'Acabado',
      type: 'select',
      default: 'metallic',
      choices: [
        { value: 'metallic', label: 'Metalizado' },
        { value: 'gloss', label: 'Brillante' },
        { value: 'matte', label: 'Mate' },
      ],
    },
    { id: 'lidColor', label: 'Color de la tapa', type: 'color', default: '#cfd3d9', swatches: ['#cfd3d9', '#2b2e34', '#d9b45a', '#c0392b', '#2563eb'] },
    { id: 'drops', label: 'Gotas de condensación', type: 'toggle', default: false },
    { id: 'pair', label: 'Par de latas', type: 'toggle', default: false },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const o = ctx.options;
    const s = sizeOf(o);
    const { yMin, yMax } = levels(s);
    const matte = String(o.finish) === 'matte';
    const gloss = String(o.finish) === 'gloss';
    const root = new THREE.Group();

    // --- geometría (compartida entre las dos latas del par) ---
    const p = profiles(s);
    const SEG = 144;
    const bottomGeo = lathe(p.bottom, { segments: SEG });
    const bodyGeo = lathe(p.body, { segments: SEG });
    const lidGeo = lathe(p.lid, { segments: SEG });
    // Envolvente completa: el centro del lienzo cae al frente (+Z).
    setArtUvCylindrical(bodyGeo, { thetaCenter: 0, thetaLength: Math.PI * 2, yMin, yMax });
    addRingTangents(bottomGeo, SEG + 1);
    addRingTangents(lidGeo, SEG + 1);
    addRingTangents(bodyGeo);
    const details = lidDetails();

    // --- materiales ---
    const color = String(o.color ?? '#e2e5ea');
    const lidColor = String(o.lidColor ?? '#cfd3d9');
    // Metalizado: tinta traslúcida, se ve el aluminio a través. Brillante:
    // esmalte de color (casi sin metal) con tinta opaca y barniz espejo. Mate: barniz mate sobre todo el cuerpo.
    const body = ctx.kit.printable('metal', ctx.art.wrap, matte
      ? { color, finish: 'ink', roughness: 0.62, metalness: 0.5, detailScale: 40 }
      : gloss
        ? { color, finish: 'gloss', roughness: 0.3, metalness: 0.3, detailScale: 40 }
        : { color, finish: 'ink', roughness: 0.3, detailScale: 40 });
    if (!matte && !gloss) keepMetalUnderInk(body, 0.4);
    // Una lata está embutida y barnizada, no cepillada: sin veta, y con el
    // barniz de sobreimpresión que le da el reflejo limpio de catálogo.
    body.normalScale.setScalar(0.08);
    body.roughnessMap = null;
    body.anisotropy = 0.2;
    body.clearcoat = matte ? 0 : gloss ? 0.75 : 0.4;
    body.clearcoatRoughness = gloss ? 0.08 : 0.2;
    // Aluminio crudo del fondo: no lleva barniz de color.
    const bare = ctx.kit.surface('metal', { color: '#c9cdd3', roughness: 0.4 });
    const lid = ctx.kit.surface('metal', { color: lidColor, roughness: 0.34 });
    const tab = ctx.kit.surface('metal', { color: lidColor, roughness: 0.26, detailScale: 30 });
    const water = o.drops === true || o.drops === 'true' ? waterMaterial() : null;

    layout(o).forEach((place, i) => {
      const can = new THREE.Group();
      can.add(new THREE.Mesh(bottomGeo, bare), new THREE.Mesh(bodyGeo, body), new THREE.Mesh(lidGeo, lid));
      // Tapa: la boca apunta un poco hacia la derecha del frente.
      const top = new THREE.Group();
      top.position.y = s.H - PANEL_DROP;
      top.rotation.y = 0.5;
      for (const g of details.emboss) top.add(new THREE.Mesh(g, lid));
      for (const g of details.tab) top.add(new THREE.Mesh(g, tab));
      can.add(top);
      if (water) can.add(droplets(s, water, 7 + i * 31));
      can.position.set(place.x, 0, place.z);
      can.rotation.y = place.rot;
      root.add(can);
    });

    setShadows(root);
    // Las gotas no proyectan sombra (miden décimas de mm: sólo meten ruido).
    root.traverse((n) => {
      if (n.userData.noShadow) n.castShadow = n.receiveShadow = false;
    });

    return {
      object: root,
      setOption(id, value) {
        if (id === 'color') ctx.kit.setColor(body, String(value));
        else if (id === 'lidColor') {
          ctx.kit.setColor(lid, String(value));
          ctx.kit.setColor(tab, String(value));
        } else return false; // tamaño, acabado, gotas y par cambian geometría o material
        return true;
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
