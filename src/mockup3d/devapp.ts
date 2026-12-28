// Página de desarrollo de la app del Estudio 3D (`dev/mk3d-app.html`): la
// monta a pantalla completa, igual que el router, con algunos parámetros para
// pruebas automáticas. No se despliega.
//
//   fresh=1     arranca sin sesión guardada
//   product=id  arranca en ese producto (pisa la sesión)
//   nowebgl=1   simula un navegador sin WebGL
//   remount=N   monta y desmonta N veces antes de quedar montada; deja en
//               `window.__m3Remount` cuántos contextos WebGL siguen vivos
import '../style.css';
import { mountMockup3d } from './mockup3d.ts';
import { SESSION_KEY } from './ui-session.ts';

declare global {
  interface Window {
    __m3Remount?: { mounts: number; contextsCreated: number; contextsAlive: number; listenersAfterUnmount: number[]; residual: string[] };
  }
}

const q = new URLSearchParams(location.search);
const app = document.getElementById('app')!;

if (q.get('fresh') === '1') localStorage.removeItem(SESSION_KEY);
const product = q.get('product');
if (product) {
  let s: Record<string, unknown> = {};
  try {
    s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? '{}') as Record<string, unknown>;
  } catch {
    /* sesión corrupta: se pisa */
  }
  if (s.productId !== product) localStorage.setItem(SESSION_KEY, JSON.stringify({ v: 1, productId: product }));
}

// Censo de contextos WebGL y de listeners globales, para detectar fugas.
const contexts: Array<WebGLRenderingContext | WebGL2RenderingContext> = [];
const getContext = HTMLCanvasElement.prototype.getContext;
const noWebgl = q.get('nowebgl') === '1';
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
  if (noWebgl && /webgl/.test(type)) return null;
  const ctx = (getContext as (...a: unknown[]) => unknown).call(this, type, ...rest);
  if (ctx && /webgl/.test(type) && !contexts.includes(ctx as WebGL2RenderingContext)) contexts.push(ctx as WebGL2RenderingContext);
  return ctx;
} as typeof getContext;

// Sólo cuenta altas y bajas reales (quitar un listener que no estaba no
// resta), así el número es "cuántos siguen registrados".
let listeners = 0;
const liveKeys: Array<() => string[]> = [];
for (const target of [window, document] as EventTarget[]) {
  const live = new Map<string, Set<unknown>>();
  const key = (type: string, o: unknown): string => `${type}|${typeof o === 'boolean' ? o : !!(o as AddEventListenerOptions | undefined)?.capture}`;
  liveKeys.push(() => [...live].filter(([, set]) => set.size).map(([k, set]) => `${k}×${set.size}`));
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (...a: Parameters<EventTarget['addEventListener']>) => {
    const set = live.get(key(a[0], a[2])) ?? new Set();
    live.set(key(a[0], a[2]), set);
    if (a[1] && !set.has(a[1])) {
      set.add(a[1]);
      listeners++;
    }
    add(...a);
  };
  target.removeEventListener = (...a: Parameters<EventTarget['removeEventListener']>) => {
    if (a[1] && live.get(key(a[0], a[2]))?.delete(a[1])) listeners--;
    remove(...a);
  };
}

const waitReady = (): Promise<void> =>
  new Promise((res) => {
    const poll = (): void => {
      if (window.__mk3dReady) res();
      else setTimeout(poll, 50);
    };
    poll();
  });

async function run(): Promise<void> {
  const n = Math.max(0, Math.min(20, Number(q.get('remount')) || 0));
  const after: number[] = [];
  let residual: string[] = [];
  for (let i = 0; i < n; i++) {
    const cleanup = mountMockup3d(app);
    await waitReady();
    cleanup();
    window.__mk3dReady = false;
    // Listeners globales vivos tras cada desmontaje: si la lista crece, hay
    // fuga. (Los permanentes de módulo, como el del color picker, se
    // registran una sola vez en el primer montaje.)
    after.push(listeners);
    residual = liveKeys.flatMap((f) => f());
  }
  mountMockup3d(app);
  if (n > 0) {
    await waitReady();
    window.__m3Remount = {
      mounts: n + 1,
      contextsCreated: contexts.length,
      contextsAlive: contexts.filter((c) => !c.isContextLost()).length,
      listenersAfterUnmount: after,
      residual,
    };
    console.info('[devapp] remount', JSON.stringify(window.__m3Remount));
  }
}

void run();
