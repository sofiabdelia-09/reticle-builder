// Vista previa de una plancha del Optimizador DTF: piezas, contornos, marcas de
// cada metro y espacios libres. Nada de esto, salvo las piezas, se exporta.
import { drawPlacement } from './dtfexport.ts';
import { billedUnits, fmtEs, isBilledRoll, sheetLength } from './dtfmodel.ts';
import type { Art, Settings } from './dtfmodel.ts';
import type { FreeRect, Sheet } from './dtfpack.ts';

const MAX_CANVAS_SIDE = 16000; // px: más que esto, algunos navegadores no dibujan

/** Pinta la plancha en un canvas nuevo de `k` px de pantalla por cm. */
export function sheetCanvas(sheet: Sheet, s: Settings, art: Map<string, Art>, free: FreeRect[], k: number): HTMLCanvasElement {
  const length = sheetLength(s, sheet);
  const cssW = Math.round(sheet.width * k);
  const cssH = Math.round(length * k);
  const dpr = Math.min(2, window.devicePixelRatio || 1, MAX_CANVAS_SIDE / Math.max(cssW, cssH, 1));
  const canvas = document.createElement('canvas');
  canvas.className = 'dtf-canvas';
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.fillStyle = s.light ? '#eef1ee' : '#161b18';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const kk = k * dpr;
  ctx.imageSmoothingQuality = 'high';
  for (const p of sheet.placements) drawPlacement(ctx, p, kk, art);
  // contorno de cada pieza
  ctx.strokeStyle = s.light ? 'rgba(10, 60, 40, 0.28)' : 'rgba(51, 255, 136, 0.3)';
  ctx.lineWidth = 1;
  for (const p of sheet.placements) {
    ctx.strokeRect(Math.round(p.x * kk) + 0.5, Math.round(p.y * kk) + 0.5, Math.round(p.w * kk), Math.round(p.h * kk));
  }
  if (isBilledRoll(s)) drawBillingGuides(ctx, sheet, s, length, kk, dpr);
  drawFreeRects(ctx, free, s, kk, dpr);
  return canvas;
}

// Espacios en blanco: cada uno con su número y, si entra, su medida. Los
// números coinciden con la lista del panel.
function drawFreeRects(ctx: CanvasRenderingContext2D, free: FreeRect[], s: Settings, kk: number, dpr: number): void {
  const ink = s.light ? '0, 110, 150' : '34, 211, 238';
  ctx.save();
  ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  free.forEach((f, i) => {
    const x = f.x * kk;
    const y = f.y * kk;
    const w = f.w * kk;
    const h = f.h * kk;
    ctx.fillStyle = `rgba(${ink}, 0.12)`;
    ctx.fillRect(x, y, w, h);
    ctx.setLineDash([4 * dpr, 3 * dpr]);
    ctx.strokeStyle = `rgba(${ink}, 0.8)`;
    ctx.lineWidth = dpr;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.setLineDash([]);
    ctx.fillStyle = `rgba(${ink}, 1)`;
    const full = `${i + 1} · ${fmtEs(f.w)} × ${fmtEs(f.h)} cm`;
    const fitsText = (t: string): boolean => ctx.measureText(t).width + 8 * dpr <= w && 14 * dpr <= h;
    if (fitsText(full)) {
      ctx.fillText(full, x + w / 2, y + h / 2);
    } else if (h > w && ctx.measureText(full).width + 8 * dpr <= h && 14 * dpr <= w) {
      // hueco angosto y alto: el texto va girado
      ctx.save();
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate(Math.PI / 2);
      ctx.fillText(full, 0, 0);
      ctx.restore();
    } else if (fitsText(String(i + 1))) {
      ctx.fillText(String(i + 1), x + w / 2, y + h / 2);
    }
  });
  ctx.restore();
}

// Guías del cobro por tramos: una marca en cada metro, y la zona libre al final
// del rollo, que ya está paga.
function drawBillingGuides(
  ctx: CanvasRenderingContext2D,
  sheet: Sheet,
  s: Settings,
  length: number,
  kk: number,
  dpr: number,
): void {
  const w = sheet.width * kk;
  const ink = s.light ? '10, 60, 40' : '51, 255, 136';
  const line = (y: number): void => {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  };
  ctx.save();
  ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
  ctx.lineWidth = dpr;
  const free = length - sheet.height;
  if (free > 0.05) {
    const y0 = sheet.height * kk;
    ctx.fillStyle = `rgba(${ink}, 0.07)`;
    ctx.fillRect(0, y0, w, length * kk - y0);
    ctx.setLineDash([6 * dpr, 5 * dpr]);
    ctx.strokeStyle = `rgba(${ink}, 0.55)`;
    line(y0);
    ctx.setLineDash([]);
    if (!s.showFree && free * kk > 18 * dpr) {
      ctx.fillStyle = `rgba(${ink}, 0.8)`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`Libre: ${fmtEs(sheet.width)} × ${fmtEs(free)} cm (ya pago)`, w / 2, y0 + (free * kk) / 2);
    }
  }
  // marcas de cada tramo
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  for (let u = 1; u < billedUnits(s, sheet.height); u++) {
    const y = u * s.billCm * kk;
    ctx.strokeStyle = `rgba(${ink}, 0.4)`;
    line(y);
    ctx.fillStyle = `rgba(${ink}, 0.75)`;
    ctx.fillText(`${fmtEs((u * s.billCm) / 100)} m`, w - 4 * dpr, y - 2 * dpr);
  }
  ctx.restore();
}
