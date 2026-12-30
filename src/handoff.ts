// "Enviar a…": pasa archivos de una herramienta a otra sin que el usuario los
// baje y los vuelva a subir. La que envía guarda un paquete para la de destino
// y navega; la de destino lo retira al montarse. El paquete vive en IndexedDB
// (los Blob no entran en localStorage) y, si IndexedDB no está, en memoria, que
// alcanza porque la navegación por hash no recarga la página.
import { toolHref, type ToolId } from './tools.ts';

export interface HandoffFile {
  name: string;
  blob: Blob;
  /** Medida real, si la herramienta de origen la conoce. */
  widthCm?: number;
  heightCm?: number;
  /** Copias pedidas (para DTF). */
  qty?: number;
}

export interface Handoff {
  from: ToolId;
  files: HandoffFile[];
  /** Colores HEX que acompañan el envío (p. ej. una paleta). */
  colors?: string[];
}

const DB = 'dt-handoff';
const STORE = 'packages';
const memory = new Map<ToolId, Handoff>();

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function run<T>(db: IDBDatabase, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      let value: T | null = null;
      req.onsuccess = () => {
        value = req.result;
      };
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Deja un paquete para `to`, sin navegar. Pisa el que hubiera sin retirar. */
export async function stageHandoff(to: ToolId, handoff: Handoff): Promise<void> {
  memory.set(to, handoff);
  const db = await openDb();
  if (!db) return;
  await run(db, 'readwrite', (s) => s.put(handoff, to));
  db.close();
}

/** Deja el paquete y abre la herramienta de destino. */
export async function sendToTool(to: ToolId, handoff: Handoff): Promise<void> {
  await stageHandoff(to, handoff);
  location.hash = toolHref(to);
}

/** Retira (lee y borra) el paquete pendiente para `to`, si hay. Llamar al montar. */
export async function takeHandoff(to: ToolId): Promise<Handoff | null> {
  const fromMemory = memory.get(to) ?? null;
  memory.delete(to);
  const db = await openDb();
  if (!db) return fromMemory;
  const stored = await run<Handoff | undefined>(db, 'readonly', (s) => s.get(to));
  if (stored) await run(db, 'readwrite', (s) => s.delete(to));
  db.close();
  return fromMemory ?? stored ?? null;
}
