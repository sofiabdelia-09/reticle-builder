import { exportFrameMM, pageDimsMM } from './grid.ts';
import { buildLayers, type Shape } from './svg.ts';
import type { GridConfig } from './types.ts';

// PDF de una página, vectorial y a tamaño real, escrito a mano. Las capas del SVG
// salen como capas del PDF (grupos de contenido opcional).

const PT_PER_MM = 72 / 25.4;
const MAX_PDF_SIDE = 14400; // tope de la especificación; más grande se escala con UserUnit

/** Número en notación PDF (sin exponente ni ceros de más). */
function num(n: number, decimals = 5): string {
  const s = n.toFixed(decimals).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

/** Color CSS #rgb / #rrggbb → componentes 0..1. Lo no reconocido sale negro. */
function rgb(color: string): string {
  let hex = color.replace('#', '');
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  const n = /^[0-9a-f]{6}/i.test(hex) ? parseInt(hex.slice(0, 6), 16) : 0;
  return [n >> 16, (n >> 8) & 255, n & 255].map((v) => num(v / 255, 4)).join(' ');
}

export function buildPDF(cfg: GridConfig): Uint8Array<ArrayBuffer> {
  const { w: pageW, h: pageH } = pageDimsMM(cfg);
  const frame = exportFrameMM(cfg);
  const { layers } = buildLayers(cfg, true);

  const userUnit = Math.max(1, Math.ceil((Math.max(frame.w, frame.h) * PT_PER_MM) / MAX_PDF_SIDE));
  const k = PT_PER_MM / userUnit;

  // transparencias: un ExtGState por cada par de opacidades distinto
  const states = new Map<string, string>();
  const stateFor = (s: Shape): string => {
    const dict = `/ca ${num(s.fillOpacity ?? 1, 4)} /CA ${num(s.strokeOpacity ?? 1, 4)}`;
    let name = states.get(dict);
    if (!name) states.set(dict, (name = `G${states.size}`));
    return name;
  };

  // el PDF tiene el origen abajo a la izquierda: la matriz da vuelta Y y pasa mm a puntos
  const ops: string[] = [
    `${num(k, 10)} 0 0 ${num(-k, 10)} ${num(frame.pad * k)} ${num((frame.h - frame.pad) * k)} cm`,
  ];
  layers.forEach((layer, i) => {
    ops.push(`/OC /L${i} BDC`);
    let paint = '';
    for (const s of layer.shapes) {
      const next = [
        `/${stateFor(s)} gs`,
        s.fill ? `${rgb(s.fill)} rg` : '',
        s.stroke ? `${rgb(s.stroke)} RG ${num(s.strokeWidth ?? 0)} w` : '',
      ].filter(Boolean).join(' ');
      if (next !== paint) ops.push((paint = next));
      if (s.kind === 'rect') {
        const op = s.fill && s.stroke ? 'B' : s.fill ? 'f' : 'S';
        ops.push(`${num(s.x)} ${num(s.y)} ${num(s.w)} ${num(s.h)} re ${op}`);
      } else {
        ops.push(`${num(s.x1)} ${num(s.y1)} m ${num(s.x2)} ${num(s.y2)} l S`);
      }
    }
    ops.push('EMC');
  });
  const content = ops.join('\n');

  // caja relativa a la hoja, crecida `grow` mm por lado
  const box = (grow: number): string => {
    const o = frame.pad - grow;
    return `[${[o, o, o + pageW + 2 * grow, o + pageH + 2 * grow].map((v) => num(v * k)).join(' ')}]`;
  };

  const FIRST_LAYER = 5;
  const refs = layers.map((_, i) => `${FIRST_LAYER + i} 0 R`);
  const extGState = [...states].map(([dict, name]) => `/${name} << ${dict} >>`).join(' ');
  const properties = refs.map((ref, i) => `/L${i} ${ref}`).join(' ');

  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [${refs.join(' ')}] /D << /Order [${refs.join(' ')}] /ON [${refs.join(' ')}] >> >> >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox ${box(frame.pad)} /BleedBox ${box(frame.bleed)} /TrimBox ${box(0)}` +
      (userUnit > 1 ? ` /UserUnit ${userUnit}` : '') +
      ` /Resources << /ExtGState << ${extGState} >> /Properties << ${properties} >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ...layers.map((l) => `<< /Type /OCG /Name (${l.id}) >>`),
  ];

  // todo es ASCII salvo el comentario binario del encabezado: 1 carácter = 1 byte
  let out = '%PDF-1.6\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i);
  return bytes;
}
