import { computeBaseline, computeGrid, computeSquareGrid, exportFrameMM, pageDimsMM } from './grid.ts';
import { MM_PER_UNIT, type GridConfig } from './types.ts';

const COLOR_PAGE = '#ffffff';
const COLOR_PAGE_BORDER = '#c9ced6';
const COLOR_CROP = '#000000';
const CROP_STROKE_MM = (0.25 * 25.4) / 72;

interface BuildOpts {
  absolute?: boolean; // exportación: width/height a tamaño real, ids de capa, sangrado y marcas
}

interface Paint {
  fill?: string;
  fillOpacity?: number;
  stroke?: string;
  strokeOpacity?: number;
  strokeWidth?: number; // mm
}

/** Forma en mm, con origen en la esquina superior izquierda de la hoja. */
export type Shape = Paint &
  (
    | { kind: 'rect'; x: number; y: number; w: number; h: number }
    | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  );

export type LayerId =
  | 'hoja' | 'modulos' | 'columnas' | 'filas' | 'linea-base' | 'margenes' | 'marcas-de-corte';

export interface Layer {
  id: LayerId;
  shapes: Shape[];
}

/**
 * Capas de la retícula, de atrás hacia adelante y sin las vacías. Es la fuente
 * común del SVG y del PDF. `valid` es false si la geometría no se puede dibujar.
 */
export function buildLayers(cfg: GridConfig, forExport: boolean): { layers: Layer[]; valid: boolean } {
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  // grosor de línea relativo al tamaño de página para que se vea consistente
  const stroke = Math.max(pageW, pageH) / 800;

  const layers: Layer[] = [];
  const add = (id: LayerId, shapes: Shape[]) => {
    if (shapes.length > 0) layers.push({ id, shapes });
  };

  const frame = exportFrameMM(cfg);

  // hoja: en la vista previa el contorno se ve siempre; al exportar, sólo con el
  // fondo encendido. Va corrido medio trazo para quedar entero adentro.
  const sheet: Shape[] = [];
  if (cfg.pageFill) {
    const b = forExport ? frame.bleed : 0;
    sheet.push({ kind: 'rect', x: -b, y: -b, w: pageW + 2 * b, h: pageH + 2 * b, fill: COLOR_PAGE });
  }
  if (cfg.pageFill || !forExport) {
    sheet.push({
      kind: 'rect', x: stroke / 2, y: stroke / 2, w: pageW - stroke, h: pageH - stroke,
      stroke: COLOR_PAGE_BORDER, strokeWidth: stroke,
    });
  }
  add('hoja', sheet);

  const guide = { stroke: cfg.lineColor, strokeOpacity: cfg.lineOpacity, strokeWidth: stroke };
  const vertical = (x: number, y1: number, y2: number): Shape => ({ kind: 'line', x1: x, y1, x2: x, y2, ...guide });
  const horizontal = (y: number, x1: number, x2: number): Shape => ({ kind: 'line', x1, y1: y, x2, y2: y, ...guide });

  const square = cfg.gridType === 'cuadricula';
  const grid = square ? null : computeGrid(cfg);
  const cells = square ? computeSquareGrid(cfg) : null;
  const valid = (grid ?? cells)!.valid;
  const area = grid ? grid.margin : cells!.area;

  if (valid) {
    if (grid) {
      if (cfg.showModules) {
        add('modulos', grid.modules.map((m) => ({
          kind: 'rect', ...m,
          fill: cfg.moduleColor, fillOpacity: cfg.moduleOpacity,
          stroke: cfg.moduleColor, strokeOpacity: Math.min(1, cfg.moduleOpacity + 0.35),
          strokeWidth: stroke * 0.6,
        })));
      }
      // líneas guía de columnas y filas, extendidas por toda la hoja
      if (cfg.showLines) {
        add('columnas', grid.columnGuides.map((x) => vertical(x, 0, pageH)));
        add('filas', grid.rowGuides.map((y) => horizontal(y, 0, pageW)));
      }
    } else if (cells) {
      add('columnas', cells.vLines.map((x) => vertical(x, area.y, area.y + area.h)));
      add('filas', cells.hLines.map((y) => horizontal(y, area.x, area.x + area.w)));
    }

    const base = computeBaseline(cfg);
    add('linea-base', base.lines.map((y) => ({
      ...horizontal(y, base.area.x, base.area.x + base.area.w), strokeWidth: stroke * 0.5,
    })));

    // contorno del área de contenido (en cuadrícula, sólo si respeta los márgenes)
    if (cfg.showMargin && (!square || cfg.gridUseMargins)) {
      add('margenes', [{
        kind: 'rect', ...area,
        stroke: cfg.marginColor, strokeOpacity: cfg.marginOpacity, strokeWidth: stroke,
      }]);
    }
  }

  if (forExport) {
    add('marcas-de-corte', frame.cropMarks.map((m) => ({
      kind: 'line', x1: m.x, y1: m.y, x2: m.x + m.w, y2: m.y + m.h,
      stroke: COLOR_CROP, strokeWidth: CROP_STROKE_MM,
    })));
  }

  return { layers, valid };
}

/**
 * Con `absolute` (exportación) el archivo mide lo que dice `exportFrameMM(cfg)`:
 * la hoja más el sangrado y las marcas de corte, si están activos.
 */
export function buildSVG(cfg: GridConfig, opts: BuildOpts = {}): string {
  const forExport = !!opts.absolute;
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const frame = forExport ? exportFrameMM(cfg) : { w: pageW, h: pageH, pad: 0 };

  // El SVG se emite en el sistema de coordenadas de la unidad de trabajo:
  // así, en px, todo queda en px (sin mm que un editor pueda reinterpretar a otro dpi).
  const f = MM_PER_UNIT[cfg.unit];
  const vbW = round(frame.w / f);
  const vbH = round(frame.h / f);

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vbW} ${vbH}"` +
      (forExport ? ` width="${vbW}${cfg.unit}" height="${vbH}${cfg.unit}"` : '') +
      ` preserveAspectRatio="xMidYMid meet">`,
  );

  // el contenido se dibuja en mm; este grupo lo lleva a la unidad de trabajo
  const shift = frame.pad > 0 ? ` translate(${round(frame.pad)} ${round(frame.pad)})` : '';
  parts.push(`<g transform="scale(${1 / f})${shift}">`);

  const { layers, valid } = buildLayers(cfg, forExport);
  for (const layer of layers) {
    // los id sólo van en el archivo: en la vista previa podrían chocar con los de la página
    parts.push(forExport ? `<g id="${layer.id}">` : '<g>');
    for (const s of layer.shapes) parts.push(shapeToSVG(s));
    parts.push('</g>');
  }

  // el aviso es sólo para la vista previa: nunca debe llegar al archivo
  if (!valid && !forExport) {
    const message =
      cfg.gridType === 'cuadricula' ? 'Tamaño de celda inválido' : 'Márgenes/medianil demasiado grandes';
    parts.push(
      `<text x="${round(pageW / 2)}" y="${round(pageH / 2)}" font-family="sans-serif" font-size="${round(Math.min(pageW, pageH) / 18)}" fill="#e5006d" text-anchor="middle">${message}</text>`,
    );
  }

  parts.push('</g></svg>');
  return parts.join('');
}

function shapeToSVG(s: Shape): string {
  const geometry =
    s.kind === 'rect'
      ? `<rect x="${round(s.x)}" y="${round(s.y)}" width="${round(s.w)}" height="${round(s.h)}"`
      : `<line x1="${round(s.x1)}" y1="${round(s.y1)}" x2="${round(s.x2)}" y2="${round(s.y2)}"`;
  let paint = s.kind === 'rect' ? ` fill="${s.fill ?? 'none'}"` : '';
  if (s.fillOpacity !== undefined) paint += ` fill-opacity="${s.fillOpacity}"`;
  if (s.stroke) {
    paint += ` stroke="${s.stroke}"`;
    if (s.strokeOpacity !== undefined) paint += ` stroke-opacity="${s.strokeOpacity}"`;
    paint += ` stroke-width="${round(s.strokeWidth ?? 0)}"`;
  }
  return `${geometry}${paint}/>`;
}

// 6 decimales: con 3, una A4 en pulgadas ya se corre centésimas de mm
function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
