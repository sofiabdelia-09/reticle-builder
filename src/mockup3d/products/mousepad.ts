// MOUSEPAD — producto de referencia del Estudio 3D (leer junto a PRODUCTOS.md).
//
// Tela sublimable arriba, espuma de goma abajo, esquinas redondeadas y borde
// cosido (overlock) opcional. Está acostado sobre el piso: ancho en X, fondo
// en Z, grosor en Y. La zona `top` cubre toda la cara de arriba (a sangre).
//
// Dos formas: rectangular (tamaños S–XL) y redonda (disco, por diámetro). El
// redondo es la misma placa con radio de esquina = medio lado, así comparte
// canto, base y cosido. Su lienzo es el cuadrado que circunscribe al disco:
// lo que cae fuera del círculo no se imprime porque no hay material.

import * as THREE from 'three';
import type { CameraView, GuideLine, OptionValue, PrintArea, ProductDef } from '../types';
import { placementsCm } from '../types';
import { disposeTree, roundedPlate, roundedRectOutline, setArtUvPlanar, setShadows, tubeAlong } from '../geo';

interface Size {
  label: string;
  w: number; // metros
  d: number;
  corner: number;
  round?: boolean; // disco: w = d = diámetro, corner = radio
}

const SIZES: Record<string, Size> = {
  s: { label: 'S · 22 × 18 cm', w: 0.22, d: 0.18, corner: 0.01 },
  m: { label: 'M · 25 × 21 cm', w: 0.25, d: 0.21, corner: 0.012 },
  l: { label: 'L · 40 × 30 cm', w: 0.4, d: 0.3, corner: 0.014 },
  xl: { label: 'XL escritorio · 80 × 30 cm', w: 0.8, d: 0.3, corner: 0.016 },
};

/** Diámetros del redondo (cm). Van en su propia opción para que cambiar de
 *  forma no pise el tamaño rectangular elegido (ni las sesiones guardadas,
 *  que no traen `shape` y caen en rectangular). */
const DIAMETERS = ['20', '22'];
const disc = (cm: number): Size => ({ label: `Ø ${cm} cm`, w: cm / 100, d: cm / 100, corner: cm / 200, round: true });

const sizeOf = (o: Record<string, OptionValue>): Size => {
  if (o.shape === 'round') return disc(DIAMETERS.includes(String(o.diameter)) ? Number(o.diameter) : 20);
  return SIZES[String(o.size)] ?? SIZES.m;
};
const thicknessOf = (o: Record<string, OptionValue>): number => (Number(o.thickness) || 3) / 1000;

// Ejes de simetría: imán y "alinear con" en el editor.
const AXES: GuideLine[] = [
  { id: 'axis-v', label: 'Eje vertical', axis: 'x', pos: 0.5 },
  { id: 'axis-h', label: 'Eje horizontal', axis: 'y', pos: 0.5 },
];

/** Traza el camino actual con un halo oscuro debajo: la guía se lee tanto
 *  sobre tela clara como oscura (el editor pinta el fondo del color de la tela). */
function strokeGuide(ctx: CanvasRenderingContext2D, color: string, width: number): void {
  ctx.lineWidth = width * 2.4;
  ctx.strokeStyle = 'rgba(8, 12, 18, .42)';
  ctx.stroke();
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const s = sizeOf(o);
  // Lado mayor a 2048 px; la proporción del lienzo es la de la pieza.
  const k = 2048 / Math.max(s.w, s.d);
  const stitched = o.stitched !== false;
  const cm = { w: s.w * 100, h: s.d * 100 };
  // El cosido tapa ~3 mm; sin cosido alcanza con el margen de corte.
  const safe = stitched ? 0.5 : 0.3; // cm

  if (s.round) {
    const D = cm.w;
    // Mayor cuadrado que entra en el círculo seguro: nada del arte se recorta.
    const inner = (D - safe * 2) * Math.SQRT1_2;
    const mid = D * 0.5; // sello / logo central
    const badge = D * 0.24;
    return [
      {
        id: 'top',
        label: 'Superficie',
        width: 2048,
        height: 2048,
        physicalCm: cm,
        drawGuide(ctx, w, h) {
          const px = w / (D * 10); // px por mm
          const c = w / 2;
          ctx.save();
          // Fuera del disco no hay material: se oscurece para que se entienda
          // que eso no sale impreso.
          ctx.fillStyle = 'rgba(8, 10, 14, .62)';
          ctx.beginPath();
          ctx.rect(0, 0, w, h);
          ctx.arc(c, h / 2, c, 0, Math.PI * 2);
          ctx.fill('evenodd');
          const lw = Math.max(1.5, w / 700);
          ctx.beginPath();
          ctx.arc(c, h / 2, c - lw, 0, Math.PI * 2);
          strokeGuide(ctx, 'rgba(34, 211, 238, .95)', lw);
          ctx.setLineDash([w / 90, w / 130]);
          ctx.beginPath();
          ctx.arc(c, h / 2, c - safe * 10 * px, 0, Math.PI * 2);
          strokeGuide(ctx, 'rgba(51, 255, 136, .9)', lw);
          // Cruz de centro, cortita: referencia sin tapar el arte.
          const t = w / 60;
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.moveTo(c - t, h / 2);
          ctx.lineTo(c + t, h / 2);
          ctx.moveTo(c, h / 2 - t);
          ctx.lineTo(c, h / 2 + t);
          strokeGuide(ctx, 'rgba(34, 211, 238, .8)', Math.max(1, w / 1000));
          ctx.restore();
        },
        placements: placementsCm(cm, [
          { id: 'full', label: 'A sangre', x: 0, y: 0, w: D, h: D },
          { id: 'inscribed', label: 'Cuadrado inscripto', x: (D - inner) / 2, y: (D - inner) / 2, w: inner, h: inner },
          { id: 'center', label: 'Centro', x: (D - mid) / 2, y: (D - mid) / 2, w: mid, h: mid },
          { id: 'badge', label: 'Logo abajo', x: (D - badge) / 2, y: D * 0.66, w: badge, h: badge * 0.6 },
        ]),
        guides: AXES,
      },
    ];
  }

  const short = Math.min(cm.w, cm.h);
  const mid = short * 0.6;
  const logo = { w: short * 0.3, h: short * 0.18 };
  const pad = safe + 1; // aire del logo respecto de la zona segura
  return [
    {
      id: 'top',
      label: 'Superficie',
      width: Math.round(s.w * k),
      height: Math.round(s.d * k),
      physicalCm: cm,
      drawGuide(ctx, w, h) {
        // Borde real de la pieza y zona segura.
        const px = w / (s.w * 1000); // px por mm
        const r = s.corner * 1000 * px;
        ctx.save();
        const lw = Math.max(1.5, w / 700);
        ctx.beginPath();
        ctx.roundRect(lw, lw, w - lw * 2, h - lw * 2, Math.max(0, r - lw));
        strokeGuide(ctx, 'rgba(34, 211, 238, .95)', lw);
        const inset = safe * 10 * px;
        ctx.setLineDash([w / 90, w / 130]);
        ctx.beginPath();
        ctx.roundRect(inset, inset, w - inset * 2, h - inset * 2, Math.max(0, r - inset));
        strokeGuide(ctx, 'rgba(51, 255, 136, .9)', lw);
        ctx.restore();
      },
      placements: placementsCm(cm, [
        { id: 'full', label: 'A sangre', x: 0, y: 0, w: cm.w, h: cm.h },
        { id: 'safe', label: 'Zona segura', x: safe, y: safe, w: cm.w - safe * 2, h: cm.h - safe * 2 },
        { id: 'center', label: 'Centro', x: (cm.w - mid) / 2, y: (cm.h - mid) / 2, w: mid, h: mid },
        { id: 'corner', label: 'Logo esquina', x: cm.w - pad - logo.w, y: cm.h - pad - logo.h, w: logo.w, h: logo.h },
      ]),
      guides: AXES,
    },
  ];
}

// Extensión horizontal / vertical visible a distancia 1 con fov 35° y aspecto 3:2.
const H_SPAN = 0.945;
const V_SPAN = 0.63;

function viewsFor(o: Record<string, OptionValue>): CameraView[] {
  const s = sizeOf(o);
  const t = thicknessOf(o);
  /** Cámara orbitando el centro: azimut y elevación en grados, encuadre al `fill`. */
  const orbit = (id: string, label: string, az: number, el: number, fill: number): CameraView => {
    const a = THREE.MathUtils.degToRad(az);
    const e = THREE.MathUtils.degToRad(el);
    const acrossW = s.w * Math.abs(Math.cos(a)) + s.d * Math.abs(Math.sin(a));
    const acrossD = (s.d * Math.abs(Math.cos(a)) + s.w * Math.abs(Math.sin(a))) * Math.sin(e);
    const dist = Math.max(acrossW / H_SPAN, acrossD / V_SPAN) / fill;
    return {
      id,
      label,
      position: [Math.sin(a) * Math.cos(e) * dist, t / 2 + Math.sin(e) * dist, Math.cos(a) * Math.cos(e) * dist],
      target: [0, t / 2, 0],
    };
  };
  // Detalle: la esquina delantera derecha, donde se ve el canto y el cosido.
  // En el disco, el borde a 45° (cae del lado de la cámara).
  if (s.round) {
    const R = s.w / 2;
    /** Órbita para el disco. El motor mide el encuadre con las esquinas de la
     *  caja envolvente (un cuadrado, acá): si esa caja se pasa del cuadro,
     *  aleja la cámara por su cuenta. Se busca la distancia a la que la caja
     *  cubre `cover`, con lente largo para que las esquinas vacías de la caja
     *  no le coman tamaño al disco. */
    const fit = (id: string, label: string, az: number, el: number, fov: number, cover: number): CameraView => {
      const a = THREE.MathUtils.degToRad(az);
      const e = THREE.MathUtils.degToRad(el);
      const dir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
      const right = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a));
      const up = new THREE.Vector3().crossVectors(dir, right);
      const tan = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
      const coverAt = (dist: number): number => {
        let c = 0;
        for (const x of [-R, R])
          for (const y of [-t / 2, t / 2])
            for (const z of [-R, R]) {
              const p = new THREE.Vector3(x, y, z);
              const depth = dist - p.dot(dir);
              if (depth < 1e-4) return 1e3;
              c = Math.max(c, Math.abs(p.dot(right)) / (depth * tan * 1.5), Math.abs(p.dot(up)) / (depth * tan));
            }
        return c;
      };
      let lo = R;
      let hi = R * 60;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (coverAt(mid) > cover) lo = mid;
        else hi = mid;
      }
      return { id, label, position: [dir.x * hi, t / 2 + dir.y * hi, dir.z * hi], target: [0, t / 2, 0], fov };
    };
    return [
      // Poco azimut: el disco no tiene esquina que mostrar y el arte queda
      // casi derecho (además, la caja envolvente crece al girarlo).
      fit('three-quarter', 'Tres cuartos', 9, 46, 22, 0.94),
      fit('top', 'Desde arriba', 0, 88, 30, 0.82),
      fit('front', 'Frente rasante', 0, 24, 20, 0.94),
      fit('left', 'Tres cuartos izq.', -24, 33, 22, 0.94),
      // Rasante desde adelante a la derecha, apuntando adentro del disco: el
      // arco del cosido cruza el tercio inferior y se lee el grosor.
      { id: 'detail', label: 'Detalle del borde', position: [R, 0.05, R * 1.85], target: [0, 0, R * 0.5], fov: 30 },
    ];
  }
  const cx = s.w / 2 - 0.03;
  const cz = s.d / 2 - 0.022;
  return [
    orbit('three-quarter', 'Tres cuartos', 26, 40, 0.74),
    orbit('top', 'Desde arriba', 0, 88, 0.8),
    orbit('front', 'Frente rasante', 0, 22, 0.78),
    orbit('left', 'Tres cuartos izq.', -34, 30, 0.74),
    { id: 'detail', label: 'Detalle del borde', position: [cx + 0.055, t + 0.05, cz + 0.105], target: [cx, t, cz], fov: 30 },
  ];
}

const DEFAULTS: Record<string, OptionValue> = { shape: 'rect', size: 'm', diameter: '20', thickness: '3', stitched: true };

const def: ProductDef = {
  id: 'mousepad',
  name: 'Mousepad',
  category: 'accesorios',
  description: 'Mousepad rectangular o redondo, de tela sublimable con base de goma y borde cosido.',
  order: 40,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    // Pad rectangular atrás, redondo adelante (las dos formas) y el mouse.
    '<path d="M21 34H9a5 5 0 0 1-5-5V13a5 5 0 0 1 5-5h26a5 5 0 0 1 5 5v5"/>' +
    '<path d="M8.5 21v-7.5a1 1 0 0 1 1-1H20" stroke-dasharray="2.2 2.6" stroke-width="1.4"/>' +
    '<circle cx="32" cy="30" r="12"/>' +
    '<circle cx="32" cy="30" r="8.6" stroke-dasharray="2.2 2.6" stroke-width="1.4"/>' +
    '<rect x="29" y="25.5" width="6" height="9" rx="3" stroke-width="1.6"/><path d="M32 27.6v1.8" stroke-width="1.6"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'shape',
      label: 'Forma',
      type: 'select',
      default: 'rect',
      choices: [
        { value: 'rect', label: 'Rectangular' },
        { value: 'round', label: 'Redondo' },
      ],
    },
    {
      id: 'size',
      label: 'Tamaño',
      showWhen: (o) => o.shape !== 'round',
      type: 'select',
      default: 'm',
      choices: Object.entries(SIZES).map(([value, s]) => ({ value, label: s.label })),
    },
    {
      id: 'diameter',
      label: 'Diámetro',
      showWhen: (o) => o.shape === 'round',
      type: 'select',
      default: '20',
      choices: DIAMETERS.map((value) => ({ value, label: `Ø ${value} cm` })),
    },
    {
      id: 'thickness',
      label: 'Grosor',
      type: 'select',
      default: '3',
      choices: [
        { value: '2', label: '2 mm' },
        { value: '3', label: '3 mm' },
        { value: '5', label: '5 mm' },
      ],
    },
    // La tela va primero entre los colores: el anfitrión toma el primer color
    // como "color del producto" (fondo del editor y tono del arte de ejemplo).
    { id: 'clothColor', label: 'Color de la tela', type: 'color', default: '#f4f4f1', swatches: ['#f4f4f1', '#d9dadd', '#1c1d21', '#0f2a4a'] },
    { id: 'stitched', label: 'Borde cosido', type: 'toggle', default: true },
    { id: 'edgeColor', label: 'Color del cosido', type: 'color', showWhen: (o) => o.stitched !== false, default: '#141518', swatches: ['#141518', '#f2f2ee', '#e11d48', '#2563eb', '#33ff88', '#f59e0b'] },
    { id: 'baseColor', label: 'Color de la base', type: 'color', default: '#17181a', swatches: ['#17181a', '#3a3d42', '#7a1f1f', '#123a2a'] },
  ],
  views: viewsFor(DEFAULTS),
  viewsFor,

  build(ctx) {
    const s = sizeOf(ctx.options);
    const T = thicknessOf(ctx.options);
    const stitched = ctx.options.stitched !== false;
    const root = new THREE.Group();

    // Placa: arriba (tela + canto), pared y base. Con cosido el canto de la
    // tela casi no se ve, así que alcanza con un radio mínimo.
    // Con cosido la placa se achica 0,9 mm por lado: el overlock envuelve el
    // canto entero y la base no tiene que asomar por debajo del cordón (se
    // notaba con base de color).
    const tuck = stitched ? 0.0009 : 0;
    const plate = roundedPlate({
      width: s.w - tuck * 2,
      depth: s.d - tuck * 2,
      thickness: T,
      cornerRadius: s.corner - tuck,
      topEdge: stitched ? 0.0003 : Math.min(0.0008, T * 0.3),
      bottomEdge: 0.0004,
      // El disco es todo "esquina": más divisiones para que el contorno no facete.
      cornerSegments: s.round ? 48 : 18,
      edgeSegments: 4,
    });
    // Zona imprimible = toda la cara de arriba, vista desde arriba (el frente
    // del producto, +Z, queda abajo del lienzo).
    setArtUvPlanar(plate.top, { facing: '+y', center: [0, 0, 0], width: s.w, height: s.d });

    const cloth = ctx.kit.printable('neoprene', ctx.art.top, { color: String(ctx.options.clothColor ?? '#f4f4f1'), finish: 'ink' });
    const rubber = ctx.kit.surface('rubber', { color: String(ctx.options.baseColor ?? '#17181a') });
    root.add(new THREE.Mesh(plate.top, cloth), new THREE.Mesh(plate.side, rubber), new THREE.Mesh(plate.bottom, rubber));

    // Cosido overlock: un cordón de sección elíptica que abraza el canto, con
    // el relieve de los hilos modelado (se nota en el contraluz y de cerca).
    let thread: THREE.MeshPhysicalMaterial | null = null;
    if (stitched) {
      const inset = 0.0011;
      const across = 0.0019; // medio ancho del cordón, en planta
      const rise = 0.00045; // cuánto sobresale por encima de la tela
      // En el disco el contorno se arma directo: el rectángulo redondeado
      // repetiría puntos en las uniones de esquina y la spline haría un salto.
      const rr = s.w / 2 - inset;
      const ring: [number, number][] = s.round
        ? Array.from({ length: 128 }, (_, i) => {
            const a = (i / 128) * Math.PI * 2;
            return [Math.cos(a) * rr, Math.sin(a) * rr];
          })
        : roundedRectOutline(s.w - inset * 2, s.d - inset * 2, s.corner - inset, 18, 10).points;
      const y = T / 2 + rise;
      const path = ring.map(([x, z]) => new THREE.Vector3(x, y, -z));
      const perimeter = s.round ? 2 * Math.PI * rr : 2 * (s.w + s.d) - (8 - 2 * Math.PI) * s.corner;
      const stitches = Math.round(perimeter / 0.0017);
      const geo = tubeAlong(path, {
        radius: across,
        radiusY: T / 2 + rise, // apoya justo en el piso
        up: [0, 1, 0],
        closed: true,
        // 4 tramos por puntada: con 3 el relieve salía en diente de sierra.
        tubularSegments: stitches * 4,
        radialSegments: 12,
        // Hilos en diagonal, como un overlock (2 pasos de hélice por vuelta de
        // la sección). Cantidad entera de puntadas → cierra sin salto.
        radiusAt: (t, _s, phi) => 1 + 0.075 * Math.cos(t * stitches * Math.PI * 2 + phi * 2),
      });
      thread = ctx.kit.surface('cotton', { color: String(ctx.options.edgeColor ?? '#141518'), detailScale: 70, roughness: 0.82 });
      root.add(new THREE.Mesh(geo, thread));
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Los colores van en vivo; forma, tamaño, grosor y cosido cambian la
        // geometría (y forma/tamaño, además, la zona imprimible).
        if (id === 'clothColor') ctx.kit.setColor(cloth, String(value));
        else if (id === 'baseColor') ctx.kit.setColor(rubber, String(value));
        else if (id === 'edgeColor' && thread) ctx.kit.setColor(thread, String(value));
        else if (id === 'edgeColor') return true; // sin cosido no hay nada que pintar
        else return false;
        return true;
      },
      dispose: () => disposeTree(root),
    };
  },
};

export default def;
