import { HOME_ART } from './home-art.ts';
import { TOOLS, TOOL_GROUPS, getTool, toolHref, type ToolDef, type ToolGroup, type ToolId } from './tools.ts';
import { brandMark, createBrand } from './ui/brand.ts';
import { icon, type IconName } from './ui/icons.ts';
import { createToolSwitch } from './ui/toolswitch.ts';

/** Va primera en su grupo y a doble ancho. */
const FEATURED: ToolId = 'mockup';

const GROUP_NOTES: Record<ToolGroup, string> = {
  Producción: 'Para mostrar y mandar a imprimir',
  Diseño: 'Para preparar las piezas',
};

const PROMISES = ['Gratis', 'Sin cuenta', 'Tus archivos no se suben'];

/** El recorrido que ya funciona con "Enviar a…": Color → Pixel Art → DTF. */
const FLOW: { tool: ToolId; title: string; text: string }[] = [
  { tool: 'color', title: 'Armá la paleta', text: 'Elegí los colores de tu marca o sacalos de una foto.' },
  { tool: 'pixel', title: 'Pixelá con esos colores', text: 'La paleta llega sola y la imagen se arma con ella.' },
  { tool: 'dtf', title: 'Mandalo a la plancha', text: 'El dibujo pasa con su medida en centímetros, listo para acomodar.' },
];

const REASONS: { icon: IconName; title: string; text: string }[] = [
  {
    icon: 'lock',
    title: 'Tus archivos no salen de tu equipo',
    text: 'Todo se procesa en el navegador. No hay servidor al que subir nada.',
  },
  {
    icon: 'ruler',
    title: 'Medidas reales',
    text: 'Trabajás en centímetros y exportás a 300 DPI, como lo pide la imprenta.',
  },
  {
    icon: 'restart',
    title: 'Se guarda solo',
    text: 'Cerrás la pestaña y, cuando volvés, está todo como lo dejaste.',
  },
  {
    icon: 'check',
    title: 'Sin cuenta ni instalación',
    text: 'Entrás y lo usás, en la compu o en el celular. Gratis.',
  },
];

// El enlace es sólo el nombre (su ::after cubre toda la tarjeta): así el lector
// de pantalla anuncia "Optimizador DTF" y no la tarjeta entera. Los role="list"
// son para Safari, que pierde la semántica de lista con `list-style: none`.
function card(t: ToolDef): string {
  const featured = t.id === FEATURED;
  return `
    <li class="hm-card${featured ? ' is-featured' : ''}">
      <div class="hm-art hm-art--${t.id}" aria-hidden="true">${HOME_ART[t.id]}</div>
      <div class="hm-body">
        <h4 class="hm-name">
          ${icon(t.icon, 20)}
          <a class="hm-link" href="#${t.route}">${t.name}</a>
          ${t.badge ? `<span class="hm-badge">${t.badge}</span>` : ''}
        </h4>
        <p class="hm-desc">${t.description}</p>
        <div class="hm-out">
          <span class="hm-out-label">Te llevás</span>
          <ul class="hm-chips" role="list">${t.outputs.map((o) => `<li>${o}</li>`).join('')}</ul>
        </div>
        <span class="hm-open" aria-hidden="true">Abrir ${icon('chevron', 16)}</span>
      </div>
    </li>`;
}

function group(name: ToolGroup, index: number): string {
  const tools = TOOLS.filter((t) => t.group === name).sort(
    (a, b) => Number(b.id === FEATURED) - Number(a.id === FEATURED),
  );
  if (!tools.length) return '';
  const lead = tools[0].id === FEATURED;
  return `
    <div class="hm-group" role="group" aria-labelledby="hm-group-${index}">
      <div class="hm-group-head">
        <h3 class="ui-group-title" id="hm-group-${index}">${name}</h3>
        <p class="hm-group-note">${GROUP_NOTES[name]}</p>
      </div>
      <ul class="hm-grid${lead ? ' hm-grid--lead' : ''}" role="list">${tools.map(card).join('')}</ul>
    </div>`;
}

/** Ventana de muestra de la portada: el Estudio 3D en miniatura. Decorativa. */
function heroWindow(): string {
  const row = (w: number): string => `<span class="hm-win-line" style="width:${w}%"></span>`;
  return `
    <div class="hm-hero-visual" aria-hidden="true">
      <div class="hm-win">
        <div class="hm-win-bar">
          ${brandMark()}
          <span class="hm-win-pill">${icon('toolMockup', 14)}Mockups 3D${icon('chevronDown', 12)}</span>
          <span class="hm-win-cta">${icon('download', 14)}Exportar</span>
        </div>
        <div class="hm-win-body">
          <div class="hm-win-canvas hm-art hm-art--mockup">${HOME_ART.mockup}</div>
          <div class="hm-win-panel">
            <span class="hm-win-label">Color</span>
            <div class="hm-win-swatches"><i></i><i></i><i></i><i></i><i></i></div>
            <span class="hm-win-label">Tamaño</span>
            <div class="hm-win-field"><b>28</b><em>cm</em></div>
            <span class="hm-win-label">Escena</span>
            ${row(100)}${row(72)}
            <div class="hm-win-range"><span></span></div>
          </div>
        </div>
      </div>
      <div class="hm-float hm-float--a">${icon('ruler', 16)}<span><b>58 × 100 cm</b>medida real</span></div>
      <div class="hm-float hm-float--b">${icon('check', 16)}<span><b>PNG a 300 DPI</b>listo para imprimir</span></div>
    </div>`;
}

function flowStep(step: (typeof FLOW)[number], i: number): string {
  const t = getTool(step.tool);
  return `
    <li class="hm-step">
      <span class="hm-step-num">${i + 1}</span>
      <span class="hm-step-icon">${icon(t.icon, 22)}</span>
      <h3 class="hm-step-title"><a class="hm-link" href="${toolHref(t.id)}">${step.title}</a></h3>
      <p class="hm-step-text">${step.text}</p>
      <span class="hm-step-tool">${t.name}</span>
    </li>`;
}

export function renderHome(app: HTMLElement): () => void {
  app.innerHTML = `
    <div class="hm-page">
      <header class="sh-bar hm-bar">
        <div class="sh-bar-left"></div>
        <div class="sh-actions">
          <a class="ui-btn ui-btn--primary" href="${toolHref(FEATURED)}">${icon('toolMockup')}<span class="ui-btn-label">Abrir el Estudio 3D</span></a>
        </div>
      </header>
      <div class="hm-root">
        <main>
          <section class="hm-hero hm-wrap">
            <div class="hm-hero-copy">
              <p class="hm-eyebrow"><span></span>${TOOLS.length} herramientas para diseñar e imprimir</p>
              <h1 class="hm-title">Del diseño a la imprenta, <em>sin salir del navegador</em></h1>
              <p class="hm-lead">Mostrá tu diseño en un producto, acomodá la plancha para gastar menos metros y prepará colores, retículas y tipografías. Todo en un solo lugar.</p>
              <div class="hm-cta">
                <a class="ui-btn ui-btn--primary ui-btn--lg" href="${toolHref(FEATURED)}">Probar el Estudio 3D</a>
                <a class="ui-btn ui-btn--lg" href="${toolHref('dtf')}">Armar una plancha DTF</a>
              </div>
              <ul class="hm-promises" role="list">
                ${PROMISES.map((p) => `<li>${icon('check', 16)}${p}</li>`).join('')}
              </ul>
            </div>
            ${heroWindow()}
          </section>

          <section class="hm-section hm-wrap" id="hm-tools" aria-labelledby="hm-tools-title">
            <div class="hm-section-head">
              <p class="hm-kicker">Herramientas</p>
              <h2 class="hm-h2" id="hm-tools-title">Una para cada paso del trabajo</h2>
            </div>
            ${TOOL_GROUPS.map(group).join('')}
          </section>

          <section class="hm-section hm-wrap" aria-labelledby="hm-flow-title">
            <div class="hm-section-head">
              <p class="hm-kicker">Trabajan juntas</p>
              <h2 class="hm-h2" id="hm-flow-title">Lo que armás en una sigue en la otra</h2>
              <p class="hm-sub">Con “Enviar a…” pasás el trabajo de una herramienta a la siguiente, sin descargar ni volver a subir nada.</p>
            </div>
            <ol class="hm-flow" role="list">${FLOW.map(flowStep).join('')}</ol>
          </section>

          <section class="hm-section hm-wrap" aria-labelledby="hm-why-title">
            <h2 class="ui-sr" id="hm-why-title">Por qué usarla</h2>
            <ul class="hm-reasons" role="list">
              ${REASONS.map(
                (r) => `
                <li class="hm-reason">
                  <span class="hm-reason-icon">${icon(r.icon, 20)}</span>
                  <h3>${r.title}</h3>
                  <p>${r.text}</p>
                </li>`,
              ).join('')}
            </ul>
          </section>
        </main>

        <footer class="hm-footer">
          <div class="hm-wrap hm-footer-in">
            <div class="hm-footer-brand">
              <p class="hm-footer-logo">${brandMark()}Design Toolbox</p>
              <p>Herramientas gratis para diseñadores, marcas e imprentas.</p>
            </div>
            ${TOOL_GROUPS.map(
              (g) => `
              <nav class="hm-footer-col" aria-label="${g}">
                <p>${g}</p>
                ${TOOLS.filter((t) => t.group === g)
                  .map((t) => `<a href="${toolHref(t.id)}">${t.name}</a>`)
                  .join('')}
              </nav>`,
            ).join('')}
          </div>
        </footer>
      </div>
    </div>`;

  const sw = createToolSwitch(null);
  app.querySelector('.sh-bar-left')!.append(createBrand(true), sw.el);
  return sw.destroy;
}
