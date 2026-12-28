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

function route(): void {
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
    cleanup = mountMockup(app);
  } else if (path === '/dtf') {
    cleanup = mountDtf(app);
  } else {
    renderHome(app);
  }
}

window.addEventListener('hashchange', route);
route();
