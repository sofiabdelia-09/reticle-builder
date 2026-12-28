// Arnés de desarrollo del motor 3D (`dev/mk3d.html`). Monta el motor a
// pantalla completa con un producto y deja todo manejable por URL, para
// capturas automáticas y para depurar productos/materiales sin la UI.
//
//   product=<id>      producto del registro (si no existe: bloque de prueba;
//                     `probe-float` = el mismo bloque flotando; `geolab` =
//                     banco de pruebas de geo.ts, con opt.item=<pieza>)
//   view=<id>         vista del producto
//   scene=<id>        preset de escena
//   bg=transparent | #hex | #hex,#hex (degradé de arriba hacia abajo)
//   art=demo|grid|none
//   opt.<id>=<valor>  opciones del producto
//   rot=<grados>      gira la cámara alrededor del objetivo de la vista
//   shadow, refl, exp (números), light (grados), fov (grados), auto=1

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { createStudio } from './studio';
import { PRODUCTS, getProduct, resolvePrintAreas } from './registry';
import { DEMO_ARTS, pickDemoArt } from './demoart';
import { GEOLAB } from './devgeolab';
import type { Backdrop, CameraView, OptionValue, PrintArea, ProductDef, Studio } from './types';

declare global {
  interface Window {
    __studio?: Studio;
    __mk3dReady?: boolean;
    __mk3d?: { def: ProductDef; products: string[]; frames: number; art: Record<string, HTMLCanvasElement> };
  }
}

// ------------------------------------------------------ producto de prueba ----

/** Bloque redondeado con frente y dorso imprimibles + una esfera cromada. */
function makeProbe(floating: boolean): ProductDef {
  const W = 0.24;
  const H = 0.3;
  const D = 0.09;
  const AW = 0.2; // zona imprimible
  const AH = 0.25;
  const y0 = floating ? 0 : H / 2;
  return {
    id: floating ? 'probe-float' : 'probe',
    name: floating ? 'Bloque flotante (prueba)' : 'Bloque (prueba)',
    category: 'accesorios',
    description: 'Producto interno para probar el motor.',
    order: 999,
    icon: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2"><rect x="10" y="8" width="28" height="32" rx="5"/></svg>',
    placement: floating ? 'floating' : 'ground',
    printAreas: [
      { id: 'front', label: 'Frente', width: 1640, height: 2048, physicalCm: { w: 20, h: 25 } },
      { id: 'back', label: 'Dorso', width: 1640, height: 2048, physicalCm: { w: 20, h: 25 } },
    ],
    options: [
      { id: 'color', label: 'Color', type: 'color', default: '#f1efe9', swatches: ['#f1efe9', '#15171a', '#d7263d', '#1b4dff'] },
      {
        id: 'finish',
        label: 'Terminación',
        type: 'select',
        default: 'ceramic',
        choices: [
          { value: 'ceramic', label: 'Cerámica' },
          { value: 'cotton', label: 'Tela' },
          { value: 'metal', label: 'Metal' },
          { value: 'soft-plastic', label: 'Plástico mate' },
        ],
      },
      {
        id: 'print',
        label: 'Impresión',
        type: 'select',
        default: 'ink',
        choices: [
          { value: 'ink', label: 'Tinta' },
          { value: 'vinyl', label: 'Vinilo' },
          { value: 'gloss', label: 'Laminado' },
          { value: 'emissive', label: 'Emisivo' },
        ],
      },
      { id: 'extras', label: 'Esfera cromada', type: 'toggle', default: true },
    ],
    views: [
      { id: 'three-quarter', label: 'Tres cuartos', position: [0.36, y0 + 0.16, 0.7], target: [0.04, y0 - 0.02, 0] },
      { id: 'front', label: 'Frente', position: [0, y0 + 0.02, 0.82], target: [0.03, y0 - 0.01, 0] },
      { id: 'back', label: 'Dorso', position: [-0.35, y0 + 0.15, -0.9], target: [0, y0, 0] },
      { id: 'top', label: 'Desde arriba', position: [0.1, y0 + 0.95, 0.38], target: [0, y0, 0] },
      { id: 'detail', label: 'Detalle', position: [0.16, y0 + 0.08, 0.36], target: [0.02, y0 + 0.03, 0.04], fov: 30 },
    ],
    build(ctx) {
      const T = ctx.THREE;
      const root = new T.Group();
      const kind = String(ctx.options.finish ?? 'ceramic') as 'ceramic';
      const color = String(ctx.options.color ?? '#f1efe9');
      const bodyMat = ctx.kit.surface(kind, { color });
      const mats: THREE.Material[] = [bodyMat];
      const geos: THREE.BufferGeometry[] = [];
      const colored: THREE.Material[] = [bodyMat];

      const bodyGeo = new RoundedBoxGeometry(W, H, D, 8, 0.022);
      geos.push(bodyGeo);
      const body = new T.Mesh(bodyGeo, bodyMat);
      body.position.y = y0;
      body.castShadow = body.receiveShadow = true;
      root.add(body);

      // Paneles imprimibles pegados a las caras planas (artUv = uv).
      const panel = (areaId: string, back: boolean) => {
        const g = new T.PlaneGeometry(AW, AH, 4, 4);
        g.setAttribute('artUv', g.getAttribute('uv').clone());
        geos.push(g);
        const m = ctx.kit.printable(kind, ctx.art[areaId], { color, finish: String(ctx.options.print ?? 'ink') as 'ink' });
        m.polygonOffset = true;
        m.polygonOffsetFactor = -2;
        m.polygonOffsetUnits = -2;
        mats.push(m);
        colored.push(m);
        const mesh = new T.Mesh(g, m);
        mesh.position.set(0, y0, (D / 2 + 0.0002) * (back ? -1 : 1));
        if (back) mesh.rotation.y = Math.PI;
        mesh.receiveShadow = true;
        root.add(mesh);
      };
      panel('front', false);
      panel('back', true);

      if (ctx.options.extras !== false && !floating) {
        const sg = new T.SphereGeometry(0.055, 64, 40);
        geos.push(sg);
        const sm = ctx.kit.surface('chrome');
        mats.push(sm);
        const s = new T.Mesh(sg, sm);
        s.position.set(0.2, 0.055, 0.1);
        s.castShadow = s.receiveShadow = true;
        root.add(s);
      }
      if (floating) root.rotation.set(-0.08, 0.25, 0.05);

      return {
        object: root,
        setOption(id, value) {
          if (id !== 'color') return false; // el resto reconstruye
          for (const m of colored) ctx.kit.setColor(m, String(value));
          return true;
        },
        dispose() {
          for (const g of geos) g.dispose();
          for (const m of mats) m.dispose();
        },
      };
    },
  };
}

// -------------------------------------------------------------------- arte ----

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number, area: PrintArea): void {
  const cols = 8;
  const cell = w / cols;
  const rows = Math.max(1, Math.round(h / cell));
  const ch = h / rows;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // El tono cambia con la columna y la luminosidad con la fila: cualquier
      // espejado o rotación salta a la vista.
      ctx.fillStyle = `hsl(${(c / cols) * 320}, 70%, ${(r + c) % 2 ? 62 : 78}%)`;
      ctx.fillRect(c * cell, r * ch, cell, ch);
      ctx.fillStyle = 'rgba(0,0,0,.75)';
      ctx.font = `600 ${Math.round(cell * 0.26)}px system-ui, sans-serif`;
      ctx.fillText(`${c},${r}`, c * cell + cell / 2, r * ch + ch / 2);
    }
  }
  ctx.strokeStyle = 'rgba(0,0,0,.35)';
  ctx.lineWidth = Math.max(1, w / 800);
  for (let c = 1; c < cols; c++) {
    ctx.beginPath();
    ctx.moveTo(c * cell, 0);
    ctx.lineTo(c * cell, h);
    ctx.stroke();
  }
  for (let r = 1; r < rows; r++) {
    ctx.beginPath();
    ctx.moveTo(0, r * ch);
    ctx.lineTo(w, r * ch);
    ctx.stroke();
  }
  // Círculo: si se ve ovalado, la zona está estirada.
  const rad = Math.min(w, h) * 0.3;
  ctx.strokeStyle = '#111';
  ctx.lineWidth = Math.max(3, w / 250);
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, rad, 0, Math.PI * 2);
  ctx.stroke();
  // Flecha "arriba".
  const ax = w / 2;
  const top = h * 0.5 - rad * 0.8;
  ctx.fillStyle = '#111';
  ctx.beginPath();
  ctx.moveTo(ax, top);
  ctx.lineTo(ax + rad * 0.28, top + rad * 0.36);
  ctx.lineTo(ax + rad * 0.1, top + rad * 0.36);
  ctx.lineTo(ax + rad * 0.1, top + rad * 0.95);
  ctx.lineTo(ax - rad * 0.1, top + rad * 0.95);
  ctx.lineTo(ax - rad * 0.1, top + rad * 0.36);
  ctx.lineTo(ax - rad * 0.28, top + rad * 0.36);
  ctx.closePath();
  ctx.fill();
  ctx.font = `800 ${Math.round(rad * 0.22)}px system-ui, sans-serif`;
  ctx.fillText('ARRIBA', ax, top + rad * 1.14);
  ctx.font = `700 ${Math.round(rad * 0.16)}px system-ui, sans-serif`;
  ctx.fillText(`${area.id} · ${area.width}×${area.height}`, ax, top + rad * 1.38);
  // Borde rojo: muestra el límite exacto de la zona imprimible.
  const bw = Math.max(6, w / 120);
  ctx.strokeStyle = '#e11d48';
  ctx.lineWidth = bw;
  ctx.strokeRect(bw / 2, bw / 2, w - bw, h - bw);
}

function makeArt(areas: PrintArea[], mode: string): Record<string, HTMLCanvasElement> {
  const out: Record<string, HTMLCanvasElement> = {};
  areas.forEach((area, i) => {
    const c = document.createElement('canvas');
    c.width = area.width;
    c.height = area.height;
    const ctx = c.getContext('2d');
    if (ctx) {
      if (mode === 'grid') drawGrid(ctx, c.width, c.height, area);
      else if (mode !== 'none') {
        // `art=demo:<id>` elige un arte puntual; si no, el que mejor calza
        // con la proporción de la zona (`art=demo-dark` / `demo-light` fijan el tono).
        const wanted = mode.startsWith('demo:') ? DEMO_ARTS.find((d) => d.id === mode.slice(5)) : undefined;
        const tone = mode === 'demo-dark' ? 'dark' : mode === 'demo-light' ? 'light' : undefined;
        const demo = wanted ?? (i === 0 ? pickDemoArt({ aspect: c.width / c.height, tone }) : DEMO_ARTS[i % DEMO_ARTS.length]);
        demo.draw(ctx, c.width, c.height);
      }
    }
    out[area.id] = c;
  });
  return out;
}

// ----------------------------------------------------------------- arranque ----

function parseOption(def: ProductDef, id: string, raw: string): OptionValue {
  const o = def.options.find((x) => x.id === id);
  if (o?.type === 'toggle') return raw === '1' || raw === 'true';
  if (o?.type === 'range') return Number(raw);
  return raw;
}

function start(): void {
  const stage = document.getElementById('stage');
  if (!stage) return;
  const q = new URLSearchParams(location.search);
  const productId = q.get('product') ?? '';
  const def = getProduct(productId) ?? (productId === 'geolab' ? GEOLAB : makeProbe(productId === 'probe-float'));
  if (productId && def.id !== productId) console.info(`[mk3d] "${productId}" no está en el registro; uso el producto de prueba.`);

  const options: Record<string, OptionValue> = {};
  for (const [k, v] of q) if (k.startsWith('opt.')) options[k.slice(4)] = parseOption(def, k.slice(4), v);

  const art = makeArt(resolvePrintAreas(def, options), q.get('art') ?? 'demo');
  const studio = createStudio({ host: stage });
  window.__studio = studio;
  const state = { def, products: PRODUCTS.map((p) => p.id), frames: 0, art };
  window.__mk3d = state;

  const num = (k: string) => (q.has(k) ? Number(q.get(k)) : null);
  const scene = q.get('scene');
  if (scene) studio.setScene(scene);
  const bg = q.get('bg');
  if (bg) {
    const parts = bg.split(',');
    const b: Backdrop = bg === 'transparent' ? { type: 'transparent' } : parts.length > 1 ? { type: 'gradient', from: parts[0], to: parts[1] } : { type: 'color', color: bg };
    studio.setBackdrop(b);
  }
  const shadow = num('shadow');
  if (shadow !== null) studio.setShadowStrength(shadow);
  const refl = num('refl');
  if (refl !== null) studio.setFloorReflection(refl);
  const exp = num('exp');
  if (exp !== null) studio.setExposure(exp);
  const light = num('light');
  if (light !== null) studio.setLightAngle(light);

  studio.setProduct(def, options, art);
  const fov = num('fov');
  if (fov !== null) studio.setFov(fov);

  const viewId = q.get('view');
  const rot = num('rot');
  const views = def.viewsFor?.({ ...Object.fromEntries(def.options.map((o) => [o.id, o.default])), ...options }) ?? def.views;
  const view = views.find((v) => v.id === viewId) ?? views[0];
  if (view && rot) {
    // Órbita de prueba: la misma vista girada alrededor de su objetivo.
    const t = new THREE.Vector3(...view.target);
    const p = new THREE.Vector3(...view.position).sub(t).applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(rot)).add(t);
    const free: CameraView = { ...view, id: `${view.id}@${rot}`, position: [p.x, p.y, p.z] };
    studio.setView(free, false);
  } else if (view && viewId) {
    studio.setView(view.id, false);
  }
  if (q.get('auto') === '1') studio.setAutoRotate(true);

  // "Listo" = ya hubo al menos un frame y pasaron 300 ms sin frames nuevos
  // (o 2 s en total, por si hay auto-rotación).
  let last = 0;
  const t0 = performance.now();
  studio.onFrame = () => {
    state.frames++;
    last = performance.now();
  };
  const poll = () => {
    const now = performance.now();
    if (state.frames > 0 && (now - last > 300 || now - t0 > 2000)) window.__mk3dReady = true;
    else setTimeout(poll, 50);
  };
  poll();
}

start();
