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
  /** Tres o cuatro palabras, para el menú de la barra. */
  tagline: string;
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
    description: 'Cargá tus diseños y se acomodan solos en la plancha, para pagar menos metros.',
    tagline: 'Planchas que gastan menos metros',
    group: 'Producción',
    outputs: ['PNG a 300 DPI', 'ZIP'],
  },
  {
    id: 'mockup',
    route: '/mockup',
    name: 'Estudio de Mockups 3D',
    shortName: 'Mockups',
    icon: 'toolMockup',
    description: 'Mirá tu diseño puesto en remeras, tazas, bolsas y packaging. Giralo, elegí colores y escena, y sacá las fotos.',
    tagline: 'Tu diseño puesto en el producto',
    group: 'Producción',
    outputs: ['PNG', 'JPG', 'WebP', 'ZIP de vistas', 'Video'],
    badge: 'Nuevo',
  },
  {
    id: 'reticulas',
    route: '/reticulas',
    name: 'Constructor de Retículas',
    shortName: 'Retículas',
    icon: 'toolReticulas',
    description: 'Columnas, márgenes y cuadrículas a la medida de tu página, para diagramar encima.',
    tagline: 'Columnas y márgenes a medida',
    group: 'Diseño',
    outputs: ['SVG', 'PNG', 'PDF'],
  },
  {
    id: 'color',
    route: '/color',
    name: 'Conversor de Color',
    shortName: 'Color',
    icon: 'toolColor',
    description: 'Pasá un color de pantalla a imprenta y al revés, y armá tu paleta.',
    tagline: 'De pantalla a imprenta, y paletas',
    group: 'Diseño',
    outputs: ['ASE para Adobe', 'CSS', 'JSON', 'SVG'],
  },
  {
    id: 'pixel',
    route: '/pixel',
    name: 'Generador de Pixel Art',
    shortName: 'Pixel Art',
    icon: 'toolPixel',
    description: 'Convertí cualquier imagen en pixel art y retocala cuadrito por cuadrito.',
    tagline: 'Imágenes en cuadritos, editables',
    group: 'Diseño',
    outputs: ['SVG', 'PNG'],
  },
  {
    id: 'fonts',
    route: '/fonts',
    name: 'Constructor de Fuentes',
    shortName: 'Fuentes',
    icon: 'toolFonts',
    description: 'Dibujá tus letras, soltá los SVG y llevate una tipografía lista para instalar.',
    tagline: 'De tus SVG a una tipografía',
    group: 'Diseño',
    outputs: ['Fuente OTF'],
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
