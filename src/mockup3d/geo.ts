// HELPERS DE GEOMETRÍA para los productos del Estudio 3D. Todo procedural:
// acá vive lo difícil (zonas imprimibles, siluetas infladas, torneados,
// deformadores) para que cada producto sea sólo "armar piezas".
//
// Convenciones (las mismas del contrato):
// - 1 unidad = 1 metro, Y arriba, el frente del producto mira a +Z.
// - `uv` = detalle del material EN METROS (la trama no se estira).
// - `artUv` = zona imprimible en [0,1]² (v = 1 arriba); fuera de rango no se
//   imprime. La orientación siempre es "como la ve quien mira esa cara":
//   u crece hacia la derecha del observador.
// - Ángulos cilíndricos: theta = atan2(x, z). 0 = frente (+Z), crece hacia +X
//   (la derecha de quien mira el frente).

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries as threeMergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
/** Hacia dónde mira una cara (desde dónde la ve el observador). */
export type Facing = '+z' | '-z' | '+x' | '-x' | '+y' | '-y';
export type Axis = 'x' | 'y' | 'z';
export type GeoInput = THREE.BufferGeometry | THREE.BufferGeometry[];

const TAU = Math.PI * 2;
const AXIS_INDEX: Record<Axis, number> = { x: 0, y: 1, z: 2 };
const list = (g: GeoInput): THREE.BufferGeometry[] => (Array.isArray(g) ? g : [g]);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Ejes "derecha" y "arriba" de una cara vista desde `facing`. Para '+y'
 *  (vista cenital) el frente del producto queda abajo; para '-y', arriba. */
export function facingFrame(facing: Facing): { right: Vec3; up: Vec3; normal: Vec3 } {
  switch (facing) {
    case '+z':
      return { right: [1, 0, 0], up: [0, 1, 0], normal: [0, 0, 1] };
    case '-z':
      return { right: [-1, 0, 0], up: [0, 1, 0], normal: [0, 0, -1] };
    case '+x':
      return { right: [0, 0, -1], up: [0, 1, 0], normal: [1, 0, 0] };
    case '-x':
      return { right: [0, 0, 1], up: [0, 1, 0], normal: [-1, 0, 0] };
    case '+y':
      return { right: [1, 0, 0], up: [0, 0, -1], normal: [0, 1, 0] };
    case '-y':
      return { right: [1, 0, 0], up: [0, 0, 1], normal: [0, -1, 0] };
  }
}

// ------------------------------------------------- atributos por esquina ----

/** Escribe un atributo calculado POR TRIÁNGULO. Si un vértice compartido
 *  recibe valores distintos desde dos triángulos (costura), se duplica: así
 *  no aparece la típica franja con la textura comprimida al revés. */
function assignPerCorner(
  geo: THREE.BufferGeometry,
  name: string,
  itemSize: number,
  compute: (ia: number, ib: number, ic: number, out: number[][]) => void,
): void {
  const pos = geo.getAttribute('position');
  const count = pos.count;
  const index = geo.getIndex();
  const out: number[][] = [new Array(itemSize).fill(0), new Array(itemSize).fill(0), new Array(itemSize).fill(0)];

  if (!index) {
    const arr = new Float32Array(count * itemSize);
    for (let t = 0; t + 2 < count; t += 3) {
      compute(t, t + 1, t + 2, out);
      for (let c = 0; c < 3; c++) for (let k = 0; k < itemSize; k++) arr[(t + c) * itemSize + k] = out[c][k];
    }
    geo.setAttribute(name, new THREE.BufferAttribute(arr, itemSize));
    return;
  }

  const idx = Array.from(index.array as ArrayLike<number>);
  const values: number[] = new Array(count * itemSize).fill(0);
  const assigned = new Uint8Array(count);
  const dupSrc: number[] = []; // vértice original de cada duplicado
  const dupKey = new Map<string, number>();
  const eps = 1e-6;
  for (let t = 0; t + 2 < idx.length; t += 3) {
    compute(idx[t], idx[t + 1], idx[t + 2], out);
    for (let c = 0; c < 3; c++) {
      const v = idx[t + c];
      const val = out[c];
      if (!assigned[v]) {
        assigned[v] = 1;
        for (let k = 0; k < itemSize; k++) values[v * itemSize + k] = val[k];
        continue;
      }
      let same = true;
      for (let k = 0; k < itemSize; k++) if (Math.abs(values[v * itemSize + k] - val[k]) > eps) same = false;
      if (same) continue;
      const key = `${v}|${val.map((x) => Math.round(x * 1e5)).join(',')}`;
      let nv = dupKey.get(key);
      if (nv === undefined) {
        nv = count + dupSrc.length;
        dupSrc.push(v);
        dupKey.set(key, nv);
        for (let k = 0; k < itemSize; k++) values.push(val[k]);
      }
      idx[t + c] = nv;
    }
  }

  if (dupSrc.length) {
    const total = count + dupSrc.length;
    for (const attrName of Object.keys(geo.attributes)) {
      if (attrName === name) continue;
      const a = geo.getAttribute(attrName) as THREE.BufferAttribute;
      const n = a.itemSize;
      const src = a.array as unknown as ArrayLike<number>;
      const arr = new Float32Array(total * n);
      arr.set(src as ArrayLike<number>);
      for (let d = 0; d < dupSrc.length; d++) for (let k = 0; k < n; k++) arr[(count + d) * n + k] = src[dupSrc[d] * n + k];
      geo.setAttribute(attrName, new THREE.BufferAttribute(arr, n, a.normalized));
    }
    geo.setIndex(idx);
  }
  geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(values), itemSize));
}

// ------------------------------------------------------------- artUv ----

export interface PlanarArtOpts {
  /** Cara que se imprime (define derecha/arriba). Default '+z'. */
  facing?: Facing;
  /** Centro del rectángulo imprimible, en coordenadas de la geometría. */
  center?: Vec3;
  /** Medidas del rectángulo en metros (= `physicalCm` de la zona / 100). */
  width: number;
  height: number;
  /** Giro del rectángulo sobre su normal, en radianes (antihorario visto de frente). */
  rotation?: number;
}

/** `artUv` por proyección PLANAR: el rectángulo dado → [0,1]²; lo demás cae
 *  fuera de rango. Ojo: proyecta a través de la pieza (el dorso recibiría el
 *  arte espejado): imprimí sólo la malla de esa cara (ver `splitByFacing`). */
export function setArtUvPlanar(geo: THREE.BufferGeometry, opts: PlanarArtOpts): THREE.BufferGeometry {
  const f = facingFrame(opts.facing ?? '+z');
  const c = opts.center ?? [0, 0, 0];
  const rot = opts.rotation ?? 0;
  const cs = Math.cos(rot);
  const sn = Math.sin(rot);
  // Ejes del rectángulo ya girados.
  const r: Vec3 = [f.right[0] * cs + f.up[0] * sn, f.right[1] * cs + f.up[1] * sn, f.right[2] * cs + f.up[2] * sn];
  const u: Vec3 = [f.up[0] * cs - f.right[0] * sn, f.up[1] * cs - f.right[1] * sn, f.up[2] * cs - f.right[2] * sn];
  const pos = geo.getAttribute('position');
  const arr = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) - c[0];
    const y = pos.getY(i) - c[1];
    const z = pos.getZ(i) - c[2];
    arr[i * 2] = 0.5 + (x * r[0] + y * r[1] + z * r[2]) / opts.width;
    arr[i * 2 + 1] = 0.5 + (x * u[0] + y * u[1] + z * u[2]) / opts.height;
  }
  geo.setAttribute('artUv', new THREE.BufferAttribute(arr, 2));
  return geo;
}

export interface CylindricalArtOpts {
  /** Ángulo del centro de la zona (rad). 0 = frente (+Z); π/2 = +X. */
  thetaCenter?: number;
  /** Cuánto abarca la zona alrededor del eje Y (rad). 2π = envolvente completa. */
  thetaLength: number;
  /** Rango de altura de la zona (m). */
  yMin: number;
  yMax: number;
  /** Eje del cilindro en XZ. Default [0, 0]. */
  center?: Vec2;
}

/** `artUv` CILÍNDRICO alrededor del eje Y (tazas, latas, botellas): rango
 *  angular + rango de altura → [0,1]². u crece hacia la derecha de quien
 *  mira desde afuera. La costura queda opuesta a `thetaCenter` y se resuelve
 *  duplicando vértices, así que sirve para cualquier malla de revolución.
 *  El ancho físico de la zona es `thetaLength * radio`. */
export function setArtUvCylindrical(geo: THREE.BufferGeometry, opts: CylindricalArtOpts): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const cx = opts.center?.[0] ?? 0;
  const cz = opts.center?.[1] ?? 0;
  const t0 = opts.thetaCenter ?? 0;
  const span = opts.thetaLength;
  const ySpan = opts.yMax - opts.yMin || 1;
  const delta = (i: number) => {
    let d = Math.atan2(pos.getX(i) - cx, pos.getZ(i) - cz) - t0;
    d -= Math.round(d / TAU) * TAU;
    return d;
  };
  assignPerCorner(geo, 'artUv', 2, (ia, ib, ic, out) => {
    const ids = [ia, ib, ic];
    const d = ids.map(delta);
    // Triángulo que cruza la costura: se lleva todo al lado donde está la mayoría.
    if (Math.max(d[0], d[1], d[2]) - Math.min(d[0], d[1], d[2]) > Math.PI) {
      const positives = d.filter((x) => x > 0).length;
      for (let k = 0; k < 3; k++) {
        if (positives >= 2 && d[k] < 0) d[k] += TAU;
        else if (positives < 2 && d[k] > 0) d[k] -= TAU;
      }
    }
    for (let k = 0; k < 3; k++) {
      out[k][0] = 0.5 + d[k] / span;
      out[k][1] = (pos.getY(ids[k]) - opts.yMin) / ySpan;
    }
  });
  return geo;
}

/** Deja `artUv` fuera de rango en toda la geometría (no imprime nada). Útil
 *  antes de fusionar piezas imprimibles con piezas lisas. */
export function clearArtUv(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  geo.setAttribute('artUv', new THREE.BufferAttribute(new Float32Array(n * 2).fill(-1), 2));
  return geo;
}

// ---------------------------------------------------- uv de detalle (m) ----

/** `uv` en metros por proyección plana sobre la cara `facing`. */
export function setUvPlanar(geo: THREE.BufferGeometry, facing: Facing = '+z'): THREE.BufferGeometry {
  const f = facingFrame(facing);
  const pos = geo.getAttribute('position');
  const arr = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    arr[i * 2] = x * f.right[0] + y * f.right[1] + z * f.right[2];
    arr[i * 2 + 1] = x * f.up[0] + y * f.up[1] + z * f.up[2];
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(arr, 2));
  return geo;
}

/** `uv` en metros para superficies de revolución sobre el eje Y:
 *  u = arco (theta · radio), v = altura. `radius` default: el radio máximo. */
export function setUvCylindrical(geo: THREE.BufferGeometry, radius?: number): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  let r = radius ?? 0;
  if (radius === undefined) for (let i = 0; i < pos.count; i++) r = Math.max(r, Math.hypot(pos.getX(i), pos.getZ(i)));
  const theta = (i: number) => Math.atan2(pos.getX(i), pos.getZ(i));
  assignPerCorner(geo, 'uv', 2, (ia, ib, ic, out) => {
    const ids = [ia, ib, ic];
    const d = ids.map(theta);
    if (Math.max(d[0], d[1], d[2]) - Math.min(d[0], d[1], d[2]) > Math.PI) {
      const positives = d.filter((x) => x > 0).length;
      for (let k = 0; k < 3; k++) {
        if (positives >= 2 && d[k] < 0) d[k] += TAU;
        else if (positives < 2 && d[k] > 0) d[k] -= TAU;
      }
    }
    for (let k = 0; k < 3; k++) {
      out[k][0] = d[k] * r;
      out[k][1] = pos.getY(ids[k]);
    }
  });
  return geo;
}

/** `uv` en metros tipo "caja" (triplanar aproximado): cada triángulo se
 *  proyecta sobre el plano de su normal dominante. Sirve para cualquier
 *  sólido cuando no hay un desenrollado mejor. */
export function setUvBox(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const p = [a, b, c];
  assignPerCorner(geo, 'uv', 2, (ia, ib, ic, out) => {
    a.fromBufferAttribute(pos, ia);
    b.fromBufferAttribute(pos, ib);
    c.fromBufferAttribute(pos, ic);
    n.subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    const ax = Math.abs(n.x);
    const ay = Math.abs(n.y);
    const az = Math.abs(n.z);
    for (let k = 0; k < 3; k++) {
      if (ay >= ax && ay >= az) {
        out[k][0] = p[k].x;
        out[k][1] = -p[k].z * Math.sign(n.y || 1);
      } else if (ax >= az) {
        out[k][0] = -p[k].z * Math.sign(n.x || 1);
        out[k][1] = p[k].y;
      } else {
        out[k][0] = p[k].x * Math.sign(n.z || 1);
        out[k][1] = p[k].y;
      }
    }
  });
  return geo;
}

// ------------------------------------------------------------ utilidades ----

/** Parte una geometría en "lo que mira hacia `facing`" y "el resto", por la
 *  normal de cada triángulo. Para imprimir sólo una cara de un sólido. */
export function splitByFacing(
  geo: THREE.BufferGeometry,
  facing: Facing | Vec3,
  minDot = 0.2,
): { facing: THREE.BufferGeometry; rest: THREE.BufferGeometry } {
  const dir = new THREE.Vector3(...(typeof facing === 'string' ? facingFrame(facing).normal : facing)).normalize();
  const src = geo.index ? geo.toNonIndexed() : geo;
  const pos = src.getAttribute('position');
  const tris = pos.count / 3;
  const pick: boolean[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let t = 0; t < tris; t++) {
    a.fromBufferAttribute(pos, t * 3);
    b.fromBufferAttribute(pos, t * 3 + 1);
    c.fromBufferAttribute(pos, t * 3 + 2);
    b.sub(a);
    c.sub(a);
    pick.push(b.cross(c).normalize().dot(dir) >= minDot);
  }
  const make = (want: boolean) => {
    const g = new THREE.BufferGeometry();
    const n = pick.filter((x) => x === want).length;
    for (const name of Object.keys(src.attributes)) {
      const at = src.getAttribute(name) as THREE.BufferAttribute;
      const arr = new Float32Array(n * 3 * at.itemSize);
      let o = 0;
      for (let t = 0; t < tris; t++) {
        if (pick[t] !== want) continue;
        for (let k = 0; k < 3 * at.itemSize; k++) arr[o++] = (at.array as ArrayLike<number>)[t * 3 * at.itemSize + k];
      }
      g.setAttribute(name, new THREE.BufferAttribute(arr, at.itemSize));
    }
    return g;
  };
  const res = { facing: make(true), rest: make(false) };
  if (src !== geo) src.dispose();
  return res;
}

/** Normales suaves soldando por POSICIÓN, a través de una o varias
 *  geometrías: las costuras entre piezas (frente/dorso de una silueta
 *  inflada, vértices duplicados por uv) quedan sin quiebre de luz.
 *  Ponderadas por área y ángulo. Todo queda liso: para una arista viva, no pases
 *  juntas las dos piezas que la forman. */
export function recomputeNormals(input: GeoInput): void {
  const geos = list(input);
  // Camino caliente (cientos de ms en remera/almohadón con claves string y
  // Vector3): todo en arrays tipados y una tabla hash de enteros.
  let total = 0;
  for (const geo of geos) total += geo.getAttribute('position').count;
  if (total === 0) return;
  const Q = 2e4; // soldadura a 0,05 mm
  // Coordenadas cuantizadas de cada grupo soldado y su normal acumulada.
  const qx = new Float64Array(total);
  const qy = new Float64Array(total);
  const qz = new Float64Array(total);
  const acc = new Float64Array(total * 3);
  const weld = new Int32Array(total); // vértice global → grupo
  let cap = 16;
  while (cap < total * 2) cap <<= 1;
  const table = new Int32Array(cap); // direccionamiento abierto; guarda grupo + 1
  const mask = cap - 1;
  let groups = 0;
  let base = 0;
  for (const geo of geos) {
    const pos = geo.getAttribute('position');
    const count = pos.count;
    for (let i = 0; i < count; i++) {
      const x = Math.round(pos.getX(i) * Q);
      const y = Math.round(pos.getY(i) * Q);
      const z = Math.round(pos.getZ(i) * Q);
      let h = (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791)) & mask;
      let g = -1;
      for (;;) {
        const slot = table[h];
        if (slot === 0) break;
        const cand = slot - 1;
        if (qx[cand] === x && qy[cand] === y && qz[cand] === z) {
          g = cand;
          break;
        }
        h = (h + 1) & mask;
      }
      if (g < 0) {
        g = groups++;
        qx[g] = x;
        qy[g] = y;
        qz[g] = z;
        table[h] = g + 1;
      }
      weld[base + i] = g;
    }
    const index = geo.getIndex();
    const n = index ? index.count : count;
    for (let t = 0; t + 2 < n; t += 3) {
      const i0 = index ? index.getX(t) : t;
      const i1 = index ? index.getX(t + 1) : t + 1;
      const i2 = index ? index.getX(t + 2) : t + 2;
      const ax = pos.getX(i0);
      const ay = pos.getY(i0);
      const az = pos.getZ(i0);
      const bx = pos.getX(i1);
      const by = pos.getY(i1);
      const bz = pos.getZ(i1);
      const cx = pos.getX(i2);
      const cy = pos.getY(i2);
      const cz = pos.getZ(i2);
      // Lados: u = b−a, v = c−a, w = c−b.
      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      const wx = cx - bx;
      const wy = cy - by;
      const wz = cz - bz;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      if (Math.sqrt(nx * nx + ny * ny + nz * nz) < 1e-16) continue;
      const lu = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
      const lv = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      const lw = Math.sqrt(wx * wx + wy * wy + wz * wz) || 1;
      // Peso = área × ángulo. El área (la normal sin normalizar) deja sin voz
      // a los triángulos aguja (su normal es ruido numérico); el ángulo
      // reparte bien en abanicos.
      const w0 = Math.acos(clamp((ux * vx + uy * vy + uz * vz) / (lu * lv), -1, 1));
      const w1 = Math.acos(clamp(-(ux * wx + uy * wy + uz * wz) / (lu * lw), -1, 1));
      const w2 = Math.acos(clamp((vx * wx + vy * wy + vz * wz) / (lv * lw), -1, 1));
      let o = weld[base + i0] * 3;
      acc[o] += nx * w0;
      acc[o + 1] += ny * w0;
      acc[o + 2] += nz * w0;
      o = weld[base + i1] * 3;
      acc[o] += nx * w1;
      acc[o + 1] += ny * w1;
      acc[o + 2] += nz * w1;
      o = weld[base + i2] * 3;
      acc[o] += nx * w2;
      acc[o + 1] += ny * w2;
      acc[o + 2] += nz * w2;
    }
    base += count;
  }
  base = 0;
  for (const geo of geos) {
    const count = geo.getAttribute('position').count;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const o = weld[base + i] * 3;
      const l = Math.sqrt(acc[o] * acc[o] + acc[o + 1] * acc[o + 1] + acc[o + 2] * acc[o + 2]);
      if (l > 1e-12) {
        arr[i * 3] = acc[o] / l;
        arr[i * 3 + 1] = acc[o + 1] / l;
        arr[i * 3 + 2] = acc[o + 2] / l;
      } else arr[i * 3 + 1] = 1;
    }
    geo.setAttribute('normal', new THREE.BufferAttribute(arr, 3));
    base += count;
  }
}

/** Fusiona geometrías en una sola malla (menos draw calls). Completa los
 *  atributos que falten (`uv` en cero, `artUv` fuera de rango) y unifica
 *  indexado. No dispone las de entrada. */
export function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const anyArt = geos.some((g) => g.hasAttribute('artUv'));
  const mixed = geos.some((g) => !!g.index) && geos.some((g) => !g.index);
  const made: THREE.BufferGeometry[] = [];
  const prepared = geos.map((g) => {
    let out = g;
    const own = () => {
      if (out === g) {
        out = g.clone();
        made.push(out);
      }
      return out;
    };
    if (mixed && g.index) {
      out = g.toNonIndexed();
      made.push(out);
    }
    const n = out.getAttribute('position').count;
    if (!out.hasAttribute('normal')) own().computeVertexNormals();
    if (!out.hasAttribute('uv')) own().setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    if (anyArt && !out.hasAttribute('artUv')) clearArtUv(own());
    // Sólo los atributos comunes: mergeGeometries exige el mismo set.
    for (const name of Object.keys(out.attributes)) {
      if (!['position', 'normal', 'uv', 'artUv'].includes(name)) own().deleteAttribute(name);
    }
    return out;
  });
  const merged = threeMergeGeometries(prepared, false);
  for (const g of made) g.dispose();
  if (!merged) throw new Error('[geo] mergeGeometries: atributos incompatibles');
  return merged;
}

/** castShadow / receiveShadow en todas las mallas de un árbol. */
export function setShadows(root: THREE.Object3D, cast = true, receive = true): void {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = cast;
      o.receiveShadow = receive;
    }
  });
}

/** Libera geometrías y materiales de un árbol (no las texturas: las de arte
 *  son del motor y las de detalle, del kit). Para el `dispose()` del producto. */
export function disposeTree(root: THREE.Object3D): void {
  const seen = new Set<{ dispose(): void }>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh && !(o as THREE.Line).isLine && !(o as THREE.Points).isPoints) return;
    if (m.geometry) seen.add(m.geometry);
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) if (mat) seen.add(mat);
    // InstancedMesh.dispose() es lo que suelta el buffer de instanceMatrix
    // (y el de instanceColor): sin esto se pierde uno por malla instanciada.
    if ((o as THREE.InstancedMesh).isInstancedMesh) seen.add(o as THREE.InstancedMesh);
  });
  for (const d of seen) d.dispose();
}

// ------------------------------------------------------- perfiles y torno ----

/** Redondea las esquinas de un perfil 2D. Cada punto es `[r, y, radio?]`:
 *  con radio > 0 esa esquina se reemplaza por un arco (fillet). */
export function filletProfile(points: [number, number, number?][], segments = 6): Vec2[] {
  const out: Vec2[] = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const [px, py, rad = 0] = points[i];
    if (i === 0 || i === n - 1 || rad <= 0) {
      out.push([px, py]);
      continue;
    }
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i + 1];
    const l1 = Math.hypot(ax - px, ay - py);
    const l2 = Math.hypot(bx - px, by - py);
    if (l1 < 1e-9 || l2 < 1e-9) {
      out.push([px, py]);
      continue;
    }
    const u1: Vec2 = [(ax - px) / l1, (ay - py) / l1];
    const u2: Vec2 = [(bx - px) / l2, (by - py) / l2];
    const phi = Math.acos(clamp(u1[0] * u2[0] + u1[1] * u2[1], -1, 1));
    if (phi < 1e-3 || Math.PI - phi < 1e-3) {
      out.push([px, py]);
      continue;
    }
    // Distancia desde la esquina a los puntos de tangencia, sin comerse más
    // de la mitad de cada tramo vecino.
    const tan = Math.tan(phi / 2);
    const t = Math.min(rad / tan, l1 * 0.5, l2 * 0.5);
    const r = t * tan;
    const bis: Vec2 = [u1[0] + u2[0], u1[1] + u2[1]];
    const bl = Math.hypot(bis[0], bis[1]);
    const cd = r / Math.sin(phi / 2);
    const cx = px + (bis[0] / bl) * cd;
    const cy = py + (bis[1] / bl) * cd;
    const a0 = Math.atan2(py + u1[1] * t - cy, px + u1[0] * t - cx);
    let a1 = Math.atan2(py + u2[1] * t - cy, px + u2[0] * t - cx);
    let da = a1 - a0;
    da -= Math.round(da / TAU) * TAU;
    a1 = a0 + da;
    const steps = Math.max(2, Math.round(segments * (Math.abs(da) / (Math.PI / 2))));
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (da * s) / steps;
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  return out;
}

export interface LatheOpts {
  /** Segmentos alrededor del eje. Default 96. */
  segments?: number;
  /** Quiebre de perfil (grados) a partir del cual la arista queda viva. Default 35. */
  creaseAngle?: number;
  /** Dónde arranca la vuelta (rad). Default π: la costura queda atrás. */
  thetaStart?: number;
  /** Default 2π (vuelta completa). */
  thetaLength?: number;
}

/** TORNEADO alrededor del eje Y desde un perfil `[radio, y]`. El perfil se
 *  recorre con el MATERIAL A LA IZQUIERDA: para la cara de afuera, de abajo
 *  hacia arriba; para un vaso hueco, seguí por el borde y bajá por adentro.
 *  Normales suaves (aristas vivas donde el perfil quiebra más que
 *  `creaseAngle`) y `uv` en metros (u = arco al radio máximo, v = largo de
 *  perfil). Usá `filletProfile` para redondear esquinas. */
export function lathe(profile: Vec2[], opts: LatheOpts = {}): THREE.BufferGeometry {
  const segs = Math.max(3, opts.segments ?? 96);
  const crease = Math.cos(THREE.MathUtils.degToRad(opts.creaseAngle ?? 35));
  const th0 = opts.thetaStart ?? Math.PI;
  const thLen = opts.thetaLength ?? TAU;

  // Limpia puntos repetidos.
  const pts: Vec2[] = [];
  for (const p of profile) {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-7) pts.push([Math.max(0, p[0]), p[1]]);
  }
  const n = pts.length;
  if (n < 2) return new THREE.BufferGeometry();

  // Normal de cada tramo (afuera = a la derecha del recorrido).
  const segN: Vec2[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dr = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const l = Math.hypot(dr, dy);
    segN.push([dy / l, -dr / l]);
  }
  // Anillos: uno por punto, o dos donde hay arista viva.
  interface Ring { r: number; y: number; nr: number; ny: number; v: number }
  const rings: Ring[] = [];
  const ringOfSegStart: number[] = []; // anillo donde arranca cada tramo
  let vLen = 0;
  let rMax = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) vLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    rMax = Math.max(rMax, pts[i][0]);
    const prev = i > 0 ? segN[i - 1] : null;
    const next = i < n - 1 ? segN[i] : null;
    const push = (nr: number, ny: number) => rings.push({ r: pts[i][0], y: pts[i][1], nr, ny, v: vLen });
    if (prev && next) {
      if (prev[0] * next[0] + prev[1] * next[1] < crease) {
        push(prev[0], prev[1]);
        ringOfSegStart.push(rings.length);
        push(next[0], next[1]);
      } else {
        const sx = prev[0] + next[0];
        const sy = prev[1] + next[1];
        const l = Math.hypot(sx, sy) || 1;
        ringOfSegStart.push(rings.length);
        push(sx / l, sy / l);
      }
    } else if (next) {
      ringOfSegStart.push(rings.length);
      push(next[0], next[1]);
    } else if (prev) push(prev[0], prev[1]);
  }

  const cols = segs + 1;
  const position = new Float32Array(rings.length * cols * 3);
  const normal = new Float32Array(rings.length * cols * 3);
  const uv = new Float32Array(rings.length * cols * 2);
  rings.forEach((ring, ri) => {
    for (let j = 0; j < cols; j++) {
      const rel = (j / segs) * thLen;
      const th = th0 + rel;
      const s = Math.sin(th);
      const c = Math.cos(th);
      const o = ri * cols + j;
      position[o * 3] = ring.r * s;
      position[o * 3 + 1] = ring.y;
      position[o * 3 + 2] = ring.r * c;
      normal[o * 3] = ring.nr * s;
      normal[o * 3 + 1] = ring.ny;
      normal[o * 3 + 2] = ring.nr * c;
      uv[o * 2] = rel * rMax;
      uv[o * 2 + 1] = ring.v;
    }
  });
  const index: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const r0 = ringOfSegStart[i];
    const r1 = r0 + 1;
    const pole0 = rings[r0].r < 1e-7;
    const pole1 = rings[r1].r < 1e-7;
    for (let j = 0; j < segs; j++) {
      const a = r0 * cols + j;
      const b = r1 * cols + j;
      const c = r0 * cols + j + 1;
      const d = r1 * cols + j + 1;
      if (!pole0) index.push(a, c, b);
      if (!pole1) index.push(b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(index);
  return geo;
}

// ------------------------------------------------------------- cajas ----

/** Caja con todas las aristas redondeadas (mismo radio), centrada en el
 *  origen, con `uv` en metros. Para una placa con esquinas de planta más
 *  grandes que el canto (mousepad, celular, tarjeta) usá `roundedPlate`. */
export function roundedBox(width: number, height: number, depth: number, radius: number, segments = 6): THREE.BufferGeometry {
  const r = Math.min(radius, width / 2, height / 2, depth / 2);
  const geo: THREE.BufferGeometry = new RoundedBoxGeometry(width, height, depth, segments, r);
  return setUvBox(geo);
}

/** Contorno de un rectángulo redondeado centrado en el origen, antihorario,
 *  con la normal exterior de cada punto. `segments` = divisiones por esquina. */
export function roundedRectOutline(
  width: number,
  height: number,
  radius: number,
  segments = 12,
  straightDivisions = 1,
): { points: Vec2[]; normals: Vec2[] } {
  const r = clamp(radius, 0, Math.min(width, height) / 2);
  const hx = width / 2 - r;
  const hy = height / 2 - r;
  const points: Vec2[] = [];
  const normals: Vec2[] = [];
  const corners: [number, number, number][] = [
    [hx, hy, 0],
    [-hx, hy, Math.PI / 2],
    [-hx, -hy, Math.PI],
    [hx, -hy, Math.PI * 1.5],
  ];
  const cs = r > 1e-9 ? Math.max(1, segments) : 0;
  corners.forEach(([cx, cy, a0], ci) => {
    for (let s = 0; s <= cs; s++) {
      const a = a0 + (cs ? (s / cs) * (Math.PI / 2) : Math.PI / 4);
      const nx = Math.cos(a);
      const ny = Math.sin(a);
      points.push([cx + nx * r, cy + ny * r]);
      normals.push(cs ? [nx, ny] : [Math.sign(nx) * Math.SQRT1_2, Math.sign(ny) * Math.SQRT1_2]);
    }
    // Divisiones intermedias del tramo recto hasta la esquina siguiente
    // (hacen falta si después se dobla la placa).
    const [nxC, nyC, na] = corners[(ci + 1) % 4];
    const from = points[points.length - 1];
    const to: Vec2 = [nxC + Math.cos(na) * r, nyC + Math.sin(na) * r];
    const nrm = normals[normals.length - 1];
    for (let d = 1; d < straightDivisions; d++) {
      const t = d / straightDivisions;
      points.push([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]);
      normals.push(cs ? [Math.round(nrm[0]), Math.round(nrm[1])] : nrm);
    }
  });
  return { points, normals };
}

export interface PlateOpts {
  width: number; // en X
  depth: number; // en Z
  thickness: number; // en Y (apoya en y = 0)
  /** Radio de las esquinas vistas en planta. */
  cornerRadius?: number;
  /** Radio del canto superior / inferior (≤ grosor/2 c/u y ≤ cornerRadius). */
  topEdge?: number;
  bottomEdge?: number;
  cornerSegments?: number; // default 14
  edgeSegments?: number; // default 5
  /** Divisiones de los tramos rectos y anillos de la tapa. Subilos sólo si
   *  después vas a doblar/deformar la placa. Default 1 y 1. */
  straightDivisions?: number;
  capRings?: number;
}

export interface Plate {
  /** Cara de arriba + su canto redondeado (normal +Y). */
  top: THREE.BufferGeometry;
  /** Pared vertical. */
  side: THREE.BufferGeometry;
  /** Canto inferior + cara de abajo. */
  bottom: THREE.BufferGeometry;
  /** Contorno exterior en planta (x, z), antihorario visto desde arriba. */
  outline: Vec2[];
}

/** PLACA de planta rectangular redondeada, acostada en XZ, apoyada en y = 0:
 *  mousepads, posavasos, celulares, tablets, tarjetas, tapas de cuaderno.
 *  Devuelve tres geometrías (arriba / pared / abajo) para darle a cada una
 *  su material; las normales coinciden en las uniones (no se ve costura).
 *  `uv` en metros. Parala con `geo.rotateX(Math.PI / 2)` si va vertical. */
export function roundedPlate(opts: PlateOpts): Plate {
  const { width: W, depth: D, thickness: T } = opts;
  const R = clamp(opts.cornerRadius ?? 0, 0, Math.min(W, D) / 2);
  const et = clamp(opts.topEdge ?? 0, 0, Math.min(T / 2, R > 0 ? R : T / 2));
  const eb = clamp(opts.bottomEdge ?? 0, 0, Math.min(T / 2, R > 0 ? R : T / 2));
  const cs = opts.cornerSegments ?? 14;
  const es = Math.max(1, opts.edgeSegments ?? 5);
  const capRings = Math.max(1, opts.capRings ?? 1);
  // Contorno en el plano (x, -z): así "antihorario" es visto desde arriba.
  const base = roundedRectOutline(W, D, R, cs, opts.straightDivisions ?? 1);
  const N = base.points.length;
  const perim: number[] = [0];
  for (let i = 0; i < N; i++) {
    const a = base.points[i];
    const b = base.points[(i + 1) % N];
    perim.push(perim[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }

  interface Builder { pos: number[]; nor: number[]; uv: number[]; idx: number[] }
  const mk = (): Builder => ({ pos: [], nor: [], uv: [], idx: [] });
  /** Anillo del contorno metido `inset` hacia adentro, a altura y. */
  const ring = (b: Builder, inset: number, y: number, ny: number, nh: number, uvMode: 'flat' | 'wall', arc: number, flip: number): number => {
    const start = b.pos.length / 3;
    const cols = uvMode === 'wall' ? N + 1 : N;
    for (let j = 0; j < cols; j++) {
      const i = j % N;
      const [px, py] = base.points[i];
      const [nx, nyy] = base.normals[i];
      const x = px - nx * inset;
      const z = -(py - nyy * inset);
      b.pos.push(x, y, z);
      b.nor.push(nx * nh, ny, -nyy * nh);
      if (uvMode === 'wall') b.uv.push(perim[j], y);
      // Tapa + canto "desenrollado": el canto sigue en uv a lo largo de su arco.
      else b.uv.push((x + nx * (inset + arc)) * flip, -(z - nyy * (inset + arc)));
    }
    return start;
  };
  const strip = (b: Builder, r0: number, r1: number, cols: number, closed: boolean, ccw: boolean) => {
    const m = closed ? cols : cols - 1;
    for (let j = 0; j < m; j++) {
      const a = r0 + j;
      const a2 = r0 + ((j + 1) % cols);
      const c = r1 + j;
      const c2 = r1 + ((j + 1) % cols);
      if (ccw) b.idx.push(a, a2, c, a2, c2, c);
      else b.idx.push(a, c, a2, a2, c, c2);
    }
  };
  /** Tapa plana: anillos escalados hacia el centro + abanico final. */
  const cap = (b: Builder, outer: number, inset: number, y: number, up: boolean) => {
    let prev = outer;
    const ny = up ? 1 : -1;
    const flip = up ? 1 : -1;
    for (let k = 1; k < capRings; k++) {
      const s = 1 - k / capRings;
      const start = b.pos.length / 3;
      for (let i = 0; i < N; i++) {
        const [px, py] = base.points[i];
        const [nx, nyy] = base.normals[i];
        const x = (px - nx * inset) * s;
        const z = -(py - nyy * inset) * s;
        b.pos.push(x, y, z);
        b.nor.push(0, ny, 0);
        b.uv.push(x * flip, -z);
      }
      strip(b, prev, start, N, true, up);
      prev = start;
    }
    const centre = b.pos.length / 3;
    b.pos.push(0, y, 0);
    b.nor.push(0, ny, 0);
    b.uv.push(0, 0);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      if (up) b.idx.push(prev + i, prev + j, centre);
      else b.idx.push(prev + j, prev + i, centre);
    }
  };
  const finish = (b: Builder): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.nor), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(b.uv), 2));
    g.setIndex(b.idx);
    return g;
  };

  // Arriba: del borde de la pared (a = 0) a la tapa (a = π/2).
  const top = mk();
  let prev = -1;
  const topSteps = et > 0 ? es : 0;
  for (let s = 0; s <= topSteps; s++) {
    const a = topSteps ? (s / topSteps) * (Math.PI / 2) : Math.PI / 2;
    const inset = et * (1 - Math.cos(a));
    const cur = ring(top, inset, T - et + et * Math.sin(a), Math.sin(a), Math.cos(a), 'flat', et * (Math.PI / 2 - a), 1);
    if (prev >= 0) strip(top, prev, cur, N, true, true);
    prev = cur;
  }
  cap(top, prev, et, T, true);

  // Pared.
  const side = mk();
  const w0 = ring(side, 0, eb, 0, 1, 'wall', 0, 1);
  const w1 = ring(side, 0, T - et, 0, 1, 'wall', 0, 1);
  strip(side, w0, w1, N + 1, false, true);

  // Abajo: de la pared (a = 0) a la base (a = π/2).
  const bottom = mk();
  prev = -1;
  const botSteps = eb > 0 ? es : 0;
  for (let s = 0; s <= botSteps; s++) {
    const a = botSteps ? (s / botSteps) * (Math.PI / 2) : Math.PI / 2;
    const inset = eb * (1 - Math.cos(a));
    const cur = ring(bottom, inset, eb - eb * Math.sin(a), -Math.sin(a), Math.cos(a), 'flat', eb * (Math.PI / 2 - a), -1);
    if (prev >= 0) strip(bottom, prev, cur, N, true, false);
    prev = cur;
  }
  cap(bottom, prev, eb, 0, false);

  return { top: finish(top), side: finish(side), bottom: finish(bottom), outline: base.points.map(([x, y]) => [x, -y] as Vec2) };
}

// ------------------------------------------------------------- tubos ----

export interface TubeOpts {
  /** Radio (m). Con `radiusY` distinto la sección es elíptica. */
  radius: number;
  radiusY?: number;
  tubularSegments?: number; // default 64
  radialSegments?: number; // default 14
  closed?: boolean;
  /** Tapas planas en los extremos (si no es cerrado). Default true. */
  caps?: boolean;
  /** Fija la orientación de la sección: `radiusY` queda alineado con este
   *  vector (proyectado) y `radius` perpendicular. Sin esto la orientación
   *  la decide el transporte paralelo de la curva (bien para sección redonda). */
  up?: Vec3;
  /** Escala del radio a lo largo (t en 0..1) y alrededor (phi en rad); `s`
   *  es la distancia recorrida en metros. Para afinar puntas o dar relieve
   *  (p. ej. hilos de un cosido). En tubos cerrados el patrón tiene que ser
   *  periódico en el largo total (redondeá la cantidad de repeticiones). */
  radiusAt?: (t: number, s: number, phi: number) => number;
}

/** TUBO a lo largo de una curva (asas, cordones, tiras, ribetes), con sección
 *  redonda o elíptica y `uv` en metros (u = largo, v = contorno). */
export function tubeAlong(path: THREE.Curve<THREE.Vector3> | THREE.Vector3[], opts: TubeOpts): THREE.BufferGeometry {
  const closed = opts.closed ?? false;
  const curve = Array.isArray(path) ? new THREE.CatmullRomCurve3(path, closed, 'centripetal') : path;
  const ts = Math.max(2, opts.tubularSegments ?? 64);
  const rs = Math.max(3, opts.radialSegments ?? 14);
  const rx = opts.radius;
  const ry = opts.radiusY ?? opts.radius;
  const frames = curve.computeFrenetFrames(ts, closed);
  const length = curve.getLength();
  const girth = Math.PI * (rx + ry);
  const cols = rs + 1;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const P = new THREE.Vector3();
  const shaped = !!opts.radiusAt;
  const upV = opts.up ? new THREE.Vector3(...opts.up).normalize() : null;
  for (let i = 0; i <= ts; i++) {
    const t = i / ts;
    curve.getPointAt(closed && i === ts ? 0 : t, P);
    let Nn = frames.normals[i];
    let B = frames.binormals[i];
    if (upV) {
      const T = frames.tangents[i];
      B = upV.clone().addScaledVector(T, -upV.dot(T));
      if (B.lengthSq() < 1e-10) B = frames.binormals[i];
      else B.normalize();
      Nn = new THREE.Vector3().crossVectors(B, T).normalize();
    }
    // En un tubo cerrado el último anillo repite al primero (misma fase).
    const wrap = closed && i === ts;
    for (let j = 0; j < cols; j++) {
      const phi = (j / rs) * TAU;
      const k = opts.radiusAt ? opts.radiusAt(wrap ? 0 : t, wrap ? 0 : t * length, j === rs ? 0 : phi) : 1;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      pos.push(P.x + (Nn.x * c * rx + B.x * s * ry) * k, P.y + (Nn.y * c * rx + B.y * s * ry) * k, P.z + (Nn.z * c * rx + B.z * s * ry) * k);
      // Normal de la elipse (gradiente), no el radio.
      const nx = Nn.x * c * ry + B.x * s * rx;
      const ny = Nn.y * c * ry + B.y * s * rx;
      const nz = Nn.z * c * ry + B.z * s * rx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nor.push(nx / l, ny / l, nz / l);
      uv.push(t * length, (j / rs) * girth);
    }
  }
  if (closed) {
    // El último anillo ES el primero: copia exacta para que no quede rendija.
    const last = ts * cols * 3;
    for (let k = 0; k < cols * 3; k++) {
      pos[last + k] = pos[k];
      nor[last + k] = nor[k];
    }
  }
  for (let i = 0; i < ts; i++) {
    for (let j = 0; j < rs; j++) {
      const a = i * cols + j;
      const b = (i + 1) * cols + j;
      const c = i * cols + j + 1;
      const d = (i + 1) * cols + j + 1;
      idx.push(a, c, b, c, d, b);
    }
  }
  if (!closed && (opts.caps ?? true)) {
    for (const end of [0, ts]) {
      const t = end / ts;
      curve.getPointAt(t, P);
      const T = frames.tangents[end];
      const sign = end === 0 ? -1 : 1;
      const centre = pos.length / 3;
      pos.push(P.x, P.y, P.z);
      nor.push(T.x * sign, T.y * sign, T.z * sign);
      uv.push(t * length, 0);
      const start = pos.length / 3;
      for (let j = 0; j < cols; j++) {
        const src = (end * cols + j) * 3;
        pos.push(pos[src], pos[src + 1], pos[src + 2]);
        nor.push(T.x * sign, T.y * sign, T.z * sign);
        uv.push(t * length + (pos[src] - P.x), pos[src + 1] - P.y);
      }
      for (let j = 0; j < rs; j++) {
        if (end === 0) idx.push(centre, start + j + 1, start + j);
        else idx.push(centre, start + j, start + j + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  geo.setIndex(idx);
  // Con relieve, la normal analítica ya no vale.
  if (shaped) recomputeNormals(geo);
  return geo;
}

// -------------------------------------------------- silueta inflada ----

export interface InflateOpts {
  /** Grosor máximo de la cara frontal medido desde el plano medio (m). */
  depth: number;
  /** Ídem para el dorso. Default = `depth`. 0 = dorso plano. */
  depthBack?: number;
  /** Radio del canto redondeado (m): la franja pegada al borde donde la
   *  superficie sube casi vertical. Default = `depth`. 0 = sin canto. */
  rim?: number;
  /** Parte del grosor (0..1) que ya se alcanza al terminar el canto.
   *  1 = losa de canto redondo (tela doble, funda); 0.25 = almohadón. Default 0.5. */
  rimShare?: number;
  /** Distancia al borde (m) a la que se llega al grosor máximo. Default: el
   *  "radio interior" de la silueta (el punto más lejano del borde). */
  falloff?: number;
  /** Curva de la panza entre el canto y `falloff`: 2 = parábola (almohada),
   *  1 = cono, >2 = más chata arriba. Default 2. */
  power?: number;
  /** Tamaño de triángulo (m). Default: lado mayor / 90. */
  cell?: number;
  /** Anillos de malla dentro del canto. Default 5. */
  rimRings?: number;
  /** Pasadas de desenfoque de la panza (borra la cresta del eje medio en
   *  mangas y tiras; cada pasada ≈ 0,7 celdas de radio). Default 8. */
  smooth?: number;
  /** Multiplicador local del grosor (x, y en metros). */
  thicknessAt?: (x: number, y: number) => number;
  /** Agujeros, si el contorno se pasa como lista de puntos. */
  holes?: Vec2[][];
  /** Divisiones por curva al muestrear un `THREE.Shape`. Default 24. */
  curveDivisions?: number;
  /** Ángulo (grados) desde el que un vértice del contorno se trata como
   *  esquina y se conserva tal cual al remuestrear. Default 28. */
  cornerAngle?: number;
}

export interface Inflated {
  /** Cara frontal (normal hacia +Z) y dorso (hacia −Z). Comparten el borde y
   *  sus normales, así que no se ve costura. Traen `position`, `normal`,
   *  `uv` (m) y `edgeDist` (distancia al borde, m, 1 float). */
  front: THREE.BufferGeometry;
  back: THREE.BufferGeometry;
  /** Contorno exterior remuestreado (antihorario). */
  outline: Vec2[];
  /** Radio interior de la silueta (m). */
  inradius: number;
}

function signedArea(loop: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function cleanLoop(loop: Vec2[], ccw: boolean): Vec2[] {
  const out: Vec2[] = [];
  for (const p of loop) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-7) out.push([p[0], p[1]]);
  }
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-7) out.pop();
  if (signedArea(out) > 0 !== ccw) out.reverse();
  return out;
}

/** Remuestrea un contorno cerrado a paso ~`step`, conservando las esquinas. */
function resampleLoop(loop: Vec2[], step: number, cornerDeg: number): Vec2[] {
  const n = loop.length;
  const cosC = Math.cos(THREE.MathUtils.degToRad(cornerDeg));
  const corners: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = loop[(i + n - 1) % n];
    const b = loop[i];
    const c = loop[(i + 1) % n];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    const dot = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / (l1 * l2);
    if (dot < cosC) corners.push(i);
  }
  if (!corners.length) corners.push(0);
  const out: Vec2[] = [];
  for (let k = 0; k < corners.length; k++) {
    const from = corners[k];
    const to = corners[(k + 1) % corners.length];
    const run: Vec2[] = [];
    for (let i = from; ; i = (i + 1) % n) {
      run.push(loop[i]);
      if (i === to && run.length > 1) break;
      if (run.length > n + 1) break;
    }
    const acc: number[] = [0];
    for (let i = 1; i < run.length; i++) acc.push(acc[i - 1] + Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]));
    const total = acc[acc.length - 1];
    const parts = Math.max(1, Math.round(total / step));
    let j = 0;
    for (let s = 0; s < parts; s++) {
      const d = (s / parts) * total;
      while (j < acc.length - 2 && acc[j + 1] < d) j++;
      const seg = acc[j + 1] - acc[j] || 1;
      const t = (d - acc[j]) / seg;
      out.push([run[j][0] + (run[j + 1][0] - run[j][0]) * t, run[j][1] + (run[j + 1][1] - run[j][1]) * t]);
    }
  }
  return out;
}

function pointInLoop(x: number, y: number, loop: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i];
    const b = loop[j];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Cruces de la recta horizontal `y` con el contorno, ordenados por x. Un
 *  punto (x, y) está adentro si le queda una cantidad impar de cruces a la
 *  derecha: misma regla (y misma cuenta) que `pointInLoop`, pero el contorno
 *  se recorre una vez por fila y no una vez por nodo de grilla. */
function rowCrossings(loop: Vec2[], y: number, out: number[]): number[] {
  out.length = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i];
    const b = loop[j];
    if (a[1] > y !== b[1] > y) out.push(((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]);
  }
  return out.sort((p, q) => p - q);
}

/** Barrido de una fila de grilla (x creciente) contra contorno + agujeros:
 *  `inside(x)` equivale a "dentro del primero y fuera del resto". */
function makeRowTester(loops: Vec2[][]): { setRow(y: number): void; inside(x: number): boolean } {
  const xs: number[][] = loops.map(() => []);
  const ptr = new Int32Array(loops.length);
  return {
    setRow(y) {
      for (let l = 0; l < loops.length; l++) rowCrossings(loops[l], y, xs[l]);
      ptr.fill(0);
    },
    inside(x) {
      for (let l = 0; l < loops.length; l++) {
        const row = xs[l];
        let k = ptr[l];
        while (k < row.length && !(x < row[k])) k++;
        ptr[l] = k;
        const odd = ((row.length - k) & 1) === 1;
        if (l === 0 ? !odd : odd) return false;
      }
      return true;
    },
  };
}

/** Distancia punto–polilíneas con una grilla espacial de segmentos. */
function makeDistanceField(loops: Vec2[][], cellSize: number): (x: number, y: number) => number {
  const segs: number[] = []; // ax, ay, bx, by
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      segs.push(a[0], a[1], b[0], b[1]);
      minX = Math.min(minX, a[0]);
      minY = Math.min(minY, a[1]);
      maxX = Math.max(maxX, a[0]);
      maxY = Math.max(maxY, a[1]);
    }
  }
  const segDist2 = (s: number, x: number, y: number) => {
    const ax = segs[s];
    const ay = segs[s + 1];
    const dx = segs[s + 2] - ax;
    const dy = segs[s + 3] - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1) : 0;
    const ex = x - (ax + dx * t);
    const ey = y - (ay + dy * t);
    return ex * ex + ey * ey;
  };
  const makeLevel = (cs: number) => {
    const nx = Math.max(1, Math.ceil((maxX - minX) / cs));
    const ny = Math.max(1, Math.ceil((maxY - minY) / cs));
    const buckets: number[][] = Array.from({ length: nx * ny }, () => []);
    for (let s = 0; s < segs.length; s += 4) {
      const x0 = clamp(Math.floor((Math.min(segs[s], segs[s + 2]) - minX) / cs), 0, nx - 1);
      const x1 = clamp(Math.floor((Math.max(segs[s], segs[s + 2]) - minX) / cs), 0, nx - 1);
      const y0 = clamp(Math.floor((Math.min(segs[s + 1], segs[s + 3]) - minY) / cs), 0, ny - 1);
      const y1 = clamp(Math.floor((Math.max(segs[s + 1], segs[s + 3]) - minY) / cs), 0, ny - 1);
      for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) buckets[gy * nx + gx].push(s);
    }
    const rings = Math.max(nx, ny) + 1;
    return (x: number, y: number) => {
      const gx = clamp(Math.floor((x - minX) / cs), 0, nx - 1);
      const gy = clamp(Math.floor((y - minY) / cs), 0, ny - 1);
      let best = Infinity;
      // Anillos de celdas crecientes hasta que el mejor hallazgo ya no pueda mejorar.
      for (let ring = 0; ring < rings; ring++) {
        const x0 = gx - ring;
        const x1 = gx + ring;
        const y0 = gy - ring;
        const y1 = gy + ring;
        for (let cy = y0; cy <= y1; cy++) {
          if (cy < 0 || cy >= ny) continue;
          const edgeRow = cy === y0 || cy === y1;
          for (let cx = x0; cx <= x1; cx += edgeRow ? 1 : Math.max(1, x1 - x0)) {
            if (cx < 0 || cx >= nx) continue;
            const bucket = buckets[cy * nx + cx];
            for (let k = 0; k < bucket.length; k++) {
              const d = segDist2(bucket[k], x, y);
              if (d < best) best = d;
            }
          }
        }
        if (best < Infinity && Math.sqrt(best) <= ring * cs) break;
      }
      return Math.sqrt(best);
    };
  };
  // Dos niveles: lejos del borde, la grilla fina obliga a barrer cientos de
  // celdas vacías por consulta (era lo más caro del inflado). Las consultas
  // vienen en orden espacial, así que la distancia anterior dice qué nivel
  // conviene. Los dos devuelven el mínimo exacto: el resultado no cambia.
  const fine = makeLevel(cellSize);
  const coarse = makeLevel(cellSize * 5);
  let prev = 0;
  return (x, y) => (prev = prev > cellSize * 4 ? coarse(x, y) : fine(x, y));
}

/** SILUETA INFLADA: de un contorno 2D (en el plano XY, metros) a una malla
 *  cerrada frente + dorso tipo almohada: grosor cero en el borde, canto
 *  redondeado y panza hacia el centro. Es la base de remeras, buzos, bolsas,
 *  almohadones, medias, gorros planos…
 *
 *  Malla: anillos paralelos al borde dentro del canto (ahí está toda la
 *  curvatura), grilla regular en el interior y una franja triangulada entre
 *  ambos. Después se le puede aplicar `wrinkle` / `bend` / `taper` a
 *  `[front, back]` juntas (el borde sigue cerrado). */
export function inflate(shape: THREE.Shape | Vec2[], opts: InflateOpts): Inflated {
  // 1. Contornos orientados: exterior antihorario, agujeros horarios → el
  //    material siempre queda a la izquierda del recorrido.
  let outerRaw: Vec2[];
  let holesRaw: Vec2[][];
  if (Array.isArray(shape)) {
    outerRaw = shape;
    holesRaw = opts.holes ?? [];
  } else {
    const ex = shape.extractPoints(opts.curveDivisions ?? 24);
    outerRaw = ex.shape.map((p) => [p.x, p.y] as Vec2);
    holesRaw = ex.holes.map((h) => h.map((p) => [p.x, p.y] as Vec2)).concat(opts.holes ?? []);
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of outerRaw) {
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
  }
  const cell = opts.cell ?? Math.max(maxX - minX, maxY - minY) / 90;
  const cornerDeg = opts.cornerAngle ?? 28;
  const loops: Vec2[][] = [resampleLoop(cleanLoop(outerRaw, true), cell, cornerDeg)];
  for (const h of holesRaw) if (h.length >= 3) loops.push(resampleLoop(cleanLoop(h, false), cell, cornerDeg));
  const dist = makeDistanceField(loops, cell * 3);

  const rim = Math.max(0, opts.rim ?? opts.depth);
  // Sin canto igual va una franja de malla pegada al borde: si no, earcut
  // uniría vértices del borde entre sí (triángulos de grosor cero).
  const K = rim > 0 ? Math.max(1, opts.rimRings ?? 5) : 1;
  const band = rim > 0 ? rim : cell * 0.6;
  const cosCorner = Math.cos(THREE.MathUtils.degToRad(cornerDeg));

  // 2. Vértices. Primero los anillos de cada contorno (anillo 0 = el borde).
  const vx: number[] = [];
  const vy: number[] = [];
  const tris: number[] = [];
  const innerLoops: number[][] = []; // índices del anillo más interno de cada contorno
  for (const loop of loops) {
    const n = loop.length;
    // Normal unitaria hacia el material (promedio de los dos tramos) y tope
    // de cuánto puede entrar cada vértice: hasta el EJE MEDIO, es decir
    // mientras su punto más cercano del borde siga siendo él mismo. Así los
    // anillos nunca se cruzan: en una esquina convexa se apilan sobre la
    // bisectriz y en una tira angosta frenan antes de la mitad.
    const inw: Vec2[] = [];
    const limit: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = loop[(i + n - 1) % n];
      const b = loop[i];
      const c = loop[(i + 1) % n];
      const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
      const n1: Vec2 = [-(b[1] - a[1]) / l1, (b[0] - a[0]) / l1];
      const n2: Vec2 = [-(c[1] - b[1]) / l2, (c[0] - b[0]) / l2];
      let mx = n1[0] + n2[0];
      let my = n1[1] + n2[1];
      const ml = Math.hypot(mx, my);
      if (ml < 1e-9) {
        mx = n1[0];
        my = n1[1];
      } else {
        mx /= ml;
        my /= ml;
      }
      inw.push([mx, my]);
      // Tolerancia: en una curva suave muestreada, la distancia real al
      // polígono es t·cos(medio giro); en una esquina viva convexa no se
      // perdona nada (ese vértice se queda en el borde).
      const cosTurn = n1[0] * n2[0] + n1[1] * n2[1];
      const ratio = cosTurn > cosCorner ? Math.sqrt((1 + cosTurn) / 2) * 0.997 : 0.9995;
      const ok = (t: number) => dist(b[0] + mx * t, b[1] + my * t) >= t * ratio - 1e-9;
      if (ok(band)) {
        limit.push(band);
        continue;
      }
      let lo = 0;
      let hi = band;
      for (let it = 0; it < 16; it++) {
        const mid = (lo + hi) / 2;
        if (ok(mid)) lo = mid;
        else hi = mid;
      }
      limit.push(lo * 0.9);
    }
    const base = vx.length;
    for (let j = 0; j <= K; j++) {
      // Espaciado coseno: anillos más juntos contra el borde, donde la
      // superficie arranca vertical.
      const f = 1 - Math.cos((j / K) * (Math.PI / 2));
      for (let i = 0; i < n; i++) {
        const d = Math.min(f * band, limit[i]);
        vx.push(loop[i][0] + inw[i][0] * d);
        vy.push(loop[i][1] + inw[i][1] * d);
      }
      if (j > 0) {
        const r0 = base + (j - 1) * n;
        const r1 = base + j * n;
        for (let i = 0; i < n; i++) {
          const i2 = (i + 1) % n;
          tris.push(r0 + i, r0 + i2, r1 + i, r0 + i2, r1 + i2, r1 + i);
        }
      }
    }
    const inner: number[] = [];
    for (let i = 0; i < n; i++) inner.push(base + K * n + i);
    innerLoops.push(inner);
  }
  const innerPts: Vec2[][] = innerLoops.map((l) => l.map((i) => [vx[i], vy[i]] as Vec2));

  // 3. Grilla interior: nodos adentro del anillo más interno y lejos de él.
  const innerDist = makeDistanceField(innerPts, cell * 3);
  const gx0 = minX - cell * 0.5;
  const gy0 = minY - cell * 0.5;
  const gw = Math.ceil((maxX - minX) / cell) + 2;
  const gh = Math.ceil((maxY - minY) / cell) + 2;
  const node = new Int32Array(gw * gh).fill(-1);
  const keep = new Uint8Array(gw * gh);
  const innerRow = makeRowTester(innerPts);
  for (let j = 0; j < gh; j++) {
    const y = gy0 + j * cell;
    innerRow.setRow(y);
    for (let i = 0; i < gw; i++) {
      const x = gx0 + i * cell;
      if (!innerRow.inside(x)) continue;
      if (innerDist(x, y) < cell * 0.62) continue;
      keep[j * gw + i] = 1;
    }
  }
  const cw = gw - 1;
  const ch = gh - 1;
  const cellOn = new Uint8Array(cw * ch);
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      if (keep[j * gw + i] && keep[j * gw + i + 1] && keep[(j + 1) * gw + i] && keep[(j + 1) * gw + i + 1]) cellOn[j * cw + i] = 1;
    }
  }
  // Sin "moños" (dos celdas que sólo se tocan en un vértice): romperían la
  // extracción del borde de la grilla.
  for (let changed = true; changed; ) {
    changed = false;
    for (let j = 1; j < ch; j++) {
      for (let i = 1; i < cw; i++) {
        const a = cellOn[(j - 1) * cw + i - 1];
        const b = cellOn[(j - 1) * cw + i];
        const c = cellOn[j * cw + i - 1];
        const d = cellOn[j * cw + i];
        if (a && d && !b && !c) {
          cellOn[j * cw + i] = 0;
          changed = true;
        } else if (b && c && !a && !d) {
          cellOn[j * cw + i - 1] = 0;
          changed = true;
        }
      }
    }
  }
  const nodeId = (i: number, j: number): number => {
    const k = j * gw + i;
    if (node[k] < 0) {
      node[k] = vx.length;
      vx.push(gx0 + i * cell);
      vy.push(gy0 + j * cell);
    }
    return node[k];
  };
  // Aristas de borde de la grilla (dirigidas, antihorarias por celda).
  const next = new Map<number, number>();
  const edge = (from: number, to: number) => next.set(from, to);
  for (let j = 0; j < ch; j++) {
    for (let i = 0; i < cw; i++) {
      if (!cellOn[j * cw + i]) continue;
      const a = nodeId(i, j);
      const b = nodeId(i + 1, j);
      const c = nodeId(i + 1, j + 1);
      const d = nodeId(i, j + 1);
      // Diagonal alternada: la malla no queda con "veta".
      if ((i + j) % 2) tris.push(a, b, c, a, c, d);
      else tris.push(a, b, d, b, c, d);
      if (j === 0 || !cellOn[(j - 1) * cw + i]) edge(a, b);
      if (i === cw - 1 || !cellOn[j * cw + i + 1]) edge(b, c);
      if (j === ch - 1 || !cellOn[(j + 1) * cw + i]) edge(c, d);
      if (i === 0 || !cellOn[j * cw + i - 1]) edge(d, a);
    }
  }
  const gridOuter: number[][] = []; // bordes exteriores de la grilla (antihorarios)
  const gridInner: number[][] = []; // bordes alrededor de agujeros (horarios)
  const visited = new Set<number>();
  for (const start of next.keys()) {
    if (visited.has(start)) continue;
    const loop: number[] = [];
    let cur = start;
    while (!visited.has(cur)) {
      visited.add(cur);
      loop.push(cur);
      const nx = next.get(cur);
      if (nx === undefined) break;
      cur = nx;
    }
    if (loop.length < 3) continue;
    const area = signedArea(loop.map((i) => [vx[i], vy[i]] as Vec2));
    (area > 0 ? gridOuter : gridInner).push(loop);
  }

  // 4. Franja entre los anillos y la grilla: earcut de polígono con agujeros.
  // Earcut descarta los puntos exactamente alineados (y acá casi todos lo
  // están: tramos rectos, líneas de grilla), lo que dejaría grietas en T. Un
  // corrimiento ínfimo y determinista de esos vértices lo evita.
  const jitter = (ids: number[]) => {
    for (const i of ids) {
      vx[i] += (hash3(i, 7, 0, 5) - 0.5) * cell * 0.03;
      vy[i] += (hash3(i, 0, 7, 9) - 0.5) * cell * 0.03;
    }
  };
  for (const l of innerLoops) jitter(l);
  for (const l of gridOuter) jitter(l);
  for (const l of gridInner) jitter(l);
  const fillRegion = (contour: number[], holes: number[][]) => {
    const toV2 = (ids: number[]) => ids.map((i) => new THREE.Vector2(vx[i], vy[i]));
    const all = contour.concat(...holes);
    const faces = THREE.ShapeUtils.triangulateShape(toV2(contour), holes.map(toV2));
    // Earcut no cuida la forma de los triángulos: en tramos casi rectos deja
    // agujas larguísimas que, con relieve, se ven como tajos. Se lo lleva a
    // Delaunay (restringido al contorno) volteando aristas interiores.
    const t: number[] = [];
    for (const f of faces) {
      const a = all[f[0]];
      let b = all[f[1]];
      let c = all[f[2]];
      if ((vx[b] - vx[a]) * (vy[c] - vy[a]) - (vx[c] - vx[a]) * (vy[b] - vy[a]) < 0) [b, c] = [c, b];
      t.push(a, b, c);
    }
    const orient = (a: number, b: number, c: number) => (vx[b] - vx[a]) * (vy[c] - vy[a]) - (vx[c] - vx[a]) * (vy[b] - vy[a]);
    const inCircle = (a: number, b: number, c: number, p: number) => {
      const ax = vx[a] - vx[p];
      const ay = vy[a] - vy[p];
      const bx = vx[b] - vx[p];
      const by = vy[b] - vy[p];
      const cx = vx[c] - vx[p];
      const cy = vy[c] - vy[p];
      return (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay) > inCircleEps;
    };
    const big = count0();
    const ekey = (a: number, b: number) => (a < b ? a * big + b : b * big + a);
    for (let pass = 0; pass < 24; pass++) {
      // arista → (triángulo, esquina opuesta); sólo las que comparten dos triángulos se pueden voltear
      const owner = new Map<number, number>();
      let flipped = 0;
      const dirty = new Uint8Array(t.length / 3);
      for (let f = 0; f < t.length; f += 3) {
        for (let k = 0; k < 3; k++) {
          const a = t[f + k];
          const b = t[f + ((k + 1) % 3)];
          const key = ekey(a, b);
          const other = owner.get(key);
          if (other === undefined) {
            owner.set(key, f + ((k + 2) % 3));
            continue;
          }
          const f2 = Math.floor(other / 3) * 3;
          if (dirty[f / 3] || dirty[f2 / 3]) continue;
          const c = t[f + ((k + 2) % 3)]; // opuesto en este triángulo
          const d2 = t[other]; // opuesto en el vecino
          // Sólo si el cuadrilátero a-d2-b-c es convexo y la arista viola Delaunay.
          if (!inCircle(a, b, c, d2)) continue;
          if (orient(c, a, d2) <= 0 || orient(c, d2, b) <= 0) continue;
          t[f] = c;
          t[f + 1] = a;
          t[f + 2] = d2;
          t[f2] = c;
          t[f2 + 1] = d2;
          t[f2 + 2] = b;
          dirty[f / 3] = dirty[f2 / 3] = 1;
          flipped++;
          break;
        }
      }
      if (!flipped) break;
    }
    for (const i of t) tris.push(i);
  };
  const count0 = () => vx.length + 1;
  // Umbral relativo: evita el vaivén entre puntos casi cocirculares (grilla).
  const inCircleEps = 0.02 * cell ** 4;
  // Cada agujero de la silueta va con el borde de grilla que lo rodea, si hay.
  const holeOwner: number[] = innerLoops.slice(1).map((ids) => {
    const x = vx[ids[0]];
    const y = vy[ids[0]];
    return gridInner.findIndex((g) => pointInLoop(x, y, g.map((i) => [vx[i], vy[i]] as Vec2)));
  });
  const mainHoles: number[][] = gridOuter.map((l) => l.slice().reverse());
  innerLoops.slice(1).forEach((ids, h) => {
    if (holeOwner[h] < 0) mainHoles.push(ids.slice().reverse());
  });
  fillRegion(innerLoops[0], mainHoles);
  gridInner.forEach((g, gi) => {
    const hs = innerLoops.slice(1).filter((_, h) => holeOwner[h] === gi).map((ids) => ids.slice().reverse());
    fillRegion(g.slice().reverse(), hs);
  });

  // 5. Todos los triángulos antihorarios en XY (cara hacia +Z).
  const count = vx.length;
  const clean: number[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t];
    let b = tris[t + 1];
    let c = tris[t + 2];
    const ar = (vx[b] - vx[a]) * (vy[c] - vy[a]) - (vx[c] - vx[a]) * (vy[b] - vy[a]);
    if (Math.abs(ar) < 1e-14) continue; // degenerado
    if (ar < 0) [b, c] = [c, b];
    clean.push(a, b, c);
  }

  // 6. Relieve: perfil en función de la distancia al borde.
  const d = new Float32Array(count);
  let inradius = 0;
  for (let i = 0; i < count; i++) {
    d[i] = dist(vx[i], vy[i]);
    if (d[i] > inradius) inradius = d[i];
  }
  // El anillo 0 ES el borde: distancia exactamente cero.
  let off = 0;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) d[off + i] = 0;
    off += loop.length * (K + 1);
  }
  const falloff = Math.max(opts.falloff ?? inradius, 1e-6);
  const share = rim > 0 ? clamp(opts.rimShare ?? 0.5, 0, 1) : 0;
  const power = opts.power ?? 2;
  const belly = (dd: number) => 1 - Math.pow(1 - Math.min(dd / falloff, 1), power);

  // La panza sale de un campo de distancias, que tiene una CRESTA en el eje
  // medio (se nota en mangas y tiras). Se la calcula en una grilla regular
  // y se la desenfoca; afuera de la silueta sigue con signo negativo, así
  // el desenfoque no levanta ni hunde el borde.
  const passes = Math.max(0, Math.round(opts.smooth ?? 8));
  const margin = 3 + Math.ceil(Math.sqrt(passes) * 2);
  const rx0 = minX - margin * cell;
  const ry0 = minY - margin * cell;
  const rw = Math.ceil((maxX - minX) / cell) + 1 + margin * 2;
  const rh = Math.ceil((maxY - minY) / cell) + 1 + margin * 2;
  const field = new Float32Array(rw * rh);
  const outlineRow = makeRowTester(loops);
  for (let j = 0; j < rh; j++) {
    const y = ry0 + j * cell;
    outlineRow.setRow(y);
    for (let i = 0; i < rw; i++) {
      const x = rx0 + i * cell;
      const inside = outlineRow.inside(x);
      const sd = dist(x, y);
      field[j * rw + i] = inside ? belly(sd) : -belly(sd);
    }
  }
  const scratch = new Float32Array(rw * rh);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < rh; j++) {
      for (let i = 0; i < rw; i++) {
        const l = field[j * rw + Math.max(0, i - 1)];
        const r = field[j * rw + Math.min(rw - 1, i + 1)];
        scratch[j * rw + i] = (l + 2 * field[j * rw + i] + r) / 4;
      }
    }
    for (let j = 0; j < rh; j++) {
      const jm = Math.max(0, j - 1) * rw;
      const jp = Math.min(rh - 1, j + 1) * rw;
      for (let i = 0; i < rw; i++) field[j * rw + i] = (scratch[jm + i] + 2 * scratch[j * rw + i] + scratch[jp + i]) / 4;
    }
  }
  const sampleField = (x: number, y: number): number => {
    const fx = clamp((x - rx0) / cell, 0, rw - 1.001);
    const fy = clamp((y - ry0) / cell, 0, rh - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const tx = fx - i;
    const ty = fy - j;
    const a0 = field[j * rw + i] * (1 - tx) + field[j * rw + i + 1] * tx;
    const a1 = field[(j + 1) * rw + i] * (1 - tx) + field[(j + 1) * rw + i + 1] * tx;
    return a0 * (1 - ty) + a1 * ty;
  };
  const h = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const e = rim > 0 ? Math.min(d[i] / rim, 1) : 1;
    // Arranca vertical como un cuarto de círculo pero llega arriba con
    // curvatura cero: no deja una línea de brillo donde termina el canto.
    const edgePart = Math.sqrt(Math.max(0, 1 - (1 - e) * (1 - e) * (1 - e)));
    // Pegado al borde manda el valor exacto (cero en el borde); a una celda
    // de distancia ya manda el campo desenfocado.
    const t = clamp(d[i] / cell, 0, 1);
    const bellyPart = belly(d[i]) * (1 - t) + Math.max(0, sampleField(vx[i], vy[i])) * t;
    h[i] = (share * edgePart + (1 - share) * bellyPart) * (opts.thicknessAt ? opts.thicknessAt(vx[i], vy[i]) : 1);
  }

  // 7. Geometrías.
  const zf = opts.depth;
  const zb = opts.depthBack ?? opts.depth;
  const build = (sign: 1 | -1): THREE.BufferGeometry => {
    const pos = new Float32Array(count * 3);
    const uv = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      pos[i * 3] = vx[i];
      pos[i * 3 + 1] = vy[i];
      pos[i * 3 + 2] = sign > 0 ? h[i] * zf : -h[i] * zb;
      uv[i * 2] = vx[i] * sign; // el dorso se lee espejado
      uv[i * 2 + 1] = vy[i];
    }
    const idx = clean.slice();
    if (sign < 0) for (let t = 0; t < idx.length; t += 3) [idx[t + 1], idx[t + 2]] = [idx[t + 2], idx[t + 1]];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setAttribute('edgeDist', new THREE.BufferAttribute(d.slice(), 1));
    g.setIndex(idx);
    return g;
  };
  const front = build(1);
  const back = build(-1);
  recomputeNormals([front, back]);
  return { front, back, outline: loops[0], inradius };
}

/** Espeja la mitad derecha de un contorno (puntos con x ≥ 0, de arriba hacia
 *  abajo o al revés, empezando y terminando sobre el eje) para cerrarlo
 *  simétrico. Devuelve el contorno completo. */
export function mirrorOutline(half: Vec2[]): Vec2[] {
  const out = half.map((p) => [p[0], p[1]] as Vec2);
  for (let i = half.length - 1; i >= 0; i--) {
    if (Math.abs(half[i][0]) < 1e-9) continue; // los del eje no se repiten
    out.push([-half[i][0], half[i][1]]);
  }
  return out;
}

// ---------------------------------------------------------- deformadores ----

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(z | 0, 2147483647) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

/** Ruido de valor 3D suave, en −1..1. */
export function noise3(x: number, y: number, z: number, seed = 1): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const fx = x - xi;
  const fy = y - yi;
  const fz = z - zi;
  const q = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const u = q(fx);
  const v = q(fy);
  const w = q(fz);
  const l = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  const x00 = l(c(0, 0, 0), c(1, 0, 0), u);
  const x10 = l(c(0, 1, 0), c(1, 1, 0), u);
  const x01 = l(c(0, 0, 1), c(1, 0, 1), u);
  const x11 = l(c(0, 1, 1), c(1, 1, 1), u);
  return l(l(x00, x10, v), l(x01, x11, v), w) * 2 - 1;
}

/** Ruido fractal (suma de octavas), en −1..1 aprox. */
export function fbm3(x: number, y: number, z: number, octaves = 3, seed = 1, gain = 0.5): number {
  let amp = 1;
  let sum = 0;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += noise3(x * f, y * f, z * f, seed + o * 17) * amp;
    norm += amp;
    amp *= gain;
    f *= 2.03;
  }
  return sum / norm;
}

export interface WrinkleOpts {
  /** Desplazamiento máximo (m). Tela: 0.002–0.008. */
  amplitude: number;
  /** Tamaño de la arruga más grande (m). */
  scale: number;
  octaves?: number; // default 3
  seed?: number;
  /** Estira el ruido por eje: [1, 3, 1] da pliegues largos en vertical. */
  stretch?: Vec3;
  /** 0..1 por punto: dónde arruga (p. ej. menos en el pecho, más abajo). */
  mask?: (x: number, y: number, z: number) => number;
  /** Dirección fija en vez de la normal. */
  direction?: Vec3;
  /** Sólo siluetas infladas: distancia al borde (m) en la que la arruga se
   *  apaga. Cerca del canto la curvatura es muy cerrada y desplazar ahí da
   *  vuelta triángulos. Default 6 × amplitud. */
  edgeFade?: number;
}

/** ARRUGAS / pliegues suaves: desplaza a lo largo de la normal con ruido
 *  coherente multi-octava y recalcula normales. Pasale juntas las piezas que
 *  comparten borde (`[front, back]`): como el ruido depende de la posición,
 *  la costura sigue cerrada. */
export function wrinkle(input: GeoInput, opts: WrinkleOpts): void {
  const geos = list(input);
  const st = opts.stretch ?? [1, 1, 1];
  const inv = 1 / Math.max(opts.scale, 1e-6);
  for (const geo of geos) {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const nor = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
    const edge = geo.getAttribute('edgeDist') as THREE.BufferAttribute | undefined;
    const fade = opts.edgeFade ?? Math.abs(opts.amplitude) * 6;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      // Posición cuantizada: dos vértices soldados reciben idéntico ruido.
      const qx = Math.round(x * 2e4) / 2e4;
      const qy = Math.round(y * 2e4) / 2e4;
      const qz = Math.round(z * 2e4) / 2e4;
      let a = fbm3((qx * inv) / st[0], (qy * inv) / st[1], (qz * inv) / st[2], opts.octaves ?? 3, opts.seed ?? 1) * opts.amplitude;
      if (opts.mask) a *= opts.mask(x, y, z);
      if (edge && fade > 0) {
        const e = clamp(edge.getX(i) / fade, 0, 1);
        a *= e * e * (3 - 2 * e);
      }
      const dx = opts.direction ? opts.direction[0] : nor ? nor.getX(i) : 0;
      const dy = opts.direction ? opts.direction[1] : nor ? nor.getY(i) : 0;
      const dz = opts.direction ? opts.direction[2] : nor ? nor.getZ(i) : 1;
      pos.setXYZ(i, x + dx * a, y + dy * a, z + dz * a);
    }
    pos.needsUpdate = true;
  }
  recomputeNormals(geos);
}

export interface BendOpts {
  /** Ángulo total del doblez (rad). Positivo: las puntas van hacia +`toward`. */
  angle: number;
  /** Eje a lo largo del cual se dobla (el "largo"). Default 'x'. */
  along?: Axis;
  /** Eje hacia el que se curva. Default 'z'. */
  toward?: Axis;
  /** Tramo de `along` que se dobla (m). Fuera sigue recto, tangente. Default: todo. */
  from?: number;
  to?: number;
  /** Coordenada de `along` que no se mueve. Default: el centro del tramo. */
  origin?: number;
}

/** DOBLADO en arco (bend): curva la pieza a lo largo de un eje, como una hoja
 *  que se comba o una etiqueta que envuelve. Rota también las normales. */
export function bend(input: GeoInput, opts: BendOpts): void {
  const geos = list(input);
  const ai = AXIS_INDEX[opts.along ?? 'x'];
  const ti = AXIS_INDEX[opts.toward ?? 'z'];
  if (ai === ti || Math.abs(opts.angle) < 1e-7) return;
  let lo = Infinity;
  let hi = -Infinity;
  for (const geo of geos) {
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const v = pos.getComponent(i, ai);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  const from = opts.from ?? lo;
  const to = opts.to ?? hi;
  const span = Math.max(to - from, 1e-9);
  const origin = opts.origin ?? (from + to) / 2;
  const k = opts.angle / span;
  const R = 1 / k;
  for (const geo of geos) {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const nor = geo.getAttribute('normal') as THREE.BufferAttribute | undefined;
    for (let i = 0; i < pos.count; i++) {
      const a = pos.getComponent(i, ai);
      const t = pos.getComponent(i, ti);
      const sc = clamp(a, from, to) - origin;
      const rest = a - clamp(a, from, to);
      const th = k * sc;
      const c = Math.cos(th);
      const s = Math.sin(th);
      const rho = R - t;
      pos.setComponent(i, ai, origin + rho * s + rest * c);
      pos.setComponent(i, ti, R - rho * c + rest * s);
      if (nor) {
        const na = nor.getComponent(i, ai);
        const nt = nor.getComponent(i, ti);
        nor.setComponent(i, ai, na * c - nt * s);
        nor.setComponent(i, ti, na * s + nt * c);
      }
    }
    pos.needsUpdate = true;
    if (nor) nor.needsUpdate = true;
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }
}

export interface TaperOpts {
  /** Eje a lo largo del cual cambia la escala. Default 'y'. */
  along?: Axis;
  /** Tramo (m) y escala de la sección en cada extremo. Fuera del tramo queda
   *  la escala del extremo más cercano. Default: toda la pieza. */
  from?: number;
  to?: number;
  scaleFrom?: number; // default 1
  scaleTo: number;
  /** Qué ejes de la sección escalar. Default: los otros dos. */
  axes?: Axis[];
  /** Transición suave (smoothstep) en vez de lineal. */
  smooth?: boolean;
}

/** AFINADO (taper): escala la sección a lo largo de un eje (mangas que se
 *  angostan, vasos cónicos, bolsas más anchas arriba). Recalcula normales. */
export function taper(input: GeoInput, opts: TaperOpts): void {
  const geos = list(input);
  const ai = AXIS_INDEX[opts.along ?? 'y'];
  const axes = (opts.axes ?? (['x', 'y', 'z'] as Axis[]).filter((a) => AXIS_INDEX[a] !== ai)).map((a) => AXIS_INDEX[a]);
  let lo = Infinity;
  let hi = -Infinity;
  for (const geo of geos) {
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const v = pos.getComponent(i, ai);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  }
  const from = opts.from ?? lo;
  const to = opts.to ?? hi;
  const s0 = opts.scaleFrom ?? 1;
  for (const geo of geos) {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let t = clamp((pos.getComponent(i, ai) - from) / Math.max(to - from, 1e-9), 0, 1);
      if (opts.smooth) t = t * t * (3 - 2 * t);
      const s = s0 + (opts.scaleTo - s0) * t;
      for (const ax of axes) pos.setComponent(i, ax, pos.getComponent(i, ax) * s);
    }
    pos.needsUpdate = true;
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }
  recomputeNormals(geos);
}
