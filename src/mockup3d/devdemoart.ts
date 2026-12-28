// Página de prueba del arte demo (sólo dev; no entra al build).
//   /dev/mk3d-demoart.html              hoja de contactos: cada arte en 3:4, 1:1 y 21:9
//   ?id=<id>[&ar=<w/h>][&bg=<color>]    un arte en grande
// Expone `window.__mk3d = { DEMO_ARTS, pickDemoArt, zipStore }` para probar desde consola.

import { DEMO_ARTS, pickDemoArt, type DemoArt } from './demoart';
import { zipStore } from './zip';

const LIGHT = '#eceae4';
const DARK = '#17191d';
const RATIOS: [string, number][] = [
  ['3:4', 3 / 4],
  ['1:1', 1],
  ['21:9', 21 / 9],
];

function render(art: DemoArt, cssW: number, cssH: number, bg: string): HTMLCanvasElement {
  const dpr = 2;
  const c = document.createElement('canvas');
  c.width = Math.round(cssW * dpr);
  c.height = Math.round(cssH * dpr);
  c.style.cssText = `width:${cssW}px;height:${cssH}px;background:${bg};border-radius:6px;display:block`;
  const ctx = c.getContext('2d');
  if (ctx) art.draw(ctx, c.width, c.height);
  return c;
}

function main(): void {
  const app = document.getElementById('app') as HTMLElement;
  const q = new URLSearchParams(location.search);
  document.body.style.cssText = 'margin:0;background:#070b09;color:#d7e2dc;font:13px system-ui,sans-serif';

  const id = q.get('id');
  if (id) {
    const art = DEMO_ARTS.find((a) => a.id === id) ?? DEMO_ARTS[0];
    const ar = Number(q.get('ar')) || 1;
    const maxW = innerWidth - 48;
    const maxH = innerHeight - 48;
    const cw = Math.min(maxW, maxH * ar);
    const bg = q.get('bg') ?? (art.tone === 'dark' ? DARK : LIGHT);
    app.style.cssText = 'display:grid;place-items:center;height:100vh';
    app.append(render(art, cw, cw / ar, bg));
  } else {
    app.style.cssText = 'padding:20px;display:grid;gap:22px';
    const H = Number(q.get('h')) || 250;
    DEMO_ARTS.forEach((art, i) => {
      const row = document.createElement('section');
      const title = document.createElement('div');
      title.textContent = `${art.name} — ${art.id} · tono ${art.tone}${art.fullBleed ? ' · fullBleed' : ''}`;
      title.style.cssText = 'margin:0 0 8px;color:#8fa59a';
      const strip = document.createElement('div');
      strip.style.cssText = 'display:flex;gap:14px;align-items:flex-start';
      RATIOS.forEach(([, ar], j) => {
        // Claro/oscuro alternado, salvo que el arte sea de un solo tono.
        const bg = art.tone === 'light' ? LIGHT : art.tone === 'dark' ? DARK : (i + j) % 2 ? DARK : LIGHT;
        strip.append(render(art, H * ar, H, bg));
      });
      row.append(title, strip);
      app.append(row);
    });
  }

  (window as unknown as Record<string, unknown>).__mk3d = { DEMO_ARTS, pickDemoArt, zipStore };
  (window as unknown as Record<string, unknown>).__mk3dReady = true;
}

main();
