// Sesión persistida del Estudio 3D (localStorage, clave `dt-mockup3d-session`;
// las imágenes del usuario van aparte, a IndexedDB: ver más abajo).
// Todo lo que se lee de ahí se valida campo por campo: puede venir de una
// versión vieja, estar a medias o directamente corrupto.

import type { OptionValue } from './types';

export const SESSION_KEY = 'dt-mockup3d-session';

export type ViewMode = '3d' | '2d' | 'split';
export type TabId = 'design' | 'product' | 'scene' | 'export';
export type BgMode = 'scene' | 'transparent' | 'color' | 'gradient';
export type ImgFormat = 'png' | 'jpg' | 'webp';

export interface Session {
  v: 1;
  productId: string;
  /** Opciones por producto: volver a un producto recupera cómo lo dejaste. */
  options: Record<string, Record<string, OptionValue>>;
  scene: string;
  bg: { mode: BgMode; color: string; from: string; to: string };
  shadow: number;
  reflection: number;
  exposure: number;
  lightAngle: number;
  /** Distancia focal en mm (equivalente 35 mm). null = la de cada vista. */
  focal: number | null;
  mode: ViewMode;
  tab: TabId;
  galleryCollapsed: boolean;
  exp: { preset: string; w: number; h: number; format: ImgFormat; transparent: boolean; videoSeconds: number };
  /** Arte serializado del editor, por id de zona del producto actual. */
  art: Record<string, unknown>;
  /** La última vez el arte no entró en el almacenamiento: se avisa al cargar. */
  artLost?: boolean;
}

export function defaultSession(): Session {
  return {
    v: 1,
    productId: '',
    options: {},
    scene: 'studio-light',
    bg: { mode: 'scene', color: '#F2F0EB', from: '#1B2A4A', to: '#F0ABFC' },
    shadow: 0.7,
    reflection: 0,
    exposure: 1,
    lightAngle: 0,
    focal: null,
    mode: '3d',
    tab: 'design',
    galleryCollapsed: false,
    exp: { preset: 'ig', w: 1600, h: 1200, format: 'png', transparent: false, videoSeconds: 6 },
    art: {},
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown, d: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d;
const hex = (v: unknown, d: string): string => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : d);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);

/** Lee la sesión guardada. Devuelve null si no hay o no se puede interpretar. */
export function loadSession(): Session | null {
  let raw: unknown;
  try {
    const txt = localStorage.getItem(SESSION_KEY);
    if (!txt) return null;
    raw = JSON.parse(txt);
  } catch {
    return null;
  }
  if (!isObj(raw) || raw.v !== 1) return null;
  const d = defaultSession();
  const out: Session = { ...d };
  out.productId = typeof raw.productId === 'string' ? raw.productId : '';
  if (isObj(raw.options)) {
    for (const [pid, opts] of Object.entries(raw.options)) {
      if (!isObj(opts)) continue;
      const clean: Record<string, OptionValue> = {};
      for (const [k, v] of Object.entries(opts)) {
        if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) clean[k] = v;
      }
      out.options[pid] = clean;
    }
  }
  out.scene = typeof raw.scene === 'string' ? raw.scene : d.scene;
  if (isObj(raw.bg)) {
    out.bg = {
      mode: oneOf(raw.bg.mode, ['scene', 'transparent', 'color', 'gradient'] as const, 'scene'),
      color: hex(raw.bg.color, d.bg.color),
      from: hex(raw.bg.from, d.bg.from),
      to: hex(raw.bg.to, d.bg.to),
    };
  }
  out.shadow = num(raw.shadow, d.shadow, 0, 1);
  out.reflection = num(raw.reflection, d.reflection, 0, 1);
  out.exposure = num(raw.exposure, d.exposure, 0, 2);
  out.lightAngle = num(raw.lightAngle, d.lightAngle, -180, 180);
  out.focal = raw.focal === null || raw.focal === undefined ? null : num(raw.focal, 50, 18, 200);
  out.mode = oneOf(raw.mode, ['3d', '2d', 'split'] as const, '3d');
  out.tab = oneOf(raw.tab, ['design', 'product', 'scene', 'export'] as const, 'design');
  out.galleryCollapsed = raw.galleryCollapsed === true;
  if (isObj(raw.exp)) {
    out.exp = {
      preset: typeof raw.exp.preset === 'string' ? raw.exp.preset : d.exp.preset,
      w: Math.round(num(raw.exp.w, d.exp.w, 64, 8192)),
      h: Math.round(num(raw.exp.h, d.exp.h, 64, 8192)),
      format: oneOf(raw.exp.format, ['png', 'jpg', 'webp'] as const, 'png'),
      transparent: raw.exp.transparent === true,
      videoSeconds: num(raw.exp.videoSeconds, d.exp.videoSeconds, 2, 20),
    };
  }
  out.art = isObj(raw.art) ? raw.art : {};
  if (raw.artLost === true) out.artLost = true;
  return out;
}

// ------------------------------------------------- imágenes (IndexedDB) ----
// Los píxeles del usuario no entran en localStorage (~5 MB por origen: una
// foto ya pesa 2 MB como dataURL). Van a IndexedDB, con clave = huella del
// contenido, y en la sesión queda sólo una referencia `m3img:<clave>`.

const IMG_REF = 'm3img:';
const DB_NAME = 'dt-mockup3d';
const STORE = 'images';
/** Las imágenes muy chicas no justifican el viaje: quedan en la sesión. */
const INLINE_MAX = 4096;

let dbPromise: Promise<IDBDatabase | null> | null = null;
/** null = todavía no se sabe; false = este navegador no deja usar IndexedDB. */
let dbOk: boolean | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    const end = (db: IDBDatabase | null): void => {
      dbOk = db !== null;
      resolve(db);
    };
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => end(req.result);
      req.onerror = () => end(null);
    } catch {
      end(null);
    }
  });
  return dbPromise;
}

/** Para leer al arrancar: un open que nunca contesta (perfil roto) no puede
 *  dejar la app sin montar. Sin tope para escribir: ahí no bloquea a nadie. */
function openDbSoon(ms: number): Promise<IDBDatabase | null> {
  return Promise.race([openDb(), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

const stored = new Set<string>(); // claves que ya están confirmadas en disco
const pending = new Map<string, Promise<boolean>>();
const keyOf = new Map<string, string>(); // dataURL → clave (la huella se calcula una vez)
/** Sube con cada borrado total: una escritura que venía en camino no debe
 *  quedar anotada como guardada después de vaciar el almacén. */
let epoch = 0;

function imageKey(src: string): string {
  let k = keyOf.get(src);
  if (k) return k;
  // Dos FNV-1a de 32 bits con semillas distintas + el largo: de sobra para
  // distinguir las pocas imágenes de una sesión.
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b);
  }
  k = `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${src.length.toString(36)}`;
  keyOf.set(src, k);
  return k;
}

let settleWaiters = 0;
let settleOk = true;
/** Se llama cuando terminan de escribirse las imágenes pendientes (`ok` =
 *  todas entraron). El anfitrión vuelve a guardar: ahí ya van como referencia. */
export const imageStore: { onSettled: ((ok: boolean) => void) | null } = { onSettled: null };

function putImage(key: string, src: string): void {
  if (stored.has(key) || pending.has(key) || dbOk === false) return;
  settleWaiters++;
  const born = epoch;
  const p = openDb()
    .then(
      (db) =>
        new Promise<boolean>((resolve) => {
          if (!db) return resolve(false);
          try {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put(src, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
          } catch {
            resolve(false);
          }
        }),
    )
    .then((ok) => {
      pending.delete(key);
      if (ok && born === epoch) stored.add(key);
      else if (!ok) settleOk = false;
      if (--settleWaiters === 0) {
        const all = settleOk;
        settleOk = true;
        imageStore.onSettled?.(all);
      }
      return ok;
    });
  pending.set(key, p);
}

interface LayerLike {
  type?: unknown;
  src?: unknown;
}
const layersIn = (area: unknown): LayerLike[] | null => (isObj(area) && Array.isArray(area.layers) ? (area.layers as LayerLike[]) : null);

/** Copia del arte con las imágenes cambiadas por referencias. `optimistic`
 *  referencia también las que todavía se están escribiendo. */
function externalize(art: Record<string, unknown>, optimistic: boolean): { art: Record<string, unknown>; inline: number } {
  const out: Record<string, unknown> = {};
  let inline = 0;
  for (const [id, area] of Object.entries(art)) {
    const layers = layersIn(area);
    if (!layers) {
      out[id] = area;
      continue;
    }
    out[id] = {
      ...(area as object),
      layers: layers.map((l) => {
        if (!l || l.type !== 'image' || typeof l.src !== 'string' || !l.src.startsWith('data:') || l.src.length <= INLINE_MAX) return l;
        const key = imageKey(l.src);
        putImage(key, l.src);
        if (stored.has(key) || (optimistic && pending.has(key))) return { ...l, src: IMG_REF + key };
        inline++;
        return l;
      }),
    };
  }
  return { art: out, inline };
}

/** Inverso de lo que guarda `saveSession`: trae las imágenes referenciadas.
 *  Las capas cuya imagen ya no está se descartan (y se cuentan en `missing`). */
export async function hydrateArt(art: Record<string, unknown>): Promise<{ art: Record<string, unknown>; missing: number }> {
  const keys = new Set<string>();
  for (const area of Object.values(art)) {
    for (const l of layersIn(area) ?? []) if (l && typeof l.src === 'string' && l.src.startsWith(IMG_REF)) keys.add(l.src.slice(IMG_REF.length));
  }
  if (!keys.size) return { art, missing: 0 };
  const found = new Map<string, string>();
  const db = await openDbSoon(8000);
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE, 'readonly');
        const st = tx.objectStore(STORE);
        for (const k of keys) {
          const r = st.get(k);
          r.onsuccess = () => {
            if (typeof r.result === 'string') found.set(k, r.result);
          };
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  for (const [k, src] of found) {
    stored.add(k);
    keyOf.set(src, k);
  }
  let missing = 0;
  const out: Record<string, unknown> = {};
  for (const [id, area] of Object.entries(art)) {
    const layers = layersIn(area);
    if (!layers) {
      out[id] = area;
      continue;
    }
    const kept: LayerLike[] = [];
    for (const l of layers) {
      if (l && typeof l.src === 'string' && l.src.startsWith(IMG_REF)) {
        const src = found.get(l.src.slice(IMG_REF.length));
        if (src) kept.push({ ...l, src });
        else missing++;
      } else kept.push(l);
    }
    out[id] = { ...(area as object), layers: kept };
  }
  return { art: out, missing };
}

/** Borra las imágenes que la sesión guardada ya no referencia. Se llama al
 *  arrancar (no en caliente: deshacer puede traer de vuelta una imagen). */
export function pruneImages(art: Record<string, unknown>): void {
  const keep = new Set<string>();
  for (const area of Object.values(art)) {
    for (const l of layersIn(area) ?? []) if (l && typeof l.src === 'string' && l.src.startsWith(IMG_REF)) keep.add(l.src.slice(IMG_REF.length));
  }
  void openDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(STORE, 'readwrite');
      const st = tx.objectStore(STORE);
      const req = st.getAllKeys();
      req.onsuccess = () => {
        for (const k of req.result) {
          if (typeof k === 'string' && !keep.has(k) && !pending.has(k)) {
            st.delete(k);
            stored.delete(k);
          }
        }
      };
    } catch {
      /* limpiar es un extra */
    }
  });
}

export type SaveResult = 'ok' | 'no-art' | 'failed';

/** Guarda la sesión: los ajustes en localStorage y las imágenes en IndexedDB.
 *  Si aun así no entra (cuota, sin IndexedDB), reintenta sin el arte: perder
 *  el diseño al recargar es mejor que perder todo o tirar una excepción. */
export function saveSession(s: Session): SaveResult {
  const write = (art: Record<string, unknown>, artLost: boolean): boolean => {
    try {
      const data: Session = { ...s, art };
      if (artLost) data.artLost = true;
      else delete data.artLost;
      localStorage.setItem(SESSION_KEY, JSON.stringify(data));
      return true;
    } catch {
      return false;
    }
  };
  const safe = externalize(s.art, false);
  if (write(safe.art, false)) return 'ok';
  // No entró con las imágenes que todavía se están escribiendo adentro: se
  // confía en que terminen (si alguna falla, `imageStore.onSettled` avisa).
  if (safe.inline > 0 && dbOk !== false) {
    const hopeful = externalize(s.art, true);
    if (hopeful.inline === 0 && write(hopeful.art, false)) return 'ok';
  }
  return write({}, true) ? 'no-art' : 'failed';
}

export function clearSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* modo privado sin storage: no hay nada que borrar */
  }
  stored.clear();
  epoch++;
  void openDb().then((db) => {
    try {
      db?.transaction(STORE, 'readwrite').objectStore(STORE).clear();
    } catch {
      /* idem */
    }
  });
}
