import './style.css';
import { renderHome } from './home.ts';
import { routePath } from './route.ts';
import { toolByRoute, type ToolDef, type ToolId } from './tools.ts';
import { mountNav } from './ui/nav.ts';

const APP_NAME = 'Design Toolbox';

type Mount = (app: HTMLElement) => () => void;

// Cada herramienta va en su propio chunk y se baja recién al entrar: el inicio
// queda liviano y three.js (Estudio 3D) no pesa en las demás.
const LOADERS: Record<ToolId, () => Promise<Mount>> = {
  reticulas: () => import('./reticulas.ts').then((m) => m.mountReticulas),
  color: () => import('./colorconverter.ts').then((m) => m.mountColorConverter),
  pixel: () => import('./pixelart.ts').then((m) => m.mountPixelArt),
  fonts: () => import('./fonts.ts').then((m) => m.mountFonts),
  mockup: () => import('./mockup3d/mockup3d.ts').then((m) => m.mountMockup3d),
  dtf: () => import('./dtf.ts').then((m) => m.mountDtf),
};

const app = document.getElementById('app')!;
const nav = mountNav();
let cleanup: (() => void) | null = null;
// Cada navegación toma un número: un import dinámico que resuelve tarde compara
// el suyo contra el vigente y, si ya se navegó a otra ruta, no monta nada.
let routeSeq = 0;

function mountLazy(tool: ToolDef, focus: boolean): void {
  const seq = routeSeq;
  app.innerHTML = `
    <div class="route-loading" role="status" aria-live="polite">
      <div class="route-loading-spinner" aria-hidden="true"></div>
      <p>Cargando ${tool.name}…</p>
    </div>`;
  LOADERS[tool.id]().then(
    (mount) => {
      if (seq !== routeSeq) return; // se fue a otra ruta mientras bajaba
      app.innerHTML = '';
      cleanup = mount(app);
      if (focus) focusHeading();
    },
    (err) => {
      console.error(`[${tool.id}] no se pudo cargar la herramienta`, err);
      if (seq !== routeSeq) return;
      app.innerHTML = `
        <div class="route-loading" role="alert">
          <p>No se pudo cargar ${tool.name}. Revisá tu conexión.</p>
          <div class="route-loading-actions">
            <button type="button" class="ui-btn ui-btn--primary" id="route-retry">Reintentar</button>
            <a class="ui-btn" href="#/">← Inicio</a>
          </div>
        </div>`;
      // Recarga en vez de re-importar: el navegador cachea el import dinámico
      // fallido y lo rechaza sin ir a la red; además, tras un redeploy el chunk
      // con hash viejo ya no existe y hay que bajar el index nuevo. El hash
      // de la ruta se conserva.
      app.querySelector('#route-retry')?.addEventListener('click', () => location.reload());
    },
  );
}

/** Al cambiar de vista el foco va al título: si no, queda en <body> y quien usa
 *  lector de pantalla no se entera de que cambió la página. */
function focusHeading(): void {
  const h1 = app.querySelector<HTMLElement>('h1');
  if (!h1) return;
  h1.tabIndex = -1;
  h1.dataset.routeFocus = '';
  h1.focus({ preventScroll: true });
}

function route(focus: boolean): void {
  const path = routePath();
  const tool = toolByRoute(path);
  if (!tool && path !== '/') {
    location.replace('#/'); // ruta desconocida: dispara hashchange y vuelve a entrar
    return;
  }

  routeSeq += 1;
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  document.title = tool ? `${tool.name} · ${APP_NAME}` : APP_NAME;
  nav.setActive(tool?.id ?? null);
  app.scrollTop = 0;
  window.scrollTo(0, 0);

  if (tool) {
    mountLazy(tool, focus);
  } else {
    cleanup = renderHome(app);
    if (focus) focusHeading();
  }
}

window.addEventListener('hashchange', () => route(true));
route(false);
