// Revisión de un SVG antes de sumarlo a la fuente: qué se va a perder o salir distinto
// y cómo arreglarlo en el programa de diseño. Puro: no toca el DOM de la página.
import { analyzeSVG, cmdsBounds, splitContours, type Cmd, type ParsedSVG } from './svgpath.ts';

export type GlyphIssueCode =
  | 'invalid-svg'
  | 'empty'
  | 'stroke-only'
  | 'stroke-ignored'
  | 'text'
  | 'image'
  | 'use'
  | 'use-unresolved'
  | 'open-contour'
  | 'evenodd'
  | 'evenodd-crossing'
  | 'masked'
  | 'background-rect'
  | 'no-viewbox'
  | 'canvas-height';

export interface GlyphIssue {
  code: GlyphIssueCode;
  message: string;
}

export interface GlyphValidation {
  level: 'ok' | 'warn' | 'error'; // 'error' = así no hay nada para exportar
  issues: GlyphIssue[];
}

export interface ValidateOptions {
  expectedHeight?: number | null; // alto de lienzo del resto (commonCanvasHeight)
}

// ¿El contorno es un rectángulo recto que cubre todo el lienzo?
function coversCanvas(contour: Cmd[], vb: ParsedSVG['viewBox']): boolean {
  if (contour.some((c) => c.type === 'C' || c.type === 'Q')) return false;
  const b = cmdsBounds(contour)!;
  const tx = vb.w * 0.005;
  const ty = vb.h * 0.005;
  if (b.minX > vb.x + tx || b.minY > vb.y + ty || b.maxX < vb.x + vb.w - tx || b.maxY < vb.y + vb.h - ty) return false;
  // todos los vértices en las esquinas de su caja
  const near = (v: number, a: number, z: number, t: number) => Math.min(Math.abs(v - a), Math.abs(v - z)) <= t;
  return contour.every((c) => c.type === 'Z' || (near(c.x, b.minX, b.maxX, tx) && near(c.y, b.minY, b.maxY, ty)));
}

export function validateGlyphSvg(svgText: string, opts: ValidateOptions = {}): GlyphValidation {
  const res = analyzeSVG(svgText);
  if (!res) {
    return { level: 'error', issues: [{ code: 'invalid-svg', message: 'No se puede leer el archivo como SVG.' }] };
  }
  const { parsed, facts } = res;
  const issues: GlyphIssue[] = [];
  const add = (code: GlyphIssueCode, message: string) => issues.push({ code, message });

  if (facts.strokeOnly) add('stroke-only', 'Hay trazos sin expandir: convertilos en contorno (Outline stroke) para que se vean.');
  if (facts.strokeAndFill) add('stroke-ignored', 'Hay formas con relleno y trazo: el grosor del trazo se pierde. Expandilo y unilo a la forma.');
  if (facts.text) add('text', 'Hay texto sin convertir: pasalo a curvas.');
  if (facts.image) add('image', 'Hay una imagen incrustada: un glifo sólo puede tener formas vectoriales.');
  if (facts.useUnresolved) add('use-unresolved', 'Hay un símbolo enlazado que no está en el archivo: descomponelo antes de exportar.');
  else if (facts.use) add('use', 'Usa símbolos enlazados (<use>): los resolví, pero revisá que el dibujo esté completo.');
  if (facts.openContours) add('open-contour', 'Hay contornos abiertos: se cierran con una línea recta.');
  if (facts.evenOddUnsafe) {
    add('evenodd-crossing', 'Hay contornos superpuestos con relleno alternado (evenodd): algún hueco puede salir relleno. Unilos con Pathfinder.');
  } else if (facts.evenOdd) add('evenodd', 'Usa relleno alternado (evenodd): corregí el sentido de los huecos para que no se rellenen.');
  if (facts.masked) add('masked', 'Usa una máscara o un recorte: no se aplica y el dibujo sale entero.');

  const contours = splitContours(parsed.cmds);
  if (parsed.hasViewBox === false) add('no-viewbox', 'No tiene viewBox ni medidas: no se sabe a qué altura va el dibujo.');
  else if (contours.some((c) => coversCanvas(c, parsed.viewBox))) {
    add('background-rect', 'Hay un rectángulo del tamaño del lienzo: si es el fondo, borralo o el glifo sale como un bloque.');
  }
  const h = parsed.viewBox.h;
  if (opts.expectedHeight && parsed.hasViewBox !== false && Math.abs(h - opts.expectedHeight) > 0.005 * Math.max(h, opts.expectedHeight)) {
    const n = (v: number) => String(Math.round(v * 100) / 100).replace('.', ',');
    add('canvas-height', `El lienzo mide ${n(h)} de alto y el del resto ${n(opts.expectedHeight)}: puede salir de otro tamaño.`);
  }
  if (!contours.length) add('empty', 'No tiene ningún contorno con relleno: sólo sirve como espacio.');

  // Vacío y limpio puede ser el espacio; vacío porque se ignoró todo es un error.
  const lost = facts.strokeOnly || facts.text || facts.image || facts.useUnresolved;
  const level = !contours.length && lost ? 'error' : issues.length ? 'warn' : 'ok';
  return { level, issues };
}
