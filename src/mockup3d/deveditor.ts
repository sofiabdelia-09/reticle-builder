// Página de prueba del editor de arte 2D (dev/mk3d-editor.html). No se
// despliega: `vite build` sólo empaqueta index.html. Monta el editor con dos
// zonas inventadas y, al costado, la vista previa en vivo del lienzo final.
import '../style.css';
import { createArtEditor, type ArtAreaData, type ArtLayer } from './arteditor.ts';
import type { PrintArea } from './types.ts';

const areas: PrintArea[] = [
  { id: 'front', label: 'Frente', width: 1536, height: 2048, physicalCm: { w: 30, h: 40 } },
  {
    id: 'wrap',
    label: 'Envolvente',
    width: 2048,
    height: 878,
    physicalCm: { w: 21, h: 9 },
    // Guía de ejemplo: zona segura punteada + franja del asa.
    drawGuide: (ctx, w, h) => {
      const m = h * 0.06;
      ctx.save();
      ctx.lineWidth = 3;
      ctx.setLineDash([18, 12]);
      ctx.strokeStyle = 'rgba(255, 79, 216, 0.8)';
      ctx.strokeRect(m, m, w - m * 2, h - m * 2);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255, 79, 216, 0.14)';
      ctx.fillRect(w * 0.47, 0, w * 0.06, h);
      ctx.fillStyle = 'rgba(255, 79, 216, 0.95)';
      ctx.font = `600 ${h * 0.035}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('ASA', w * 0.5, m + h * 0.05);
      ctx.restore();
    },
  },
];

const base = {
  rotation: 0, opacity: 1, blend: 'normal' as const, flipH: false, flipV: false,
  locked: false, hidden: false, lockAspect: false,
};
const demoLayers: ArtLayer[] = [
  {
    ...base, id: 'demo-shape', name: 'Rectángulo', type: 'shape', shape: 'rect',
    x: 768, y: 1500, w: 900, h: 260, fill: true, fillColor: '#22D3EE', stroke: true,
    strokeColor: '#0B3B46', strokeWidth: 14, radius: 0.5,
  },
  {
    ...base, id: 'demo-text', name: 'Texto', type: 'text', text: 'DESIGN\nTOOLBOX',
    x: 768, y: 520, w: 1, h: 1, lockAspect: true,
    font: 'system-ui, -apple-system, "Segoe UI", sans-serif', weight: 900, italic: false,
    size: 230, color: '#111111', lineHeight: 0.95, tracking: 20, align: 'center',
    stroke: false, strokeColor: '#FFFFFF', strokeWidth: 5, arc: 0,
  },
];
const demoState: Record<string, ArtAreaData> = {
  front: { v: 1, w: 1536, h: 2048, bgOn: false, bgColor: '#FFFFFF', layers: demoLayers },
};

// Imagen de prueba generada por canvas (un sello con transparencia).
function demoImage(): Promise<File> {
  const c = document.createElement('canvas');
  c.width = c.height = 640;
  const x = c.getContext('2d')!;
  const g = x.createLinearGradient(0, 0, 640, 640);
  g.addColorStop(0, '#ff5c7c');
  g.addColorStop(1, '#ffb454');
  x.fillStyle = g;
  x.beginPath();
  for (let i = 0; i < 32; i++) {
    const r = i % 2 ? 250 : 300;
    const a = (i / 32) * Math.PI * 2;
    x.lineTo(320 + r * Math.cos(a), 320 + r * Math.sin(a));
  }
  x.closePath();
  x.fill();
  x.fillStyle = '#fff';
  x.font = '900 150px system-ui, sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText('3D', 320, 330);
  return new Promise((res) => c.toBlob((b) => res(new File([b!], 'sello.png', { type: 'image/png' })), 'image/png'));
}

const app = document.getElementById('app')!;
app.innerHTML = `
  <style>
    #app { display: grid; height: 100dvh; grid-template-columns: 240px 1fr 320px; overflow: hidden; }
    .dv-side { padding: 14px; overflow: auto; border-right: 1px solid var(--border); background: var(--panel); display: flex; flex-direction: column; gap: 10px; }
    .dv-side h1 { font-size: 0.8rem; margin: 0; color: var(--muted); text-transform: uppercase; letter-spacing: 0.1em; }
    .dv-prev { width: 100%; border-radius: 8px; border: 1px solid var(--border);
      background: repeating-conic-gradient(#2b302d 0% 25%, #3b413d 0% 50%) 0 0 / 16px 16px; }
    .dv-log { font: 11px ui-monospace, monospace; color: var(--muted); white-space: pre-wrap; margin: 0; }
    .dv-stage { min-width: 0; min-height: 0; }
    .dv-panel { padding: 14px; overflow: auto; border-left: 1px solid var(--border); background: var(--panel); }
    .dv-swatches { display: flex; gap: 6px; }
    .dv-swatches button { width: 26px; height: 26px; padding: 0; border-radius: 50%; }
    @media (max-width: 760px) {
      #app { grid-template-columns: 1fr; grid-template-rows: 52dvh 1fr; }
      .dv-side { display: none; }
      .dv-panel { border-left: none; border-top: 1px solid var(--border); }
    }
  </style>
  <aside class="dv-side">
    <h1>Lienzo final (en vivo)</h1>
    <canvas class="dv-prev" id="prev"></canvas>
    <pre class="dv-log" id="log"></pre>
    <h1>Color del producto</h1>
    <div class="dv-swatches" id="sw"></div>
    <button id="rt">serialize → setAreas</button>
    <button id="adapt">Pasar Frente → Envolvente</button>
    <button id="png">Exportar PNG</button>
  </aside>
  <main class="dv-stage" id="stage"></main>
  <aside class="dv-panel" id="panel"></aside>
`;

const prev = document.getElementById('prev') as HTMLCanvasElement;
const log = document.getElementById('log')!;
let changes = 0;
let commits = 0;

function paintPreview(): void {
  const src = editor.canvases[editor.activeArea];
  if (!src) return;
  prev.width = 440;
  prev.height = Math.round((440 * src.height) / src.width);
  const c = prev.getContext('2d')!;
  c.imageSmoothingQuality = 'high';
  c.drawImage(src, 0, 0, prev.width, prev.height);
  log.textContent = `zona: ${editor.activeArea}\nonChange: ${changes} · onCommit: ${commits}\nhasContent: ${editor.hasContent(editor.activeArea)}`;
}

const init = {
  stageHost: document.getElementById('stage')!,
  panelHost: document.getElementById('panel')!,
  onChange: (id: string) => {
    changes++;
    if (id === editor.activeArea) paintPreview();
  },
  onCommit: () => {
    commits++;
    paintPreview();
  },
  // Extensión opcional (no está en el contrato): cambio de pestaña de zona.
  onAreaChange: () => paintPreview(),
};
const editor = createArtEditor(init);

editor.setSurfaceColor('#f1efe9');
editor.setAreas(areas, demoState);
const wanted = new URLSearchParams(location.search).get('area');
if (wanted) editor.setActiveArea(wanted);

const sw = document.getElementById('sw')!;
for (const col of ['#f1efe9', '#111111', '#c0392b', '#1f3a5f', '#ffd166']) {
  const b = document.createElement('button');
  b.style.background = col;
  b.title = col;
  b.addEventListener('click', () => editor.setSurfaceColor(col));
  sw.appendChild(b);
}
document.getElementById('rt')!.addEventListener('click', () => {
  const s = JSON.parse(JSON.stringify(editor.serialize()));
  editor.setAreas(areas, s);
});
document.getElementById('adapt')!.addEventListener('click', () => {
  const s = editor.serialize();
  editor.setAreas(areas, { front: s.front, wrap: s.front });
  editor.setActiveArea('wrap');
  paintPreview();
});
document.getElementById('png')!.addEventListener('click', async () => {
  const blob = await editor.exportArea(editor.activeArea);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `arte-${editor.activeArea}.png`;
  a.click();
});

const w = window as unknown as Record<string, unknown>;
w.__ae = editor;
w.__aeAreas = areas;

const skipImage = new URLSearchParams(location.search).has('noimg');
(skipImage ? Promise.resolve() : demoImage().then((f) => editor.addImageFile(f))).then(() => {
  // La imagen cae en la zona activa; la dejamos arriba a la derecha del frente.
  requestAnimationFrame(() => requestAnimationFrame(() => (w.__mk3dReady = true)));
});
