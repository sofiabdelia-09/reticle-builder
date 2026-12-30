import { mountDemos } from './home-demos.ts';
import { TOOLS, getTool, toolHref, type ToolId } from './tools.ts';
import { brandMark } from './ui/brand.ts';
import { icon, type IconName } from './ui/icons.ts';

/** Productos que se pueden ver girar en la portada (ids del Estudio 3D). */
const HERO_PRODUCTS: { id: string; label: string }[] = [
  { id: 'tshirt', label: 'Remera' },
  { id: 'mug', label: 'Taza' },
  { id: 'tote', label: 'Bolsa' },
  { id: 'cap', label: 'Gorra' },
  { id: 'can', label: 'Lata' },
];

/** Tarjetas con demo en vivo, en orden. `wide` ocupa dos tercios de la fila. */
const TILES: { id: ToolId; title: string; text: string; wide?: boolean }[] = [
  {
    id: 'dtf',
    title: 'Pagá menos metros de DTF',
    text: 'Cargás tus diseños con su medida y se acomodan solos en la plancha. Si entran en un metro, no pagás dos.',
    wide: true,
  },
  {
    id: 'color',
    title: 'El color, igual en pantalla y en papel',
    text: 'Pasá de HEX a CMYK y armá paletas con sus armonías.',
  },
  {
    id: 'pixel',
    title: 'Cualquier imagen, en pixel art',
    text: 'Elegís cuántos cuadritos y la retocás uno por uno.',
  },
  {
    id: 'reticulas',
    title: 'Retículas a medida',
    text: 'Columnas, márgenes y línea base para tu página, listas para Illustrator o Figma.',
  },
  {
    id: 'fonts',
    title: 'Tu letra, hecha tipografía',
    text: 'Soltás los SVG de tus letras y te llevás una fuente para instalar.',
  },
];

/** El recorrido que ya funciona con "Enviar a…": Color → Pixel Art → DTF. */
const FLOW: { tool: ToolId; title: string; text: string }[] = [
  { tool: 'color', title: 'Armá la paleta', text: 'Los colores de tu marca, o sacados de una foto.' },
  { tool: 'pixel', title: 'Pixelá con esos colores', text: 'La paleta llega sola y la imagen se arma con ella.' },
  { tool: 'dtf', title: 'Mandalo a la plancha', text: 'El dibujo pasa con su medida en centímetros.' },
];

const REASONS: { icon: IconName; title: string; text: string }[] = [
  { icon: 'lock', title: 'Tus archivos no se suben', text: 'Todo se procesa en tu navegador. No hay servidor.' },
  { icon: 'ruler', title: 'Medidas reales', text: 'Centímetros y 300 DPI, como lo pide la imprenta.' },
  { icon: 'restart', title: 'Se guarda solo', text: 'Volvés y está todo como lo dejaste.' },
  { icon: 'check', title: 'Gratis y sin cuenta', text: 'Entrás y lo usás, en la compu o en el celular.' },
];

const FORMATS = ['PNG a 300 DPI', 'SVG', 'PDF vectorial', 'Fuente OTF', 'ASE para Adobe', 'ZIP de vistas', 'Video', 'WebP', 'CSS', 'JSON'];

const words = (text: string, from: number): string =>
  text
    .split(' ')
    .map((w, i) => `<span class="hm-word" style="--i:${from + i}">${w}</span>`)
    .join(' ');

function tile(t: (typeof TILES)[number]): string {
  const tool = getTool(t.id);
  return `
    <li class="hm-tile${t.wide ? ' hm-tile--wide' : ''}" data-reveal>
      <div class="hm-demo"><canvas data-demo="${t.id}" aria-hidden="true"></canvas></div>
      <div class="hm-tile-body">
        <p class="hm-tile-tool">${icon(tool.icon, 16)}${tool.name}</p>
        <h3 class="hm-tile-title"><a class="hm-link" href="${toolHref(t.id)}">${t.title}</a></h3>
        <p class="hm-tile-text">${t.text}</p>
        <span class="hm-go" aria-hidden="true">Abrir ${icon('chevron', 16)}</span>
      </div>
    </li>`;
}

function flowStep(step: (typeof FLOW)[number], i: number): string {
  const t = getTool(step.tool);
  return `
    <li class="hm-step" data-reveal style="--i:${i}">
      <span class="hm-step-icon">${icon(t.icon, 24)}</span>
      <p class="hm-step-tool">${t.shortName}</p>
      <h3 class="hm-step-title"><a class="hm-link" href="${toolHref(t.id)}">${step.title}</a></h3>
      <p class="hm-step-text">${step.text}</p>
    </li>`;
}

export function renderHome(app: HTMLElement): () => void {
  const marquee = FORMATS.map((f) => `<span>${f}</span>`).join('');
  app.innerHTML = `
    <div class="hm-root">
      <div class="hm-bg" aria-hidden="true"><i></i><i></i><i></i></div>
      <main>
        <section class="hm-hero hm-wrap">
          <div class="hm-hero-copy">
            <p class="hm-eyebrow">${brandMark()}Design Toolbox</p>
            <h1 class="hm-title">${words('Del diseño a la imprenta,', 0)} <em>sin salir del navegador</em></h1>
            <p class="hm-lead">Seis herramientas gratis para mostrar tu diseño en un producto, acomodar la plancha y preparar colores, retículas y tipografías.</p>
            <div class="hm-cta">
              <a class="hm-btn hm-btn--primary" href="${toolHref('mockup')}">Abrir el Estudio 3D ${icon('chevron', 18)}</a>
              <button type="button" class="hm-btn" data-scroll="hm-tools">Ver las herramientas</button>
            </div>
            <ul class="hm-promises" role="list">
              <li>${icon('check', 16)}Gratis</li>
              <li>${icon('check', 16)}Sin cuenta</li>
              <li>${icon('check', 16)}Tus archivos no se suben</li>
            </ul>
          </div>

          <div class="hm-stage-wrap">
            <div class="hm-stage is-loading" aria-label="Vista 3D de un producto con un diseño de ejemplo" role="img">
              <div class="hm-stage-ring" aria-hidden="true"></div>
              <div class="hm-stage-host"></div>
              <p class="hm-stage-hint">${icon('hand', 16)}Arrastrá para girarlo</p>
              <p class="hm-stage-live"><span></span>3D en vivo</p>
            </div>
            <div class="hm-products" role="group" aria-label="Producto de la vista 3D">
              ${HERO_PRODUCTS.map(
                (p, i) => `<button type="button" class="hm-chip" data-product="${p.id}" aria-pressed="${i === 0}">${p.label}</button>`,
              ).join('')}
              <a class="hm-chip hm-chip--more" href="${toolHref('mockup')}">+ 16 más</a>
            </div>
          </div>
        </section>

        <div class="hm-marquee" aria-hidden="true"><div>${marquee}${marquee}</div></div>

        <section class="hm-section hm-wrap" id="hm-tools" aria-labelledby="hm-tools-title">
          <div class="hm-section-head" data-reveal>
            <p class="hm-kicker">Lo que hace cada una</p>
            <h2 class="hm-h2" id="hm-tools-title">Miralas trabajar</h2>
            <p class="hm-sub">Lo que ves moverse es cada herramienta haciendo lo suyo, en vivo.</p>
          </div>
          <ul class="hm-tiles" role="list">${TILES.map(tile).join('')}</ul>
        </section>

        <section class="hm-section hm-wrap" aria-labelledby="hm-flow-title">
          <div class="hm-section-head" data-reveal>
            <p class="hm-kicker">Trabajan juntas</p>
            <h2 class="hm-h2" id="hm-flow-title">Lo que armás en una sigue en la otra</h2>
            <p class="hm-sub">Con “Enviar a…” el trabajo pasa a la herramienta siguiente, sin descargar ni volver a subir nada.</p>
          </div>
          <ol class="hm-flow" role="list">${FLOW.map(flowStep).join('')}</ol>
        </section>

        <section class="hm-section hm-wrap" aria-labelledby="hm-why-title">
          <h2 class="ui-sr" id="hm-why-title">Por qué usarla</h2>
          <ul class="hm-reasons" role="list">
            ${REASONS.map(
              (r, i) => `
              <li class="hm-reason" data-reveal style="--i:${i}">
                <span class="hm-reason-icon">${icon(r.icon, 20)}</span>
                <h3>${r.title}</h3>
                <p>${r.text}</p>
              </li>`,
            ).join('')}
          </ul>
        </section>

        <section class="hm-wrap hm-section">
          <div class="hm-final" data-reveal>
            <h2 class="hm-h2">Empezá por tu diseño</h2>
            <p class="hm-sub">Subilo al Estudio 3D y en un minuto lo estás viendo puesto.</p>
            <a class="hm-btn hm-btn--primary" href="${toolHref('mockup')}">Abrir el Estudio 3D ${icon('chevron', 18)}</a>
          </div>
        </section>
      </main>

      <footer class="hm-footer hm-wrap">
        <p class="hm-footer-logo">${brandMark()}Design Toolbox</p>
        <nav aria-label="Todas las herramientas">
          ${TOOLS.map((t) => `<a href="${toolHref(t.id)}">${t.shortName}</a>`).join('')}
        </nav>
      </footer>
    </div>`;

  const root = app.querySelector<HTMLElement>('.hm-root')!;
  const disposers: (() => void)[] = [mountDemos(root)];
  let alive = true;

  // ---- luz que sigue al cursor (fondo y tarjetas) ----
  const onMove = (ev: PointerEvent): void => {
    root.style.setProperty('--mx', `${ev.clientX}px`);
    root.style.setProperty('--my', `${ev.clientY}px`);
    const card = (ev.target as HTMLElement).closest<HTMLElement>('.hm-tile, .hm-step, .hm-final');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--x', `${ev.clientX - r.left}px`);
    card.style.setProperty('--y', `${ev.clientY - r.top}px`);
  };
  root.addEventListener('pointermove', onMove);

  // ---- las secciones aparecen al llegar ----
  const reveal = new IntersectionObserver(
    (list) => {
      for (const e of list) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('is-in');
        reveal.unobserve(e.target);
      }
    },
    { threshold: 0.15 },
  );
  root.querySelectorAll('[data-reveal]').forEach((n) => reveal.observe(n));
  disposers.push(() => reveal.disconnect());

  root.querySelector('[data-scroll]')?.addEventListener('click', () => {
    root.querySelector('#hm-tools')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // ---- visor 3D: el motor del Estudio, que baja aparte ----
  const stage = root.querySelector<HTMLElement>('.hm-stage')!;
  const host = root.querySelector<HTMLElement>('.hm-stage-host')!;
  const chips = [...root.querySelectorAll<HTMLButtonElement>('.hm-chip[data-product]')];
  let pick: ((id: string) => void) | null = null;
  chips.forEach((chip) =>
    chip.addEventListener('click', () => {
      chips.forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      pick?.(chip.dataset.product!);
    }),
  );
  import('./mockup3d/hero3d.ts').then(
    (m) => {
      if (!alive) return;
      try {
        const hero = m.mountHero3d(host, chips.find((c) => c.getAttribute('aria-pressed') === 'true')?.dataset.product ?? 'tshirt');
        pick = hero.setProduct;
        disposers.push(hero.dispose);
        stage.classList.remove('is-loading');
        stage.classList.add('is-live');
      } catch (err) {
        console.warn('[home] sin vista 3D', err);
        stage.classList.replace('is-loading', 'is-off');
      }
    },
    () => stage.classList.replace('is-loading', 'is-off'),
  );

  return () => {
    alive = false;
    disposers.forEach((d) => d());
  };
}
