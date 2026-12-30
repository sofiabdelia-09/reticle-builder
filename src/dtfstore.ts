// Pedidos guardados del Optimizador DTF (IndexedDB) y datos de cada imprenta
// (localStorage). Arriba, la conversión y validación, que es pura; abajo, las
// funciones finas que tocan el navegador.

export type SavedSettings = Record<string, number | boolean | string>;

export interface SavedDesign {
  id: string;
  name: string;
  blob: Blob; // el PNG original
  cm: { w: number; h: number }; // medida impresa de la imagen entera, sin recortar bordes
  qty: number;
}

export interface SavedOrder {
  id: string;
  name: string;
  client?: string;
  updatedAt: number; // Date.now()
  settings: SavedSettings;
  designs: SavedDesign[];
}

// Un pedido sin las imágenes: es lo que se lista, y no pesa nada.
export type OrderMeta = Omit<SavedOrder, 'designs'> & { designs: Array<Omit<SavedDesign, 'blob'>> };

export interface PrinterPreset {
  name: string; // identifica a la imprenta: guardar con el mismo nombre la pisa
  width: number; // cm
  billCm: number; // tramo de cobro, en cm
  marginMm: number;
  gapMm: number;
  price: number; // 0 = sin cargar
}

// ====================== conversión (pura) ======================
type Raw = Record<string, unknown>;
const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isNum = (v: unknown, min: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min;
const isSize = (v: unknown): v is number => isNum(v, 0) && v > 0;

export function splitOrder(order: SavedOrder): { meta: OrderMeta; blobs: Array<{ id: string; blob: Blob }> } {
  const { designs, ...rest } = order;
  return {
    meta: {
      ...rest,
      settings: { ...order.settings },
      designs: designs.map(({ id, name, cm, qty }) => ({ id, name, cm: { w: cm.w, h: cm.h }, qty })),
    },
    blobs: designs.map(({ id, blob }) => ({ id, blob })),
  };
}

// Valida campo por campo lo leído. Un diseño roto se descarta; sin id, null.
export function parseMeta(raw: unknown): OrderMeta | null {
  if (!isRaw(raw) || !isText(raw.id)) return null;
  const settings: SavedSettings = {};
  if (isRaw(raw.settings)) {
    for (const [k, v] of Object.entries(raw.settings)) {
      if (isNum(v, -Infinity) || typeof v === 'boolean' || typeof v === 'string') settings[k] = v;
    }
  }
  const designs: OrderMeta['designs'] = [];
  for (const d of Array.isArray(raw.designs) ? raw.designs : []) {
    if (!isRaw(d) || !isText(d.id) || !isRaw(d.cm) || !isSize(d.cm.w) || !isSize(d.cm.h)) continue;
    designs.push({
      id: d.id,
      name: isText(d.name) ? d.name : 'Diseño',
      cm: { w: d.cm.w, h: d.cm.h },
      qty: isNum(d.qty, 0) ? Math.round(d.qty) : 1,
    });
  }
  return {
    id: raw.id,
    name: isText(raw.name) ? raw.name : 'Pedido sin nombre',
    ...(isText(raw.client) ? { client: raw.client } : {}),
    updatedAt: isNum(raw.updatedAt, 0) ? raw.updatedAt : 0,
    settings,
    designs,
  };
}

// Vuelve a juntar el pedido con sus imágenes. `missing` son los nombres de los
// diseños cuya imagen se perdió: hay que avisarlo, no abrir de menos en silencio.
export function joinOrder(meta: OrderMeta, blobs: Map<string, Blob>): { order: SavedOrder; missing: string[] } {
  const designs: SavedDesign[] = [];
  const missing: string[] = [];
  for (const d of meta.designs) {
    const blob = blobs.get(d.id);
    if (blob) designs.push({ ...d, blob });
    else missing.push(d.name);
  }
  return { order: { ...meta, designs }, missing };
}

export function copyOrder(order: SavedOrder, id: string, now: number): SavedOrder {
  return { ...order, id, name: `${order.name} (copia)`, updatedAt: now };
}

export function parsePresets(json: string | null): PrinterPreset[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  let out: PrinterPreset[] = [];
  for (const p of raw as unknown[]) {
    if (!isRaw(p) || !isText(p.name) || !isSize(p.width) || !isSize(p.billCm)) continue;
    out = putPreset(out, {
      name: p.name,
      width: p.width,
      billCm: p.billCm,
      marginMm: isNum(p.marginMm, 0) ? p.marginMm : 5,
      gapMm: isNum(p.gapMm, 0) ? p.gapMm : 5,
      price: isNum(p.price, 0) ? p.price : 0,
    });
  }
  return out;
}

export function putPreset(list: PrinterPreset[], p: PrinterPreset): PrinterPreset[] {
  return [...list.filter((x) => x.name !== p.name), p].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

// ====================== IndexedDB ======================
const DB_NAME = 'dt-dtf';
const ORDERS = 'orders'; // OrderMeta, por id
const IMAGES = 'images'; // Blob, por [pedido, diseño]
const PRESETS_KEY = 'dt-dtf-printers';

let db: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(ORDERS, { keyPath: 'id' });
      req.result.createObjectStore(IMAGES);
    };
    req.onsuccess = () => {
      // si el navegador cierra la base, la próxima vez se vuelve a abrir
      req.result.onclose = () => (db = null);
      req.result.onversionchange = () => {
        req.result.close();
        db = null;
      };
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    db = null; // que un fallo no quede pegado
    throw err;
  });
  return db;
}

// Una transacción sobre los dos almacenes: se guarda todo o nada.
async function run<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => () => T): Promise<T> {
  const tx = (await openDb()).transaction([ORDERS, IMAGES], mode);
  return new Promise<T>((resolve, reject) => {
    const result = work(tx);
    tx.oncomplete = () => resolve(result());
    tx.onabort = () => reject(tx.error ?? new Error('No se pudo acceder a los pedidos guardados.'));
  });
}

const imagesOf = (id: string): IDBKeyRange => IDBKeyRange.bound([id], [id, []]); // [id, cualquier diseño]

export const newId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Guarda (o pisa) un pedido con la fecha de ahora. Falla si no hay lugar.
export async function saveOrder(order: SavedOrder): Promise<OrderMeta> {
  const { meta, blobs } = splitOrder({ ...order, updatedAt: Date.now() });
  return run('readwrite', (tx) => {
    tx.objectStore(ORDERS).put(meta);
    const images = tx.objectStore(IMAGES);
    images.delete(imagesOf(meta.id));
    for (const { id, blob } of blobs) images.put(blob, [meta.id, id]);
    return () => meta;
  });
}

// Los pedidos guardados, del más nuevo al más viejo, sin sus imágenes.
export async function listOrders(): Promise<OrderMeta[]> {
  const raw = await run('readonly', (tx) => {
    const req = tx.objectStore(ORDERS).getAll();
    return () => req.result as unknown[];
  });
  return raw
    .map(parseMeta)
    .filter((m): m is OrderMeta => m !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadOrder(id: string): Promise<{ order: SavedOrder; missing: string[] } | null> {
  const got = await run('readonly', (tx) => {
    const meta = tx.objectStore(ORDERS).get(id);
    const keys = tx.objectStore(IMAGES).getAllKeys(imagesOf(id));
    const blobs = tx.objectStore(IMAGES).getAll(imagesOf(id));
    return () => ({
      meta: meta.result as unknown,
      blobs: new Map(keys.result.map((k, i) => [(k as string[])[1], blobs.result[i] as Blob])),
    });
  });
  const meta = parseMeta(got.meta);
  return meta && joinOrder(meta, got.blobs);
}

// Copia un pedido con otro nombre. `missing`, igual que en `loadOrder`.
export async function duplicateOrder(id: string): Promise<{ meta: OrderMeta; missing: string[] } | null> {
  const found = await loadOrder(id);
  if (!found) return null;
  return { meta: await saveOrder(copyOrder(found.order, newId(), Date.now())), missing: found.missing };
}

export function deleteOrder(id: string): Promise<void> {
  return run('readwrite', (tx) => {
    tx.objectStore(ORDERS).delete(id);
    tx.objectStore(IMAGES).delete(imagesOf(id));
    return () => undefined;
  });
}

// ====================== imprentas (localStorage) ======================
export function loadPresets(): PrinterPreset[] {
  try {
    return parsePresets(localStorage.getItem(PRESETS_KEY));
  } catch {
    return []; // almacenamiento bloqueado
  }
}

// Las dos devuelven si se pudo guardar.
export const savePreset = (p: PrinterPreset): boolean => writePresets(putPreset(loadPresets(), p));
export const deletePreset = (name: string): boolean => writePresets(loadPresets().filter((p) => p.name !== name));

function writePresets(list: PrinterPreset[]): boolean {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}
