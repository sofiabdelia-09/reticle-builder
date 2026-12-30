// MOTOR del Estudio 3D de mockups (three.js). Implementa `Studio` del contrato.
//
// Pipeline (igual en pantalla y al exportar, para que lo que ves sea lo que sale):
//   1. La escena (producto + piso) se dibuja a un render target HDR con MSAA,
//      con fondo transparente (alfa premultiplicado).
//   2. Un pase final hace tone mapping "Neutral" (el de e-commerce: no vira ni
//      desatura los colores del arte), pasa a sRGB y compone sobre el fondo del
//      preset (degradé + halo + viñeta + dither). Con fondo transparente, ese
//      mismo pase entrega el alfa: la sombra y el reflejo salen en el PNG.
//
// Se dibuja BAJO DEMANDA: no hay loop permanente; `invalidate()` pide un frame.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type {
  ArtHit,
  Backdrop,
  CameraView,
  MaterialKit,
  OptionValue,
  ProductDef,
  ProductInstance,
  RenderOpts,
  ScenePreset,
  Studio,
  StudioInit,
  TurntableOpts,
} from './types';
import { DEFAULT_SCENE_ID, SCENES, getScene, type Lamp, type SceneSpec } from './environments';

import { createMaterialKit } from './materials';

const DEFAULT_FOV = 35;
const REF_ASPECT = 1.5; // aspecto para el que se asume que se pensaron las vistas
const VIEW_ANIM_MS = 750;
const CONTACT_RES = 512;
const CAST_RES = 1024;
const CAST_SAMPLES = 40; // direcciones de luz por horneado de sombra
// Calibración global: los presets se escriben en unidades cómodas y acá se
// balancea cuánto pesa el entorno (relleno parejo) contra la luz clave (volumen).
const ENV_GAIN = 0.62;
const KEY_GAIN = 1.45;
const MAX_TILE = 2048;

// ------------------------------------------------------------- shaders ----

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

// Pase final: tone mapping + sRGB + composición sobre el fondo.
const OUTPUT_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform vec2 uSrcTexel;
uniform float uSS;
uniform vec4 uRect;      // tesela dentro de la imagen completa (offset.xy, escala.zw)
uniform float uAspect;   // de la imagen completa
uniform float uExposure;
uniform int uMode;       // 0 = alfa premultiplicado (canvas), 1 = opaco con fondo, 2 = alfa recto (PNG)
uniform vec3 uTop, uBottom, uGlow;
uniform vec2 uGlowAt;
uniform float uGlowRadius, uGlowStrength, uVignette, uGrain;

// Khronos PBR Neutral (igual al de three).
vec3 neutral(vec3 color) {
  const float startCompression = 0.8 - 0.04;
  const float desaturation = 0.15;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) return color;
  float d = 1.0 - startCompression;
  float newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}
vec3 oetf(vec3 c) {
  return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

// Devuelve sRGB premultiplicado.
vec4 scenePx(vec2 uv) {
  vec4 s = texture2D(tScene, uv);
  float a = clamp(s.a, 0.0, 1.0);
  vec3 c = a > 1e-4 ? s.rgb / a : vec3(0.0);
  c = oetf(clamp(neutral(max(c, 0.0) * uExposure), 0.0, 1.0));
  return vec4(c * a, a);
}

vec3 backdrop(vec2 uv) {
  vec3 col = mix(uBottom, uTop, smoothstep(0.0, 1.0, uv.y));
  float asp = clamp(uAspect, 0.6, 1.9);
  vec2 d = (uv - uGlowAt) * vec2(asp, 1.0);
  col = mix(col, uGlow, uGlowStrength * exp(-dot(d, d) / (uGlowRadius * uGlowRadius)));
  vec2 v = (uv - 0.5) * vec2(asp, 1.0);
  col *= 1.0 - uVignette * smoothstep(0.3, 1.15, length(v));
  if (uGrain > 0.0) {
    // Grano de papel: dos escalas, relativo a la imagen (no al píxel) para
    // que el export en 4K tenga la misma textura que la pantalla.
    vec2 p = uv * vec2(uAspect, 1.0);
    float g = hash(floor(p * 760.0)) * 0.6 + hash(floor(p * 260.0) + 7.0) * 0.4;
    col += (g - 0.5) * uGrain;
  }
  return col;
}

void main() {
  vec4 acc;
  if (uSS > 1.5) {
    // Supersampling 2x2: se promedia DESPUÉS del tone mapping (bordes limpios).
    vec2 o = 0.5 * uSrcTexel;
    acc = 0.25 * (scenePx(vUv + vec2(-o.x, -o.y)) + scenePx(vUv + vec2(o.x, -o.y)) + scenePx(vUv + vec2(-o.x, o.y)) + scenePx(vUv + vec2(o.x, o.y)));
  } else {
    acc = scenePx(vUv);
  }
  if (uMode == 1) {
    vec2 full = uRect.xy + vUv * uRect.zw;
    vec3 col = acc.rgb + backdrop(full) * (1.0 - acc.a);
    // Dither triangular: evita el banding de los degradés en 8 bits.
    vec2 px = gl_FragCoord.xy + full * 4096.0;
    col += (hash(px) + hash(px + 17.0) - 1.0) / 255.0;
    gl_FragColor = vec4(col, 1.0);
  } else if (uMode == 2) {
    gl_FragColor = vec4(acc.a > 1e-4 ? acc.rgb / acc.a : vec3(0.0), acc.a);
  } else {
    gl_FragColor = acc;
  }
}
`;

const FLOOR_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vWorld;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

// Charco de luz del piso: disco radial anclado al mundo (da perspectiva).
const FLOOR_LIGHT_FRAG = /* glsl */ `
varying vec2 vUv;
uniform vec3 uColor;
uniform float uStrength;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float a = exp(-d * d * 4.5) * (1.0 - smoothstep(0.8, 1.0, d));
  gl_FragColor = vec4(uColor, a * uStrength);
}
`;

// Fundido del piso hacia los bordes del cuadro. Sólo con fondo transparente:
// ahí no hay sinfín que disimule, y una sombra que llega al borde de la imagen
// queda como un corte recto al componerla sobre otro fondo. `uEdgeRect` ubica
// la tesela dentro de la imagen completa (export en teselas).
const EDGE_FADE_GLSL = /* glsl */ `
uniform float uEdgeOn;
uniform vec4 uEdgeRect;
uniform vec2 uEdgeRes;
float edgeFade() {
  vec2 f = uEdgeRect.xy + (gl_FragCoord.xy / uEdgeRes) * uEdgeRect.zw;
  vec2 m = min(f, 1.0 - f);
  float e = smoothstep(0.004, 0.075, m.x) * smoothstep(0.004, 0.075, m.y);
  return mix(1.0, e, uEdgeOn);
}
`;

// Sombras de piso horneadas (contacto y proyectada): muestran el alfa de una
// textura capturada desde arriba/abajo. `uMap` = centro.xz + 1/tamaño.xz y
// `uFlip` = signo de cada eje según hacia dónde miraba la cámara de captura.
const FLOOR_TEX_FRAG = /* glsl */ `
varying vec3 vWorld;
uniform sampler2D tMap;
uniform vec3 uColor;
uniform vec4 uMap;
uniform vec2 uFlip;
uniform float uOpacity;
${EDGE_FADE_GLSL}
void main() {
  vec2 uv = 0.5 + uFlip * (vWorld.xz - uMap.xy) * uMap.zw;
  float a = texture2D(tMap, uv).a;
  vec2 e = abs(uv - 0.5) * 2.0;
  a *= 1.0 - smoothstep(0.88, 1.0, max(e.x, e.y));
  a *= edgeFade();
  gl_FragColor = vec4(uColor, clamp(a * uOpacity, 0.0, 1.0));
}
`;

// Silueta del producto aplastada sobre el piso a lo largo de un rayo de luz.
const CAST_VERT = /* glsl */ `
uniform vec3 uL;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vec3 p = w.xyz - uL * (max(w.y, 0.0) / uL.y);
  p.y = 0.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const ACCUM_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap;
uniform float uWeight;
void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, texture2D(tMap, vUv).a * uWeight); }
`;

const CONTACT_DEPTH_FRAG = /* glsl */ `
void main() {
  // Proyección ortográfica: z lineal. Lo que está pegado al piso oscurece más.
  gl_FragColor = vec4(0.0, 0.0, 0.0, pow(1.0 - gl_FragCoord.z, 1.6));
}
`;

const BLUR_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap;
uniform vec2 uDir;
void main() {
  float acc = 0.0;
  float wsum = 0.0;
  for (int i = -8; i <= 8; i++) {
    float t = float(i) / 8.0;
    float w = exp(-t * t * 3.2);
    acc += texture2D(tMap, vUv + uDir * t).a * w;
    wsum += w;
  }
  gl_FragColor = vec4(0.0, 0.0, 0.0, acc / wsum);
}
`;

// Reflejo de piso: muestrea el render espejado en coordenadas de pantalla,
// desenfoca más cuanto más alto está lo reflejado y lo desvanece con la altura.
const REFLECT_FRAG = /* glsl */ `
precision highp float;
varying vec3 vWorld;
uniform sampler2D tRefl;
uniform sampler2D tDepth;
uniform vec2 uRes;
uniform mat4 uInvVP;
uniform float uStrength, uFadeH, uBlur, uRadius;
uniform vec2 uCenter;
${EDGE_FADE_GLSL}

float heightAt(vec2 uv, float d) {
  vec4 w = uInvVP * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return w.y / w.w;
}
void main() {
  vec2 suv = gl_FragCoord.xy / uRes;
  vec2 uv = vec2(1.0 - suv.x, suv.y); // el render espejado sale volteado en x
  float d0 = texture2D(tDepth, uv).x;
  float h0 = d0 < 1.0 ? max(heightAt(uv, d0), 0.0) : uFadeH * 0.5;
  float radius = uBlur * (0.25 + 1.6 * clamp(h0 / uFadeH, 0.0, 1.5));
  float rot = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  vec4 acc = vec4(0.0);
  const int N = 14;
  for (int i = 0; i < N; i++) {
    float r = sqrt((float(i) + 0.5) / float(N));
    float th = float(i) * 2.399963 + rot;
    vec2 o = vec2(cos(th), sin(th)) * r * radius / uRes;
    vec4 c = texture2D(tRefl, uv + o);
    float d = texture2D(tDepth, uv + o).x;
    float h = d < 1.0 ? max(heightAt(uv + o, d), 0.0) : 0.0;
    acc += c * exp(-h / uFadeH);
  }
  acc /= float(N);
  vec3 view = normalize(cameraPosition - vWorld);
  float fres = 0.55 + 0.45 * pow(1.0 - clamp(view.y, 0.0, 1.0), 3.0);
  float edge = 1.0 - smoothstep(0.7, 1.0, length(vWorld.xz - uCenter) / uRadius);
  float k = uStrength * fres * edge * edgeFade();
  // Los valores HDR del reflejo se comprimen un poco para que no "quemen".
  gl_FragColor = vec4(min(acc.rgb, vec3(4.0)) * k, clamp(acc.a, 0.0, 1.0) * k);
}
`;

// --------------------------------------------------------------- utils ----

/** HEX → componentes sRGB crudos (para mezclar el fondo como un degradé CSS). */
function srgbVec(hex: string, out: THREE.Vector3): THREE.Vector3 {
  const c = new THREE.Color();
  try {
    c.set(hex);
  } catch {
    c.set('#808080');
  }
  c.convertLinearToSRGB();
  return out.set(c.r, c.g, c.b);
}

function lampColor(l: Lamp): THREE.Color {
  return new THREE.Color(l[0]).multiplyScalar(l[1]);
}

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

interface Pose {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
}

// ------------------------------------------------------- WebM a mano ----
// Contenedor mínimo para los cuadros que entrega WebCodecs: cabecera EBML,
// Info con Duration, una pista de video, Cues (índice para buscar) y un
// Cluster por cuadro clave. Se arma entero en memoria, así que todos los
// tamaños y posiciones se conocen antes de escribir (nada de "tamaño
// desconocido", que es lo que deja a MediaRecorder sin duración).

interface EncodedFrame {
  data: Uint8Array;
  key: boolean;
  ms: number;
}

function bytesCat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let k = 0;
  for (const p of parts) {
    out.set(p, k);
    k += p.length;
  }
  return out;
}

/** Entero sin signo big-endian, en `len` bytes (o los mínimos necesarios). */
function bytesUint(v: number, len?: number): Uint8Array {
  let n = len ?? 1;
  if (len === undefined) while (v >= 2 ** (8 * n)) n++;
  const out = new Uint8Array(n);
  for (let i = n - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return out;
}

/** Tamaño EBML (entero de largo variable con marca de longitud). */
function ebmlSize(n: number): Uint8Array {
  let len = 1;
  while (n >= 2 ** (7 * len) - 1) len++;
  const out = bytesUint(n, len);
  out[0] |= 0x80 >> (len - 1);
  return out;
}

function ebml(id: number, ...body: Uint8Array[]): Uint8Array {
  const b = bytesCat(body);
  return bytesCat([bytesUint(id), ebmlSize(b.length), b]);
}

function muxWebm(frames: EncodedFrame[], codecId: string, W: number, H: number, fps: number, durationMs: number): Blob {
  const text = (t: string) => new TextEncoder().encode(t);
  const f64 = (v: number) => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setFloat64(0, v);
    return out;
  };
  const header = ebml(
    0x1a45dfa3,
    ebml(0x4286, bytesUint(1)), // EBMLVersion
    ebml(0x42f7, bytesUint(1)), // EBMLReadVersion
    ebml(0x42f2, bytesUint(4)), // EBMLMaxIDLength
    ebml(0x42f3, bytesUint(8)), // EBMLMaxSizeLength
    ebml(0x4282, text('webm')), // DocType
    ebml(0x4287, bytesUint(2)), // DocTypeVersion
    ebml(0x4285, bytesUint(2)), // DocTypeReadVersion
  );
  const info = ebml(
    0x1549a966,
    ebml(0x2ad7b1, bytesUint(1e6)), // TimecodeScale: 1 ms
    ebml(0x4489, f64(durationMs)), // Duration
    ebml(0x4d80, text('Design Toolbox')), // MuxingApp
    ebml(0x5741, text('Design Toolbox')), // WritingApp
  );
  const tracks = ebml(
    0x1654ae6b,
    ebml(
      0xae,
      ebml(0xd7, bytesUint(1)), // TrackNumber
      ebml(0x73c5, bytesUint(1)), // TrackUID
      ebml(0x83, bytesUint(1)), // TrackType: video
      ebml(0x9c, bytesUint(0)), // FlagLacing
      ebml(0x86, text(codecId)),
      ebml(0x23e383, bytesUint(Math.round(1e9 / fps))), // DefaultDuration (ns)
      ebml(0xe0, ebml(0xb0, bytesUint(W)), ebml(0xba, bytesUint(H))),
    ),
  );

  // Un Cluster por cuadro clave (y nunca más de 30 s: el tiempo relativo de
  // cada bloque es un int16 en ms).
  const clusters: { ms: number; bytes: Uint8Array }[] = [];
  let blocks: Uint8Array[] = [];
  let t0 = 0;
  const flush = () => {
    if (blocks.length) clusters.push({ ms: t0, bytes: ebml(0x1f43b675, ebml(0xe7, bytesUint(t0)), ...blocks) });
    blocks = [];
  };
  for (const f of frames) {
    if (!blocks.length || f.key || f.ms - t0 > 30000) {
      flush();
      t0 = f.ms;
    }
    const rel = f.ms - t0;
    const head = new Uint8Array([0x81, (rel >> 8) & 0xff, rel & 0xff, f.key ? 0x80 : 0]);
    blocks.push(bytesCat([bytesUint(0xa3), ebmlSize(head.length + f.data.length), head, f.data]));
  }
  flush();

  // Las posiciones van en 8 bytes fijos: así el tamaño de SeekHead y Cues no
  // depende de los valores y se pueden calcular antes de conocerlos.
  const seekHead = (at: number[]) =>
    ebml(0x114d9b74, ...[0x1549a966, 0x1654ae6b, 0x1c53bb6b].map((id, i) => ebml(0x4dbb, ebml(0x53ab, bytesUint(id)), ebml(0x53ac, bytesUint(at[i], 8)))));
  const cues = (at: number[]) =>
    ebml(0x1c53bb6b, ...clusters.map((c, i) => ebml(0xbb, ebml(0xb3, bytesUint(c.ms)), ebml(0xb7, ebml(0xf7, bytesUint(1)), ebml(0xf1, bytesUint(at[i], 8))))));
  const seekLen = seekHead([0, 0, 0]).length;
  const cuesLen = cues(clusters.map(() => 0)).length;
  const infoAt = seekLen;
  const tracksAt = infoAt + info.length;
  const cuesAt = tracksAt + tracks.length;
  const clusterAt: number[] = [];
  let at = cuesAt + cuesLen;
  for (const c of clusters) {
    clusterAt.push(at);
    at += c.bytes.length;
  }
  const parts = [header, bytesUint(0x18538067), ebmlSize(at), seekHead([infoAt, tracksAt, cuesAt]), info, tracks, cues(clusterAt), ...clusters.map((c) => c.bytes)];
  return new Blob(parts as BlobPart[], { type: 'video/webm' });
}

// ------------------------------------------------------ índice de picking ----
// BVH por malla para el rayo de `pickArt`. El raycast de three recorre todos
// los triángulos (una prenda tiene ~300 mil): 10–20 ms por llamada, y se
// llama en cada movimiento del puntero. Los triángulos se ordenan por código
// de Morton de su centroide y el árbol se arma partiendo ese orden al medio:
// construcción casi lineal y sin dependencias.

interface PickBvh {
  geo: THREE.BufferGeometry;
  version: number; // de `position`, para detectar geometría modificada
  pos: ArrayLike<number>;
  index: ArrayLike<number> | null;
  first: number;
  tri: Uint32Array; // triángulos en orden de Morton
  box: Float32Array; // 6 por nodo: min.xyz, max.xyz
  link: Int32Array; // 2 por nodo: hijos, o -(inicio + 1) y cantidad si es hoja
}

const BVH_LEAF = 8;
const BVH_MAX_TRIS = 4194304; // 2^22: el índice entra junto al código en un float64
const bvhStack = new Int32Array(128);

/** Separa los 10 bits de `v` dejando dos ceros entre cada uno. */
function spreadBits(v: number): number {
  v = (v | (v << 16)) & 0x030000ff;
  v = (v | (v << 8)) & 0x0300f00f;
  v = (v | (v << 4)) & 0x030c30c3;
  v = (v | (v << 2)) & 0x09249249;
  return v;
}

/** `null` si la geometría no se puede indexar (se usa el raycast de three). */
function buildPickBvh(geo: THREE.BufferGeometry): PickBvh | null {
  const attr = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!attr || (attr as unknown as { isInterleavedBufferAttribute?: boolean }).isInterleavedBufferAttribute || attr.itemSize !== 3) return null;
  if (geo.morphAttributes.position?.length) return null;
  const pos = attr.array as ArrayLike<number>;
  const index = geo.index ? (geo.index.array as ArrayLike<number>) : null;
  const total = index ? index.length : attr.count;
  const first = Math.max(0, geo.drawRange.start);
  const n = Math.floor((Math.min(total, geo.drawRange.start + geo.drawRange.count) - first) / 3);
  if (n < 1 || n >= BVH_MAX_TRIS) return null;

  // Centroides y su caja, para cuantizar a 10 bits por eje.
  const cen = new Float32Array(n * 3);
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (let t = 0; t < n; t++) {
    const k = first + t * 3;
    const a = (index ? index[k] : k) * 3;
    const b = (index ? index[k + 1] : k + 1) * 3;
    const c = (index ? index[k + 2] : k + 2) * 3;
    const cx = (pos[a] + pos[b] + pos[c]) / 3;
    const cy = (pos[a + 1] + pos[b + 1] + pos[c + 1]) / 3;
    const cz = (pos[a + 2] + pos[b + 2] + pos[c + 2]) / 3;
    cen[t * 3] = cx;
    cen[t * 3 + 1] = cy;
    cen[t * 3 + 2] = cz;
    if (cx < x0) x0 = cx;
    if (cx > x1) x1 = cx;
    if (cy < y0) y0 = cy;
    if (cy > y1) y1 = cy;
    if (cz < z0) z0 = cz;
    if (cz > z1) z1 = cz;
  }
  const kx = 1023 / Math.max(x1 - x0, 1e-12);
  const ky = 1023 / Math.max(y1 - y0, 1e-12);
  const kz = 1023 / Math.max(z1 - z0, 1e-12);
  // Código (30 bits) e índice (22 bits) empaquetados en un float64: el sort
  // numérico nativo de un typed array es mucho más rápido que uno con comparador.
  const keys = new Float64Array(n);
  for (let t = 0; t < n; t++) {
    const m = spreadBits(((cen[t * 3] - x0) * kx) | 0) | (spreadBits(((cen[t * 3 + 1] - y0) * ky) | 0) << 1) | (spreadBits(((cen[t * 3 + 2] - z0) * kz) | 0) << 2);
    keys[t] = m * BVH_MAX_TRIS + t;
  }
  keys.sort();
  const tri = new Uint32Array(n);
  for (let i = 0; i < n; i++) tri[i] = keys[i] % BVH_MAX_TRIS;

  // Partiendo al medio, toda hoja tiene al menos 4 triángulos: n/2 nodos alcanzan.
  const box = new Float32Array(((n >> 1) + 8) * 6);
  const link = new Int32Array(((n >> 1) + 8) * 2);
  let count = 0;
  const build = (lo: number, hi: number): number => {
    const id = count++;
    const o = id * 6;
    if (hi - lo <= BVH_LEAF) {
      let ax = Infinity;
      let ay = Infinity;
      let az = Infinity;
      let bx = -Infinity;
      let by = -Infinity;
      let bz = -Infinity;
      for (let i = lo; i < hi; i++) {
        const k = first + tri[i] * 3;
        for (let j = 0; j < 3; j++) {
          const v = (index ? index[k + j] : k + j) * 3;
          const x = pos[v];
          const y = pos[v + 1];
          const z = pos[v + 2];
          if (x < ax) ax = x;
          if (x > bx) bx = x;
          if (y < ay) ay = y;
          if (y > by) by = y;
          if (z < az) az = z;
          if (z > bz) bz = z;
        }
      }
      box[o] = ax;
      box[o + 1] = ay;
      box[o + 2] = az;
      box[o + 3] = bx;
      box[o + 4] = by;
      box[o + 5] = bz;
      link[id * 2] = -(lo + 1);
      link[id * 2 + 1] = hi - lo;
    } else {
      const mid = (lo + hi) >> 1;
      const l = build(lo, mid);
      const r = build(mid, hi);
      for (let j = 0; j < 3; j++) {
        box[o + j] = Math.min(box[l * 6 + j], box[r * 6 + j]);
        box[o + 3 + j] = Math.max(box[l * 6 + 3 + j], box[r * 6 + 3 + j]);
      }
      link[id * 2] = l;
      link[id * 2 + 1] = r;
    }
    return id;
  };
  build(0, n);
  return { geo, version: attr.version, pos, index, first, tri, box, link };
}

/** Todos los cruces del rayo (en espacio local de la malla) con el BVH. Agrega
 *  a `out` de a 5: t, primer índice del triángulo, baricéntricas u y v (pesos
 *  de los vértices 2 y 3) y 1/0 según si pegó de frente. */
function rayPickBvh(b: PickBvh, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, out: number[]): void {
  const { pos, index, first, tri, box, link } = b;
  const ix = 1 / dx;
  const iy = 1 / dy;
  const iz = 1 / dz;
  let sp = 0;
  bvhStack[sp++] = 0;
  while (sp > 0) {
    const id = bvhStack[--sp];
    const o = id * 6;
    let ta = (box[o] - ox) * ix;
    let tb = (box[o + 3] - ox) * ix;
    let tmin = Math.min(ta, tb);
    let tmax = Math.max(ta, tb);
    ta = (box[o + 1] - oy) * iy;
    tb = (box[o + 4] - oy) * iy;
    tmin = Math.max(tmin, Math.min(ta, tb));
    tmax = Math.min(tmax, Math.max(ta, tb));
    ta = (box[o + 2] - oz) * iz;
    tb = (box[o + 5] - oz) * iz;
    tmin = Math.max(tmin, Math.min(ta, tb));
    tmax = Math.min(tmax, Math.max(ta, tb));
    if (tmax < Math.max(tmin, 0)) continue;
    const l = link[id * 2];
    if (l >= 0) {
      if (sp + 2 > bvhStack.length) continue; // imposible con este árbol; por las dudas
      bvhStack[sp++] = l;
      bvhStack[sp++] = link[id * 2 + 1];
      continue;
    }
    const lo = -l - 1;
    const hi = lo + link[id * 2 + 1];
    for (let i = lo; i < hi; i++) {
      // Möller–Trumbore, sin descartar caras de atrás (lo decide el material).
      const k = first + tri[i] * 3;
      const a = (index ? index[k] : k) * 3;
      const bb = (index ? index[k + 1] : k + 1) * 3;
      const c = (index ? index[k + 2] : k + 2) * 3;
      const e1x = pos[bb] - pos[a];
      const e1y = pos[bb + 1] - pos[a + 1];
      const e1z = pos[bb + 2] - pos[a + 2];
      const e2x = pos[c] - pos[a];
      const e2y = pos[c + 1] - pos[a + 1];
      const e2z = pos[c + 2] - pos[a + 2];
      const px = dy * e2z - dz * e2y;
      const py = dz * e2x - dx * e2z;
      const pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (det > -1e-24 && det < 1e-24) continue;
      const inv = 1 / det;
      const sx = ox - pos[a];
      const sy = oy - pos[a + 1];
      const sz = oz - pos[a + 2];
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < -1e-7 || u > 1 + 1e-7) continue;
      const qx = sy * e1z - sz * e1y;
      const qy = sz * e1x - sx * e1z;
      const qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < -1e-7 || u + v > 1 + 1e-7) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t <= 0) continue;
      out.push(t, k, u, v, det > 0 ? 1 : 0);
    }
  }
}

// --------------------------------------------------------------- motor ----

/** Extras del motor que todavía no están en el contrato (`types.ts`). */
export interface StudioEngine extends Studio {
  /** Márgenes del visor tapados por HUD (px CSS). Las vistas se encuadran y
   *  centran en la zona que queda libre; la exportación no los usa. */
  setViewInsets(insets: { top?: number; right?: number; bottom?: number; left?: number }): void;
}

export function createStudio(init: StudioInit): StudioEngine {
  const host = init.host;
  const canvas = document.createElement('canvas');
  canvas.className = 'mk3d-canvas';
  canvas.style.cssText = 'display:block;width:100%;height:100%;outline:none;touch-action:none;';
  host.appendChild(canvas);

  // El framebuffer del canvas sólo recibe el pase final (un quad): no necesita
  // MSAA ni profundidad propios; el antialias vive en el render target HDR.
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: true,
    premultipliedAlpha: true,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; // se hace en el pase final
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // el producto es estático: sólo cuando cambia algo
  // Consultar los logs de compilación obliga al driver a terminar de compilar
  // en el momento (bloquea el hilo): sólo en desarrollo.
  renderer.debug.checkShaderErrors = import.meta.env.DEV;

  const gl = renderer.getContext();
  const maxTarget = Math.min(renderer.capabilities.maxTextureSize, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
  const tileLimit = Math.min(MAX_TILE, maxTarget);
  const hdrType =
    renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float')
      ? THREE.HalfFloatType
      : THREE.UnsignedByteType;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  const kit: MaterialKit = createMaterialKit({ anisotropy: maxAniso });

  // ------------------------------------------------------------ escena ----
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(DEFAULT_FOV, 1, 0.01, 50);
  camera.position.set(0.4, 0.3, 0.9);

  const productRoot = new THREE.Group();
  productRoot.name = 'mk3d-product';
  scene.add(productRoot);

  // Set de luces: gira entero con `setLightAngle` (junto con el entorno).
  const rig = new THREE.Group();
  const lightTarget = new THREE.Object3D();
  const keyLight = new THREE.DirectionalLight(0xffffff, 2);
  const fillLight = new THREE.DirectionalLight(0xffffff, 0.3);
  const rimLight = new THREE.DirectionalLight(0xffffff, 0.6);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  for (const l of [keyLight, fillLight, rimLight]) {
    l.target = lightTarget;
    rig.add(l);
  }
  rig.add(lightTarget);
  scene.add(rig);

  // Piso: todo en un grupo para poder ocultarlo en los renders auxiliares.
  // renderOrder negativo: se dibuja antes que las partes transparentes del producto.
  const floor = new THREE.Group();
  scene.add(floor);
  const planeGeo = new THREE.PlaneGeometry(1, 1);
  planeGeo.rotateX(-Math.PI / 2);

  // Uniforms del fundido de borde: compartidos por sombras y reflejo.
  const edgeU = {
    uEdgeOn: { value: 0 },
    uEdgeRect: { value: new THREE.Vector4(0, 0, 1, 1) },
    uEdgeRes: { value: new THREE.Vector2(1, 1) },
  };

  const floorLightMat = new THREE.ShaderMaterial({
    vertexShader: FLOOR_VERT,
    fragmentShader: FLOOR_LIGHT_FRAG,
    uniforms: { uColor: { value: new THREE.Color() }, uStrength: { value: 0 } },
    transparent: true,
    depthWrite: false,
  });
  const floorLight = new THREE.Mesh(planeGeo, floorLightMat);
  floorLight.renderOrder = -4;

  const reflectMat = new THREE.ShaderMaterial({
    vertexShader: FLOOR_VERT,
    fragmentShader: REFLECT_FRAG,
    uniforms: {
      tRefl: { value: null },
      tDepth: { value: null },
      uRes: { value: new THREE.Vector2(1, 1) },
      uInvVP: { value: new THREE.Matrix4() },
      uStrength: { value: 0 },
      uFadeH: { value: 0.2 },
      uBlur: { value: 6 },
      uRadius: { value: 1 },
      uCenter: { value: new THREE.Vector2() },
      ...edgeU,
    },
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
  });
  const reflectPlane = new THREE.Mesh(planeGeo, reflectMat);
  reflectPlane.renderOrder = -3;
  reflectPlane.visible = false;

  const floorTexMat = (flipX: number, flipZ: number) =>
    new THREE.ShaderMaterial({
      vertexShader: FLOOR_VERT,
      fragmentShader: FLOOR_TEX_FRAG,
      uniforms: {
        tMap: { value: null },
        uColor: { value: new THREE.Color(0x000000) },
        uMap: { value: new THREE.Vector4(0, 0, 1, 1) },
        uFlip: { value: new THREE.Vector2(flipX, flipZ) },
        uOpacity: { value: 0.6 },
        ...edgeU,
      },
      transparent: true,
      depthWrite: false,
    });
  // La cámara de contacto mira hacia arriba (x y z espejados); la de la sombra
  // proyectada mira hacia abajo (sólo z espejado).
  const contactMat = floorTexMat(-1, -1);
  const contactPlane = new THREE.Mesh(planeGeo, contactMat);
  contactPlane.renderOrder = -2;
  const castMat = floorTexMat(1, -1);
  const castPlane = new THREE.Mesh(planeGeo, castMat);
  castPlane.renderOrder = -1;

  floor.add(floorLight, reflectPlane, contactPlane, castPlane);

  // Pases de pantalla completa.
  const passScene = new THREE.Scene();
  const passCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const passQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  passQuad.frustumCulled = false;
  passScene.add(passQuad);

  const outputMat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: OUTPUT_FRAG,
    uniforms: {
      tScene: { value: null },
      uSrcTexel: { value: new THREE.Vector2() },
      uSS: { value: 1 },
      uRect: { value: new THREE.Vector4(0, 0, 1, 1) },
      uAspect: { value: 1 },
      uExposure: { value: 1 },
      uMode: { value: 1 },
      uTop: { value: new THREE.Vector3() },
      uBottom: { value: new THREE.Vector3() },
      uGlow: { value: new THREE.Vector3() },
      uGlowAt: { value: new THREE.Vector2(0.5, 0.5) },
      uGlowRadius: { value: 0.5 },
      uGlowStrength: { value: 0 },
      uVignette: { value: 0 },
      uGrain: { value: 0 },
    },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  });
  const blurMat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: BLUR_FRAG,
    uniforms: { tMap: { value: null }, uDir: { value: new THREE.Vector2() } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
  const castSilMat = new THREE.ShaderMaterial({
    vertexShader: CAST_VERT,
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); }',
    uniforms: { uL: { value: new THREE.Vector3(0, 1, 0) } },
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  });
  const accumMat = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: ACCUM_FRAG,
    uniforms: { tMap: { value: null }, uWeight: { value: 1 } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
  });
  const contactDepthMat = new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: CONTACT_DEPTH_FRAG,
    side: THREE.DoubleSide,
    blending: THREE.NoBlending,
  });

  // Sombra de contacto: cámara ortográfica que mira hacia arriba desde el piso.
  const contactCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  contactCam.up.set(0, 0, -1);
  const contactOpts = { depthBuffer: true, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const contactA = new THREE.WebGLRenderTarget(CONTACT_RES, CONTACT_RES, contactOpts);
  const contactB = new THREE.WebGLRenderTarget(CONTACT_RES, CONTACT_RES, { ...contactOpts, depthBuffer: false });
  contactMat.uniforms.tMap.value = contactA.texture;

  // Sombra proyectada: cámara cenital sobre la huella de la sombra.
  const castCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  castCam.up.set(0, 0, -1);
  const castOpts = { depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const castA = new THREE.WebGLRenderTarget(CAST_RES, CAST_RES, castOpts);
  const castB = new THREE.WebGLRenderTarget(CAST_RES, CAST_RES, castOpts);
  castMat.uniforms.tMap.value = castA.texture;

  // Targets de render (los de pantalla se redimensionan; los de export son efímeros).
  interface Targets {
    hdr: THREE.WebGLRenderTarget;
    refl: THREE.WebGLRenderTarget | null;
    reflScale: number;
  }
  function makeTargets(w: number, h: number, samples: number, reflScale: number): Targets {
    const hdr = new THREE.WebGLRenderTarget(w, h, {
      type: hdrType,
      samples,
      depthBuffer: true,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    return { hdr, refl: null, reflScale };
  }
  function ensureRefl(t: Targets): THREE.WebGLRenderTarget {
    const w = Math.max(2, Math.round(t.hdr.width * t.reflScale));
    const h = Math.max(2, Math.round(t.hdr.height * t.reflScale));
    if (t.refl && (t.refl.width !== w || t.refl.height !== h)) {
      disposeRefl(t);
    }
    if (!t.refl) {
      t.refl = new THREE.WebGLRenderTarget(w, h, {
        type: hdrType,
        depthBuffer: true,
        depthTexture: new THREE.DepthTexture(w, h),
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
    }
    return t.refl;
  }
  function disposeRefl(t: Targets): void {
    if (!t.refl) return;
    t.refl.depthTexture?.dispose();
    t.refl.dispose();
    t.refl = null;
  }
  function disposeTargets(t: Targets): void {
    disposeRefl(t);
    t.hdr.dispose();
  }

  let pixelRatio = 1;
  let screenT = makeTargets(2, 2, 4, 1);

  // ------------------------------------------------------------ estado ----
  let disposed = false;
  let contextLost = false;
  let raf = 0;
  let dirty = false;
  let lastTick = 0;

  let spec: SceneSpec = getScene(DEFAULT_SCENE_ID);
  let backdrop: Backdrop = { type: 'scene' };
  let shadowStrength = 0.7;
  let reflection = 0;
  let exposure = 1;
  let lightAngle = 0; // radianes
  let autoRotate = false;
  let orbitEnabled = true;
  let userFov: number | null = null;
  let alphaLook = false; // export con alfa forzado sobre un fondo opaco
  let compiling = false; // shaders del producto nuevo compilándose en paralelo
  let compileSeq = 0;
  const pinned = new WeakSet<object>();
  let pinnedCount = 0;
  // Márgenes del visor tapados por HUD (px CSS) y fracción útil resultante.
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  let fitW = 1;
  let fitH = 1;

  let def: ProductDef | null = null;
  let instance: ProductInstance | null = null;
  let options: Record<string, OptionValue> = {};
  let artTextures: Record<string, THREE.CanvasTexture> = {};
  let liftY = 0;
  const bbox = new THREE.Box3(new THREE.Vector3(-0.1, 0, -0.1), new THREE.Vector3(0.1, 0.2, 0.1));
  const center = new THREE.Vector3(0, 0.1, 0);
  let radius = 0.2;
  let contactDirty = true;
  let castDirty = true;

  let currentView: CameraView | string | null = null;
  let viewPristine = true; // el usuario no tocó la cámara desde el último setView
  let anim: { from: Pose; to: Pose; t0: number; dur: number } | null = null;

  let envRT: THREE.WebGLRenderTarget | null = null;
  let pmrem: THREE.PMREMGenerator | null = new THREE.PMREMGenerator(renderer);

  // ------------------------------------------------------------ cámara ----
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.085;
  controls.rotateSpeed = 0.85;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.8;
  controls.screenSpacePanning = true;
  controls.autoRotateSpeed = 1.6;
  controls.addEventListener('change', invalidate);
  controls.addEventListener('start', () => {
    anim = null;
    viewPristine = false;
  });

  const onDblClick = () => api.resetView();
  canvas.addEventListener('dblclick', onDblClick);

  // --------------------------------------------------------- iluminación ----
  function rebuildEnvironment(): void {
    if (!pmrem) return;
    const env = new THREE.Scene();
    const box = new THREE.BoxGeometry(1, 1, 1);
    const mats: THREE.Material[] = [];
    const add = (color: THREE.Color, dir: [number, number, number], w: number, h: number, dist = 10) => {
      const m = new THREE.MeshBasicMaterial({ color });
      mats.push(m);
      const mesh = new THREE.Mesh(box, m);
      mesh.position.set(dir[0], dir[1], dir[2]).normalize().multiplyScalar(dist);
      // Paneles cenitales: el "arriba" por defecto es paralelo a la dirección.
      if (Math.abs(mesh.position.y) > dist * 0.95) mesh.up.set(0, 0, 1);
      mesh.lookAt(0, 0, 0);
      mesh.scale.set(w, h, 0.2);
      env.add(mesh);
    };
    const room = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: spec.env.room, side: THREE.BackSide }));
    mats.push(room.material);
    room.scale.setScalar(26);
    env.add(room);
    const e = spec.env;
    add(lampColor(e.top), [0, 1, 0], 9, 9);
    // El softbox principal sigue a la luz clave para que brillo y sombra coincidan.
    add(lampColor(e.key), [spec.keyDir[0], Math.min(spec.keyDir[1], 0.75), spec.keyDir[2]], 6.5, 8);
    add(lampColor(e.fill), [0.85, 0.2, 0.55], 6, 7);
    add(lampColor(e.rim), [0.7, 0.35, -0.75], 2.2, 10);
    add(lampColor(e.rim).multiplyScalar(0.55), [-0.8, 0.3, -0.65], 1.8, 9);
    // Rebote del piso/sinfín: tiñe la parte baja del producto con el color del fondo.
    const bounce = new THREE.Color(spec.bg.bottom).multiplyScalar(0.55).lerp(new THREE.Color(spec.floor.light), 0.25);
    add(bounce, [0, -1, 0], 22, 22, 9);
    add(new THREE.Color(spec.bg.top).multiplyScalar(0.6), [0, 0.12, -1], 22, 8, 11);

    const rt = pmrem.fromScene(env, 0.035);
    envRT?.dispose();
    envRT = rt;
    scene.environment = rt.texture;
    scene.environmentIntensity = spec.env.intensity * ENV_GAIN;
    box.dispose();
    for (const m of mats) m.dispose();
  }

  function applyLights(): void {
    keyLight.color.set(spec.key[0]);
    keyLight.intensity = spec.key[1] * KEY_GAIN;
    fillLight.color.set(spec.fill[0]);
    fillLight.intensity = spec.fill[1];
    rimLight.color.set(spec.rim[0]);
    rimLight.intensity = spec.rim[1];

    // El rig se centra en el producto; las posiciones son locales al rig.
    rig.position.set(center.x, 0, center.z);
    rig.rotation.y = lightAngle;
    scene.environmentRotation.set(0, lightAngle, 0);
    lightTarget.position.set(0, center.y, 0);
    const d = radius * 4;
    const place = (l: THREE.DirectionalLight, dir: [number, number, number]) => {
      l.position.set(dir[0], dir[1], dir[2]).normalize().multiplyScalar(d);
      l.position.y += center.y;
    };
    place(keyLight, spec.keyDir);
    place(fillLight, [0.8, 0.35, 0.6]);
    place(rimLight, [0.55, 0.6, -0.8]);

    const sc = keyLight.shadow.camera;
    const ext = radius * 1.12;
    sc.left = -ext;
    sc.right = ext;
    sc.top = ext;
    sc.bottom = -ext;
    sc.near = radius * 0.5;
    sc.far = radius * 16;
    sc.updateProjectionMatrix();
    // El shadow map sólo resuelve el auto-sombreado del producto; la sombra
    // sobre el piso se hornea aparte (penumbra real, ver updateCastShadow).
    keyLight.shadow.radius = 2.5;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = radius * 0.012;
    renderer.shadowMap.needsUpdate = true;
    castDirty = true;
  }

  function applyFloor(): void {
    const sceneBg = backdrop.type === 'scene';
    floorLight.position.set(center.x, 0, center.z);
    floorLight.scale.setScalar(radius * 9);
    floorLightMat.uniforms.uColor.value.set(spec.floor.light);
    floorLightMat.uniforms.uStrength.value = spec.floor.lightStrength;
    floorLight.visible = sceneBg && spec.floor.lightStrength > 0;

    reflectPlane.position.set(center.x, 0, center.z);
    reflectPlane.scale.setScalar(radius * 14);
    reflectMat.uniforms.uCenter.value.set(center.x, center.z);
    reflectMat.uniforms.uRadius.value = radius * 7;
    reflectMat.uniforms.uFadeH.value = Math.max(0.01, (bbox.max.y - Math.max(bbox.min.y, 0)) * 0.45 + bbox.min.y * 0.6);
    reflectMat.uniforms.uStrength.value = reflection * 0.55;
    reflectPlane.visible = reflection > 0.001;

    const s = shadowStrength * spec.floor.shadowStrength;
    // El tinte de la sombra es el del piso del preset. Sin fondo no hay piso:
    // va negro neutro, que oscurece bien cualquier cosa que se ponga detrás
    // (teñida quedaba como una mancha de color sobre el damero).
    const tint = alphaLook || backdrop.type === 'transparent' ? '#000000' : spec.floor.shadow;
    contactMat.uniforms.uColor.value.set(tint);
    contactMat.uniforms.uOpacity.value = s * 1.0;
    contactPlane.visible = s > 0.001;
    castMat.uniforms.uColor.value.set(tint);
    castMat.uniforms.uOpacity.value = s * 0.8;
    castPlane.visible = s > 0.001;
  }

  function applyBackdrop(): void {
    const u = outputMat.uniforms;
    const b = backdrop;
    if (b.type === 'color' || b.type === 'gradient') {
      // Fondo elegido por el usuario: color exacto, sin halo ni viñeta.
      srgbVec(b.type === 'color' ? b.color : b.from, u.uTop.value);
      srgbVec(b.type === 'color' ? b.color : b.to, u.uBottom.value);
      u.uGlowStrength.value = 0;
      u.uVignette.value = 0;
      u.uGrain.value = 0;
    } else {
      srgbVec(spec.bg.top, u.uTop.value);
      srgbVec(spec.bg.bottom, u.uBottom.value);
      srgbVec(spec.bg.glow, u.uGlow.value);
      u.uGlowAt.value.set(spec.bg.glowAt[0], spec.bg.glowAt[1]);
      u.uGlowRadius.value = spec.bg.glowRadius;
      u.uGlowStrength.value = spec.bg.glowStrength;
      u.uVignette.value = spec.bg.vignette;
      u.uGrain.value = spec.bg.grain;
    }
    // Damero detrás del canvas para que el fondo transparente se lea como tal.
    canvas.style.background =
      b.type === 'transparent' ? 'repeating-conic-gradient(#4a534d 0% 25%, #3a423d 0% 50%) 0 0 / 22px 22px' : '';
  }

  // --------------------------------------------------- sombra de contacto ----
  function updateContactShadow(): void {
    contactDirty = false;
    const sx = bbox.max.x - bbox.min.x;
    const sy = bbox.max.y - bbox.min.y;
    const sz = bbox.max.z - bbox.min.z;
    const foot = Math.max(sx, sz);
    const size = foot * 1.7 + sy * 0.25;
    // Sólo lo que está cerca del piso oscurece (oclusión, no sombra proyectada).
    const reach = Math.max(bbox.min.y, 0) + Math.max(foot * 0.42, sy * 0.12);
    contactCam.left = -size / 2;
    contactCam.right = size / 2;
    contactCam.top = size / 2;
    contactCam.bottom = -size / 2;
    contactCam.near = 0;
    contactCam.far = reach * 1.02;
    contactCam.position.set(center.x, -reach * 0.02, center.z);
    contactCam.lookAt(center.x, 1, center.z);
    contactCam.updateProjectionMatrix();
    contactCam.updateMatrixWorld();

    contactPlane.position.set(center.x, 0, center.z);
    contactPlane.scale.setScalar(size);
    contactMat.uniforms.uMap.value.set(center.x, center.z, 1 / size, 1 / size);

    const prevFloor = floor.visible;
    floor.visible = false;
    scene.overrideMaterial = contactDepthMat;
    renderer.setRenderTarget(contactA);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, contactCam);
    scene.overrideMaterial = null;
    floor.visible = prevFloor;

    // Dos rondas de desenfoque separable: una ancha y otra fina que la alisa.
    const blur = (0.05 * foot) / size + 0.012;
    for (const k of [1, 0.45]) {
      passQuad.material = blurMat;
      blurMat.uniforms.tMap.value = contactA.texture;
      blurMat.uniforms.uDir.value.set(blur * k, 0);
      renderer.setRenderTarget(contactB);
      renderer.render(passScene, passCam);
      blurMat.uniforms.tMap.value = contactB.texture;
      blurMat.uniforms.uDir.value.set(0, blur * k);
      renderer.setRenderTarget(contactA);
      renderer.render(passScene, passCam);
    }
    renderer.setRenderTarget(null);
  }

  // ---------------------------------------------------- sombra proyectada ----
  const lDir = new THREE.Vector3();
  const lT = new THREE.Vector3();
  const lB = new THREE.Vector3();
  const lS = new THREE.Vector3();

  /** Dirección hacia la luz clave, en el mundo (con el giro del set). */
  function keyDirWorld(out: THREE.Vector3): THREE.Vector3 {
    out.set(spec.keyDir[0], spec.keyDir[1], spec.keyDir[2]).normalize();
    out.applyAxisAngle(THREE.Object3D.DEFAULT_UP, lightAngle);
    // Sol demasiado rasante = sombra infinita: se limita la elevación.
    if (out.y < 0.3) out.setY(0.3).normalize();
    return out;
  }

  /** Hornea la sombra de la luz clave sobre el piso como la de una luz de
   *  área: se acumulan siluetas proyectadas desde muchas direcciones dentro
   *  del disco del softbox. Sale nítida en el apoyo y difusa lejos, como en
   *  una foto; un shadow map con PCF no llega a eso. */
  function updateCastShadow(): void {
    castDirty = false;
    keyDirWorld(lDir);
    lT.crossVectors(lDir, THREE.Object3D.DEFAULT_UP).normalize();
    if (lT.lengthSq() < 1e-6) lT.set(1, 0, 0);
    lB.crossVectors(lT, lDir).normalize();
    const soft = spec.keySoftness * 0.032; // tangente del radio angular del softbox

    // Huella: el bbox proyectado desde las direcciones extremas.
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    const dirs: [number, number][] = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [a, b] of dirs) {
      lS.copy(lDir).addScaledVector(lT, a * soft).addScaledVector(lB, b * soft).normalize();
      for (const x of [bbox.min.x, bbox.max.x])
        for (const y of [bbox.min.y, bbox.max.y])
          for (const z of [bbox.min.z, bbox.max.z]) {
            const t = Math.max(y, 0) / lS.y;
            x0 = Math.min(x0, x - lS.x * t);
            x1 = Math.max(x1, x - lS.x * t);
            z0 = Math.min(z0, z - lS.z * t);
            z1 = Math.max(z1, z - lS.z * t);
          }
    }
    const pad = Math.max(x1 - x0, z1 - z0) * 0.06;
    const w = x1 - x0 + pad * 2;
    const d = z1 - z0 + pad * 2;
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    castCam.left = -w / 2;
    castCam.right = w / 2;
    castCam.top = d / 2;
    castCam.bottom = -d / 2;
    castCam.near = 0;
    castCam.far = 2;
    castCam.position.set(cx, 1, cz);
    castCam.lookAt(cx, 0, cz);
    castCam.updateProjectionMatrix();
    castCam.updateMatrixWorld();
    castPlane.position.set(cx, 0, cz);
    castPlane.scale.set(w, 1, d);
    castMat.uniforms.uMap.value.set(cx, cz, 1 / w, 1 / d);

    const prevFloor = floor.visible;
    const prevAuto = renderer.autoClear;
    floor.visible = false;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(castA);
    renderer.clear();
    for (let i = 0; i < CAST_SAMPLES; i++) {
      // Disco de Vogel: reparto parejo sin patrón visible.
      const r = Math.sqrt((i + 0.5) / CAST_SAMPLES) * soft;
      const th = i * 2.399963;
      castSilMat.uniforms.uL.value.copy(lDir).addScaledVector(lT, Math.cos(th) * r).addScaledVector(lB, Math.sin(th) * r).normalize();
      scene.overrideMaterial = castSilMat;
      renderer.autoClear = true;
      renderer.setRenderTarget(castB);
      renderer.render(scene, castCam);
      scene.overrideMaterial = null;
      passQuad.material = accumMat;
      accumMat.uniforms.tMap.value = castB.texture;
      accumMat.uniforms.uWeight.value = 1 / CAST_SAMPLES;
      renderer.autoClear = false;
      renderer.setRenderTarget(castA);
      renderer.render(passScene, passCam);
    }
    renderer.autoClear = prevAuto;
    floor.visible = prevFloor;
    // Desenfoque mínimo para borrar los escalones entre muestras.
    const bx = (Math.max(w, d) * 0.006) / w;
    const bz = (Math.max(w, d) * 0.006) / d;
    passQuad.material = blurMat;
    blurMat.uniforms.tMap.value = castA.texture;
    blurMat.uniforms.uDir.value.set(bx, 0);
    renderer.setRenderTarget(castB);
    renderer.render(passScene, passCam);
    blurMat.uniforms.tMap.value = castB.texture;
    blurMat.uniforms.uDir.value.set(0, bz);
    renderer.setRenderTarget(castA);
    renderer.render(passScene, passCam);
    renderer.setRenderTarget(null);
  }

  // ------------------------------------------------------------- render ----
  const mirrorCam = new THREE.PerspectiveCamera();
  const mS = new THREE.Matrix4().makeScale(1, -1, 1);
  const mF = new THREE.Matrix4().makeScale(-1, 1, 1);
  const mTmp = new THREE.Matrix4();

  /** Tesela dentro de la imagen completa: offset.xy + escala.zw, y = 0 abajo. */
  type Rect = [number, number, number, number];

  /** Dibuja el producto visto desde la cámara espejada respecto del piso. */
  function renderReflection(cam: THREE.PerspectiveCamera, t: Targets): void {
    const rt = ensureRefl(t);
    cam.updateMatrixWorld();
    // Vista = F · V · S (espejo en y, y volteo en x para que siga siendo una
    // rotación pura y three no invierta el winding). Proyección = F · P · F.
    mTmp.copy(mS).multiply(cam.matrixWorld).multiply(mF);
    mTmp.decompose(mirrorCam.position, mirrorCam.quaternion, mirrorCam.scale);
    mirrorCam.updateMatrixWorld(true);
    mirrorCam.projectionMatrix.copy(cam.projectionMatrix);
    const e = mirrorCam.projectionMatrix.elements;
    for (const i of [1, 2, 3, 4, 8, 12]) e[i] = -e[i];
    mirrorCam.projectionMatrixInverse.copy(mirrorCam.projectionMatrix).invert();

    floor.visible = false;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, mirrorCam);
    floor.visible = true;

    const u = reflectMat.uniforms;
    u.tRefl.value = rt.texture;
    u.tDepth.value = rt.depthTexture;
    u.uInvVP.value.copy(mirrorCam.matrixWorld).multiply(mirrorCam.projectionMatrixInverse);
  }

  /** Escena → target HDR. `blurPx` es el desenfoque del reflejo en px del target. */
  function drawScene(cam: THREE.PerspectiveCamera, t: Targets, blurPx: number, alphaOut = false, rect?: Rect): void {
    if (contactDirty) updateContactShadow();
    if (castDirty) updateCastShadow();
    edgeU.uEdgeOn.value = alphaOut ? 1 : 0;
    edgeU.uEdgeRes.value.set(t.hdr.width, t.hdr.height);
    if (rect) edgeU.uEdgeRect.value.set(rect[0], rect[1], rect[2], rect[3]);
    else edgeU.uEdgeRect.value.set(0, 0, 1, 1);
    if (reflectPlane.visible) {
      // Ojo: `mirrorCam` no es hija de la escena; no depende de `floor`.
      renderReflection(cam, t);
      reflectMat.uniforms.uRes.value.set(t.hdr.width, t.hdr.height);
      reflectMat.uniforms.uBlur.value = blurPx;
    }
    renderer.setRenderTarget(t.hdr);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, cam);
  }

  function drawOutput(
    src: THREE.WebGLRenderTarget,
    dst: THREE.WebGLRenderTarget | null,
    mode: 0 | 1 | 2,
    ss: number,
    aspect: number,
    rect?: Rect,
  ): void {
    const u = outputMat.uniforms;
    u.tScene.value = src.texture;
    u.uSrcTexel.value.set(1 / src.width, 1 / src.height);
    u.uSS.value = ss;
    u.uMode.value = mode;
    u.uAspect.value = aspect;
    u.uExposure.value = spec.exposure * exposure;
    if (rect) u.uRect.value.set(rect[0], rect[1], rect[2], rect[3]);
    else u.uRect.value.set(0, 0, 1, 1);
    passQuad.material = outputMat;
    renderer.setRenderTarget(dst);
    renderer.render(passScene, passCam);
  }

  function renderFrame(): void {
    if (disposed || contextLost || screenT.hdr.width < 4) return;
    const alpha = backdrop.type === 'transparent';
    drawScene(camera, screenT, 7 * pixelRatio, alpha);
    drawOutput(screenT.hdr, null, alpha ? 0 : 1, 1, camera.aspect);
    api.onFrame?.();
  }

  function invalidate(): void {
    dirty = true;
    if (!raf && !disposed) raf = requestAnimationFrame(tick);
  }

  function tick(now: number): void {
    raf = 0;
    if (disposed) return;
    const dt = lastTick ? Math.min(0.1, (now - lastTick) / 1000) : 1 / 60;
    lastTick = now;
    if (anim) stepAnim(now);
    // Con inercia, `update` sigue emitiendo 'change' (→ invalidate) hasta frenar.
    controls.update(dt);
    // Mientras compila queda pendiente: `precompile` pide el frame al terminar.
    if (dirty && !compiling) {
      dirty = false;
      renderFrame();
    }
    if (!compiling && (anim || (autoRotate && orbitEnabled))) invalidate();
    if (!raf) lastTick = 0;
  }

  // -------------------------------------------------------------- vistas ----
  const corners = Array.from({ length: 8 }, () => new THREE.Vector3());
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const vD = new THREE.Vector3();
  const vE = new THREE.Vector3();
  const shadowPts = Array.from({ length: 8 }, () => new THREE.Vector3());

  /** Cuánto llenan esos puntos el cuadro (1 = tocan un borde, >1 = se cortan).
   *  `fx`/`fy` achican el cuadro a su zona útil (fracción del ancho/alto). */
  function coverPoints(pts: THREE.Vector3[], pos: THREE.Vector3, target: THREE.Vector3, fov: number, aspect: number, fx = 1, fy = 1): number {
    const fwd = vA.copy(target).sub(pos).normalize();
    const right = vB.crossVectors(fwd, camera.up).normalize();
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    const up = vC.crossVectors(right, fwd);
    const tanV = Math.tan(THREE.MathUtils.degToRad(fov) / 2);
    let c = 0;
    for (const p of pts) {
      const rel = vE.copy(p).sub(pos);
      const depth = rel.dot(fwd);
      if (depth < 1e-5) return 1e3;
      c = Math.max(c, Math.abs(rel.dot(right)) / (depth * tanV * aspect * fx), Math.abs(rel.dot(up)) / (depth * tanV * fy));
    }
    return c;
  }

  /** Cuánto llena el producto (su bounding box) el cuadro. */
  function coverage(pos: THREE.Vector3, target: THREE.Vector3, fov: number, aspect: number, fx = 1, fy = 1): number {
    let i = 0;
    for (const x of [bbox.min.x, bbox.max.x])
      for (const y of [bbox.min.y, bbox.max.y]) for (const z of [bbox.min.z, bbox.max.z]) corners[i++].set(x, y, z);
    return coverPoints(corners, pos, target, fov, aspect, fx, fy);
  }

  /** Huella en el piso de la sombra de la luz clave (bbox proyectado). */
  function shadowFootprint(): THREE.Vector3[] {
    keyDirWorld(lS);
    let i = 0;
    for (const x of [bbox.min.x, bbox.max.x])
      for (const y of [bbox.min.y, bbox.max.y])
        for (const z of [bbox.min.z, bbox.max.z]) {
          const t = Math.max(y, 0) / lS.y;
          shadowPts[i++].set(x - lS.x * t, 0, z - lS.z * t);
        }
    return shadowPts;
  }

  function viewAspect(): number {
    return camera.aspect > 0 ? camera.aspect : REF_ASPECT;
  }

  /** Cobertura en pantalla, medida contra la zona útil (sin los HUD). */
  function screenCoverage(pos: THREE.Vector3, target: THREE.Vector3, fov: number): number {
    return coverage(pos, target, fov, viewAspect(), fitW, fitH);
  }

  /** Corre el punto principal al centro de la zona útil del visor. */
  function applyInsets(): void {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w < 2 || h < 2) return;
    // La zona útil nunca baja del 45 % del visor, por más HUD que haya.
    const kx = Math.min(1, (w * 0.55) / Math.max(1e-6, insets.left + insets.right));
    const ky = Math.min(1, (h * 0.55) / Math.max(1e-6, insets.top + insets.bottom));
    const l = insets.left * kx;
    const r = insets.right * kx;
    const t = insets.top * ky;
    const b = insets.bottom * ky;
    fitW = (w - l - r) / w;
    fitH = (h - t - b) / h;
    if (l + r + t + b > 0.5) camera.setViewOffset(w, h, (r - l) / 2, (b - t) / 2, w, h);
    else if (camera.view?.enabled) camera.clearViewOffset();
  }

  /** Vista del producto (coords locales) → pose de cámara en el mundo, ajustada
   *  para que lo que entraba en el aspecto de referencia entre en el actual. */
  function poseFor(v: CameraView): Pose {
    const target = new THREE.Vector3(v.target[0], v.target[1] + liftY, v.target[2]);
    const pos = new THREE.Vector3(v.position[0], v.position[1] + liftY, v.position[2]);
    const fov = THREE.MathUtils.clamp(userFov ?? v.fov ?? DEFAULT_FOV, 8, 90);
    // Con otra focal se compensa la distancia para mantener el tamaño aparente.
    const baseFov = v.fov ?? DEFAULT_FOV;
    const off = pos.clone().sub(target);
    if (off.lengthSq() < 1e-8) off.set(0, 0, radius * 3);
    if (fov !== baseFov) off.multiplyScalar(Math.tan(THREE.MathUtils.degToRad(baseFov) / 2) / Math.tan(THREE.MathUtils.degToRad(fov) / 2));
    pos.copy(target).add(off);

    const cRef = coverage(pos, target, fov, REF_ASPECT);
    const detail = /detail|detalle|close|macro|zoom/i.test(v.id);
    // Una vista general que se pasa por poco se corrige; un detalle se respeta.
    let wanted = cRef;
    if (!detail && cRef > 0.96 && cRef < 1.5) wanted = 0.9;
    // En vertical o con HUD encima no sobra aire: una vista general llena
    // entre el 84 y el 90 % de la zona útil (ni cortada ni perdida en el
    // cuadro por conservar una cobertura pensada para apaisado).
    const tight = viewAspect() * fitW < fitH || fitW < 1 || fitH < 1;
    if (!detail && tight && cRef < 1.5) wanted = THREE.MathUtils.clamp(wanted, 0.84, 0.9);
    for (let i = 0; i < 5; i++) {
      const c = screenCoverage(pos, target, fov);
      if (c <= wanted * 1.003 || c >= 1e3) break;
      off.multiplyScalar(c / wanted);
      pos.copy(target).add(off);
    }
    // La cámara nunca debajo del piso.
    if (pos.y < radius * 0.02) pos.y = radius * 0.02;
    return { pos, target, fov };
  }

  /** Vistas vigentes: las del producto, o las que dependen de las opciones. */
  function viewsNow(): CameraView[] {
    if (!def) return [];
    try {
      return def.viewsFor?.(options) ?? def.views;
    } catch (err) {
      console.error('[mockup3d] viewsFor falló; se usan las vistas fijas.', err);
      return def.views;
    }
  }

  function resolveView(v: CameraView | string): CameraView | null {
    if (typeof v !== 'string') return v;
    const views = viewsNow();
    return views.find((x) => x.id === v) ?? views[0] ?? null;
  }

  function applyPose(p: Pose): void {
    camera.position.copy(p.pos);
    controls.target.copy(p.target);
    if (camera.fov !== p.fov) {
      camera.fov = p.fov;
      camera.updateProjectionMatrix();
    }
    controls.update();
  }

  const sphA = new THREE.Spherical();
  const sphB = new THREE.Spherical();
  function stepAnim(now: number): void {
    if (!anim) return;
    const t = Math.min(1, (now - anim.t0) / anim.dur);
    const k = easeInOut(t);
    // Se interpola en esféricas alrededor del objetivo: la cámara orbita en vez
    // de atravesar el producto.
    sphA.setFromVector3(vA.copy(anim.from.pos).sub(anim.from.target));
    sphB.setFromVector3(vB.copy(anim.to.pos).sub(anim.to.target));
    let dTheta = sphB.theta - sphA.theta;
    if (dTheta > Math.PI) dTheta -= Math.PI * 2;
    if (dTheta < -Math.PI) dTheta += Math.PI * 2;
    sphA.radius += (sphB.radius - sphA.radius) * k;
    sphA.phi += (sphB.phi - sphA.phi) * k;
    sphA.theta += dTheta * k;
    const target = vC.copy(anim.from.target).lerp(anim.to.target, k);
    const pos = vD.setFromSpherical(sphA).add(target);
    const fov = anim.from.fov + (anim.to.fov - anim.from.fov) * k;
    applyPose({ pos, target, fov });
    dirty = true;
    if (t >= 1) anim = null;
  }

  function goTo(p: Pose, animate: boolean): void {
    if (animate && !contextLost) {
      anim = {
        from: { pos: camera.position.clone(), target: controls.target.clone(), fov: camera.fov },
        to: p,
        t0: performance.now(),
        dur: VIEW_ANIM_MS,
      };
    } else {
      anim = null;
      applyPose(p);
    }
    invalidate();
  }

  // ------------------------------------------------------------ producto ----
  /** Deja fijos en la caché de three los programas ya compilados. Three los
   *  borra cuando se libera el último material que los usa, así que cada
   *  cambio de producto recompilaba todo, incluso al volver a uno ya visto.
   *  Con una referencia de más sobreviven al `dispose` del producto y el
   *  siguiente que pida la misma variante la encuentra hecha. Son pocas
   *  decenas de variantes; igual se pone un tope. */
  function pinPrograms(): void {
    const list = renderer.info.programs;
    if (!list) return;
    for (const prog of list) {
      if (pinned.has(prog) || pinnedCount >= 192) continue;
      pinned.add(prog);
      pinnedCount++;
      prog.usedTimes++;
    }
  }

  /** Compila los shaders del producto nuevo sin frenar el hilo principal
   *  (KHR_parallel_shader_compile). Mientras tanto no se dibuja: queda el
   *  último frame en pantalla y el producto aparece ya listo, en vez de
   *  congelar la UI en su primer frame. */
  function precompile(): void {
    if (!instance || contextLost || disposed) return;
    // Sin la extensión no hay compilación en paralelo que esperar.
    if (!renderer.extensions.has('KHR_parallel_shader_compile')) return;
    const seq = ++compileSeq;
    let ready: Promise<unknown>;
    try {
      // Con el target HDR puesto: la variante del programa depende de a dónde
      // se dibuja, y si no coincide se compilaría de nuevo al renderizar.
      renderer.setRenderTarget(screenT.hdr);
      ready = renderer.compileAsync(productRoot, camera, scene);
    } catch (err) {
      console.error('[mockup3d] no se pudo precompilar el producto', err);
      return;
    } finally {
      renderer.setRenderTarget(null);
    }
    compiling = true;
    const done = () => {
      if (seq !== compileSeq || !compiling) return;
      compiling = false;
      // La animación de entrada arranca cuando el producto ya se ve.
      if (anim) anim.t0 = performance.now();
      invalidate();
    };
    // Tope: si el driver nunca avisa, se dibuja igual (compila ahí, como antes).
    const cap = setTimeout(done, 2500);
    ready.then(done, done).finally(() => clearTimeout(cap));
  }

  function disposeInstance(): void {
    if (!instance) return;
    pinPrograms();
    productRoot.remove(instance.object);
    try {
      instance.dispose();
    } catch (err) {
      console.error('[mockup3d] dispose del producto falló', err);
    }
    instance = null;
  }

  /** Construye el producto con las opciones actuales y recalcula todo lo que
   *  depende de su tamaño (luces, sombras, límites de cámara). */
  function build(): void {
    disposeInstance();
    if (!def) return;
    productRoot.position.set(0, 0, 0);
    try {
      instance = def.build({ THREE, kit, art: artTextures, options: { ...options } });
      productRoot.add(instance.object);
    } catch (err) {
      console.error(`[mockup3d] build de "${def.id}" falló`, err);
      instance = null;
    }
    productRoot.updateMatrixWorld(true);
    bbox.setFromObject(productRoot);
    if (bbox.isEmpty()) bbox.set(new THREE.Vector3(-0.1, -0.1, -0.1), new THREE.Vector3(0.1, 0.1, 0.1));
    const sy = bbox.max.y - bbox.min.y;
    const maxDim = Math.max(bbox.max.x - bbox.min.x, sy, bbox.max.z - bbox.min.z);
    // 'ground' apoya; 'floating' queda suspendido a una altura proporcional.
    const gap = def.placement === 'floating' ? Math.max(0.008, maxDim * 0.13) : 0;
    liftY = gap - bbox.min.y;
    productRoot.position.y = liftY;
    productRoot.updateMatrixWorld(true);
    bbox.min.y += liftY;
    bbox.max.y += liftY;
    bbox.getCenter(center);
    radius = Math.max(0.01, bbox.min.distanceTo(bbox.max) / 2);

    camera.near = radius * 0.03;
    camera.far = radius * 120;
    camera.updateProjectionMatrix();
    controls.minDistance = radius * 0.45;
    controls.maxDistance = radius * 9;
    controls.maxPolarAngle = def.placement === 'floating' ? Math.PI * 0.56 : Math.PI / 2 - 0.02;
    controls.cursor.copy(center);
    controls.maxTargetRadius = radius * 1.1;

    contactDirty = true;
    castDirty = true;
    applyLights();
    applyFloor();
    refreshPickIndex();
    precompile();
  }

  // ---------------------------------------------------------- exportación ----
  interface Tile {
    x: number;
    y: number;
  }
  interface ExportRig {
    W: number;
    H: number;
    ss: number;
    tw: number;
    th: number;
    tiles: Tile[];
    t: Targets;
    ldr: THREE.WebGLRenderTarget;
    buf: Uint8Array;
    img: ImageData;
    cam: THREE.PerspectiveCamera;
  }

  function makeExportRig(W: number, H: number, fitShadow = false): ExportRig {
    // Supersampling 2x mientras el costo sea razonable; encima, MSAA 4x.
    const ss = W * H <= 2600 * 2600 ? 2 : 1;
    const maxOut = Math.floor(tileLimit / ss);
    const nx = Math.ceil(W / maxOut);
    const ny = Math.ceil(H / maxOut);
    const tw = Math.ceil(W / nx);
    const th = Math.ceil(H / ny);
    const tiles: Tile[] = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) tiles.push({ x: i * tw, y: j * th });
    const t = makeTargets(tw * ss, th * ss, 4, 1);
    const ldr = new THREE.WebGLRenderTarget(tw, th, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    // El encuadre se recalcula para el aspecto pedido: el producto llena el
    // cuadro igual que en pantalla (zoom de proyección; no cambia la perspectiva).
    const cam = camera.clone();
    cam.clearViewOffset();
    const cNow = screenCoverage(camera.position, controls.target, camera.fov);
    const cNew = coverage(camera.position, controls.target, camera.fov, W / H);
    cam.zoom = cNow < 1e3 && cNew < 1e3 && cNew > 1e-6 ? cNow / cNew : 1;
    if (fitShadow && castPlane.visible && cNew < 1e3 && cNew * cam.zoom <= 1) {
      // Sin fondo, la sombra forma parte del recorte: se abre el plano para
      // que entre (hasta un tope; el resto lo resuelve el fundido de borde).
      const cS = coverPoints(shadowFootprint(), camera.position, controls.target, camera.fov, W / H) * cam.zoom;
      if (cS > 0.96 && cS < 1e3) cam.zoom *= Math.max(0.74, 0.96 / cS);
    }
    cam.aspect = W / H;
    cam.updateProjectionMatrix();
    return { W, H, ss, tw, th, tiles, t, ldr, buf: new Uint8Array(tw * th * 4), img: new ImageData(tw, th), cam };
  }

  function disposeExportRig(r: ExportRig): void {
    disposeTargets(r.t);
    r.ldr.dispose();
  }

  /** Dibuja una tesela y la copia al canvas 2D de salida. Sincrónico. */
  function renderTile(r: ExportRig, tile: Tile, ctx: CanvasRenderingContext2D, mode: 1 | 2, hideFloorLight: boolean): void {
    const { W, H, tw, th, ss } = r;
    r.cam.setViewOffset(W, H, tile.x, tile.y, tw, th);
    const rect: Rect = [tile.x / W, 1 - (tile.y + th) / H, tw / W, th / H];
    // Con alfa la sombra va neutra aunque en pantalla haya un fondo de color.
    // Se cambia y se repone dentro de la misma tarea: el visor nunca lo ve.
    const forced = mode === 2 && !alphaLook;
    if (forced) {
      alphaLook = true;
      applyFloor();
    }
    const prevLight = floorLight.visible;
    if (hideFloorLight) floorLight.visible = false;
    drawScene(r.cam, r.t, 7 * ss * (H / Math.max(1, canvas.clientHeight || H)), mode === 2, rect);
    floorLight.visible = prevLight;
    if (forced) {
      alphaLook = false;
      applyFloor();
    }
    drawOutput(r.t.hdr, r.ldr, mode, ss, W / H, rect);
    renderer.readRenderTargetPixels(r.ldr, 0, 0, tw, th, r.buf);
    renderer.setRenderTarget(null);
    // readPixels entrega las filas de abajo hacia arriba.
    const row = tw * 4;
    const data = r.img.data;
    for (let y = 0; y < th; y++) data.set(r.buf.subarray((th - 1 - y) * row, (th - y) * row), y * row);
    ctx.putImageData(r.img, tile.x, tile.y);
  }

  function clampSize(w: number, h: number): [number, number] {
    let W = Math.max(2, Math.round(w));
    let H = Math.max(2, Math.round(h));
    const cap = 8192;
    if (W > cap || H > cap) {
      const k = cap / Math.max(W, H);
      console.warn(`[mockup3d] ${W}×${H} supera el máximo de ${cap}px; se reduce.`);
      W = Math.max(2, Math.round(W * k));
      H = Math.max(2, Math.round(H * k));
    }
    return [W, H];
  }

  const nextTask = () => new Promise<void>((r) => setTimeout(r, 0));

  async function renderToBlob(opts: RenderOpts): Promise<Blob> {
    if (disposed || contextLost) throw new Error('El motor 3D no está disponible.');
    const [W, H] = clampSize(opts.width, opts.height);
    const type = opts.type ?? 'image/png';
    const wantsAlpha = opts.transparent === true || backdrop.type === 'transparent';
    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('No se pudo crear el lienzo de exportación.');
    const rig = makeExportRig(W, H, wantsAlpha);
    try {
      for (const tile of rig.tiles) {
        if (disposed || contextLost) throw new Error('Se perdió el contexto 3D durante la exportación.');
        // Con fondo opaco lo compone el shader (degradé con dither); con
        // transparente sale alfa recto y el charco de luz del piso no va.
        renderTile(rig, tile, ctx, wantsAlpha ? 2 : 1, wantsAlpha);
        if (rig.tiles.length > 1) await nextTask(); // no congelar la UI entre teselas
      }
    } finally {
      disposeExportRig(rig);
      invalidate();
    }
    if (wantsAlpha && type === 'image/jpeg') {
      // JPEG no tiene alfa: el "transparente" se compone sobre blanco.
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
    }
    return new Promise<Blob>((resolve, reject) => {
      out.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo codificar la imagen.'))), type, opts.quality ?? 0.92);
    });
  }

  function pickMime(): string {
    const list = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
    return list.find((m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? '';
  }

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  /** Códec que este navegador sabe codificar a ese tamaño con WebCodecs. */
  async function pickVideoCodec(W: number, H: number, fps: number, bitrate: number): Promise<{ config: VideoEncoderConfig; codecId: string } | null> {
    if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
    // Nivel de VP9 según el tamaño del cuadro (4.1 llega a ~2K; 5.1, a 4K).
    const level = W * H <= 2228224 ? '41' : W * H <= 8912896 ? '51' : '61';
    const list: [string, string][] = [
      [`vp09.00.${level}.08`, 'V_VP9'],
      ['vp8', 'V_VP8'],
    ];
    for (const [codec, codecId] of list) {
      const config: VideoEncoderConfig = { codec, width: W, height: H, bitrate, framerate: fps, latencyMode: 'quality' };
      try {
        if ((await VideoEncoder.isConfigSupported(config)).supported) return { config, codecId };
      } catch {
        /* configuración inválida para este navegador: se prueba la siguiente */
      }
    }
    return null;
  }

  /** Camino principal: cada cuadro se codifica con SU tiempo (i / fps), no con
   *  el reloj de pared. La duración y el ritmo salen exactos tarde lo que
   *  tarde el render. Devuelve `null` si el codificador falla (→ respaldo). */
  async function encodeTurntable(
    codec: { config: VideoEncoderConfig; codecId: string },
    out: HTMLCanvasElement,
    frames: number,
    fps: number,
    drawTurn: (i: number) => void,
    onProgress: (p: number) => void,
  ): Promise<Blob | null> {
    const chunks: EncodedFrame[] = [];
    let failed: unknown = null;
    const enc = new VideoEncoder({
      output: (chunk) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        chunks.push({ data, key: chunk.type === 'key', ms: Math.round(chunk.timestamp / 1000) });
      },
      error: (e) => {
        failed = e;
      },
    });
    const gop = Math.max(1, Math.round(fps * 2)); // un cuadro clave cada 2 s: se puede buscar
    try {
      enc.configure(codec.config);
      for (let i = 0; i < frames && !failed; i++) {
        if (disposed || contextLost) throw new Error('Se perdió el contexto 3D durante la grabación.');
        drawTurn(i);
        try {
          const frame = new VideoFrame(out, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps), alpha: 'discard' });
          enc.encode(frame, { keyFrame: i % gop === 0 });
          frame.close();
        } catch (e) {
          failed = e;
          break;
        }
        onProgress(((i + 1) / frames) * 0.98);
        // Se cede el hilo (progreso, cancelar) y se espera al codificador si se atrasa.
        do await nextTask();
        while (!failed && enc.state === 'configured' && enc.encodeQueueSize > 2);
      }
      if (!failed) {
        try {
          await enc.flush();
        } catch (e) {
          failed = e;
        }
      }
    } finally {
      if (enc.state !== 'closed') enc.close();
    }
    chunks.sort((a, b) => a.ms - b.ms);
    if (failed || chunks.length < frames || !chunks[0].key) {
      console.warn('[mockup3d] WebCodecs no pudo codificar el giro; se usa MediaRecorder.', failed);
      return null;
    }
    onProgress(1);
    return muxWebm(chunks, codec.codecId, out.width, out.height, fps, (frames * 1000) / fps);
  }

  /** Respaldo sin WebCodecs, en dos fases: primero se renderizan todos los
   *  cuadros y recién después se reproducen en tiempo real hacia MediaRecorder,
   *  sin pausas. (Grabar mientras se renderiza ata el ritmo del video a lo que
   *  tarda cada cuadro: salía más largo y a los saltos.) */
  async function recordTurntableRealtime(
    out: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    frames: number,
    fps: number,
    bitrate: number,
    drawTurn: (i: number) => void,
    onProgress: (p: number) => void,
  ): Promise<Blob> {
    // Fase 1: cuadros a JPEG (120 cuadros crudos de 1080p no entran en memoria).
    const shots: Blob[] = [];
    for (let i = 0; i < frames; i++) {
      if (disposed || contextLost) throw new Error('Se perdió el contexto 3D durante la grabación.');
      drawTurn(i);
      shots.push(
        await new Promise<Blob>((resolve, reject) => {
          out.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo guardar un cuadro del video.'))), 'image/jpeg', 0.95);
        }),
      );
      onProgress(((i + 1) / frames) * 0.7);
    }

    // Fase 2: reproducción a ritmo real.
    const stream = out.captureStream(0);
    const track = stream.getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
    const pushFrame = () => {
      if (track.requestFrame) track.requestFrame();
      else (stream as MediaStream & { requestFrame?: () => void }).requestFrame?.();
    };
    const mime = pickMime();
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: bitrate });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => {
      if (e.data.size) parts.push(e.data);
    };
    const stopped = new Promise<void>((resolve, reject) => {
      rec.onstop = () => resolve();
      rec.onerror = () => reject(new Error('Falló la grabación del video.'));
    });
    const frameMs = 1000 / fps;
    const AHEAD = 6; // cuadros decodificados por adelantado
    const queue: Promise<ImageBitmap>[] = [];
    for (let i = 0; i < Math.min(AHEAD, frames); i++) queue.push(createImageBitmap(shots[i]));
    try {
      let t0 = 0;
      for (let i = 0; i < frames; i++) {
        const bmp = await queue.shift()!;
        if (i + AHEAD < frames) queue.push(createImageBitmap(shots[i + AHEAD]));
        if (i === 0) {
          ctx.drawImage(bmp, 0, 0);
          rec.start();
          t0 = performance.now();
        } else {
          const wait = t0 + i * frameMs - performance.now();
          if (wait > 1) await sleep(wait);
          ctx.drawImage(bmp, 0, 0);
        }
        pushFrame();
        bmp.close();
        onProgress(0.7 + ((i + 1) / frames) * 0.3);
      }
      await sleep(Math.max(0, t0 + frames * frameMs - performance.now())); // el último cuadro también dura
      rec.stop();
      await stopped;
    } catch (err) {
      if (rec.state !== 'inactive') rec.stop();
      for (const q of queue) q.then((b) => b.close()).catch(() => {});
      throw err;
    } finally {
      for (const tr of stream.getTracks()) tr.stop();
    }
    return new Blob(parts, { type: rec.mimeType || mime || 'video/webm' });
  }

  async function recordTurntable(opts: TurntableOpts): Promise<Blob> {
    if (disposed || contextLost) throw new Error('El motor 3D no está disponible.');
    // Los códecs piden dimensiones pares.
    let [W, H] = clampSize(opts.width, opts.height);
    W -= W % 2;
    H -= H % 2;
    const fps = THREE.MathUtils.clamp(Math.round(opts.fps), 1, 60);
    const frames = Math.max(2, Math.round(opts.seconds * fps));
    const bitrate = Math.round(THREE.MathUtils.clamp(W * H * fps * 0.22, 6e6, 40e6));
    const codec = await pickVideoCodec(W, H, fps, bitrate);
    if (!codec && typeof MediaRecorder === 'undefined') throw new Error('Este navegador no puede grabar video.');
    if (disposed || contextLost) throw new Error('El motor 3D no está disponible.');
    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('No se pudo crear el lienzo de grabación.');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);

    const rig = makeExportRig(W, H);
    // La vuelta gira cámara + luces + entorno juntos alrededor del objetivo:
    // equivale a un producto girando sobre una tornamesa bajo luces fijas.
    const target = controls.target.clone();
    const off0 = camera.position.clone().sub(target);
    const angle0 = lightAngle;
    const opaque = backdrop.type !== 'transparent';
    // Si el producto entra en el cuadro al arrancar pero al girar se saldría
    // (algo asimétrico que pasa cerca de la cámara), se abre el plano.
    const z0 = rig.cam.zoom;
    const cStart = coverage(camera.position, target, camera.fov, W / H) * z0;
    let cMax = cStart;
    for (let i = 1; i < 24; i++) {
      vD.copy(off0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, (i / 24) * Math.PI * 2).add(target);
      cMax = Math.max(cMax, coverage(vD, target, camera.fov, W / H) * z0);
    }
    if (cStart <= 1 && cMax > 0.97 && cMax < 1e3) {
      rig.cam.zoom = (z0 * 0.97) / cMax;
      rig.cam.updateProjectionMatrix();
    }
    /** Dibuja el cuadro `i` de la vuelta en `out`. Sincrónico. */
    const drawTurn = (i: number): void => {
      const a = (i / frames) * Math.PI * 2;
      rig.cam.position.copy(off0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, a).add(target);
      rig.cam.lookAt(target);
      lightAngle = angle0 + a;
      applyLights();
      try {
        for (const tile of rig.tiles) renderTile(rig, tile, ctx, opaque ? 1 : 2, false);
      } finally {
        // Las luces vuelven a su lugar antes de ceder el hilo: el canvas
        // visible puede redibujarse en el medio sin verse afectado.
        lightAngle = angle0;
        applyLights();
      }
      if (!opaque) {
        // El video no tiene alfa: se compone sobre negro.
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = 'source-over';
      }
    };
    const progress = (p: number) => opts.onProgress?.(Math.min(1, p));
    try {
      if (codec) {
        const blob = await encodeTurntable(codec, out, frames, fps, drawTurn, progress);
        if (blob) return blob;
        if (typeof MediaRecorder === 'undefined') throw new Error('No se pudo codificar el video.');
      }
      return await recordTurntableRealtime(out, ctx, frames, fps, bitrate, drawTurn, progress);
    } finally {
      disposeExportRig(rig);
      invalidate();
    }
  }

  // -------------------------------------------------------------- picking ----
  interface PickEntry {
    mesh: THREE.Mesh;
    /** `undefined` = todavía sin armar; `null` = no indexable (raycast de three). */
    bvh: PickBvh | null | undefined;
  }
  interface PickHit {
    t: number;
    mat: THREE.Material;
    areaId: string | undefined;
    hasUv: boolean;
    u: number;
    v: number;
  }
  let pickEntries: PickEntry[] = [];
  let cancelPickIdle: (() => void) | null = null;

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const uvA = new THREE.Vector2();
  const uvB = new THREE.Vector2();
  const uvC = new THREE.Vector2();
  const uvOut = new THREE.Vector2();
  const pA = new THREE.Vector3();
  const pB = new THREE.Vector3();
  const pC = new THREE.Vector3();
  const pLocal = new THREE.Vector3();
  const pickInv = new THREE.Matrix4();
  const pickO = new THREE.Vector3();
  const pickD = new THREE.Vector3();
  const pickRaw: number[] = [];
  const pickHits: PickHit[] = [];
  const threeHits: THREE.Intersection[] = [];

  function ensurePickBvh(e: PickEntry): PickBvh | null {
    const geo = e.mesh.geometry;
    const b = e.bvh;
    if (b && b.geo === geo && b.version === (geo.getAttribute('position') as THREE.BufferAttribute | undefined)?.version) return b;
    const m = e.mesh as THREE.Mesh & { isInstancedMesh?: boolean; isSkinnedMesh?: boolean };
    // Multi-material, instancias y skinning quedan con el raycast de three.
    const plain = !Array.isArray(m.material) && !m.isInstancedMesh && !m.isSkinnedMesh;
    e.bvh = plain ? buildPickBvh(geo) : null;
    return e.bvh;
  }

  /** Relista las mallas del producto (conserva los índices ya armados) y los
   *  termina de armar en ratos libres, para que el primer clic no lo pague. */
  function refreshPickIndex(): void {
    const old = new Map(pickEntries.map((e) => [e.mesh, e]));
    pickEntries = [];
    productRoot.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) pickEntries.push(old.get(mesh) ?? { mesh, bvh: undefined });
    });
    cancelPickIdle?.();
    cancelPickIdle = null;
    const step = () => {
      cancelPickIdle = null;
      if (disposed) return;
      const e = pickEntries.find((x) => x.bvh === undefined);
      if (!e) return;
      ensurePickBvh(e);
      plan();
    };
    const plan = () => {
      if (typeof requestIdleCallback === 'function') {
        const id = requestIdleCallback(step, { timeout: 1500 });
        cancelPickIdle = () => cancelIdleCallback(id);
      } else {
        const id = setTimeout(step, 250);
        cancelPickIdle = () => clearTimeout(id);
      }
    };
    plan();
  }

  function areaOf(mat: THREE.Material, hasAttr: boolean): string | undefined {
    const id = mat.userData?.artAreaId as string | undefined;
    // Sin marca en el material pero con `artUv` y una sola zona: no hay ambigüedad.
    return id ?? (hasAttr && def && def.printAreas.length === 1 ? def.printAreas[0].id : undefined);
  }

  function pickArt(clientX: number, clientY: number): ArtHit | null {
    if (!def || !instance) return null;
    const r = canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
    const ray = raycaster.ray;
    pickHits.length = 0;
    for (const e of pickEntries) {
      const mesh = e.mesh;
      let shown = true;
      for (let o: THREE.Object3D | null = mesh; o && o !== scene; o = o.parent) {
        if (!o.visible) {
          shown = false;
          break;
        }
      }
      if (!shown) continue;
      const attr = mesh.geometry.getAttribute('artUv') as THREE.BufferAttribute | undefined;
      const bvh = ensurePickBvh(e);
      if (!bvh) {
        threeHits.length = 0;
        mesh.raycast(raycaster, threeHits);
        for (const hit of threeHits) {
          if (!hit.face) continue;
          const mat = Array.isArray(mesh.material) ? mesh.material[hit.face.materialIndex] ?? mesh.material[0] : mesh.material;
          if (!mat || !mat.visible) continue;
          const h: PickHit = { t: hit.distance, mat, areaId: areaOf(mat, !!attr), hasUv: false, u: 0, v: 0 };
          if (h.areaId && attr) {
            const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
            const { a, b, c } = hit.face;
            pA.fromBufferAttribute(pos, a);
            pB.fromBufferAttribute(pos, b);
            pC.fromBufferAttribute(pos, c);
            uvA.fromBufferAttribute(attr, a);
            uvB.fromBufferAttribute(attr, b);
            uvC.fromBufferAttribute(attr, c);
            mesh.worldToLocal(pLocal.copy(hit.point));
            if (THREE.Triangle.getInterpolation(pLocal, pA, pB, pC, uvA, uvB, uvC, uvOut)) {
              h.hasUv = true;
              h.u = uvOut.x;
              h.v = uvOut.y;
            }
          }
          pickHits.push(h);
        }
        continue;
      }
      const mat = mesh.material as THREE.Material;
      if (!mat || !mat.visible) continue;
      // El rayo pasa al espacio local sin normalizar la dirección: así `t`
      // sigue siendo distancia en el mundo y se puede ordenar entre mallas.
      pickInv.copy(mesh.matrixWorld).invert();
      pickO.copy(ray.origin).applyMatrix4(pickInv);
      pickD.copy(ray.origin).add(ray.direction).applyMatrix4(pickInv).sub(pickO);
      const mirrored = mesh.matrixWorld.determinant() < 0;
      pickRaw.length = 0;
      rayPickBvh(bvh, pickO.x, pickO.y, pickO.z, pickD.x, pickD.y, pickD.z, pickRaw);
      const areaId = areaOf(mat, !!attr);
      for (let i = 0; i < pickRaw.length; i += 5) {
        const front = (pickRaw[i + 4] === 1) !== mirrored;
        if (mat.side === THREE.FrontSide ? !front : mat.side === THREE.BackSide ? front : false) continue;
        const h: PickHit = { t: pickRaw[i], mat, areaId, hasUv: false, u: 0, v: 0 };
        if (areaId && attr) {
          const k = pickRaw[i + 1];
          const a = bvh.index ? bvh.index[k] : k;
          const b = bvh.index ? bvh.index[k + 1] : k + 1;
          const c = bvh.index ? bvh.index[k + 2] : k + 2;
          const wb = pickRaw[i + 2];
          const wc = pickRaw[i + 3];
          const wa = 1 - wb - wc;
          h.hasUv = true;
          h.u = attr.getX(a) * wa + attr.getX(b) * wb + attr.getX(c) * wc;
          h.v = attr.getY(a) * wa + attr.getY(b) * wb + attr.getY(c) * wc;
        }
        pickHits.push(h);
      }
    }
    pickHits.sort((a, b) => a.t - b.t);
    for (const h of pickHits) {
      if (h.areaId && h.hasUv && h.u >= 0 && h.u <= 1 && h.v >= 0 && h.v <= 1) return { areaId: h.areaId, u: h.u, v: 1 - h.v };
      // Lo traslúcido (vidrio, film) deja pasar el clic; lo opaco lo frena.
      const pm = h.mat as THREE.MeshPhysicalMaterial;
      if (h.mat.transparent || (pm.transmission ?? 0) > 0) continue;
      return null;
    }
    return null;
  }

  // -------------------------------------------------- tamaño y contexto ----
  function resize(): void {
    if (disposed) return;
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (w < 2 || h < 2) return;
    pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h, false);
    const bw = canvas.width;
    const bh = canvas.height;
    // En pantallas densas alcanza con MSAA 2x; el reflejo, a media resolución.
    const samples = pixelRatio >= 1.5 ? 2 : 4;
    if (screenT.hdr.samples !== samples) {
      disposeTargets(screenT);
      screenT = makeTargets(bw, bh, samples, pixelRatio >= 1.5 ? 0.5 : 1);
    } else {
      screenT.hdr.setSize(bw, bh);
      screenT.reflScale = pixelRatio >= 1.5 ? 0.5 : 1;
    }
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    applyInsets();
    // Si el usuario no movió la cámara, la vista se re-encuadra al nuevo aspecto.
    if (viewPristine && currentView && !anim) {
      const v = resolveView(currentView);
      if (v) applyPose(poseFor(v));
    }
    // Se dibuja ya mismo: cambiar el tamaño del canvas lo borra y parpadearía.
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    dirty = false;
    renderFrame();
    if (anim) invalidate();
  }

  const ro = new ResizeObserver(() => resize());
  ro.observe(host);

  const onContextLost = (e: Event) => {
    e.preventDefault(); // sin esto el navegador no intenta restaurarlo
    contextLost = true;
    anim = null;
  };
  const onContextRestored = () => {
    contextLost = false;
    // Los render targets se vacían: se regenera lo que estaba "horneado".
    pmrem?.dispose();
    pmrem = new THREE.PMREMGenerator(renderer);
    envRT = null;
    rebuildEnvironment();
    contactDirty = true;
    castDirty = true;
    renderer.shadowMap.needsUpdate = true;
    for (const t of Object.values(artTextures)) t.needsUpdate = true;
    invalidate();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  // ----------------------------------------------------------------- API ----
  const scenes: ScenePreset[] = SCENES.map(({ id, label, swatch, dark }) => ({ id, label, swatch, dark }));

  const api: StudioEngine = {
    canvas,
    scenes,
    onFrame: null,

    setProduct(d, opts, artCanvases) {
      // Mismo producto otra vez (p. ej. cambió un tamaño que cambia las zonas):
      // se conserva la cámara en vez de volver a la vista inicial.
      const sameProduct = def === d;
      disposeInstance();
      for (const t of Object.values(artTextures)) t.dispose();
      artTextures = {};
      def = d;
      options = {};
      for (const o of d.options) options[o.id] = o.default;
      Object.assign(options, opts);
      for (const area of d.areasFor?.(options) ?? d.printAreas) {
        let src = artCanvases[area.id];
        if (!src) {
          // Zona sin lienzo: textura transparente para que el producto arme igual.
          src = document.createElement('canvas');
          src.width = src.height = 4;
        }
        const tex = new THREE.CanvasTexture(src);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = maxAniso;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.userData.artAreaId = area.id;
        tex.name = `art:${area.id}`;
        artTextures[area.id] = tex;
      }
      build();
      const kept = sameProduct && currentView ? resolveView(currentView) : null;
      if (kept) {
        if (viewPristine) goTo(poseFor(kept), false);
        invalidate();
        return;
      }
      const v = viewsNow()[0];
      // Se guarda el id: si después cambian las opciones, la vista se re-resuelve.
      currentView = v?.id ?? null;
      viewPristine = true;
      if (v) goTo(poseFor(v), false);
      else goTo({ pos: new THREE.Vector3(radius * 1.6, center.y + radius * 0.8, radius * 3), target: center.clone(), fov: userFov ?? DEFAULT_FOV }, false);
      invalidate();
    },

    setOption(id, value) {
      if (!def) return;
      options[id] = value;
      let live = false;
      try {
        live = instance?.setOption?.(id, value) === true;
      } catch (err) {
        console.error(`[mockup3d] setOption("${id}") falló; se reconstruye.`, err);
      }
      if (live) {
        // Un cambio en vivo puede mover geometría: sombras al día por las dudas.
        renderer.shadowMap.needsUpdate = true;
        contactDirty = true;
        castDirty = true;
        refreshPickIndex();
      } else {
        build();
        // La cámara no se toca, salvo que las vistas dependan de las opciones
        // (otra pose, otro tamaño) y el usuario no la haya movido: ahí se
        // re-encuadra, igual que hace `setProduct` con el mismo producto.
        if (def.viewsFor && viewPristine && currentView) {
          const v = resolveView(currentView);
          if (v) goTo(poseFor(v), false);
        }
      }
      invalidate();
    },

    invalidateArt(areaId) {
      if (areaId) {
        const t = artTextures[areaId];
        if (t) t.needsUpdate = true;
      } else {
        for (const t of Object.values(artTextures)) t.needsUpdate = true;
      }
      invalidate();
    },

    setScene(id) {
      spec = getScene(id);
      rebuildEnvironment();
      applyLights();
      applyFloor();
      applyBackdrop();
      invalidate();
    },

    setBackdrop(b) {
      backdrop = b;
      applyBackdrop();
      applyFloor();
      invalidate();
    },

    setShadowStrength(v) {
      shadowStrength = THREE.MathUtils.clamp(v, 0, 1);
      applyFloor();
      invalidate();
    },

    setFloorReflection(v) {
      reflection = THREE.MathUtils.clamp(v, 0, 1);
      applyFloor();
      if (reflection <= 0.001) disposeRefl(screenT);
      invalidate();
    },

    setExposure(v) {
      exposure = THREE.MathUtils.clamp(v, 0, 2);
      invalidate();
    },

    setLightAngle(deg) {
      lightAngle = THREE.MathUtils.degToRad(deg);
      applyLights();
      invalidate();
    },

    setView(view, animate = true) {
      const v = resolveView(view);
      if (!v) return;
      currentView = view;
      viewPristine = true;
      goTo(poseFor(v), animate);
    },

    resetView() {
      const v = currentView ?? viewsNow()[0];
      if (v) api.setView(v, true);
    },

    setAutoRotate(on) {
      autoRotate = on;
      controls.autoRotate = on;
      if (on) anim = null;
      invalidate();
    },

    setFov(deg) {
      const fov = THREE.MathUtils.clamp(deg, 8, 90);
      userFov = fov;
      anim = null;
      // Dolly-zoom: se compensa la distancia para que el producto no cambie de tamaño.
      const k = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(fov) / 2);
      const off = camera.position.clone().sub(controls.target).multiplyScalar(k);
      const maxD = controls.maxDistance;
      controls.maxDistance = Infinity; // una focal larga necesita alejarse más que el límite de órbita
      applyPose({ pos: controls.target.clone().add(off), target: controls.target.clone(), fov });
      controls.maxDistance = Math.max(maxD, off.length() * 1.5);
      invalidate();
    },

    pickArt,

    setViewInsets(i) {
      insets.top = Math.max(0, i.top ?? 0);
      insets.right = Math.max(0, i.right ?? 0);
      insets.bottom = Math.max(0, i.bottom ?? 0);
      insets.left = Math.max(0, i.left ?? 0);
      applyInsets();
      // Igual que al cambiar de tamaño: si la cámara está "en vista", se re-encuadra.
      const v = viewPristine && currentView ? resolveView(currentView) : null;
      if (v) {
        if (anim) anim.to = poseFor(v);
        else applyPose(poseFor(v));
      }
      invalidate();
    },

    setOrbitEnabled(on) {
      orbitEnabled = on;
      controls.enabled = on;
    },

    renderToBlob,

    recordTurntable,

    resize,

    dispose() {
      if (disposed) return;
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      ro.disconnect();
      canvas.removeEventListener('dblclick', onDblClick);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      controls.dispose();
      cancelPickIdle?.();
      cancelPickIdle = null;
      pickEntries = [];
      disposeInstance();
      for (const t of Object.values(artTextures)) t.dispose();
      artTextures = {};
      try {
        kit.dispose();
      } catch (err) {
        console.error('[mockup3d] dispose del kit falló', err);
      }
      scene.environment = null;
      envRT?.dispose();
      pmrem?.dispose();
      pmrem = null;
      disposeTargets(screenT);
      contactA.dispose();
      contactB.dispose();
      castA.dispose();
      castB.dispose();
      keyLight.shadow.dispose();
      planeGeo.dispose();
      passQuad.geometry.dispose();
      for (const m of [floorLightMat, reflectMat, contactMat, castMat, castSilMat, accumMat, outputMat, blurMat, contactDepthMat]) m.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      api.onFrame = null;
    },
  };

  rebuildEnvironment();
  applyLights();
  applyFloor();
  applyBackdrop();
  resize();
  invalidate();
  return api;
}
