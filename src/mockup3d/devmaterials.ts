// Página de prueba del kit de materiales (dev/mk3d-materials.html). No se
// despliega: `vite build` sólo empaqueta index.html. Muestra una esfera y un
// paño ondulado por kind, con un arte de prueba impreso.
//
// Parámetros de URL: kind, finish, color, zoom, focus (sphere|cloth), art=0,
// tm (aces|agx|neutral|none), labels=0, scale (detailScale), flat=1 (paño
// sin ondas), px / py (paneo en metros), key / env / exp (luces).

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createMaterialKit, SURFACE_KINDS } from './materials';
import type { PrintableOpts, SurfaceKind } from './types';

const q = new URLSearchParams(location.search);
const onlyKind = q.get('kind') as SurfaceKind | null;
const finish = (q.get('finish') ?? undefined) as PrintableOpts['finish'];
const colorParam = q.get('color');
const color = colorParam ? (colorParam.startsWith('#') ? colorParam : `#${colorParam}`) : undefined;
const zoom = parseFloat(q.get('zoom') ?? '1') || 1;
const focus = q.get('focus');
const withArt = q.get('art') !== '0';
const scaleParam = q.get('scale') ? parseFloat(q.get('scale')!) : undefined;

/** Arte de prueba: logo con degradé, texto, un fundido a transparente, líneas
 *  finas y una barra a sangre en el borde (para ver que nada se repite ni se
 *  estira fuera de [0,1]²). */
function testArt(): HTMLCanvasElement {
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  // barras a sangre en los 4 bordes
  g.fillStyle = '#ff3b6b';
  g.fillRect(0, 0, S, 26);
  g.fillStyle = '#22d3ee';
  g.fillRect(0, S - 26, S, 26);
  g.fillStyle = '#ffd23f';
  g.fillRect(0, 0, 26, S);
  g.fillStyle = '#33ff88';
  g.fillRect(S - 26, 0, 26, S);
  // insignia con degradé
  const grad = g.createLinearGradient(160, 160, 860, 700);
  grad.addColorStop(0, '#ff5f6d');
  grad.addColorStop(0.5, '#ffc371');
  grad.addColorStop(1, '#2bd2ff');
  g.fillStyle = grad;
  g.beginPath();
  g.roundRect(150, 150, 724, 470, 90);
  g.fill();
  g.fillStyle = '#ffffff';
  g.font = '900 210px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('MK3D', S / 2, 360);
  g.fillStyle = '#10131a';
  g.font = '700 64px system-ui, sans-serif';
  g.fillText('ESTUDIO · 2026', S / 2, 530);
  // disco blanco y disco negro
  g.fillStyle = '#ffffff';
  g.beginPath();
  g.arc(250, 780, 90, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#000000';
  g.beginPath();
  g.arc(450, 780, 90, 0, Math.PI * 2);
  g.fill();
  // fundido a transparente
  const fade = g.createLinearGradient(560, 0, 900, 0);
  fade.addColorStop(0, 'rgba(120,80,255,1)');
  fade.addColorStop(1, 'rgba(120,80,255,0)');
  g.fillStyle = fade;
  g.fillRect(560, 690, 340, 180);
  // líneas finas
  g.strokeStyle = '#ffe9a8';
  g.lineWidth = 3;
  for (let i = 0; i < 6; i++) {
    g.beginPath();
    g.moveTo(150, 900 + i * 14);
    g.lineTo(874, 900 + i * 14);
    g.stroke();
  }
  return c;
}

/** Malla paramétrica con `uv` en metros y `artUv`. */
function paramGeometry(
  nu: number,
  nv: number,
  fn: (s: number, t: number) => { p: [number, number, number]; uv: [number, number]; art: [number, number]; n?: [number, number, number] },
): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const art: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const r = fn(i / nu, j / nv);
      pos.push(...r.p);
      uv.push(...r.uv);
      art.push(...r.art);
      if (r.n) nor.push(...r.n);
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i;
      const b = a + 1;
      const c = a + nu + 1;
      const d = c + 1;
      idx.push(a, b, d, a, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('artUv', new THREE.Float32BufferAttribute(art, 2));
  g.setIndex(idx);
  if (nor.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  else g.computeVertexNormals();
  return g;
}

const R = 0.1;
function sphereGeometry(): THREE.BufferGeometry {
  // costura atrás (lon = ±π); el arte ocupa ±48° al frente
  const span = (96 * Math.PI) / 180;
  return paramGeometry(96, 64, (s, t) => {
    const lon = (s - 0.5) * Math.PI * 2;
    const lat = (t - 0.5) * Math.PI;
    const x = Math.sin(lon) * Math.cos(lat);
    const y = Math.sin(lat);
    const z = Math.cos(lon) * Math.cos(lat);
    return {
      p: [x * R, y * R, z * R],
      n: [x, y, z],
      uv: [lon * R, lat * R],
      art: [lon / span + 0.5, lat / span + 0.5],
    };
  });
}

const CW = 0.24;
function clothGeometry(): THREE.BufferGeometry {
  return paramGeometry(110, 110, (s, t) => {
    const x = (s - 0.5) * CW;
    const y = (t - 0.5) * CW;
    const flat = q.get('flat') === '1' ? 0 : 1;
    const z0 = 0.011 * Math.sin(x * 42 + 0.6) + 0.007 * Math.sin(y * 58 + x * 24) + 0.004 * Math.sin((x - y) * 90);
    return { p: [x, y, z0 * flat], uv: [s * CW, t * CW], art: [(s - 0.14) / 0.72, (t - 0.14) / 0.72] };
  });
}

function main(): void {
  const host = document.getElementById('host')!;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const tm = q.get('tm') ?? 'aces';
  renderer.toneMapping =
    tm === 'agx'
      ? THREE.AgXToneMapping
      : tm === 'neutral'
        ? THREE.NeutralToneMapping
        : tm === 'none'
          ? THREE.NoToneMapping
          : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = parseFloat(q.get('exp') ?? '1');
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#23282a');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture;
  scene.environmentIntensity = parseFloat(q.get('env') ?? '0.55');

  const key = new THREE.DirectionalLight(0xfff4e6, parseFloat(q.get('key') ?? '1.7'));
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.002;
  key.shadow.radius = 5;
  scene.add(key, key.target);

  const kit = createMaterialKit({ anisotropy: renderer.capabilities.getMaxAnisotropy() });
  const artCanvas = testArt();
  const art = new THREE.CanvasTexture(artCanvas);
  art.colorSpace = THREE.SRGBColorSpace;
  art.anisotropy = renderer.capabilities.getMaxAnisotropy();
  art.userData.artAreaId = 'front';

  const kinds = onlyKind ? [onlyKind] : SURFACE_KINDS;
  const cols = onlyKind ? 1 : 4;
  const rows = Math.ceil(kinds.length / cols);
  const cellW = 0.56;
  const cellH = 0.3;
  const sphereGeo = sphereGeometry();
  const clothGeo = clothGeometry();
  const labels: { el: HTMLElement; at: THREE.Vector3 }[] = [];
  const mats: THREE.MeshPhysicalMaterial[] = [];

  kinds.forEach((kind, i) => {
    const cx = ((i % cols) - (cols - 1) / 2) * cellW;
    const cy = ((rows - 1) / 2 - Math.floor(i / cols)) * cellH;
    const make = (side: THREE.Side) => {
      const o = { color, finish, side, detailScale: scaleParam };
      const m = withArt ? kit.printable(kind, art, o) : kit.surface(kind, o);
      mats.push(m);
      return m;
    };
    const sphere = new THREE.Mesh(sphereGeo, make(THREE.FrontSide));
    sphere.position.set(cx - 0.135, cy, 0);
    sphere.rotation.y = -0.22;
    const cloth = new THREE.Mesh(clothGeo, make(THREE.DoubleSide));
    cloth.position.set(cx + 0.125, cy, 0);
    cloth.rotation.set(-0.32, -0.3, 0);
    for (const m of [sphere, cloth]) {
      m.castShadow = true;
      m.receiveShadow = true;
      scene.add(m);
    }
    if (q.get('labels') !== '0') {
      const el = document.createElement('div');
      el.className = 'mk-label';
      el.textContent = kind;
      document.body.appendChild(el);
      labels.push({ el, at: new THREE.Vector3(cx, cy - 0.118, 0.1) });
    }
  });

  // fondo de estudio: recibe la sombra y le da algo que refractar al vidrio
  const wall = new THREE.Mesh(
    new THREE.PlaneGeometry(6, 4),
    new THREE.MeshStandardMaterial({ color: '#3a4144', roughness: 0.95 }),
  );
  wall.position.z = -0.16;
  wall.receiveShadow = true;
  scene.add(wall);
  // franjas detrás: para leer transmisión y reflejos
  const stripes = new THREE.Group();
  for (let i = -9; i <= 9; i++) {
    const s = new THREE.Mesh(
      new THREE.PlaneGeometry(0.02, 4),
      new THREE.MeshStandardMaterial({ color: i % 2 ? '#4a5257' : '#30363a', roughness: 0.9 }),
    );
    s.position.set(i * 0.14 + 0.03, 0, -0.158);
    s.receiveShadow = true;
    stripes.add(s);
  }
  scene.add(stripes);

  const totalW = cols * cellW;
  const totalH = rows * cellH;
  const camera = new THREE.PerspectiveCamera(22, 1, 0.05, 50);
  let target = new THREE.Vector3(0, 0, 0);
  let frameW = totalW;
  let frameH = totalH;
  if (focus === 'sphere') {
    target = new THREE.Vector3(-0.135, 0, 0.05);
    frameW = frameH = 0.24;
  } else if (focus === 'cloth') {
    target = new THREE.Vector3(0.125, 0, 0);
    frameW = frameH = 0.27;
  }

  // paneo fino para inspeccionar bordes (metros)
  target.x += parseFloat(q.get('px') ?? '0');
  target.y += parseFloat(q.get('py') ?? '0');

  key.position.set(-1.6, 2.4, 2.6);
  key.target.position.set(0, 0, 0);
  const sc = key.shadow.camera;
  sc.left = -totalW / 2 - 0.2;
  sc.right = totalW / 2 + 0.2;
  sc.top = totalH / 2 + 0.2;
  sc.bottom = -totalH / 2 - 0.2;
  sc.near = 0.5;
  sc.far = 8;
  sc.updateProjectionMatrix();

  function layout(): void {
    const w = host.clientWidth;
    const h = host.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const tanV = Math.tan((camera.fov * Math.PI) / 360);
    const dist = Math.max(frameH / 2 / tanV, frameW / 2 / (tanV * camera.aspect)) * 1.08;
    camera.position.set(target.x, target.y, target.z + dist / zoom);
    camera.lookAt(target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    for (const l of labels) {
      const p = l.at.clone().project(camera);
      l.el.style.left = `${((p.x + 1) / 2) * w}px`;
      l.el.style.top = `${((1 - p.y) / 2) * h}px`;
    }
    renderer.render(scene, camera);
  }

  addEventListener('resize', layout);
  layout();
  // un segundo frame: el primero compila programas y sube texturas
  requestAnimationFrame(() => {
    layout();
    const w = window as unknown as Record<string, unknown>;
    w.__mk3d = { kit, mats, art, artCanvas, renderer, scene, camera, redraw: layout };
    w.__mk3dReady = true;
  });
}

main();
