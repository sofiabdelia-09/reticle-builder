import './style.css';
import { renderHome } from './home.ts';
import { mountReticulas } from './reticulas.ts';
import { mountColorConverter } from './colorconverter.ts';
import { mountPixelArt } from './pixelart.ts';
import { mountFonts } from './fonts.ts';
import { mountMockup } from './mockup.ts';
import { mountDtf } from './dtf.ts';

const app = document.getElementById('app')!;
let cleanup: (() => void) | null = null;
// Cada navegación toma un número: un import dinámico que resuelve tarde compara
// el suyo contra el vigente y, si ya se navegó a otra ruta, no monta nada.
let routeSeq = 0;

// El Estudio 3D trae three.js (~cientos de KB): va en un chunk aparte que sólo
// se baja al entrar a #/mockup, para no engordar las demás herramientas.
function mountStudioLazy(): void {
  const seq = ++routeSeq;
  app.innerHTML = `
    <div class="route-loading" role="status" aria-live="polite">
      <div class="route-loading-spinner" aria-hidden="true"></div>
      <p>Cargando el Estudio 3D…</p>
    </div>`;
  import('./mockup3d/mockup3d.ts').then(
    (mod) => {
      if (seq !== routeSeq) return; // se fue a otra ruta mientras bajaba
      cleanup = mod.mountMockup3d(app);
    },
    (err) => {
      console.error('[mockup3d] no se pudo cargar el estudio', err);
      if (seq !== routeSeq) return;
      app.innerHTML = `
        <div class="route-loading" role="alert">
          <p>No se pudo cargar el Estudio 3D. Revisá tu conexión.</p>
          <div class="route-loading-actions">
            <button type="button" class="primary" id="route-retry">Reintentar</button>
            <a class="back-link" href="#/mockup-foto">Usar el modo desde una foto</a>
            <a class="back-link" href="#/">← Inicio</a>
          </div>
        </div>`;
      // Recarga en vez de re-importar: el navegador cachea el import dinámico
      // fallido y lo rechaza sin ir a la red; además, tras un redeploy el chunk
      // con hash viejo ya no existe y hay que bajar el index nuevo. El hash
      // #/mockup se conserva.
      app.querySelector('#route-retry')?.addEventListener('click', () => location.reload());
    },
  );
}

function route(): void {
  routeSeq += 1;
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  const path = location.hash.replace(/^#/, '') || '/';
  app.scrollTop = 0;

  if (path === '/reticulas') {
    cleanup = mountReticulas(app);
  } else if (path === '/color') {
    cleanup = mountColorConverter(app);
  } else if (path === '/pixel') {
    cleanup = mountPixelArt(app);
  } else if (path === '/fonts') {
    cleanup = mountFonts(app);
  } else if (path === '/mockup') {
    mountStudioLazy();
  } else if (path === '/mockup-foto') {
    cleanup = mountMockup(app);
  } else if (path === '/dtf') {
    cleanup = mountDtf(app);
  } else {
    renderHome(app);
  }
}

window.addEventListener('hashchange', route);
route();
