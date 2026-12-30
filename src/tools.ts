// Registro único de herramientas: de acá salen las tarjetas del inicio, las
// rutas, el título de la pestaña y el selector de la barra. Para sumar una
// herramienta, agregala acá y su cargador en main.ts (TypeScript avisa si falta).
import type { IconName } from './ui/icons.ts';

export type ToolId = 'reticulas' | 'color' | 'pixel' | 'fonts' | 'mockup' | 'dtf';
export type ToolGroup = 'Producción' | 'Diseño';

export interface ToolDef {
  id: ToolId;
  /** Ruta del hash, sin el "#": `/dtf`. */
  route: string;
  name: string;
  /** Para la barra en el celular y lugares angostos. */
  shortName: string;
  icon: IconName;
  /** Una línea. */
  description: string;
  group: ToolGroup;
  /** Qué te llevás: formatos de salida. */
  outputs: string[];
  /** Insignia opcional en el inicio. */
  badge?: string;
}

export const TOOLS: ToolDef[] = [
  {
    id: 'dtf',
    route: '/dtf',
    name: 'Optimizador DTF',
    shortName: 'DTF',
    icon: 'toolDtf',
    description: 'Acomodá tus diseños en la plancha ocupando el menor espacio y exportá a 300 DPI.',
    group: 'Producción',
    outputs: ['PNG 300 DPI'],
  },
  {
    id: 'mockup',
    route: '/mockup',
    name: 'Estudio de Mockups 3D',
    shortName: 'Mockups',
    icon: 'toolMockup',
    description: 'Vestí remeras, tazas, packaging y pantallas con tu diseño sobre modelos 3D.',
    group: 'Producción',
    outputs: ['PNG', 'JPG', 'ZIP', 'Video'],
    badge: 'Nuevo',
  },
  {
    id: 'reticulas',
    route: '/reticulas',
    name: 'Constructor de Retículas',
    shortName: 'Retículas',
    icon: 'toolReticulas',
    description: 'Grillas editoriales y cuadrículas para imprenta, a la medida de tu página.',
    group: 'Diseño',
    outputs: ['SVG', 'PNG'],
  },
  {
    id: 'color',
    route: '/color',
    name: 'Conversor de Color',
    shortName: 'Color',
    icon: 'toolColor',
    description: 'Convertí entre CMYK, RGB, HEX y HSL, y armá tu paleta con armonías.',
    group: 'Diseño',
    outputs: ['ASE', 'CSS', 'JSON'],
  },
  {
    id: 'pixel',
    route: '/pixel',
    name: 'Generador de Pixel Art',
    shortName: 'Pixel Art',
    icon: 'toolPixel',
    description: 'Convertí imágenes a pixel art con paletas y retocalas celda por celda.',
    group: 'Diseño',
    outputs: ['SVG', 'PNG'],
  },
  {
    id: 'fonts',
    route: '/fonts',
    name: 'Constructor de Fuentes',
    shortName: 'Fuentes',
    icon: 'toolFonts',
    description: 'Arrastrá los SVGs de tus glifos y armá una tipografía lista para instalar.',
    group: 'Diseño',
    outputs: ['OTF'],
  },
];

export const TOOL_GROUPS: ToolGroup[] = ['Producción', 'Diseño'];

export function getTool(id: ToolId): ToolDef {
  return TOOLS.find((t) => t.id === id)!;
}

export function toolByRoute(path: string): ToolDef | undefined {
  return TOOLS.find((t) => t.route === path);
}

/** Enlace a una herramienta, con parámetros opcionales: `#/color?c=1ABC9C`. */
export function toolHref(id: ToolId, params?: Record<string, string>): string {
  const q = params ? new URLSearchParams(params).toString() : '';
  return `#${getTool(id).route}${q ? `?${q}` : ''}`;
}
