// Íconos de la interfaz del Estudio 3D: trazos sobre una grilla de 24 px,
// `currentColor`, sin relleno (misma familia que los del editor de arte).

const PATHS: Record<string, string> = {
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 16v3a1.5 1.5 0 001.5 1.5h13A1.5 1.5 0 0020 19v-3"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 17v2a1.5 1.5 0 001.5 1.5h13A1.5 1.5 0 0020 19v-2"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 014.9.7c0 1.7-2.5 2.2-2.5 3.9M12 17.2v.1"/>',
  restart: '<path d="M4 5v5h5"/><path d="M4.6 10A8 8 0 1112 20a8 8 0 01-6.9-4"/>',
  spin: '<path d="M20 12c0 2.2-3.6 4-8 4s-8-1.800-8-4 3.600-4 8-4c1.400 0 2.700.2 3.800.5"/><path d="M13.500 5.500l2.500 3-3.200 2.200"/>',
  target: '<circle cx="12" cy="12" r="7.500"/><circle cx="12" cy="12" r="2.200"/><path d="M12 2.500v3M12 18.500v3M2.500 12h3M18.500 12h3"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  shrink: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
  cube: '<path d="M12 3l8 4.500v9L12 21l-8-4.500v-9L12 3z"/><path d="M4 7.500l8 4.500 8-4.500M12 12v9"/>',
  brush: '<path d="M14.500 4.500l5 5-8.500 8.500H6v-5l8.500-8.500z"/><path d="M12.500 6.500l5 5"/><path d="M4 20.500h16"/>',
  split: '<rect x="3.500" y="5" width="17" height="14" rx="2.500"/><path d="M12 5v14"/>',
  box: '<path d="M4 8l8-4.500L20 8v8.500l-8 4.500-8-4.500V8z"/><path d="M4 8l8 4.500L20 8M12 12.500V21M8 5.800l8 4.500"/>',
  sun: '<circle cx="12" cy="12" r="3.800"/><path d="M12 3v2.200M12 18.800V21M3 12h2.200M18.800 12H21M5.600 5.600l1.600 1.600M16.800 16.800l1.600 1.600M5.600 18.400l1.600-1.600M16.800 7.200l1.600-1.600"/>',
  chevron: '<path d="M14.500 6l-6 6 6 6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>',
  film: '<rect x="3.500" y="5" width="17" height="14" rx="2.500"/><path d="M10 9.200v5.600l4.800-2.800L10 9.200z"/>',
  stack: '<path d="M12 4l8.500 4.500L12 13 3.500 8.500 12 4z"/><path d="M3.500 12.500L12 17l8.500-4.500M3.500 16.500L12 21l8.500-4.500"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.500"/><circle cx="8.500" cy="9.500" r="1.600"/><path d="M4 17l5-5 4 4 2.500-2.500L20 18"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  hand: '<path d="M8.500 12V5.500a1.500 1.500 0 013 0V11M11.500 10V4.500a1.500 1.500 0 013 0V11M14.500 10.500v-4a1.500 1.500 0 013 0V14c0 4-2.500 6.500-6 6.500-2.800 0-4.200-1.300-5.600-3.800L4 13.500c-.6-1.200.9-2.300 2-1.300L8.500 14"/>',
  ruler: '<path d="M4 16.500L16.500 4l3.500 3.500L7.500 20 4 16.500z"/><path d="M8 12.500l1.800 1.800M10.800 9.700l1.800 1.800M13.600 6.900l1.800 1.800"/>',
  sheet: '<path d="M6 14l6-6 6 6"/>',
  minus: '<path d="M5.500 12h13"/>',
  plus: '<path d="M12 5.500v13M5.500 12h13"/>',
  rotl: '<path d="M4.500 5v4.500H9"/><path d="M5 9.500A7.500 7.500 0 1112 19.500"/>',
  rotr: '<path d="M19.500 5v4.500H15"/><path d="M19 9.500A7.500 7.500 0 1012 19.500"/>',
  center: '<rect x="7.500" y="7.500" width="9" height="9" rx="1.500"/><path d="M12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21"/>',
  fit: '<path d="M4 9V5.500A1.500 1.500 0 015.500 4H9M15 4h3.500A1.500 1.500 0 0120 5.500V9M20 15v3.500a1.500 1.500 0 01-1.500 1.500H15M9 20H5.500A1.500 1.500 0 014 18.500V15"/><rect x="8.500" y="8.500" width="7" height="7" rx="1"/>',
  trash: '<path d="M4.500 7h15M9.500 7V5a1 1 0 011-1h3a1 1 0 011 1v2M6.500 7l.8 11.600a1.500 1.500 0 001.500 1.400h6.400a1.500 1.500 0 001.500-1.400L17.500 7M10 11v5.500M14 11v5.500"/>',
  warn: '<path d="M12 4.500l8.500 14.500h-17L12 4.500z"/><path d="M12 10.500v4M12 17.200v.1"/>',
};

export function icon(name: string, size = 18): string {
  return `<svg class="m3-ic" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] ?? ''}</svg>`;
}
