// `packWithin` en un Web Worker: la búsqueda intensiva puede tardar medio
// segundo por metro y en el hilo principal traba la interfaz. Este archivo es
// las dos puntas: la función que llama la herramienta y, cargado como worker,
// el que hace la cuenta.
import { packWithin } from './dtfpack.ts';
import type { FixedPlacement, PackItem, PackOptions, PackResult } from './dtfpack.ts';

type Args = Parameters<typeof packWithin>;
type Reply = { ok: true; result: PackResult | null } | { ok: false; error: string };

export interface PackJob {
  promise: Promise<PackResult | null>; // null: no se logró, o se canceló
  cancel(): void;
  readonly cancelled: boolean;
}

// dentro de un worker (no en la página ni en node)
const scope = globalThis as unknown as {
  WorkerGlobalScope?: unknown;
  onmessage: ((e: MessageEvent<Args>) => void) | null;
  postMessage(msg: Reply): void;
};
if (typeof scope.WorkerGlobalScope !== 'undefined') {
  scope.onmessage = (e) => {
    try {
      scope.postMessage({ ok: true, result: packWithin(...e.data) });
    } catch (err) {
      scope.postMessage({ ok: false, error: String(err) });
    }
  };
}

function defaultWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  return new Worker(new URL('./dtfworker.ts', import.meta.url), { type: 'module' });
}

// Igual que `packWithin`, sin trabar la página. `cancel()` corta la búsqueda en
// el acto. Si no hay Worker (o no carga), se calcula en el hilo principal.
export function packWithinAsync(
  items: PackItem[],
  o: PackOptions,
  maxLength: number,
  budgetMs: number,
  fixed: FixedPlacement[] = [],
  makeWorker: () => Worker | null = defaultWorker,
): PackJob {
  const args: Args = [items, o, maxLength, budgetMs, fixed];
  let worker: Worker | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  let settle: (r: PackResult | null) => void = () => {};

  const promise = new Promise<PackResult | null>((resolve, reject) => {
    settle = resolve;
    const stop = (): void => {
      worker?.terminate();
      worker = null;
    };
    const onMain = (): void => {
      stop();
      if (cancelled) return;
      timer = setTimeout(() => {
        try {
          resolve(packWithin(...args));
        } catch (err) {
          reject(err);
        }
      }, 0);
    };
    try {
      worker = makeWorker();
      if (!worker) {
        onMain();
        return;
      }
      worker.onmessage = (e: MessageEvent<Reply>) => {
        stop();
        if (e.data.ok) resolve(e.data.result);
        else reject(new Error(e.data.error));
      };
      worker.onerror = onMain;
      worker.postMessage(args);
    } catch {
      onMain();
    }
  });

  return {
    promise,
    cancel(): void {
      cancelled = true;
      clearTimeout(timer);
      worker?.terminate();
      worker = null;
      settle(null); // si ya había terminado, no cambia nada
    },
    get cancelled(): boolean {
      return cancelled;
    },
  };
}
