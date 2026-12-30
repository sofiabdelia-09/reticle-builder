// Demos en vivo del inicio: cada tarjeta muestra a su herramienta trabajando,
// dibujada en un <canvas> en tiempo real. Un solo requestAnimationFrame mueve
// todas, y sólo se dibujan las que están a la vista.
import { pack } from './dtfpack.ts';
import type { ToolId } from './tools.ts';

type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void;

const GREEN = '#33ff88';
const CYAN = '#22d3ee';
const PINK = '#f0abfc';
const RED = '#ff5c7c';
const AMBER = '#ffb454';
const TEXT = '#e9f2ec';
const MUTED = '#7e9488';
const LINE = '#243029';
const MONO = '600 12px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const TAU = Math.PI * 2;
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
/** Suave al salir y al llegar. */
const ease = (k: number): number => {
  const x = clamp01(k);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};
/** 0→1 entre a y b (segundos dentro del ciclo). */
const span = (t: number, a: number, b: number): number => clamp01((t - a) / (b - a));

function round(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
}

// ------------------------------------------------------------------- dtf ----
// Las piezas llegan desordenadas, ocupando dos metros, y el acomodo real
// (dtfpack) las mete en uno.

interface Piece {
  color: string;
  w: number;
  h: number;
  from: { x: number; y: number };
  to: { x: number; y: number; w: number; h: number };
}

const SHEET_W = 58;

function dtfPieces(): Piece[] {
  const defs: [string, number, number, number][] = [
    [GREEN, 26, 30, 2],
    [CYAN, 12, 20, 4],
    [PINK, 14, 14, 3],
    [AMBER, 9, 9, 6],
    [RED, 26, 8, 2],
  ];
  const items = defs.flatMap(([, w, h, n], d) => Array.from({ length: n }, () => ({ id: String(d), w, h })));
  const packed = pack(items, { width: SHEET_W, height: null, gap: 1, margin: 1.5, rotate: true }).sheets[0]?.placements ?? [];
  // Antes: una pieza al lado de la otra en el orden de la lista, sin girar.
  let x = 1.5;
  let y = 1.5;
  let rowH = 0;
  const used = new Set<number>();
  return items.map((it) => {
    if (x + it.w > SHEET_W - 1.5) {
      x = 1.5;
      y += rowH + 4;
      rowH = 0;
    }
    const from = { x, y };
    x += it.w + 4;
    rowH = Math.max(rowH, it.h);
    const i = packed.findIndex((p, idx) => p.id === it.id && !used.has(idx));
    used.add(i);
    const p = packed[i];
    return { color: defs[Number(it.id)][0], w: it.w, h: it.h, from, to: p ?? { ...from, w: it.w, h: it.h } };
  });
}

let pieces: Piece[] | null = null;

const dtf: Draw = (ctx, w, h, time) => {
  pieces ??= dtfPieces();
  const t = time % 9;
  const k = ease(span(t, 1.6, 3.6)) * (1 - ease(span(t, 7.8, 8.8)));
  const lenFrom = Math.max(...pieces.map((p) => p.from.y + p.h)) + 1.5;
  const lenTo = Math.max(...pieces.map((p) => p.to.y + p.to.h)) + 1.5;
  const metres = (len: number): number => Math.ceil(len / 100);
  const total = metres(lenFrom) * 100;

  // La plancha va acostada: el largo del rollo corre de izquierda a derecha.
  const pad = 18;
  const s = Math.min((w - pad * 2) / total, (h - pad * 2 - 26) / SHEET_W);
  const ox = (w - total * s) / 2;
  const oy = (h - 26 - SHEET_W * s) / 2;

  for (let m = 0; m < metres(lenFrom); m++) {
    const paid = m < metres(lerp(lenFrom, lenTo, k));
    round(ctx, ox + m * 100 * s + 1, oy, 100 * s - 2, SHEET_W * s, 6);
    ctx.fillStyle = paid ? 'rgba(51,255,136,0.05)' : 'rgba(255,255,255,0.015)';
    ctx.fill();
    ctx.setLineDash(paid ? [] : [4, 4]);
    ctx.strokeStyle = paid ? 'rgba(51,255,136,0.45)' : LINE;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = MONO;
    ctx.fillStyle = paid ? GREEN : MUTED;
    ctx.textAlign = 'center';
    ctx.fillText(`metro ${m + 1}`, ox + (m + 0.5) * 100 * s, oy + SHEET_W * s + 18);
  }

  for (const p of pieces) {
    const pw = lerp(p.w, p.to.w, k);
    const ph = lerp(p.h, p.to.h, k);
    // Ejes cambiados: el "y" del rollo es el x de la pantalla.
    const px = ox + lerp(p.from.y, p.to.y, k) * s;
    const py = oy + lerp(p.from.x, p.to.x, k) * s;
    round(ctx, px, py, ph * s, pw * s, 4);
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = p.color;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  const saved = metres(lenFrom) - metres(lenTo);
  const show = ease(span(t, 3.4, 4)) * (1 - ease(span(t, 7.4, 7.9)));
  if (show > 0 && saved > 0) {
    const label = saved === 1 ? 'Ahorrás 1 metro' : `Ahorrás ${saved} metros`;
    ctx.font = `700 13px ${SANS}`;
    const tw = ctx.measureText(label).width + 24;
    const bx = ox + (metres(lenTo) + (metres(lenFrom) - metres(lenTo)) / 2) * 100 * s - tw / 2;
    const by = oy + (SHEET_W * s) / 2 - 15 + (1 - show) * 8;
    ctx.globalAlpha = show;
    round(ctx, bx, by, tw, 30, 15);
    ctx.fillStyle = GREEN;
    ctx.fill();
    ctx.fillStyle = '#04140a';
    ctx.textAlign = 'center';
    ctx.fillText(label, bx + tw / 2, by + 20);
    ctx.globalAlpha = 1;
  }
};

// ----------------------------------------------------------------- color ----
// Un color que va girando, con sus armonías y sus números al día.

function hslToRgb(hh: number, s: number, l: number): [number, number, number] {
  const f = (n: number): number => {
    const k = (n + hh / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const color: Draw = (ctx, w, h, time) => {
  const hue = (150 + time * 14) % 360;
  const [r, g, b] = hslToRgb(hue, 0.9, 0.58);
  const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
  const kk = 1 - Math.max(r, g, b) / 255;
  const cmyk = [r, g, b].map((v) => (kk === 1 ? 0 : Math.round(((1 - v / 255 - kk) / (1 - kk)) * 100)));

  const pad = 22;
  const sw = Math.min(h - pad * 2 - 44, w * 0.36);
  const x0 = pad;
  const y0 = pad;
  ctx.shadowColor = `rgba(${r},${g},${b},0.45)`;
  ctx.shadowBlur = 36;
  round(ctx, x0, y0, sw, sw, 18);
  ctx.fillStyle = hex;
  ctx.fill();
  ctx.shadowBlur = 0;

  const rows: [string, string][] = [
    ['HEX', hex],
    ['RGB', `${r}  ${g}  ${b}`],
    ['CMYK', `${cmyk.join('  ')}  ${Math.round(kk * 100)}`],
    ['HSL', `${Math.round(hue)}°  90  58`],
  ];
  const tx = x0 + sw + 22;
  const step = Math.min(30, sw / rows.length);
  ctx.textAlign = 'left';
  rows.forEach(([name, value], i) => {
    const y = y0 + 16 + i * step;
    ctx.font = MONO;
    ctx.fillStyle = CYAN;
    ctx.fillText(name, tx, y);
    ctx.fillStyle = TEXT;
    ctx.font = MONO.replace('12px', '13px');
    ctx.fillText(value, tx + 46, y);
  });

  // Armonías: el mismo color corrido por la rueda.
  const offs = [0, 30, 150, 180, 210];
  const gap = 8;
  const cw = (w - pad * 2 - gap * (offs.length - 1)) / offs.length;
  offs.forEach((o, i) => {
    const [cr, cg, cb] = hslToRgb((hue + o) % 360, 0.85, 0.6);
    round(ctx, pad + i * (cw + gap), h - pad - 30, cw, 30, 9);
    ctx.fillStyle = `rgb(${cr},${cg},${cb})`;
    ctx.fill();
  });
};

// ----------------------------------------------------------------- pixel ----
// Una imagen que se arma en cuadritos, con la resolución subiendo y bajando.

let picture: HTMLCanvasElement | null = null;

function makePicture(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d')!;
  const sky = x.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, '#1b1247');
  sky.addColorStop(0.55, '#b0327e');
  sky.addColorStop(1, '#ffb454');
  x.fillStyle = sky;
  x.fillRect(0, 0, 256, 256);
  x.fillStyle = '#ffe9a8';
  x.beginPath();
  x.arc(128, 150, 54, 0, TAU);
  x.fill();
  x.fillStyle = '#b0327e';
  for (let i = 0; i < 4; i++) x.fillRect(60, 158 + i * 13, 140, 4 + i);
  const hill = (col: string, base: number, amp: number, ph: number): void => {
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(0, 256);
    for (let i = 0; i <= 256; i += 8) x.lineTo(i, base - Math.abs(Math.sin(i / 42 + ph)) * amp);
    x.lineTo(256, 256);
    x.fill();
  };
  hill('#3a1b6b', 214, 46, 0.4);
  hill('#14102e', 236, 34, 1.9);
  x.fillStyle = '#ffffff';
  for (let i = 0; i < 26; i++) x.fillRect((i * 97) % 256, (i * 53) % 110, 2, 2);
  return c;
}

const small = document.createElement('canvas');

const pixel: Draw = (ctx, w, h, time) => {
  picture ??= makePicture();
  // Sube y baja de 6 a 56 cuadritos, parando un momento en cada punta.
  const phase = (Math.sin(time * 0.7 - 1.2) + 1) / 2;
  const n = Math.round(lerp(6, 56, ease(phase)));
  small.width = small.height = n;
  const sx = small.getContext('2d')!;
  sx.imageSmoothingEnabled = true;
  sx.drawImage(picture, 0, 0, n, n);

  const size = Math.min(w, h) - 36;
  const x0 = (w - size) / 2 - Math.min(60, (w - size) / 4);
  const y0 = (h - size) / 2;
  ctx.imageSmoothingEnabled = false;
  ctx.save();
  round(ctx, x0, y0, size, size, 10);
  ctx.clip();
  ctx.drawImage(small, x0, y0, size, size);
  if (n <= 24) {
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < n; i++) {
      const p = Math.round((i * size) / n) + 0.5;
      ctx.moveTo(x0 + p, y0);
      ctx.lineTo(x0 + p, y0 + size);
      ctx.moveTo(x0, y0 + p);
      ctx.lineTo(x0 + size, y0 + p);
    }
    ctx.stroke();
  }
  ctx.restore();

  const tx = x0 + size + 20;
  if (tx + 70 < w) {
    ctx.textAlign = 'left';
    ctx.font = `750 30px ${SANS}`;
    ctx.fillStyle = TEXT;
    ctx.fillText(String(n), tx, y0 + 34);
    ctx.font = MONO;
    ctx.fillStyle = MUTED;
    ctx.fillText('cuadritos', tx, y0 + 54);
    ctx.fillText('de ancho', tx, y0 + 70);
  }
};

// ------------------------------------------------------------- retículas ----
// Una página con sus márgenes, y las columnas cambiando de 2 a 12.

const COLS = [2, 3, 4, 6, 12, 5];

const reticulas: Draw = (ctx, w, h, time) => {
  const step = time / 2.2;
  const i = Math.floor(step) % COLS.length;
  const k = ease(span(step % 1, 0.55, 1));
  const a = COLS[i];
  const b = COLS[(i + 1) % COLS.length];

  const ph = h - 36;
  const pw = Math.min(ph * 0.74, w * 0.5);
  const px = (w - pw) / 2 - Math.min(56, (w - pw) / 4);
  const py = 18;
  round(ctx, px, py, pw, ph, 4);
  ctx.fillStyle = '#131c18';
  ctx.fill();
  ctx.strokeStyle = '#34453b';
  ctx.lineWidth = 1;
  ctx.stroke();

  const m = pw * 0.09;
  const ix = px + m;
  const iw = pw - m * 2;
  const iy = py + m;
  const ih = ph - m * 2;

  // Línea base.
  ctx.strokeStyle = 'rgba(34,211,238,0.13)';
  ctx.beginPath();
  for (let y = iy; y <= iy + ih + 0.5; y += ih / 22) {
    ctx.moveTo(ix, Math.round(y) + 0.5);
    ctx.lineTo(ix + iw, Math.round(y) + 0.5);
  }
  ctx.stroke();

  // Dos juegos de columnas que se funden: el que se va y el que llega.
  const cols = (n: number, alpha: number): void => {
    if (alpha <= 0.01) return;
    const gut = iw * 0.03;
    const cw = (iw - gut * (n - 1)) / n;
    ctx.globalAlpha = alpha;
    for (let c = 0; c < n; c++) {
      ctx.fillStyle = 'rgba(51,255,136,0.12)';
      ctx.fillRect(ix + c * (cw + gut), iy, cw, ih);
      ctx.strokeStyle = 'rgba(51,255,136,0.6)';
      ctx.strokeRect(Math.round(ix + c * (cw + gut)) + 0.5, Math.round(iy) + 0.5, Math.round(cw), Math.round(ih));
    }
    ctx.globalAlpha = 1;
  };
  cols(a, 1 - k);
  cols(b, k);

  const tx = px + pw + 22;
  if (tx + 80 < w) {
    const n = k > 0.5 ? b : a;
    ctx.textAlign = 'left';
    ctx.font = `750 30px ${SANS}`;
    ctx.fillStyle = TEXT;
    ctx.fillText(String(n), tx, py + 34);
    ctx.font = MONO;
    ctx.fillStyle = MUTED;
    ctx.fillText('columnas', tx, py + 54);
    ctx.fillStyle = CYAN;
    ctx.fillText('A4 · 210 × 297', tx, py + ph - 6);
  }
};

// --------------------------------------------------------------- fuentes ----
// Una letra que se traza con sus nodos, se rellena y pasa a ser texto.

const GLYPHS = ['ñ', 'A', 'g', '&', 'R'];

const fonts: Draw = (ctx, w, h, time) => {
  const cycle = 3.4;
  const i = Math.floor(time / cycle) % GLYPHS.length;
  const t = time % cycle;
  const ch = GLYPHS[i];
  const size = h * 0.62;
  const base = h * 0.66;
  ctx.font = `800 ${size}px Georgia, "Times New Roman", serif`;
  ctx.textAlign = 'left';
  const gw = ctx.measureText(ch).width;
  const gx = Math.max(24, w * 0.3 - gw / 2);

  // Guías de la fuente.
  ctx.lineWidth = 1;
  [
    [base, 'rgba(34,211,238,0.6)'],
    [base - size * 0.47, LINE],
    [base - size * 0.7, LINE],
    [base + size * 0.2, LINE],
  ].forEach(([y, col]) => {
    ctx.strokeStyle = col as string;
    ctx.beginPath();
    ctx.moveTo(12, Math.round(y as number) + 0.5);
    ctx.lineTo(w - 12, Math.round(y as number) + 0.5);
    ctx.stroke();
  });

  const out = 1 - ease(span(t, cycle - 0.4, cycle));
  const drawn = ease(span(t, 0, 1.3));
  const filled = ease(span(t, 1.1, 1.7));
  ctx.globalAlpha = out;
  ctx.fillStyle = TEXT;
  ctx.globalAlpha = out * filled;
  ctx.fillText(ch, gx, base);
  ctx.globalAlpha = out * (1 - filled * 0.75);
  ctx.strokeStyle = GREEN;
  ctx.lineWidth = 1.6;
  ctx.setLineDash([drawn * 900, 900]);
  ctx.strokeText(ch, gx, base);
  ctx.setLineDash([]);

  // Caja del dibujo con sus manijas.
  ctx.globalAlpha = out * (1 - filled);
  ctx.strokeStyle = CYAN;
  ctx.lineWidth = 1;
  const bx = gx - 6;
  const by = base - size * 0.74;
  const bw = gw + 12;
  const bh = size * 0.96;
  ctx.strokeRect(Math.round(bx) + 0.5, Math.round(by) + 0.5, Math.round(bw), Math.round(bh));
  ctx.fillStyle = '#070b09';
  for (const [hx, hy] of [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh], [bx + bw / 2, by], [bx + bw / 2, by + bh]]) {
    ctx.fillRect(hx - 3, hy - 3, 7, 7);
    ctx.strokeRect(Math.round(hx) - 3.5, Math.round(hy) - 3.5, 7, 7);
  }

  // La letra ya es fuente: se puede escribir con ella.
  const typed = span(t, 1.6, 2.6);
  const word = 'Tu letra.';
  const tx = gx + gw + 34;
  if (tx + 120 < w) {
    ctx.globalAlpha = out;
    ctx.font = `800 ${Math.min(34, h * 0.16)}px Georgia, "Times New Roman", serif`;
    ctx.fillStyle = TEXT;
    const shown = word.slice(0, Math.round(typed * word.length));
    ctx.fillText(shown, tx, base - size * 0.2);
    if (typed < 1 || Math.floor(time * 2) % 2 === 0) {
      ctx.fillStyle = GREEN;
      ctx.fillRect(tx + ctx.measureText(shown).width + 3, base - size * 0.2 - 26, 2, 30);
    }
    ctx.font = MONO;
    ctx.fillStyle = MUTED;
    ctx.fillText('mi-fuente.otf', tx, base - size * 0.2 + 26);
  }
  ctx.globalAlpha = 1;
};

const DEMOS: Partial<Record<ToolId, Draw>> = { dtf, color, pixel, reticulas, fonts };

/** Enciende todos los `<canvas data-demo="id">` de `root`. Devuelve la limpieza. */
export function mountDemos(root: HTMLElement): () => void {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const entries = [...root.querySelectorAll<HTMLCanvasElement>('canvas[data-demo]')].flatMap((canvas) => {
    const draw = DEMOS[canvas.dataset.demo as ToolId];
    const ctx = canvas.getContext('2d');
    return draw && ctx ? [{ canvas, ctx, draw, visible: false }] : [];
  });

  const io = new IntersectionObserver((list) => {
    for (const e of list) {
      const hit = entries.find((x) => x.canvas === e.target);
      if (hit) hit.visible = e.isIntersecting;
    }
  });
  entries.forEach((e) => io.observe(e.canvas));

  let raf = 0;
  const start = performance.now();
  const frame = (now: number): void => {
    raf = requestAnimationFrame(frame);
    // Quieto: un cuadro fijo, elegido donde cada demo ya muestra el resultado.
    const t = still ? 5 : (now - start) / 1000;
    for (const e of entries) {
      if (!e.visible) continue;
      const dpr = Math.min(2, devicePixelRatio || 1);
      const w = e.canvas.clientWidth;
      const h = e.canvas.clientHeight;
      if (!w || !h) continue;
      if (e.canvas.width !== Math.round(w * dpr) || e.canvas.height !== Math.round(h * dpr)) {
        e.canvas.width = Math.round(w * dpr);
        e.canvas.height = Math.round(h * dpr);
      }
      e.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      e.ctx.clearRect(0, 0, w, h);
      e.draw(e.ctx, w, h, t);
    }
  };
  raf = requestAnimationFrame(frame);

  return () => {
    cancelAnimationFrame(raf);
    io.disconnect();
  };
}
