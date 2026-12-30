// Íconos del kit: trazos sobre una grilla de 24 px, `currentColor`, grosor 1.7.
// Están COPIADOS de mockup3d/ui-icons.ts (misma familia) y no importados: nada
// de fuera del Estudio puede importar de esa carpeta sin arrastrar three.js.

const PATHS = {
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a1.5 1.5 0 001.5 1.5h13A1.5 1.5 0 0020 19v-3"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 17v2a1.5 1.5 0 001.5 1.5h13A1.5 1.5 0 0020 19v-2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 014.9.7c0 1.7-2.5 2.2-2.5 3.9M12 17.2v.1"/>',
  restart: '<path d="M4 5v5h5"/><path d="M4.6 10A8 8 0 1112 20a8 8 0 01-6.9-4"/>',
  target: '<circle cx="12" cy="12" r="7.500"/><circle cx="12" cy="12" r="2.200"/><path d="M12 2.500v3M12 18.500v3M2.500 12h3M18.500 12h3"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  shrink: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  brush: '<path d="M14.500 4.500l5 5-8.500 8.500H6v-5l8.500-8.500z"/><path d="M12.500 6.500l5 5"/><path d="M4 20.500h16"/>',
  sun: '<circle cx="12" cy="12" r="3.800"/><path d="M12 3v2.200M12 18.800V21M3 12h2.200M18.800 12H21M5.600 5.600l1.600 1.600M16.800 16.800l1.600 1.600M5.600 18.400l1.600-1.600M16.800 7.200l1.600-1.600"/>',
  chevron: '<path d="M14.500 6l-6 6 6 6"/>',
  chevronRight: '<path d="M9.500 6l6 6-6 6"/>',
  more: '<path d="M5.500 12v.1M12 12v.1M18.500 12v.1" stroke-width="2.600"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  stack: '<path d="M12 4l8.500 4.500L12 13 3.500 8.500 12 4z"/><path d="M3.500 12.500L12 17l8.500-4.500M3.500 16.500L12 21l8.500-4.500"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.500"/><circle cx="8.500" cy="9.500" r="1.600"/><path d="M4 17l5-5 4 4 2.500-2.500L20 18"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  hand: '<path d="M8.500 12V5.500a1.500 1.500 0 013 0V11M11.500 10V4.500a1.500 1.500 0 013 0V11M14.500 10.500v-4a1.500 1.500 0 013 0V14c0 4-2.500 6.500-6 6.500-2.800 0-4.200-1.300-5.600-3.800L4 13.500c-.6-1.200.9-2.300 2-1.300L8.500 14"/>',
  ruler: '<path d="M4 16.500L16.500 4l3.500 3.500L7.500 20 4 16.500z"/><path d="M8 12.500l1.800 1.800M10.800 9.700l1.800 1.800M13.600 6.900l1.800 1.800"/>',
  minus: '<path d="M5.500 12h13"/>',
  plus: '<path d="M12 5.500v13M5.500 12h13"/>',
  rotl: '<path d="M4.500 5v4.500H9"/><path d="M5 9.500A7.500 7.500 0 1112 19.500"/>',
  rotr: '<path d="M19.500 5v4.500H15"/><path d="M19 9.500A7.500 7.500 0 1012 19.500"/>',
  center: '<rect x="7.500" y="7.500" width="9" height="9" rx="1.500"/><path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21"/>',
  fit: '<path d="M4 9V5.500A1.500 1.500 0 015.500 4H9M15 4h3.500A1.500 1.500 0 0120 5.500V9M20 15v3.500a1.500 1.500 0 01-1.500 1.500H15M9 20H5.500A1.500 1.500 0 014 18.500V15"/><rect x="8.500" y="8.500" width="7" height="7" rx="1"/>',
  trash: '<path d="M4.500 7h15M9.500 7V5a1 1 0 011-1h3a1 1 0 011 1v2M6.500 7l.8 11.600a1.500 1.500 0 001.500 1.400h6.400a1.500 1.500 0 001.500-1.400L17.500 7M10 11v5.500M14 11v5.500"/>',
  warn: '<path d="M12 4.500l8.500 14.500h-17L12 4.500z"/><path d="M12 10.500v4M12 17.200v.1"/>',
  home: '<path d="M4 11l8-7 8 7v8.500a1.500 1.500 0 01-1.500 1.500h-13A1.500 1.500 0 014 19.500V11z"/><path d="M9.500 21v-6.500h5V21"/>',
  chevronDown: '<path d="M6 9.500l6 6 6-6"/>',
  check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.500M12 7.500v.1"/>',
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
  eyeOff: '<path d="M9.900 5.700A9.500 9.500 0 0112 5.500c6 0 9.500 6.500 9.500 6.500a16 16 0 01-2.600 3.300M6.200 7.500A15.500 15.500 0 002.500 12S6 18.500 12 18.500a9.300 9.300 0 004.500-1.200M10 10a2.800 2.800 0 004 4M4 4l16 16"/>',
  undo: '<path d="M8.500 5L4.500 9l4 4"/><path d="M4.500 9H14a5.500 5.500 0 010 11h-3"/>',
  redo: '<path d="M15.500 5l4 4-4 4"/><path d="M19.500 9H10a5.500 5.500 0 000 11h3"/>',
  eraser: '<path d="M13.500 5.500l6 6-7.500 7.500H8.500l-4-4a1.500 1.500 0 010-2.100l7-7.400a1.500 1.500 0 012 0z"/><path d="M9 9.500l6 6M12 19h8"/>',
  pipette: '<path d="M12.500 7l4.500 4.500M14 8.500l-8.500 8.500-1 2.500 2.500-1 8.500-8.500"/><path d="M14.500 9.500l3.700-3.700a1.800 1.800 0 00-2.500-2.500L12 7"/>',
  zoomIn: '<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.300 15.300L20.500 20.500M10.500 7.800v5.400M7.800 10.500h5.400"/>',
  zoomOut: '<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.300 15.300L20.500 20.500M7.800 10.500h5.400"/>',
  search: '<circle cx="10.500" cy="10.500" r="6.500"/><path d="M15.300 15.300L20.500 20.500"/>',
  link: '<path d="M10 14a4 4 0 005.700 0l3-3a4 4 0 00-5.700-5.700l-1 1"/><path d="M14 10a4 4 0 00-5.700 0l-3 3a4 4 0 005.700 5.700l1-1"/>',
  lock: '<rect x="5" y="10.500" width="14" height="9.500" rx="2"/><path d="M8 10.500V8a4 4 0 018 0v2.500"/>',
  unlock: '<rect x="5" y="10.500" width="14" height="9.500" rx="2"/><path d="M8 10.500V8a4 4 0 017.500-2"/>',
  file: '<path d="M6.500 3.500h7l4.500 4.500v11a1.500 1.500 0 01-1.500 1.500h-10A1.500 1.500 0 015 19V5a1.500 1.500 0 011.500-1.500z"/><path d="M13.500 3.500V8H18"/>',
  portrait: '<rect x="6.500" y="3.500" width="11" height="17" rx="1.500"/>',
  landscape: '<rect x="3.500" y="6.500" width="17" height="11" rx="1.500"/>',
  toolReticulas: '<rect x="3" y="3" width="18" height="18" rx="1.500"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>',
  toolColor: '<circle cx="13.500" cy="6.500" r="2.500"/><circle cx="17.500" cy="10.500" r="2.500"/><circle cx="8.500" cy="7.500" r="2.500"/><circle cx="6.500" cy="12.500" r="2.500"/><path d="M12 22a10 10 0 1 1 0-20 8.500 8.500 0 0 1 8.500 8.500c0 2-1.500 3.500-3.500 3.500h-1.700a1.800 1.800 0 0 0-1.300 3 1.800 1.800 0 0 1-1 5z"/>',
  toolPixel: '<rect x="3" y="3" width="18" height="18" rx="1.500"/><path d="M8 3v18M13 3v18M3 8h18M3 13h18"/><rect x="13" y="13" width="5" height="5" rx="0.500" fill="currentColor" stroke="none"/><rect x="3" y="8" width="5" height="5" rx="0.500" fill="currentColor" stroke="none"/>',
  toolFonts: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  toolMockup: '<path d="M8 3 4 6l2 3 2-1v10h8V8l2 1 2-3-4-3-2 1a3 3 0 0 1-4 0z"/><rect x="10" y="11" width="4" height="4" rx="0.500"/>',
  toolDtf: '<rect x="3" y="3" width="18" height="18" rx="1.500"/><rect x="6" y="6" width="6" height="8" rx="0.500"/><rect x="14" y="6" width="4" height="4" rx="0.500"/><rect x="14" y="12" width="4" height="6" rx="0.500"/><rect x="6" y="16" width="6" height="2" rx="0.500"/>',
} as const;

export type IconName = keyof typeof PATHS;

/** SVG del ícono como string, para `innerHTML`. Es decorativo (`aria-hidden`):
 *  el nombre accesible lo pone el botón que lo contiene. */
export function icon(name: IconName, size = 18): string {
  return `<svg class="ui-ic" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name]}</svg>`;
}

/** El mismo ícono como elemento, para `append()`. */
export function iconEl(name: IconName, size = 18): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = icon(name, size);
  return t.content.firstElementChild as SVGElement;
}
