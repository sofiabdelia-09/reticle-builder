import { TOOLS } from './tools.ts';
import { icon } from './ui/icons.ts';

export function renderHome(app: HTMLElement): void {
  const cards = TOOLS.map(
    (t) => `
      <a class="tool-card${t.badge ? ' is-featured' : ''}" href="#${t.route}">
        <div class="tool-icon">${icon(t.icon, 26)}</div>
        <h2>${t.name}</h2>
        <p>${t.description}</p>
        ${t.badge ? `<span class="tool-badge is-new">${t.badge}</span>` : ''}
      </a>`,
  ).join('');

  app.innerHTML = `
    <div class="home">
      <header class="home-header">
        <h1 class="home-title">Design Toolbox</h1>
        <p class="home-subtitle">Una caja de herramientas para diseñadores.</p>
      </header>
      <div class="tool-grid">${cards}</div>
    </div>`;
}
