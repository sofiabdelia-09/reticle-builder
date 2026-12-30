import { HOME_ART } from './home-art.ts';
import { TOOLS, TOOL_GROUPS, type ToolDef, type ToolGroup, type ToolId } from './tools.ts';
import { icon } from './ui/icons.ts';

/** Va primera en su grupo y a doble ancho. */
const FEATURED: ToolId = 'mockup';

const GROUP_NOTES: Record<ToolGroup, string> = {
  Producción: 'Para mostrar y mandar a imprimir',
  Diseño: 'Para preparar las piezas',
};

const PROMISES = ['Gratis', 'Sin cuenta', 'Tus archivos no se suben'];

// El enlace es sólo el nombre (su ::after cubre toda la tarjeta): así el lector
// de pantalla anuncia "Optimizador DTF" y no la tarjeta entera. Los role="list"
// son para Safari, que pierde la semántica de lista con `list-style: none`.
function card(t: ToolDef): string {
  const featured = t.id === FEATURED;
  return `
    <li class="hm-card hm-card--${t.id}${featured ? ' is-featured' : ''}">
      <div class="hm-art" aria-hidden="true">${HOME_ART[t.id]}</div>
      <div class="hm-body">
        <h3 class="hm-name">
          ${icon(t.icon, 20)}
          <a class="hm-link" href="#${t.route}">${t.name}</a>
          ${t.badge ? `<span class="hm-badge">${t.badge}</span>` : ''}
        </h3>
        <p class="hm-desc">${t.description}</p>
        <div class="hm-out">
          <span class="hm-out-label">Te llevás</span>
          <ul class="hm-chips" role="list">${t.outputs.map((o) => `<li>${o}</li>`).join('')}</ul>
        </div>
      </div>
    </li>`;
}

function section(group: ToolGroup, index: number): string {
  const tools = TOOLS.filter((t) => t.group === group).sort(
    (a, b) => Number(b.id === FEATURED) - Number(a.id === FEATURED),
  );
  if (!tools.length) return '';
  const lead = tools[0].id === FEATURED;
  return `
    <section class="hm-group" aria-labelledby="hm-group-${index}">
      <div class="hm-group-head">
        <h2 class="ui-group-title" id="hm-group-${index}">${group}</h2>
        <p class="hm-group-note">${GROUP_NOTES[group]}</p>
      </div>
      <ul class="hm-grid${lead ? ' hm-grid--lead' : ''}" role="list">${tools.map(card).join('')}</ul>
    </section>`;
}

export function renderHome(app: HTMLElement): void {
  app.innerHTML = `
    <div class="hm-root">
      <header class="hm-hero">
        <p class="hm-brand">Design Toolbox</p>
        <h1 class="hm-title">Del diseño a la imprenta, sin salir del navegador</h1>
        <ul class="hm-promises" role="list">
          ${PROMISES.map((p) => `<li>${icon('check', 16)}${p}</li>`).join('')}
        </ul>
      </header>
      <main class="hm-main">${TOOL_GROUPS.map(section).join('')}</main>
    </div>`;
}
