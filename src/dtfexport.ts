// Exportación del Optimizador DTF: dibuja cada archivo desde una foto del
// pedido (`Snapshot`) y lo codifica como PNG.
import { exportDpi, exportPxPerCm, fmtEs, sizePx } from './dtfmodel.ts';
import type { Art, ExportJob, Snapshot } from './dtfmodel.ts';
import type { Placement } from './dtfpack.ts';
import { setPngDpi } from './pngdpi.ts';
import { canStreamPng, encodePng } from './pngstream.ts';
import { downloadBlob } from './ui/download.ts';
import { zipStore } from './zipstore.ts';

const EXPORT_MAX_DIM = 16000; // tope por lado de un canvas (px)
const EXPORT_MAX_AREA = 250e6; // tope de píxeles totales de un canvas
const STRIP_ROWS = 512; // filas por franja al exportar por partes
const STREAM_MAX_WIDTH = 16000; // ancho máximo en px de una franja

// Dibuja una pieza en un contexto donde un cm son `k` px.
export function drawPlacement(
  ctx: CanvasRenderingContext2D,
  p: Placement,
  k: number,
  art: Map<string, Art>,
  mirrored = false,
): void {
  const a = art.get(p.id);
  if (!a) return;
  const b = a.box;
  // La caja se ajusta a píxeles enteros: así un diseño que va a su tamaño
  // original se copia píxel a píxel, sin el desenfoque de caer a mitad de
  // un píxel, y su medida impresa queda exacta (error < medio píxel).
  const x0 = Math.round(p.x * k);
  const y0 = Math.round(p.y * k);
  const pw = Math.max(1, Math.round(p.w * k));
  const ph = Math.max(1, Math.round(p.h * k));
  ctx.save();
  ctx.translate(x0 + pw / 2, y0 + ph / 2);
  if (mirrored) ctx.scale(-1, 1);
  // tamaño sin girar: si está girada, los lados de la caja van invertidos
  const w = p.rotated ? ph : pw;
  const h = p.rotated ? pw : ph;
  if (p.rotated) ctx.rotate(Math.PI / 2);
  ctx.drawImage(a.img, b.x, b.y, b.w, b.h, -w / 2, -h / 2, w, h);
  ctx.restore();
}

export class ExportCancelled extends Error {}

export interface ExportRun {
  /** Un solo .zip con todos los archivos. */
  zip: boolean;
  signal: AbortSignal;
  /** `ratio` null: sin medida. */
  onProgress: (ratio: number | null, text: string) => void;
}

export interface ExportOutcome {
  files: number; // archivos que se descargaron
  lowDpi: number; // resolución que salió, si hubo que bajarla (0 = completa)
}

type Encoded = { blob: Blob; dpi: number };

// Exporta por franjas con el codificador propio: sin tope de largo, siempre a
// la resolución pedida (salvo anchos enormes). Cada franja se dibuja en un
// canvas chico desplazado, así nunca existe el lienzo completo en memoria.
async function encodeStreamed(job: ExportJob, snap: Snapshot, run: ExportRun, onDone: (done: number) => void): Promise<Encoded> {
  const full = exportPxPerCm(snap.settings);
  const k = Math.min(full, STREAM_MAX_WIDTH / job.width);
  const dpi = exportDpi(snap.settings) * (k / full);
  const W = sizePx(job.width, k);
  const topPx = Math.round((job.top ?? 0) * k);
  const H = sizePx(job.length, k);
  const strip = document.createElement('canvas');
  strip.width = W;
  strip.height = STRIP_ROWS;
  const ctx = strip.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('sin contexto 2D');
  ctx.imageSmoothingQuality = 'high';
  const blob = await encodePng(
    W,
    H,
    dpi,
    STRIP_ROWS,
    (y, h) => {
      if (run.signal.aborted) throw new ExportCancelled();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, W, STRIP_ROWS);
      const y0 = topPx + y;
      ctx.setTransform(1, 0, 0, 1, 0, -y0);
      for (const p of job.placements) {
        if ((p.y + p.h) * k < y0 - 1 || p.y * k > y0 + h + 1) continue; // fuera de la franja
        drawPlacement(ctx, p, k, snap.art, snap.settings.mirror);
      }
      return ctx.getImageData(0, 0, W, h).data;
    },
    onDone,
  );
  return { blob, dpi };
}

// Respaldo para navegadores sin CompressionStream: un canvas entero.
async function encodeCanvas(job: ExportJob, snap: Snapshot): Promise<Encoded> {
  // si no entra en un canvas se baja la resolución (nunca el tamaño físico)
  const full = exportPxPerCm(snap.settings);
  const k = Math.min(
    full,
    EXPORT_MAX_DIM / Math.max(job.width, job.length),
    Math.sqrt(EXPORT_MAX_AREA / (job.width * job.length)),
  );
  const dpi = exportDpi(snap.settings) * (k / full);
  const out = document.createElement('canvas');
  out.width = sizePx(job.width, k);
  out.height = sizePx(job.length, k);
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('sin contexto 2D');
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(0, -Math.round((job.top ?? 0) * k));
  for (const p of job.placements) drawPlacement(ctx, p, k, snap.art, snap.settings.mirror);
  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('canvas vacío');
  const bytes = setPngDpi(new Uint8Array(await blob.arrayBuffer()), dpi);
  return { blob: new Blob([bytes], { type: 'image/png' }), dpi };
}

const baseName = (width: number, length: number, dpi: number): string =>
  `dtf-${fmtEs(width)}x${fmtEs(length)}cm-${Math.round(dpi)}dpi`;

/** Genera y descarga los archivos. Tira `ExportCancelled` si se corta. */
export async function exportFiles(jobs: ExportJob[], snap: Snapshot, run: ExportRun): Promise<ExportOutcome> {
  const check = (): void => {
    if (run.signal.aborted) throw new ExportCancelled();
  };
  const zip = run.zip && jobs.length > 1;
  const files: Array<{ name: string; blob: Blob }> = [];
  let lowDpi = 0;
  let dpi = 0;
  for (const [i, job] of jobs.entries()) {
    check();
    const label = jobs.length > 1 ? `Archivo ${i + 1} de ${jobs.length}` : 'Exportando';
    const show = (done: number): void => {
      const all = (i + done) / jobs.length;
      run.onProgress(all, `${label} · ${Math.round(all * 100)} %`);
    };
    if (canStreamPng) show(0);
    else run.onProgress(null, `${label}…`);
    const res = canStreamPng ? await encodeStreamed(job, snap, run, show) : await encodeCanvas(job, snap);
    check();
    dpi = res.dpi;
    if (dpi < exportDpi(snap.settings) - 0.5) lowDpi = Math.round(dpi);
    const file = { name: `${baseName(job.width, job.length, dpi)}${job.suffix}.png`, blob: res.blob };
    if (zip) {
      files.push(file);
      continue;
    }
    downloadBlob(file.blob, file.name);
    // pausa entre descargas: los navegadores descartan clics encadenados
    if (i < jobs.length - 1) await new Promise((r) => setTimeout(r, 400));
  }
  if (!zip) return { files: jobs.length, lowDpi };

  const blob = await zipStore(files, (done) => run.onProgress(done, `Armando el .zip · ${Math.round(done * 100)} %`));
  check();
  const length = jobs.reduce((n, j) => n + j.length, 0);
  downloadBlob(blob, `${baseName(jobs[0].width, length, dpi)}-${jobs.length}-archivos.zip`);
  return { files: 1, lowDpi };
}
