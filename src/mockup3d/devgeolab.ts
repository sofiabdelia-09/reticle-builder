// Banco de pruebas de `geo.ts` (sólo para el arnés de desarrollo): un
// "producto" interno que arma cada helper con materiales reales y zona
// imprimible, para mirarlo con `?product=geolab&opt.item=<pieza>&art=grid`.

import * as THREE from 'three';
import type { ProductDef } from './types';
import {
  bend,
  disposeTree,
  filletProfile,
  inflate,
  lathe,
  mirrorOutline,
  roundedBox,
  roundedPlate,
  roundedRectOutline,
  setArtUvCylindrical,
  setArtUvPlanar,
  setShadows,
  splitByFacing,
  tubeAlong,
  wrinkle,
  type Vec2,
} from './geo';

const ITEMS = ['cushion', 'tee', 'mug', 'plate', 'star', 'holes', 'box', 'sheet'];

export const GEOLAB: ProductDef = {
  id: 'geolab',
  name: 'Banco de geometría (prueba)',
  category: 'accesorios',
  description: 'Producto interno para probar geo.ts.',
  order: 998,
  icon: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2"><circle cx="24" cy="24" r="14"/></svg>',
  placement: 'ground',
  printAreas: [{ id: 'front', label: 'Frente', width: 2048, height: 2048, physicalCm: { w: 30, h: 30 } }],
  areasFor: (o) => {
    // La taza usa una zona envolvente 2,35:1 (circunferencia × alto).
    if (o.item === 'mug') return [{ id: 'front', label: 'Envolvente', width: 2048, height: 870, physicalCm: { w: 21.2, h: 9 } }];
    return [{ id: 'front', label: 'Frente', width: 2048, height: 2048, physicalCm: { w: 30, h: 30 } }];
  },
  options: [
    { id: 'item', label: 'Pieza', type: 'select', default: 'cushion', choices: ITEMS.map((v) => ({ value: v, label: v })) },
    { id: 'color', label: 'Color', type: 'color', default: '#e9e4d8' },
    { id: 'wrinkle', label: 'Arrugas', type: 'toggle', default: true },
  ],
  views: [
    { id: 'three-quarter', label: 'Tres cuartos', position: [0.35, 0.45, 0.9], target: [0, 0.2, 0] },
    { id: 'front', label: 'Frente', position: [0, 0.25, 1.1], target: [0, 0.22, 0] },
    { id: 'back', label: 'Dorso', position: [-0.3, 0.4, -0.95], target: [0, 0.2, 0] },
    { id: 'side', label: 'Perfil', position: [1.1, 0.25, 0.05], target: [0, 0.22, 0] },
    { id: 'low', label: 'Rasante', position: [0.5, 0.06, 0.8], target: [0, 0.12, 0] },
  ],
  build(ctx) {
    const root = new THREE.Group();
    const item = String(ctx.options.item ?? 'cushion');
    const color = String(ctx.options.color ?? '#e9e4d8');
    const art = ctx.art.front;
    const add = (g: THREE.BufferGeometry, m: THREE.Material) => {
      const mesh = new THREE.Mesh(g, m);
      root.add(mesh);
      return mesh;
    };
    const soft = (shape: THREE.Shape | Vec2[], kind: 'cotton' | 'canvas', o: Parameters<typeof inflate>[1], lift: number, size = 0.3) => {
      const inf = inflate(shape, o);
      if (ctx.options.wrinkle !== false) wrinkle([inf.front, inf.back], { amplitude: 0.004, scale: 0.11, stretch: [1, 2.2, 1], seed: 4 });
      setArtUvPlanar(inf.front, { facing: '+z', center: [0, 0.02, 0], width: size, height: size });
      for (const g of [inf.front, inf.back]) g.translate(0, lift, 0);
      add(inf.front, ctx.kit.printable(kind, art, { color, finish: 'ink' }));
      add(inf.back, ctx.kit.surface(kind, { color }));
    };

    if (item === 'cushion') {
      soft(roundedRectOutline(0.42, 0.42, 0.035, 10).points, 'canvas', { depth: 0.07, rim: 0.02, rimShare: 0.22 }, 0.21);
      root.rotation.x = -0.12;
    } else if (item === 'tee') {
      const half: Vec2[] = [[0, 0.3], [0.07, 0.33], [0.2, 0.28], [0.36, 0.14], [0.3, 0.06], [0.215, 0.13], [0.21, -0.36], [0, -0.37]];
      soft(mirrorOutline(half), 'cotton', { depth: 0.014, rim: 0.008, rimShare: 0.6, falloff: 0.07 }, 0.38, 0.3);
    } else if (item === 'star') {
      const star: Vec2[] = [];
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? 0.09 : 0.21;
        const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
        star.push([Math.cos(a) * r, Math.sin(a) * r]);
      }
      soft(star, 'canvas', { depth: 0.04, rim: 0.02, rimShare: 0.35 }, 0.2, 0.3);
    } else if (item === 'holes') {
      const s = new THREE.Shape();
      s.moveTo(-0.2, -0.2);
      s.lineTo(0.2, -0.2);
      s.lineTo(0.2, 0.2);
      s.quadraticCurveTo(0, 0.28, -0.2, 0.2);
      s.closePath();
      const h = new THREE.Path();
      h.absellipse(0, 0.12, 0.07, 0.03, 0, Math.PI * 2, false);
      s.holes.push(h);
      soft(s, 'canvas', { depth: 0.025, rim: 0.012, rimShare: 0.5 }, 0.21, 0.3);
    } else if (item === 'mug') {
      const R = 0.041;
      const H = 0.096;
      const prof = filletProfile(
        [
          [0, 0],
          [R - 0.004, 0, 0.002],
          [R, 0.004, 0.004],
          [R, H, 0.0016],
          [R - 0.0034, H, 0.0016],
          [R - 0.0034, 0.006, 0.006],
          [0, 0.006],
        ],
        6,
      );
      const body = lathe(prof, { segments: 128 });
      // Zona envolvente dejando libre el lado del asa (atrás, en −Z… acá a +X).
      setArtUvCylindrical(body, { thetaCenter: -Math.PI / 2, thetaLength: 0.212 / R, yMin: 0.003, yMax: 0.093 });
      add(body, ctx.kit.printable('ceramic', art, { color, finish: 'gloss' }));
      const handle = tubeAlong(
        [new THREE.Vector3(R - 0.003, 0.078, 0), new THREE.Vector3(R + 0.02, 0.08, 0), new THREE.Vector3(R + 0.032, 0.058, 0), new THREE.Vector3(R + 0.026, 0.03, 0), new THREE.Vector3(R - 0.003, 0.02, 0)],
        { radius: 0.0045, radiusY: 0.0075, tubularSegments: 48, radialSegments: 16 },
      );
      add(handle, ctx.kit.surface('ceramic', { color }));
      root.scale.setScalar(3.2);
    } else if (item === 'plate') {
      const p = roundedPlate({ width: 0.25, depth: 0.21, thickness: 0.02, cornerRadius: 0.03, topEdge: 0.006, bottomEdge: 0.003 });
      setArtUvPlanar(p.top, { facing: '+y', center: [0, 0, 0], width: 0.21, height: 0.21 });
      add(p.top, ctx.kit.printable('soft-plastic', art, { color }));
      add(p.side, ctx.kit.surface('soft-plastic', { color: '#3a3f45' }));
      add(p.bottom, ctx.kit.surface('rubber'));
      root.scale.setScalar(1.6);
    } else if (item === 'sheet') {
      const p = roundedPlate({ width: 0.3, depth: 0.3, thickness: 0.004, cornerRadius: 0.02, topEdge: 0.001, bottomEdge: 0.001, straightDivisions: 24, capRings: 16 });
      setArtUvPlanar(p.top, { facing: '+y', width: 0.3, height: 0.3 });
      const all = [p.top, p.side, p.bottom];
      for (const g of all) g.rotateX(Math.PI / 2);
      bend(all, { angle: 1.4, along: 'x', toward: 'z' });
      for (const g of all) g.translate(0, 0.16, 0);
      add(p.top, ctx.kit.printable('glossy-paper', art, { color, finish: 'gloss' }));
      add(p.side, ctx.kit.surface('matte-paper', { color }));
      add(p.bottom, ctx.kit.surface('matte-paper', { color }));
    } else {
      const g = roundedBox(0.3, 0.3, 0.12, 0.02, 6);
      const parts = splitByFacing(g, '+z', 0.5);
      g.dispose();
      setArtUvPlanar(parts.facing, { facing: '+z', width: 0.3, height: 0.3 });
      for (const q of [parts.facing, parts.rest]) q.translate(0, 0.15, 0);
      add(parts.facing, ctx.kit.printable('cardboard', art, { finish: 'ink' }));
      add(parts.rest, ctx.kit.surface('cardboard'));
    }
    setShadows(root);
    return { object: root, dispose: () => disposeTree(root) };
  },
};
