// MOUSEPAD — producto de referencia del Estudio 3D (leer junto a PRODUCTOS.md).
//
// Tela sublimable arriba, espuma de goma abajo, esquinas redondeadas y borde
// cosido (overlock) opcional. Está acostado sobre el piso: ancho en X, fondo
// en Z, grosor en Y. La zona `top` cubre toda la cara de arriba (a sangre).

import * as THREE from 'three';
import type { CameraView, OptionValue, PrintArea, ProductDef } from '../types';
import { disposeTree, roundedPlate, roundedRectOutline, setArtUvPlanar, setShadows, tubeAlong } from '../geo';

interface Size {
  label: string;
  w: number; // metros
  d: number;
  corner: number;
}

const SIZES: Record<string, Size> = {
  s: { label: 'S · 22 × 18 cm', w: 0.22, d: 0.18, corner: 0.01 },
  m: { label: 'M · 25 × 21 cm', w: 0.25, d: 0.21, corner: 0.012 },
  l: { label: 'L · 40 × 30 cm', w: 0.4, d: 0.3, corner: 0.014 },
  xl: { label: 'XL escritorio · 80 × 30 cm', w: 0.8, d: 0.3, corner: 0.016 },
};

const sizeOf = (o: Record<string, OptionValue>): Size => SIZES[String(o.size)] ?? SIZES.m;
const thicknessOf = (o: Record<string, OptionValue>): number => (Number(o.thickness) || 3) / 1000;

function areasFor(o: Record<string, OptionValue>): PrintArea[] {
  const s = sizeOf(o);
  // Lado mayor a 2048 px; la proporción del lienzo es la de la pieza.
  const k = 2048 / Math.max(s.w, s.d);
  const stitched = o.stitched !== false;
  return [
    {
      id: 'top',
      label: 'Superficie',
      width: Math.round(s.w * k),
      height: Math.round(s.d * k),
      physicalCm: { w: s.w * 100, h: s.d * 100 },
      drawGuide(ctx, w, h) {
        // Borde real de la pieza y zona segura (el cosido tapa ~3 mm).
        const px = w / (s.w * 1000); // px por mm
        const r = s.corner * 1000 * px;
        ctx.save();
        ctx.lineWidth = Math.max(1.5, w / 700);
        ctx.strokeStyle = 'rgba(34, 211, 238, .9)';
        ctx.beginPath();
        ctx.roundRect(0, 0, w, h, r);
        ctx.stroke();
        const inset = (stitched ? 5 : 3) * px;
        ctx.setLineDash([w / 90, w / 130]);
        ctx.strokeStyle = 'rgba(51, 255, 136, .85)';
        ctx.beginPath();
        ctx.roundRect(inset, inset, w - inset * 2, h - inset * 2, Math.max(0, r - inset));
        ctx.stroke();
        ctx.restore();
      },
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

const DEFAULTS: Record<string, OptionValue> = { size: 'm', thickness: '3', stitched: true };

const def: ProductDef = {
  id: 'mousepad',
  name: 'Mousepad',
  category: 'accesorios',
  description: 'Mousepad de tela sublimable con base de goma y borde cosido.',
  order: 40,
  icon:
    '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="5" y="11" width="38" height="26" rx="5"/>' +
    '<rect x="9" y="15" width="30" height="18" rx="2.5" stroke-dasharray="2.2 2.6" stroke-width="1.4"/>' +
    '<rect x="28" y="20" width="7" height="10" rx="3.5" stroke-width="1.6"/><path d="M31.5 22.5v2" stroke-width="1.6"/></svg>',
  placement: 'ground',
  printAreas: areasFor(DEFAULTS),
  areasFor,
  options: [
    {
      id: 'size',
      label: 'Tamaño',
      type: 'select',
      default: 'm',
      choices: Object.entries(SIZES).map(([value, s]) => ({ value, label: s.label })),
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
    { id: 'stitched', label: 'Borde cosido', type: 'toggle', default: true },
    { id: 'edgeColor', label: 'Color del cosido', type: 'color', default: '#141518', swatches: ['#141518', '#f2f2ee', '#e11d48', '#2563eb', '#33ff88', '#f59e0b'] },
    { id: 'clothColor', label: 'Color de la tela', type: 'color', default: '#f4f4f1', swatches: ['#f4f4f1', '#d9dadd', '#1c1d21', '#0f2a4a'] },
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
    const plate = roundedPlate({
      width: s.w,
      depth: s.d,
      thickness: T,
      cornerRadius: s.corner,
      topEdge: stitched ? 0.0003 : Math.min(0.0008, T * 0.3),
      bottomEdge: 0.0004,
      cornerSegments: 18,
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
      const ring = roundedRectOutline(s.w - inset * 2, s.d - inset * 2, s.corner - inset, 18, 10).points;
      const y = T / 2 + rise;
      const path = ring.map(([x, z]) => new THREE.Vector3(x, y, -z));
      const perimeter = 2 * (s.w + s.d) - (8 - 2 * Math.PI) * s.corner;
      const stitches = Math.round(perimeter / 0.0017);
      const geo = tubeAlong(path, {
        radius: across,
        radiusY: T / 2 + rise, // apoya justo en el piso
        up: [0, 1, 0],
        closed: true,
        tubularSegments: stitches * 3,
        radialSegments: 10,
        // Hilos apenas inclinados: cantidad entera de puntadas → cierra sin salto.
        radiusAt: (t, _s, phi) => 1 + 0.07 * Math.cos(t * stitches * Math.PI * 2 + phi),
      });
      thread = ctx.kit.surface('cotton', { color: String(ctx.options.edgeColor ?? '#141518'), detailScale: 70, roughness: 0.82 });
      root.add(new THREE.Mesh(geo, thread));
    }

    setShadows(root);

    return {
      object: root,
      setOption(id, value) {
        // Los colores van en vivo; tamaño, grosor y cosido cambian la geometría.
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
