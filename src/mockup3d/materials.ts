// Kit de materiales PBR del Estudio 3D.
//
// Cada `SurfaceKind` es un MeshPhysicalMaterial con mapas de detalle
// PROCEDURALES (normal / roughness / variación de color), generados una sola
// vez por kind, tileables y con mipmaps. Nada de assets binarios.
//
// `printable` agrega la impresión con `onBeforeCompile`: muestrea el arte con
// el atributo `artUv` y lo mezcla sobre el color base según el `finish`.

import * as THREE from 'three';
import type { MaterialKit, PrintableOpts, SurfaceKind, SurfaceOpts } from './types';

type Finish = NonNullable<PrintableOpts['finish']>;

// ------------------------------------------------------------- ruido ----

const N = 512; // lado de los mapas de detalle (px)
type Field = Float32Array; // N*N, fila 0 = v 0 (abajo), como DataTexture

function hash(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed + 1, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ruido de valor periódico: x,y en coords de tile [0,1); px,py = período de
 *  la grilla en cada eje (enteros), así el mapa empalma sin costura. */
function pnoise(x: number, y: number, px: number, py: number, seed: number): number {
  const fx = x * px;
  const fy = y * py;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  // quíntica: derivada continua, importa porque de acá salen normales
  const sx = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const sy = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  const xa = ((x0 % px) + px) % px;
  const ya = ((y0 % py) + py) % py;
  const xb = (xa + 1) % px;
  const yb = (ya + 1) % py;
  const a = hash(xa, ya, seed);
  const b = hash(xb, ya, seed);
  const c = hash(xa, yb, seed);
  const d = hash(xb, yb, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function fbm(x: number, y: number, px: number, py: number, oct: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    sum += amp * pnoise(x, y, px << o, py << o, seed + o * 17);
    norm += amp;
    amp *= 0.5;
  }
  return sum / norm;
}

function field(fn: (x: number, y: number) => number): Field {
  const f = new Float32Array(N * N);
  for (let j = 0; j < N; j++) {
    const y = j / N;
    for (let i = 0; i < N; i++) f[j * N + i] = fn(i / N, y);
  }
  return f;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ------------------------------------------------------------ tramas ----

/** Punto jersey: columnas (wales) de "V" apiladas. Cada mitad de columna es
 *  una pata de hilo inclinada; el surco entre columnas es el más profundo. */
function jersey(cols: number, rows: number, fuzz: number, seed: number): Field {
  return field((x, y) => {
    const u = x * cols + (pnoise(x, y, 7, 9, seed) - 0.5) * 0.22;
    const r = y * rows + (pnoise(x, y, 5, 6, seed + 3) - 0.5) * 0.3;
    const fu = u - Math.floor(u);
    const t = Math.abs(fu - 0.5) * 2;
    const s = fu < 0.5 ? fu * 2 : (fu - 0.5) * 2;
    // perfil redondo del hilo; el centro de la V queda menos hundido
    const cross = Math.pow(Math.sin(Math.PI * s), 0.65);
    const floor = 0.3 * (1 - t) * (1 - t);
    const along = 0.5 + 0.5 * Math.cos(2 * Math.PI * (r - t * 0.55));
    let h = Math.max(cross, floor) * (0.42 + 0.58 * Math.pow(along, 1.3));
    h += fuzz * (fbm(x, y, 96, 96, 2, seed + 9) - 0.5);
    return clamp01(h);
  });
}

/** Tafetán: urdimbre vertical y trama horizontal que se cruzan una arriba,
 *  una abajo. `n` par para que empalme. */
function weave(n: number, seed: number): { h: Field; tint: Field } {
  const tint = new Float32Array(N * N);
  const h = field((x, y) => {
    const u = x * n + (pnoise(x, y, 6, 5, seed) - 0.5) * 0.16;
    const v = y * n + (pnoise(x, y, 5, 6, seed + 1) - 0.5) * 0.16;
    const iu = Math.floor(u);
    const iv = Math.floor(v);
    const fu = u - iu;
    const fv = v - iv;
    const cu = ((iu % n) + n) % n;
    const cv = ((iv % n) + n) % n;
    // grosor irregular por hilo (lo que le da carácter a la lona)
    const aw = 0.9 + 0.2 * hash(cu, 11, seed);
    const af = 0.9 + 0.2 * hash(cv, 23, seed);
    const pw = Math.pow(Math.sin(Math.PI * fu), 0.7) * aw;
    const pf = Math.pow(Math.sin(Math.PI * fv), 0.7) * af;
    const ww = 0.5 + 0.5 * Math.cos(Math.PI * (v - 0.5 + iu));
    const wf = 0.5 - 0.5 * Math.cos(Math.PI * (u - 0.5 + iv));
    const hw = pw * (0.18 + 0.82 * ww);
    const hf = pf * (0.18 + 0.82 * wf);
    const top = hw > hf;
    const fib = (fbm(x, y, 128, 128, 2, seed + 5) - 0.5) * 0.12;
    const idx = Math.min(N - 1, Math.round(y * N)) * N + Math.min(N - 1, Math.round(x * N));
    tint[idx] = top ? hash(cu, 3, seed + 2) : hash(cv, 7, seed + 2);
    return clamp01(Math.max(hw, hf) + fib);
  });
  return { h, tint };
}

/** Fibras sueltas dibujadas en canvas (papel, kraft). Se repite el trazo en
 *  los 9 tiles vecinos para que empalme. Devuelve 0..1 con 0.5 = neutro. */
function fibers(count: number, len: number, width: number, seed: number): Field {
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = 'rgb(128,128,128)';
  ctx.fillRect(0, 0, N, N);
  const rnd = mulberry(seed);
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const x = rnd() * N;
    const y = rnd() * N;
    const a = rnd() * Math.PI * 2;
    const l = len * (0.4 + rnd() * 0.9);
    const bend = (rnd() - 0.5) * 1.2;
    const light = rnd() > 0.45;
    ctx.strokeStyle = light ? `rgba(255,255,255,${0.1 + rnd() * 0.25})` : `rgba(0,0,0,${0.1 + rnd() * 0.3})`;
    ctx.lineWidth = width * (0.5 + rnd());
    const dx = Math.cos(a) * l;
    const dy = Math.sin(a) * l;
    const mx = x + dx / 2 - dy * bend * 0.3;
    const my = y + dy / 2 + dx * bend * 0.3;
    for (let oy = -N; oy <= N; oy += N) {
      for (let ox = -N; ox <= N; ox += N) {
        if (x + ox < -len * 2 || x + ox > N + len * 2 || y + oy < -len * 2 || y + oy > N + len * 2) continue;
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.quadraticCurveTo(mx + ox, my + oy, x + dx + ox, y + dy + oy);
        ctx.stroke();
      }
    }
  }
  const d = ctx.getImageData(0, 0, N, N).data;
  const f = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) f[i] = d[i * 4] / 255;
  return f;
}

// --------------------------------------------------- mapas → texturas ----

interface Baked {
  height?: Field;
  /** Altura del relieve en px de textura (pendiente = dH/dpx · bump). */
  bump?: number;
  /** Multiplicador de roughness (0..1), va al canal G. */
  rough?: Field;
  /** Multiplicador de color: gris (N²) o RGB (3·N²), en sRGB. */
  albedo?: Float32Array;
  /** Período de la trama en texels (tejidos regulares): ver `mipChain`. */
  fadePeriod?: number;
}

interface DetailMaps {
  normal: THREE.DataTexture | null;
  rough: THREE.DataTexture | null;
  albedo: THREE.DataTexture | null;
}

type MipMode = 'normal' | 'color';

/** Cadena de mipmaps hecha a mano. Los que genera la GPU son un promedio de
 *  2×2: dejan pasar la trama cuando su período cae cerca de 2–3 texels y a
 *  media distancia el tejido bate contra la grilla de píxeles (moiré, damero).
 *  Acá cada nivel se filtra con un binomial de 4 taps y, si el kind declara
 *  el período de su trama (`fadePeriod`, en texels del nivel 0), el relieve
 *  se apaga a medida que deja de poder resolverse: de lejos la tela queda
 *  lisa en vez de inventar un patrón. */
function mipChain(
  base: Uint8Array<ArrayBuffer>,
  mode: MipMode,
  fadePeriod: number | undefined,
): { data: Uint8Array<ArrayBuffer>; width: number; height: number }[] {
  // nivel de trabajo en float, 3 canales (normal: vector; color: sRGB 0..1)
  let size = N;
  let cur = new Float32Array(N * N * 3);
  for (let i = 0; i < N * N; i++) {
    for (let c = 0; c < 3; c++) {
      const v = base[i * 4 + c] / 255;
      cur[i * 3 + c] = mode === 'normal' ? v * 2 - 1 : v;
    }
  }
  const mean = [0, 0, 0];
  if (mode === 'color') {
    for (let i = 0; i < N * N; i++) for (let c = 0; c < 3; c++) mean[c] += cur[i * 3 + c];
    for (let c = 0; c < 3; c++) mean[c] /= N * N;
  }
  const out = [{ data: base, width: N, height: N }];
  const K = [0.125, 0.375, 0.375, 0.125];
  for (let level = 1; size > 1; level++) {
    const half = size >> 1;
    // separable: primero en x, después en y, con wrap (el mapa es tileable)
    const tmp = new Float32Array(half * size * 3);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < half; i++) {
        for (let c = 0; c < 3; c++) {
          let a = 0;
          for (let k = 0; k < 4; k++) a += K[k] * cur[(j * size + ((2 * i - 1 + k + size) % size)) * 3 + c];
          tmp[(j * half + i) * 3 + c] = a;
        }
      }
    }
    const next = new Float32Array(half * half * 3);
    for (let j = 0; j < half; j++) {
      for (let i = 0; i < half; i++) {
        for (let c = 0; c < 3; c++) {
          let a = 0;
          for (let k = 0; k < 4; k++) a += K[k] * tmp[(((2 * j - 1 + k + size) % size) * half + i) * 3 + c];
          next[(j * half + i) * 3 + c] = a;
        }
      }
    }
    cur = next;
    size = half;

    // texels de este nivel por período de la trama: debajo de ~2 no hay señal, sólo alias
    let fade = 1;
    if (fadePeriod) {
      const t = clamp01((fadePeriod / (1 << level) - FADE_LO) / (FADE_HI - FADE_LO));
      fade = t * t * (3 - 2 * t);
    }
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const o = i * 4;
      if (mode === 'normal') {
        const x = cur[i * 3] * fade;
        const y = cur[i * 3 + 1] * fade;
        const z = Math.max(cur[i * 3 + 2], 1e-3);
        const inv = 1 / Math.sqrt(x * x + y * y + z * z);
        data[o] = Math.round((x * inv * 0.5 + 0.5) * 255);
        data[o + 1] = Math.round((y * inv * 0.5 + 0.5) * 255);
        data[o + 2] = Math.round((z * inv * 0.5 + 0.5) * 255);
      } else {
        for (let c = 0; c < 3; c++) {
          data[o + c] = Math.round(clamp01(mean[c] + (cur[i * 3 + c] - mean[c]) * fade) * 255);
        }
      }
      data[o + 3] = 255;
    }
    out.push({ data, width: size, height: size });
  }
  return out;
}

// Rango (texels por período) en el que la trama se funde hacia liso.
const FADE_LO = 2.2;
const FADE_HI = 5.5;
const WEAVE_ANISO = 2;

function dataTexture(
  data: Uint8Array<ArrayBuffer>,
  srgb: boolean,
  anisotropy: number,
  mode: MipMode,
  fadePeriod?: number,
): THREE.DataTexture {
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  // three sube `mipmaps` tal cual (nivel 0 incluido) y no llama a generateMipmap
  t.mipmaps = mipChain(data, mode, fadePeriod) as unknown as THREE.DataTexture['mipmaps'];
  t.generateMipmaps = false;
  // En una trama periódica la anisotropía elige un mip más nítido de lo que
  // el eje comprimido resuelve y, donde el UV está estirado (costados de una
  // prenda), reaparece el moiré: ahí se la limita.
  t.anisotropy = fadePeriod ? Math.min(anisotropy, WEAVE_ANISO) : anisotropy;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
}

function normalFromHeight(h: Field, bump: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    const jm = ((j - 1 + N) % N) * N;
    const jp = ((j + 1) % N) * N;
    const j0 = j * N;
    for (let i = 0; i < N; i++) {
      const im = (i - 1 + N) % N;
      const ip = (i + 1) % N;
      // Sobel con wrap: menos ruido de 1 px que la diferencia central sola
      const dx =
        (h[jm + ip] + 2 * h[j0 + ip] + h[jp + ip] - h[jm + im] - 2 * h[j0 + im] - h[jp + im]) * 0.125 * bump;
      const dy =
        (h[jp + im] + 2 * h[jp + i] + h[jp + ip] - h[jm + im] - 2 * h[jm + i] - h[jm + ip]) * 0.125 * bump;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const o = (j0 + i) * 4;
      // fila creciente = v creciente → convención OpenGL (+Y), la de three
      out[o] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}

function grayToBytes(f: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(N * N * 4);
  const rgb = f.length === N * N * 3;
  for (let i = 0; i < N * N; i++) {
    const o = i * 4;
    if (rgb) {
      out[o] = Math.round(clamp01(f[i * 3]) * 255);
      out[o + 1] = Math.round(clamp01(f[i * 3 + 1]) * 255);
      out[o + 2] = Math.round(clamp01(f[i * 3 + 2]) * 255);
    } else {
      out[o] = out[o + 1] = out[o + 2] = Math.round(clamp01(f[i]) * 255);
    }
    out[o + 3] = 255;
  }
  return out;
}

/** Oclusión barata a partir de la altura: los valles de la trama quedan
 *  apenas más oscuros, así el tejido se lee aun con luz plana. */
function aoFromHeight(h: Field, amount: number, gamma = 1.5): Float32Array {
  const a = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) a[i] = 1 - amount * Math.pow(1 - h[i], gamma);
  return a;
}

// ------------------------------------------------------------- kinds ----

interface KindSpec {
  color: string;
  roughness: number;
  metalness: number;
  /** Repeticiones del tile por metro de UV. */
  detailScale: number;
  normalScale: number;
  /** Parámetros físicos extra (sheen, clearcoat, transmisión…). */
  extra?: Partial<THREE.MeshPhysicalMaterialParameters>;
  /** Sheen que acompaña al color base (telas): [mezcla hacia blanco, ganancia]. */
  sheenTint?: [number, number];
  /** Tela: con colores oscuros levanta un velo de pelusa (ver `applyColor`). */
  textile?: boolean;
  /** Finish por defecto al imprimir. */
  finish?: Finish;
  bake?: () => Baked;
}

const SPECS: Record<SurfaceKind, KindSpec> = {
  cotton: {
    color: '#f2f0ea',
    roughness: 0.96,
    metalness: 0,
    detailScale: 26, // 20 columnas por tile → puntos de ~2 mm: se ven recién de cerca
    normalScale: 1,
    extra: { sheen: 0.55, sheenRoughness: 0.72, specularIntensity: 0.35 },
    sheenTint: [0.45, 0.55],
    textile: true,
    bake: () => {
      const h = jersey(20, 26, 0.1, 11);
      return { height: h, bump: 3.4, albedo: aoFromHeight(h, 0.3), fadePeriod: N / 20 };
    },
  },
  fleece: {
    color: '#e7e4dc',
    roughness: 1,
    metalness: 0,
    detailScale: 18,
    normalScale: 1,
    extra: { sheen: 1, sheenRoughness: 0.9, specularIntensity: 0.25 },
    sheenTint: [0.5, 0.6],
    textile: true,
    bake: () => {
      const j = jersey(14, 18, 0.12, 21);
      // pelusa: tapa parcialmente el punto y lo hace mullido
      const h = field((x, y) => {
        const i = Math.round(y * N) * N + Math.round(x * N);
        const fuzz = fbm(x, y, 36, 36, 3, 77);
        return clamp01(0.58 * j[i] + 0.42 * fuzz);
      });
      // Sin ondas de baja frecuencia: un "mullido" de 5 ciclos por tile se
      // repetía cada tile y de lejos se leía como un damero de manchas.
      return { height: h, bump: 4.2, albedo: aoFromHeight(h, 0.3, 1.2), fadePeriod: N / 14 };
    },
  },
  canvas: {
    color: '#e5dcc8',
    roughness: 0.95,
    metalness: 0,
    detailScale: 26,
    normalScale: 1,
    extra: { sheen: 0.25, sheenRoughness: 0.8, specularIntensity: 0.35 },
    sheenTint: [0.4, 0.5],
    textile: true,
    bake: () => {
      const { h, tint } = weave(22, 31);
      const a = aoFromHeight(h, 0.42, 1.3);
      // cada hilo toma la tintura un poco distinto
      for (let i = 0; i < a.length; i++) a[i] *= 0.965 + 0.035 * tint[i];
      return { height: h, bump: 4.4, albedo: a, fadePeriod: N / 22 };
    },
  },
  neoprene: {
    color: '#1c1d21',
    roughness: 0.92,
    metalness: 0,
    detailScale: 34,
    normalScale: 0.8,
    extra: { sheen: 0.35, sheenRoughness: 0.6, specularIntensity: 0.4 },
    sheenTint: [0.35, 0.5],
    bake: () => {
      const h = jersey(34, 44, 0.06, 41);
      return { height: h, bump: 1.7, albedo: aoFromHeight(h, 0.16), fadePeriod: N / 34 };
    },
  },
  ceramic: {
    color: '#f6f4ee',
    roughness: 0.3,
    metalness: 0,
    detailScale: 7,
    normalScale: 1,
    extra: { clearcoat: 1, clearcoatRoughness: 0.035 },
    // micro ondulación del esmalte: sólo se nota en cómo se deforman los reflejos
    bake: () => ({ height: field((x, y) => fbm(x, y, 4, 4, 2, 51)), bump: 4 }),
  },
  'glossy-paper': {
    color: '#fbfbf8',
    roughness: 0.24,
    metalness: 0,
    detailScale: 9,
    normalScale: 1,
    extra: { clearcoat: 0.45, clearcoatRoughness: 0.12 },
    finish: 'ink',
    bake: () => ({ height: field((x, y) => fbm(x, y, 7, 7, 2, 61)), bump: 1.3 }),
  },
  'matte-paper': {
    color: '#f5f2ea',
    roughness: 0.92,
    metalness: 0,
    detailScale: 10,
    normalScale: 1,
    extra: { specularIntensity: 0.5 },
    bake: () => {
      const fb = fibers(900, 26, 1.1, 71);
      const h = field((x, y) => {
        const i = Math.round(y * N) * N + Math.round(x * N);
        return clamp01(0.6 * fbm(x, y, 56, 56, 3, 72) + 0.4 * fb[i]);
      });
      const a = new Float32Array(N * N);
      const r = new Float32Array(N * N);
      for (let i = 0; i < a.length; i++) {
        a[i] = 0.965 + 0.035 * h[i];
        r[i] = 0.9 + 0.1 * h[i];
      }
      return { height: h, bump: 0.9, albedo: a, rough: r };
    },
  },
  cardboard: {
    color: '#b88e62',
    roughness: 0.93,
    metalness: 0,
    detailScale: 7,
    normalScale: 1,
    extra: { specularIntensity: 0.45 },
    bake: () => {
      const fb = fibers(3600, 22, 1.1, 81);
      const h = new Float32Array(N * N);
      const a = new Float32Array(N * N * 3);
      const r = new Float32Array(N * N);
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const x = i / N;
          const y = j / N;
          const k = j * N + i;
          const grain = fbm(x, y, 64, 64, 3, 82);
          const mottle = fbm(x, y, 4, 4, 3, 83);
          // fibras apenas peinadas en una dirección (sentido de máquina)
          const streak = pnoise(x, y, 6, 150, 84);
          const f = fb[k] - 0.5;
          h[k] = clamp01(0.5 + 0.9 * f + 0.35 * (grain - 0.5) + 0.12 * (streak - 0.5));
          const v = 1 - 0.16 * (1 - mottle) + 0.24 * f + 0.07 * (grain - 0.5) - 0.06 * streak;
          // las fibras oscuras tiran al marrón, las claras al paja
          a[k * 3] = v;
          a[k * 3 + 1] = v * (0.985 + 0.05 * f);
          a[k * 3 + 2] = v * (0.96 + 0.16 * f);
          r[k] = 0.86 + 0.14 * grain;
        }
      }
      return { height: h, bump: 1.6, albedo: a, rough: r };
    },
  },
  plastic: {
    color: '#eceded',
    roughness: 0.3,
    metalness: 0,
    detailScale: 9,
    normalScale: 1,
    extra: { clearcoat: 0.8, clearcoatRoughness: 0.05 },
    // piel de naranja de inyección, casi imperceptible
    bake: () => ({ height: field((x, y) => fbm(x, y, 12, 12, 2, 91)), bump: 0.9 }),
  },
  'soft-plastic': {
    color: '#e3e1dc',
    roughness: 0.62,
    metalness: 0,
    detailScale: 14,
    normalScale: 1,
    extra: { sheen: 0.3, sheenRoughness: 0.5, specularIntensity: 0.6 },
    sheenTint: [0.6, 0.6],
    bake: () => {
      const h = field((x, y) => fbm(x, y, 110, 110, 2, 101));
      const r = new Float32Array(N * N);
      for (let i = 0; i < r.length; i++) r[i] = 0.88 + 0.12 * h[i];
      return { height: h, bump: 0.55, rough: r };
    },
  },
  rubber: {
    color: '#1d1d1f',
    roughness: 0.86,
    metalness: 0,
    detailScale: 16,
    normalScale: 1,
    extra: { specularIntensity: 0.7 },
    bake: () => {
      const h = field((x, y) => 0.7 * fbm(x, y, 80, 80, 2, 111) + 0.3 * fbm(x, y, 9, 9, 2, 112));
      const r = new Float32Array(N * N);
      for (let i = 0; i < r.length; i++) r[i] = 0.82 + 0.18 * h[i];
      return { height: h, bump: 1.5, rough: r };
    },
  },
  metal: {
    color: '#b7bcc4',
    roughness: 0.46,
    metalness: 0.92,
    detailScale: 8,
    normalScale: 1,
    extra: { anisotropy: 0.55 },
    bake: () => {
      // cepillado: varía rápido en v y casi nada en u
      const h = field(
        (x, y) =>
          0.5 * pnoise(x, y, 3, 200, 121) + 0.3 * pnoise(x, y, 5, 97, 122) + 0.2 * pnoise(x, y, 2, 256, 123),
      );
      const r = new Float32Array(N * N);
      for (let i = 0; i < r.length; i++) r[i] = 0.72 + 0.28 * h[i];
      return { height: h, bump: 0.5, rough: r };
    },
  },
  chrome: { color: '#f3f4f6', roughness: 0.045, metalness: 1, detailScale: 1, normalScale: 1 },
  glass: {
    color: '#ffffff',
    roughness: 0.03,
    metalness: 0,
    detailScale: 1,
    normalScale: 1,
    extra: { transmission: 1, ior: 1.5, thickness: 0.004, attenuationDistance: 0.25 },
  },
  screen: {
    color: '#040506',
    roughness: 0.12,
    metalness: 0,
    detailScale: 1,
    normalScale: 1,
    extra: { clearcoat: 1, clearcoatRoughness: 0.03 },
    finish: 'emissive',
  },
  wood: {
    color: '#c9a273',
    roughness: 0.6,
    metalness: 0,
    detailScale: 3.5,
    normalScale: 1,
    extra: { clearcoat: 0.12, clearcoatRoughness: 0.35 },
    bake: () => {
      const h = new Float32Array(N * N);
      const a = new Float32Array(N * N * 3);
      const r = new Float32Array(N * N);
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const x = i / N;
          const y = j / N;
          const k = j * N + i;
          // veta a lo largo de v: líneas finas casi rectas que el ruido lento
          // abre y junta, más bandas anchas de tono y poros cortos
          const p = 24 * x + 1.6 * fbm(x, y, 2, 1, 3, 131) + 0.1 * fbm(x, y, 8, 2, 2, 135);
          const ip = Math.floor(p);
          const saw = p - ip;
          const strength = 0.25 + 0.75 * hash(((ip % 24) + 24) % 24, 5, 136);
          const line = 0.5 - 0.5 * Math.cos(2 * Math.PI * Math.pow(saw, 1.6)); // asimétrica, sin corte
          const late = line * line * strength;
          const band = fbm(x, y, 3, 1, 2, 137);
          const fibre = pnoise(x, y, 256, 6, 132);
          const poreN = pnoise(x, y, 240, 14, 133);
          const pore = poreN > 0.7 ? (poreN - 0.7) / 0.3 : 0;
          const v = 1 - 0.2 * late - 0.05 * fibre - 0.16 * pore - 0.16 * (1 - band);
          a[k * 3] = v;
          a[k * 3 + 1] = v * (1 - 0.06 * late - 0.03 * (1 - band));
          a[k * 3 + 2] = v * (1 - 0.16 * late - 0.08 * (1 - band));
          h[k] = clamp01(1 - 0.25 * late - 0.2 * fibre - 0.8 * pore);
          r[k] = 0.8 + 0.2 * late;
        }
      }
      return { height: h, bump: 0.9, albedo: a, rough: r };
    },
  },
};

// Telas oscuras (luminancia lineal): por debajo de DARK_LO el ajuste es total.
const DARK_LO = 0.015;
const DARK_HI = 0.16;
const DARK_VEIL = 0.009; // velo de pelusa que se suma al albedo
const DARK_SPEC = 1; // specularIntensity
const DARK_SMOOTH = 0.2; // baja la roughness: brillo ancho en los pliegues
const DARK_SHEEN_ROUGH = 0.55;

// --------------------------------------------------------- impresión ----

/** Constantes GLSL por finish. */
const FINISH: Record<
  Finish,
  { detail: number; flatten: number; sheenKill: number; demetal: number; rough: string; gloss: number; emissive: number }
> = {
  // tinta: toma el relieve y deja ver la trama/veta a través
  ink: { detail: 0.85, flatten: 0, sheenKill: 0.65, demetal: 0.85, rough: '', gloss: 0, emissive: 0 },
  // vinilo: film apenas más liso y satinado
  vinyl: {
    detail: 0.25,
    flatten: 0.62,
    sheenKill: 0.9,
    demetal: 1,
    rough: 'roughnessFactor = mix( roughnessFactor, clamp( roughnessFactor, 0.28, 0.44 ), mkArt.a );',
    gloss: 0,
    emissive: 0,
  },
  // laminado: barniz liso arriba de la tinta
  gloss: {
    detail: 0.1,
    flatten: 0.85,
    sheenKill: 1,
    demetal: 1,
    rough: 'roughnessFactor = mix( roughnessFactor, min( roughnessFactor, 0.36 ), mkArt.a );',
    gloss: 1,
    emissive: 0,
  },
  // pantalla: el panel es negro y la imagen es luz
  emissive: { detail: 0, flatten: 0, sheenKill: 1, demetal: 1, rough: '', gloss: 0, emissive: 1 },
};

/** Luminancia de un blanco de pantalla. Con ACES/AgX/Neutral queda luminoso
 *  sin clipear ni lavar los colores del arte. */
const SCREEN_NITS = 1.15;

const f = (n: number) => n.toFixed(3);

function patch(src: string, anchor: string, replacement: string): string {
  if (!src.includes(anchor)) {
    console.warn(`[mk3d/materials] no se encontró "${anchor}" en el shader de three; la impresión puede no verse.`);
    return src;
  }
  return src.replace(anchor, replacement);
}

/** Copia del arte para la GPU. El lienzo 2D guarda alfa premultiplicado; si
 *  se sube "recto" y se filtra, los bordes del arte salen con un halo oscuro
 *  (el RGB de los texels transparentes es negro). Subiéndolo premultiplicado
 *  y sin decodificar sRGB el filtrado es el mismo que hace el navegador al
 *  componer un canvas, y el shader des-premultiplica y linealiza. Tiene su
 *  propio `Source` para no pisarse con la textura original si alguien más la
 *  usa (three comparte la versión por Source). */
interface ArtProxy {
  tex: THREE.Texture;
  seen: number;
  refs: number;
  straight: boolean;
  onDispose: () => void;
}

export function createMaterialKit(opts: { anisotropy?: number } = {}): MaterialKit {
  const anisotropy = opts.anisotropy ?? 8;
  const baked = new Map<SurfaceKind, DetailMaps>();
  const scaled = new Map<string, DetailMaps>();
  const proxies = new Map<THREE.Texture, ArtProxy>();

  function detailBase(kind: SurfaceKind): DetailMaps {
    let m = baked.get(kind);
    if (m) return m;
    const b = SPECS[kind].bake?.() ?? {};
    m = {
      normal: b.height
        ? dataTexture(normalFromHeight(b.height, b.bump ?? 1), false, anisotropy, 'normal', b.fadePeriod)
        : null,
      rough: b.rough ? dataTexture(grayToBytes(b.rough), false, anisotropy, 'color', b.fadePeriod) : null,
      albedo: b.albedo ? dataTexture(grayToBytes(b.albedo), true, anisotropy, 'color', b.fadePeriod) : null,
    };
    baked.set(kind, m);
    return m;
  }

  /** Mapas con el `repeat` de esa escala. Los clones comparten la imagen (y
   *  la textura de GPU) con la base; sólo cambia la matriz de UV. */
  function detail(kind: SurfaceKind, scale: number): DetailMaps {
    const base = detailBase(kind);
    const key = `${kind}|${scale}`;
    let m = scaled.get(key);
    if (m) return m;
    const rep = (t: THREE.DataTexture | null) => {
      if (!t) return null;
      const c = t.clone();
      c.repeat.set(scale, scale);
      c.needsUpdate = true;
      return c;
    };
    m = { normal: rep(base.normal), rough: rep(base.rough), albedo: rep(base.albedo) };
    scaled.set(key, m);
    return m;
  }

  const tmpColor = new THREE.Color();

  function applyColor(mat: THREE.MeshPhysicalMaterial, kind: SurfaceKind, color: string | number): void {
    mat.color.set(color);
    const spec = SPECS[kind];
    if (spec.sheenTint) {
      // el sheen de una tela es su propia pelusa: acompaña al color
      const [toWhite, gain] = spec.sheenTint;
      mat.sheenColor.copy(mat.color).lerp(tmpColor.setRGB(1, 1, 1), toWhite).multiplyScalar(gain);
    }
    if (spec.textile) {
      // Una tela negra no es un agujero negro: la pelusa de la superficie
      // devuelve luz gris (un negro textil real ronda 3–4 % de reflectancia) y
      // los pliegues se leen por un brillo ancho y apagado. Con el albedo del
      // swatch tal cual (~1 %) el difuso no deja energía y la prenda sale como
      // una silueta plana. `k` vale 1 en negro y 0 de los tonos medios para arriba.
      const c = mat.color;
      const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      const t = clamp01((lum - DARK_LO) / (DARK_HI - DARK_LO));
      const k = 1 - t * t * (3 - 2 * t);
      const base = mat.userData.mk3dBase as { roughness: number; sheen: number; spec: number; sheenRough: number };
      c.r += k * DARK_VEIL * (1 - c.r);
      c.g += k * DARK_VEIL * (1 - c.g);
      c.b += k * DARK_VEIL * (1 - c.b);
      mat.sheen = base.sheen + (1 - base.sheen) * k;
      mat.sheenRoughness = base.sheenRough + (DARK_SHEEN_ROUGH - base.sheenRough) * k;
      mat.specularIntensity = base.spec + (DARK_SPEC - base.spec) * k;
      mat.roughness = base.roughness * (1 - k * DARK_SMOOTH);
    }
    if (kind === 'glass') mat.attenuationColor.copy(mat.color);
  }

  function surface(kind: SurfaceKind, o: SurfaceOpts = {}): THREE.MeshPhysicalMaterial {
    const spec = SPECS[kind];
    const maps = detail(kind, o.detailScale ?? spec.detailScale);
    const mat = new THREE.MeshPhysicalMaterial({
      roughness: o.roughness ?? spec.roughness,
      metalness: o.metalness ?? spec.metalness,
      side: o.side ?? THREE.FrontSide,
      ...spec.extra,
    });
    if (maps.normal) {
      mat.normalMap = maps.normal;
      mat.normalScale.setScalar(spec.normalScale);
    }
    if (maps.rough) mat.roughnessMap = maps.rough;
    if (maps.albedo) mat.map = maps.albedo;
    mat.name = `mk3d:${kind}`;
    mat.userData.mk3dKind = kind;
    // valores "de fábrica" del material: `applyColor` los modula según el color
    mat.userData.mk3dBase = {
      roughness: mat.roughness,
      sheen: mat.sheen,
      spec: mat.specularIntensity,
      sheenRough: mat.sheenRoughness,
    };
    applyColor(mat, kind, o.color ?? spec.color);
    return mat;
  }

  function acquireProxy(art: THREE.Texture): ArtProxy {
    let p = proxies.get(art);
    if (p) {
      p.refs++;
      return p;
    }
    const img = art.image as { data?: unknown } | null;
    // DataTexture / sin imagen DOM: el premultiplicado al subir no aplica
    const straight = !img || img.data !== undefined;
    let tex = art;
    if (!straight) {
      tex = new THREE.Texture(art.image as TexImageSource);
      tex.flipY = art.flipY;
      tex.magFilter = art.magFilter;
      tex.minFilter = art.minFilter;
      tex.generateMipmaps = art.generateMipmaps;
      tex.anisotropy = art.anisotropy || anisotropy;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.premultiplyAlpha = true;
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
    }
    const onDispose = () => dropProxy(art);
    art.addEventListener('dispose', onDispose);
    p = { tex, seen: art.version, refs: 1, straight, onDispose };
    proxies.set(art, p);
    return p;
  }

  function dropProxy(art: THREE.Texture): void {
    const p = proxies.get(art);
    if (!p) return;
    art.removeEventListener('dispose', p.onDispose);
    if (p.tex !== art) p.tex.dispose();
    proxies.delete(art);
  }

  function printable(kind: SurfaceKind, art: THREE.Texture, o: PrintableOpts = {}): THREE.MeshPhysicalMaterial {
    const spec = SPECS[kind];
    const finish: Finish = o.finish ?? spec.finish ?? 'ink';
    const fin = FINISH[finish];
    const mat = surface(kind, o);
    const proxy = acquireProxy(art);

    if (fin.gloss > 0 && mat.clearcoat <= 0) {
      // hace falta el lóbulo de clearcoat compilado; el shader lo prende sólo donde hay tinta
      mat.clearcoat = 1e-4;
      mat.clearcoatRoughness = 0.07;
    }

    mat.userData.artAreaId = art.userData.artAreaId;
    mat.userData.mk3dFinish = finish;
    mat.userData.mk3dArt = art;

    // `invalidateArt` del motor marca la textura ORIGINAL; acá se propaga a la copia
    mat.onBeforeRender = () => {
      if (proxy.tex === art) return;
      if (proxy.tex.image !== art.image) {
        proxy.tex.image = art.image;
        proxy.seen = -1;
      }
      if (proxy.seen !== art.version) {
        proxy.seen = art.version;
        proxy.tex.needsUpdate = true;
      }
    };

    mat.customProgramCacheKey = () => `mk3d-print:${finish}:${proxy.straight ? 's' : 'p'}`;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.mkArtMap = { value: proxy.tex };

      shader.vertexShader = patch(
        shader.vertexShader,
        '#include <uv_pars_vertex>',
        '#include <uv_pars_vertex>\nattribute vec2 artUv;\nvarying vec2 vArtUv;',
      );
      shader.vertexShader = patch(shader.vertexShader, '#include <uv_vertex>', '#include <uv_vertex>\nvArtUv = artUv;');

      let fs = shader.fragmentShader;
      fs = patch(
        fs,
        '#include <uv_pars_fragment>',
        '#include <uv_pars_fragment>\nuniform sampler2D mkArtMap;\nvarying vec2 vArtUv;',
      );

      const decode = proxy.straight
        ? 'mkArt = vec4( mkP.rgb, mkP.a * mkMask );'
        : 'mkArt = vec4( sRGBTransferEOTF( vec4( clamp( mkP.rgb / max( mkP.a, 1e-4 ), 0.0, 1.0 ), 1.0 ) ).rgb, mkP.a * mkMask );';
      const base =
        fin.emissive > 0
          ? 'diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.004 ), mkArt.a );'
          : `diffuseColor.rgb = mix( diffuseColor.rgb, mkArt.rgb * mix( vec3( 1.0 ), mkDetail, ${f(fin.detail)} ), mkArt.a );`;
      fs = patch(
        fs,
        '#include <map_fragment>',
        `#include <map_fragment>
	vec4 mkArt;
	{
		// zona imprimible = [0,1]²; el borde se funde en el último píxel de pantalla
		vec2 mkFw = max( fwidth( vArtUv ), vec2( 1e-6 ) );
		vec2 mkE = clamp( ( 0.5 - abs( vArtUv - 0.5 ) ) / mkFw, 0.0, 1.0 );
		// en una costura donde artUv salta, fwidth explota: ahí no se imprime
		float mkMask = mkE.x * mkE.y * ( 1.0 - smoothstep( 0.35, 0.7, max( mkFw.x, mkFw.y ) ) );
		vec4 mkP = texture2D( mkArtMap, vArtUv );
		${decode}
		#ifdef USE_MAP
			vec3 mkDetail = texture2D( map, vMapUv ).rgb;
		#else
			vec3 mkDetail = vec3( 1.0 );
		#endif
		${base}
	}`,
      );
      if (fin.rough) {
        fs = patch(fs, '#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n\t${fin.rough}`);
      }
      // la tinta es dieléctrica aunque el soporte sea metal
      fs = patch(
        fs,
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>\n\tmetalnessFactor *= 1.0 - mkArt.a * ${f(fin.demetal)};`,
      );
      if (fin.flatten > 0) {
        fs = patch(
          fs,
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>\n\tnormal = normalize( mix( normal, nonPerturbedNormal, mkArt.a * ${f(fin.flatten)} ) );`,
        );
      }
      if (fin.emissive > 0) {
        fs = patch(
          fs,
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += mkArt.rgb * mkArt.a * ${f(SCREEN_NITS)};`,
        );
      }
      fs = patch(
        fs,
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
	#ifdef USE_SHEEN
		material.sheenColor *= 1.0 - mkArt.a * ${f(fin.sheenKill)};
	#endif
	#ifdef USE_CLEARCOAT
		material.clearcoat = max( material.clearcoat, mkArt.a * ${f(fin.gloss)} );
	#endif`,
      );
      // sobre vidrio, donde hay tinta no se ve a través
      const tChunk = THREE.ShaderChunk.transmission_fragment;
      if (tChunk.includes('material.transmission = transmission;')) {
        fs = patch(
          fs,
          '#include <transmission_fragment>',
          tChunk.replace(
            'material.transmission = transmission;',
            'material.transmission = transmission * ( 1.0 - mkArt.a );',
          ),
        );
      }
      shader.fragmentShader = fs;
    };

    const release = () => {
      mat.removeEventListener('dispose', release);
      const p = proxies.get(art);
      if (p === proxy && --p.refs <= 0) dropProxy(art);
    };
    mat.addEventListener('dispose', release);
    return mat;
  }

  function setColor(mat: THREE.Material, color: string | number): void {
    const kind = mat.userData.mk3dKind as SurfaceKind | undefined;
    const m = mat as THREE.MeshPhysicalMaterial;
    if (kind && SPECS[kind] && m.isMeshPhysicalMaterial) applyColor(m, kind, color);
    else if ((m as { color?: THREE.Color }).color?.isColor) m.color.set(color);
  }

  function dispose(): void {
    const kill = (m: DetailMaps) => {
      m.normal?.dispose();
      m.rough?.dispose();
      m.albedo?.dispose();
    };
    scaled.forEach(kill);
    baked.forEach(kill);
    scaled.clear();
    baked.clear();
    for (const art of [...proxies.keys()]) dropProxy(art);
  }

  return { surface, printable, setColor, dispose };
}

/** Lista de kinds, en el orden del contrato (para galerías y pruebas). */
export const SURFACE_KINDS = Object.keys(SPECS) as SurfaceKind[];
