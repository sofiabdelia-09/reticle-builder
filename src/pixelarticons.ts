// Íconos de dibujo que el kit no trae, con su misma grilla (24 px) y trazo (1.7).
import { button, type Button } from './ui/controls.ts';
import { iconEl, type IconName } from './ui/icons.ts';

const PATHS = {
  bucket: '<path d="M10.500 3.500l8.500 8.500-6.700 6.700a2 2 0 01-2.800 0l-5.200-5.200a2 2 0 010-2.800l6.700-6.700"/><path d="M4.500 12.500H18"/><path d="M20.500 15.500s-1.500 2-1.500 3.200a1.500 1.500 0 003 0c0-1.200-1.500-3.200-1.500-3.200z"/>',
  line: '<path d="M6.500 17.500l11-11"/><circle cx="5" cy="19" r="1.800"/><circle cx="19" cy="5" r="1.800"/>',
  rect: '<rect x="4" y="5.500" width="16" height="13" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="8.500" ry="7"/>',
  symmetryX: '<path d="M12 3.500v2.500M12 9v2M12 14v2M12 18.500v2"/><path d="M9 7v10H3.500L9 7zM15 7v10h5.500L15 7z"/>',
  flipY: '<path d="M3.500 12H6M9 12h2M14 12h2M18.500 12h2"/><path d="M7 9h10V3.500L7 9zM7 15h10v5.500L7 15z"/>',
  grid: '<rect x="4" y="4" width="16" height="16" rx="1.500"/><path d="M9.300 4v16M14.700 4v16M4 9.300h16M4 14.700h16"/>',
} as const;

type OwnIcon = keyof typeof PATHS;

function svg(name: IconName | OwnIcon): Element {
  if (!(name in PATHS)) return iconEl(name as IconName);
  const t = document.createElement('template');
  t.innerHTML = `<svg class="ui-ic" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name as OwnIcon]}</svg>`;
  return t.content.firstElementChild!;
}

/** Botón de ícono del kit que también acepta los íconos de acá. */
export function iconButton(name: IconName | OwnIcon, label: string, onClick: () => void, key?: string): Button {
  const b = button({ label, iconOnly: true, variant: 'ghost', title: key ? `${label} (${key})` : label, onClick });
  b.prepend(svg(name));
  return b;
}
