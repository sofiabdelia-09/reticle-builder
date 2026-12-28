const gridIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="3" width="18" height="18" rx="1.5"/>
  <path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>
</svg>`;

const colorIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="13.5" cy="6.5" r="2.5"/>
  <circle cx="17.5" cy="10.5" r="2.5"/>
  <circle cx="8.5" cy="7.5" r="2.5"/>
  <circle cx="6.5" cy="12.5" r="2.5"/>
  <path d="M12 22a10 10 0 1 1 0-20 8.5 8.5 0 0 1 8.5 8.5c0 2-1.5 3.5-3.5 3.5h-1.7a1.8 1.8 0 0 0-1.3 3 1.8 1.8 0 0 1-1 5z"/>
</svg>`;

const pixelIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="3" width="18" height="18" rx="1.5"/>
  <path d="M8 3v18M13 3v18M3 8h18M3 13h18"/>
  <rect x="13" y="13" width="5" height="5" rx="0.5" fill="currentColor" stroke="none"/>
  <rect x="3" y="8" width="5" height="5" rx="0.5" fill="currentColor" stroke="none"/>
</svg>`;

const fontIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <path d="M5 7V5h14v2M12 5v14M9 19h6"/>
</svg>`;

const mockupIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <path d="M8 3 4 6l2 3 2-1v10h8V8l2 1 2-3-4-3-2 1a3 3 0 0 1-4 0z"/>
  <rect x="10" y="11" width="4" height="4" rx="0.5"/>
</svg>`;

const dtfIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="3" width="18" height="18" rx="1.5"/>
  <rect x="6" y="6" width="6" height="8" rx="0.5"/>
  <rect x="14" y="6" width="4" height="4" rx="0.5"/>
  <rect x="14" y="12" width="4" height="6" rx="0.5"/>
  <rect x="6" y="16" width="6" height="2" rx="0.5"/>
</svg>`;

const soonIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="12" r="9"/>
  <path d="M12 8v8M8 12h8"/>
</svg>`;

interface ToolCard {
  href?: string;
  icon: string;
  title: string;
  desc: string;
  soon?: boolean;
  /** Texto de la insignia de la esquina (p. ej. "Nuevo"). */
  badge?: string;
  /** Tarjeta destacada: borde y halo con el acento. */
  featured?: boolean;
}

const TOOLS: ToolCard[] = [
  {
    href: '#/reticulas',
    icon: gridIcon,
    title: 'Constructor de Retículas',
    desc: 'Grillas editoriales y cuadrículas para imprenta, con exportación a SVG y PNG.',
  },
  {
    href: '#/color',
    icon: colorIcon,
    title: 'Conversor de Color',
    desc: 'Convertí entre CMYK, RGB, HEX y HSL al instante, con vista previa del color.',
  },
  {
    href: '#/pixel',
    icon: pixelIcon,
    title: 'Generador de Pixel Art',
    desc: 'Convertí imágenes a pixel art con paletas, editá celda por celda y exportá a SVG (rects) o PNG.',
  },
  {
    href: '#/fonts',
    icon: fontIcon,
    title: 'Constructor de Fuentes',
    desc: 'Arrastrá los SVGs de tus glifos y armá un archivo .otf: mapeo por nombre, vista previa y exportación.',
  },
  {
    href: '#/mockup',
    icon: mockupIcon,
    title: 'Estudio de Mockups 3D',
    desc: 'Vestí remeras, tazas, packaging y pantallas con tu diseño sobre modelos 3D. Elegí material y escena, y exportá imágenes en alta, packs de vistas o un video giratorio.',
    badge: 'Nuevo',
    featured: true,
  },
  {
    href: '#/dtf',
    icon: dtfIcon,
    title: 'Optimizador DTF',
    desc: 'Definí la plancha, cargá tus diseños en PNG con sus medidas y cantidades, y se acomodan solos ocupando el menor espacio. Exportá a 300 DPI.',
  },
  {
    icon: soonIcon,
    title: 'Más herramientas',
    desc: 'Nuevas utilidades para diseñadores. Próximamente.',
    soon: true,
  },
];

export function renderHome(app: HTMLElement): void {
  const cards = TOOLS.map((t) => {
    const inner = `
      <div class="tool-icon">${t.icon}</div>
      <h2>${t.title}</h2>
      <p>${t.desc}</p>
      ${t.soon ? '<span class="tool-badge">Pronto</span>' : ''}
      ${t.badge ? `<span class="tool-badge is-new">${t.badge}</span>` : ''}`;
    return t.href
      ? `<a class="tool-card${t.featured ? ' is-featured' : ''}" href="${t.href}">${inner}</a>`
      : `<div class="tool-card is-soon">${inner}</div>`;
  }).join('');

  app.innerHTML = `
    <div class="home">
      <header class="home-header">
        <h1 class="home-title">Design Toolbox</h1>
        <p class="home-subtitle">Una caja de herramientas para diseñadores.</p>
      </header>
      <div class="tool-grid">${cards}</div>
    </div>`;
}
