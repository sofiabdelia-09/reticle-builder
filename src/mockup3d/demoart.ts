// Arte de ejemplo del Estudio 3D: lo primero que ve alguien al abrir la
// herramienta, antes de subir su propio diseño. Todo se dibuja con Canvas 2D
// (vectorial: nítido a cualquier tamaño de lienzo) y cada diseño reacomoda su
// composición según la proporción w×h de la zona imprimible.
//
// Las fuentes son del sistema y varían por plataforma, así que ningún diseño
// depende de métricas fijas: los textos se miden y se ajustan a su caja.

export interface DemoArt {
  id: string;
  name: string;
  /** si conviene sobre producto oscuro o claro ('dark' = tintas claras,
   *  pensado para producto oscuro; 'light' = tintas oscuras) */
  tone: 'light' | 'dark' | 'any';
  /** true = estampado que llena toda la zona */
  fullBleed: boolean;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number): void;
}

type Ctx = CanvasRenderingContext2D;
type Pt = [number, number];
const TAU = Math.PI * 2;

// ------------------------------------------------------------ tipografía ----

const SANS = '"Helvetica Neue", Helvetica, "Segoe UI", Arial, system-ui, sans-serif';
const SERIF = 'Georgia, "Iowan Old Style", "Palatino Linotype", "Times New Roman", serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace';

interface Face {
  family: string;
  weight: number;
  italic?: boolean;
  /** Escala horizontal: simula una condensada cuando no hay una instalada. */
  squeeze?: number;
}
const sans = (weight = 400): Face => ({ family: SANS, weight });
const serif = (weight = 400, italic = false): Face => ({ family: SERIF, weight, italic });
const mono = (weight = 400): Face => ({ family: MONO, weight });

let displayFace: Face | null = null;
/** Condensada pesada para títulos. Impact / Haettenschweiler si existen; si
 *  no (Linux, Android), una sans negra comprimida a mano para que el diseño
 *  conserve el mismo carácter. */
function display(): Face {
  if (displayFace) return displayFace;
  const probe = document.createElement('canvas').getContext('2d');
  const has = (name: string): boolean => {
    if (!probe) return false;
    // Si la fuente no está, cae a monospace y mide igual que monospace sola.
    probe.font = '72px monospace';
    const base = probe.measureText('HAMBURGEFONSTIV 0123').width;
    probe.font = `72px "${name}", monospace`;
    return Math.abs(probe.measureText('HAMBURGEFONSTIV 0123').width - base) > 1;
  };
  const found = ['Impact', 'Haettenschweiler', 'Anton', 'Oswald', 'League Gothic'].find(has);
  displayFace = found
    ? { family: `"${found}", sans-serif`, weight: 400 }
    : { family: '"Arial Black", "Helvetica Neue", Helvetica, Arial, system-ui, sans-serif', weight: 900, squeeze: 0.7 };
  return displayFace;
}

function setFont(ctx: Ctx, f: Face, size: number): void {
  ctx.font = `${f.italic ? 'italic ' : ''}${f.weight} ${size}px ${f.family}`;
}

/** Ancho sin comprimir, con el tracking sumado entre letras. */
function rawWidth(ctx: Ctx, text: string, trackPx: number): number {
  if (!trackPx) return ctx.measureText(text).width;
  const chars = Array.from(text);
  let n = 0;
  for (const ch of chars) n += ctx.measureText(ch).width;
  return n + trackPx * (chars.length - 1);
}

function textWidth(ctx: Ctx, text: string, f: Face, size: number, track = 0): number {
  ctx.save();
  setFont(ctx, f, size);
  const n = rawWidth(ctx, text, (track * size) / (f.squeeze ?? 1)) * (f.squeeze ?? 1);
  ctx.restore();
  return n;
}

/** Tamaño de fuente para que `text` entre en `maxW` (con tope `maxSize`). */
function fitSize(ctx: Ctx, text: string, f: Face, maxW: number, maxSize = Infinity, track = 0): number {
  return Math.min(maxSize, (100 * maxW) / textWidth(ctx, text, f, 100, track));
}

/** Altura de mayúsculas real de la fuente que haya tocado. */
function capHeight(ctx: Ctx, f: Face, size: number): number {
  ctx.save();
  setFont(ctx, f, size);
  const a = ctx.measureText('H').actualBoundingBoxAscent;
  ctx.restore();
  return a > 0 ? a : size * 0.72;
}

interface PutOpts {
  align?: 'left' | 'center' | 'right';
  /** Tracking en em. */
  track?: number;
  mode?: 'fill' | 'stroke';
}

/** Dibuja texto en la línea base `y`. Devuelve el ancho ocupado. */
function put(ctx: Ctx, text: string, x: number, y: number, f: Face, size: number, o: PutOpts = {}): number {
  const sq = f.squeeze ?? 1;
  ctx.save();
  setFont(ctx, f, size);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const tr = ((o.track ?? 0) * size) / sq;
  const total = rawWidth(ctx, text, tr) * sq;
  const x0 = o.align === 'center' ? x - total / 2 : o.align === 'right' ? x - total : x;
  ctx.translate(x0, y);
  ctx.scale(sq, 1);
  const draw = (s: string, dx: number) => (o.mode === 'stroke' ? ctx.strokeText(s, dx, 0) : ctx.fillText(s, dx, 0));
  if (!tr) draw(text, 0);
  else {
    let dx = 0;
    for (const ch of Array.from(text)) {
      draw(ch, dx);
      dx += ctx.measureText(ch).width + tr;
    }
  }
  ctx.restore();
  return total;
}

/** Texto sobre un arco. `mid` = ángulo del centro del texto (-π/2 = arriba).
 *  `bottom` lo escribe por abajo, legible de izquierda a derecha. `r` es el
 *  radio de la línea media de las letras. */
function arcText(
  ctx: Ctx,
  text: string,
  cx: number,
  cy: number,
  r: number,
  f: Face,
  size: number,
  o: { track?: number; bottom?: boolean; mid?: number; mode?: 'fill' | 'stroke' } = {},
): number {
  const sq = f.squeeze ?? 1;
  const chars = Array.from(text);
  ctx.save();
  setFont(ctx, f, size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const cap = ctx.measureText('H').actualBoundingBoxAscent || size * 0.72;
  const tr = (o.track ?? 0) * size;
  const widths = chars.map((ch) => ctx.measureText(ch).width * sq);
  const total = widths.reduce((a, b) => a + b, 0) + tr * (chars.length - 1);
  const span = total / r;
  const mid = o.mid ?? (o.bottom ? Math.PI / 2 : -Math.PI / 2);
  let acc = 0;
  chars.forEach((ch, i) => {
    const d = (acc + widths[i] / 2) / r;
    const ang = o.bottom ? mid + span / 2 - d : mid - span / 2 + d;
    ctx.save();
    ctx.translate(cx + r * Math.cos(ang), cy + r * Math.sin(ang));
    ctx.rotate(ang + (o.bottom ? -Math.PI / 2 : Math.PI / 2));
    ctx.scale(sq, 1);
    if (o.mode === 'stroke') ctx.strokeText(ch, 0, cap / 2);
    else ctx.fillText(ch, 0, cap / 2);
    ctx.restore();
    acc += widths[i] + tr;
  });
  ctx.restore();
  return span;
}

/** Párrafo con corte de línea por palabra. Devuelve la y de la última línea. */
function paragraph(ctx: Ctx, text: string, x: number, y: number, maxW: number, lineH: number, f: Face, size: number, align: 'left' | 'center' = 'left'): number {
  const words = text.split(' ');
  let line = '';
  let yy = y;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (line && textWidth(ctx, test, f, size) > maxW) {
      put(ctx, line, x, yy, f, size, { align });
      line = word;
      yy += lineH;
    } else line = test;
  }
  if (line) put(ctx, line, x, yy, f, size, { align });
  return yy;
}

// -------------------------------------------------------------- geometría ----

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** La caja más grande de proporción `aspect` centrada en w×h con margen. */
function fitBox(w: number, h: number, aspect: number, pad: number): Box {
  const aw = w - pad * 2;
  const ah = h - pad * 2;
  const bw = Math.min(aw, ah * aspect);
  const bh = bw / aspect;
  return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh };
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** PRNG determinista: los patrones tienen que salir iguales en cada render. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const k = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.lineTo(x + w - k, y);
  ctx.arcTo(x + w, y, x + w, y + k, k);
  ctx.lineTo(x + w, y + h - k);
  ctx.arcTo(x + w, y + h, x + w - k, y + h, k);
  ctx.lineTo(x + k, y + h);
  ctx.arcTo(x, y + h, x, y + h - k, k);
  ctx.lineTo(x, y + k);
  ctx.arcTo(x, y, x + k, y, k);
  ctx.closePath();
}

function poly(ctx: Ctx, pts: Pt[], close = true): void {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (close) ctx.closePath();
}

function disc(ctx: Ctx, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
}

function line(ctx: Ctx, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function star(ctx: Ctx, cx: number, cy: number, r: number, points = 5, inner = 0.42, rot = -Math.PI / 2): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const rad = i % 2 ? r * inner : r;
    const a = rot + (i * Math.PI) / points;
    const x = cx + rad * Math.cos(a);
    const y = cy + rad * Math.sin(a);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.closePath();
}

/** Curva suave por una serie de puntos (tangentes horizontales). */
function smooth(ctx: Ctx, pts: Pt[]): void {
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const mx = (x0 + x1) / 2;
    ctx.bezierCurveTo(mx, y0, mx, y1, x1, y1);
  }
}

let grainTile: HTMLCanvasElement | null = null;
/** Grano fino por encima (le saca lo "digital" a gradientes y planos). */
function grain(ctx: Ctx, x: number, y: number, w: number, h: number, alpha: number): void {
  if (!grainTile) {
    grainTile = document.createElement('canvas');
    grainTile.width = grainTile.height = 192;
    const g = grainTile.getContext('2d');
    if (g) {
      const img = g.createImageData(192, 192);
      const rnd = rng(77);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = rnd() < 0.5 ? 0 : 255;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = Math.floor(rnd() * 255);
      }
      g.putImageData(img, 0, 0);
    }
  }
  const pat = ctx.createPattern(grainTile, 'repeat');
  if (!pat) return;
  // El grano escala con el lienzo para verse igual en 512 que en 4096.
  const s = Math.max(0.5, Math.min(w, h) / 900);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, w / s, h / s);
  ctx.restore();
}

// ============================================================== diseños ====

// ---- 1. Emblema tipográfico: marca de café ficticia ------------------------

function cumbreIcon(ctx: Ctx, cx: number, cy: number, r: number, ink: string, accent: string): void {
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = r * 0.065;
  disc(ctx, cx, cy, r);
  ctx.stroke();
  disc(ctx, cx, cy, r * 0.87);
  ctx.clip();
  ctx.fillStyle = accent;
  disc(ctx, cx + r * 0.34, cy - r * 0.3, r * 0.21);
  ctx.fill();
  ctx.fillStyle = ink;
  poly(ctx, [
    [cx - r, cy + r * 0.34],
    [cx - r * 0.3, cy - r * 0.56],
    [cx + r * 0.16, cy + r * 0.02],
    [cx + r * 0.42, cy - r * 0.26],
    [cx + r, cy + r * 0.34],
  ]);
  ctx.fill();
  // Reflejo: tres franjas que se van afinando.
  [0.47, 0.6, 0.73].forEach((k, i) => {
    ctx.fillRect(cx - r, cy + r * k, r * 2, r * (0.075 - i * 0.018));
  });
  ctx.restore();
}

function ruleWithDiamond(ctx: Ctx, cx: number, y: number, half: number, d: number, ink: string): void {
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = Math.max(1, d * 0.22);
  line(ctx, cx - half, y, cx - d * 2.2, y);
  line(ctx, cx + d * 2.2, y, cx + half, y);
  poly(ctx, [
    [cx - d, y],
    [cx, y - d],
    [cx + d, y],
    [cx, y + d],
  ]);
  ctx.fill();
  ctx.restore();
}

function drawEmblema(ctx: Ctx, w: number, h: number): void {
  const ink = '#f2e7d1';
  const accent = '#e8743b';
  const pad = Math.min(w, h) * 0.08;
  ctx.save();
  if (w / h > 1.7) {
    // Apaisado: isotipo a la izquierda, bloque de texto a la derecha.
    const b = fitBox(w, h, 3.3, pad);
    const u = b.h / 100;
    const r = 46 * u;
    cumbreIcon(ctx, b.x + r + 2 * u, b.y + b.h / 2, r, ink, accent);
    const tx = b.x + 2 * r + 20 * u;
    const tw = b.x + b.w - tx;
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(1, 0.7 * u);
    line(ctx, tx - 10 * u, b.y + 8 * u, tx - 10 * u, b.y + b.h - 8 * u);
    ctx.fillStyle = ink;
    const big = serif(700);
    const size = fitSize(ctx, 'CUMBRE', big, tw, 60 * u, 0.08);
    const cap = capHeight(ctx, big, size);
    const base = b.y + b.h / 2 + cap * 0.42;
    put(ctx, 'CUMBRE', tx, base, big, size, { track: 0.08 });
    const sub = sans(600);
    const ss = fitSize(ctx, 'TOSTADORES DE CAFÉ', sub, tw, 9 * u, 0.34);
    ctx.fillStyle = accent;
    put(ctx, 'TOSTADORES DE CAFÉ', tx, base - cap - 9 * u, sub, ss, { track: 0.34 });
    ctx.fillStyle = ink;
    const low = 'DE ESPECIALIDAD · CÓRDOBA · DESDE 2014';
    const ls = fitSize(ctx, low, mono(500), tw, 6.4 * u, 0.16);
    put(ctx, low, tx, base + 17 * u, mono(500), ls, { track: 0.16 });
  } else {
    const b = fitBox(w, h, 0.84, pad);
    const u = b.w / 100;
    const cx = b.x + b.w / 2;
    let y = b.y;
    const r = 20 * u;
    cumbreIcon(ctx, cx, y + r + 1 * u, r, ink, accent);
    y += 2 * r + 14 * u;
    ctx.fillStyle = accent;
    put(ctx, 'TOSTADORES DE CAFÉ', cx, y, sans(600), fitSize(ctx, 'TOSTADORES DE CAFÉ', sans(600), 78 * u, 6 * u, 0.36), { align: 'center', track: 0.36 });
    y += 7.5 * u;
    ruleWithDiamond(ctx, cx, y, 50 * u, 1.3 * u, ink);
    ctx.fillStyle = ink;
    const big = serif(700);
    const size = fitSize(ctx, 'CUMBRE', big, 100 * u, 40 * u, 0.07);
    const cap = capHeight(ctx, big, size);
    y += 7.5 * u + cap;
    put(ctx, 'CUMBRE', cx, y, big, size, { align: 'center', track: 0.07 });
    y += 8 * u;
    ruleWithDiamond(ctx, cx, y, 50 * u, 1.3 * u, ink);
    y += 9.5 * u;
    const low = 'DE ESPECIALIDAD · CÓRDOBA';
    put(ctx, low, cx, y, mono(500), fitSize(ctx, low, mono(500), 92 * u, 4.6 * u, 0.2), { align: 'center', track: 0.2 });
    y += 9 * u;
    ctx.fillStyle = accent;
    put(ctx, 'DESDE 2014', cx, y, serif(400, true), 6 * u, { align: 'center', track: 0.12 });
  }
  ctx.restore();
}

// ---- 2. Badge circular retro con texto en arco ----------------------------

function drawBadge(ctx: Ctx, w: number, h: number): void {
  const navy = '#16314c';
  const cream = '#f7ecd4';
  const orange = '#ee7a30';
  const yellow = '#f7c651';
  const teal = '#2d8088';
  const pad = Math.min(w, h) * 0.06;
  const b = fitBox(w, h, 1, pad);
  const R = b.w / 2;
  const cx = w / 2;
  const cy = h / 2;
  const disp = display();
  ctx.save();

  // Alas laterales cuando sobra mucho ancho (zonas muy apaisadas).
  const side = (w - b.w) / 2 - pad;
  if (side > R * 0.9) {
    const len = Math.min(side - R * 0.1, R * 1.9);
    ctx.fillStyle = orange;
    for (const dir of [-1, 1]) {
      const x0 = cx + dir * (R + R * 0.14);
      const x1 = x0 + dir * len;
      const xa = Math.min(x0, x1);
      ctx.fillRect(xa, cy - R * 0.2, len, R * 0.022);
      ctx.fillRect(xa, cy + R * 0.2 - R * 0.022, len, R * 0.022);
      const label = dir < 0 ? 'TREKKING' : 'ESCALADA';
      const s = fitSize(ctx, label, disp, len * 0.62, R * 0.36, 0.1);
      put(ctx, label, (x0 + x1) / 2, cy + capHeight(ctx, disp, s) / 2, disp, s, { align: 'center', track: 0.1 });
      star(ctx, x1 - dir * R * 0.06, cy, R * 0.06);
      ctx.fill();
      star(ctx, x0 + dir * R * 0.06, cy, R * 0.06);
      ctx.fill();
    }
  }

  ctx.fillStyle = navy;
  disc(ctx, cx, cy, R);
  ctx.fill();
  ctx.strokeStyle = cream;
  ctx.lineWidth = R * 0.014;
  disc(ctx, cx, cy, R * 0.945);
  ctx.stroke();

  // Texto del anillo.
  ctx.fillStyle = cream;
  const ringR = R * 0.795;
  const ts = R * 0.155;
  arcText(ctx, 'CLUB DE MONTAÑA', cx, cy, ringR, disp, ts, { track: 0.16 });
  arcText(ctx, 'PATAGONIA · 1987', cx, cy, ringR, disp, ts * 0.86, { track: 0.2, bottom: true });
  ctx.fillStyle = yellow;
  star(ctx, cx - ringR, cy, R * 0.055);
  ctx.fill();
  star(ctx, cx + ringR, cy, R * 0.055);
  ctx.fill();

  // Escena interior.
  const ri = R * 0.645;
  ctx.save();
  disc(ctx, cx, cy, ri);
  ctx.clip();
  ctx.fillStyle = '#fbe3a6';
  ctx.fillRect(cx - ri, cy - ri, ri * 2, ri * 2);
  // Sol con anillos concéntricos.
  const sy = cy - ri * 0.12;
  const rings: [number, string][] = [
    [1.05, '#f9d27a'],
    [0.82, '#f7b54a'],
    [0.6, '#f29a3a'],
    [0.38, orange],
  ];
  for (const [k, c] of rings) {
    ctx.fillStyle = c;
    disc(ctx, cx, sy, ri * k);
    ctx.fill();
  }
  // Cordón del fondo.
  ctx.fillStyle = teal;
  poly(ctx, [
    [cx - ri, cy + ri * 0.2],
    [cx - ri * 0.62, cy - ri * 0.18],
    [cx - ri * 0.36, cy + ri * 0.04],
    [cx - ri * 0.08, cy - ri * 0.3],
    [cx + ri * 0.3, cy + ri * 0.08],
    [cx + ri * 0.58, cy - ri * 0.2],
    [cx + ri, cy + ri * 0.22],
    [cx + ri, cy + ri],
    [cx - ri, cy + ri],
  ]);
  ctx.fill();
  // Pico principal con nieve.
  const peak: Pt = [cx + ri * 0.06, cy - ri * 0.6];
  ctx.fillStyle = navy;
  poly(ctx, [
    [cx - ri * 0.86, cy + ri * 0.5],
    [cx - ri * 0.34, cy - ri * 0.12],
    [cx - ri * 0.2, cy + ri * 0.02],
    peak,
    [cx + ri * 0.5, cy + ri * 0.06],
    [cx + ri * 0.64, cy - ri * 0.06],
    [cx + ri * 1.0, cy + ri * 0.5],
  ]);
  ctx.fill();
  ctx.fillStyle = cream;
  poly(ctx, [
    peak,
    [peak[0] + ri * 0.2, peak[1] + ri * 0.3],
    [peak[0] + ri * 0.11, peak[1] + ri * 0.25],
    [peak[0] + ri * 0.05, peak[1] + ri * 0.4],
    [peak[0] - ri * 0.03, peak[1] + ri * 0.27],
    [peak[0] - ri * 0.1, peak[1] + ri * 0.38],
    [peak[0] - ri * 0.155, peak[1] + ri * 0.37],
  ]);
  ctx.fill();
  // Cara en sombra del pico.
  ctx.fillStyle = 'rgba(9, 20, 34, 0.45)';
  poly(ctx, [peak, [cx + ri * 0.5, cy + ri * 0.06], [cx + ri * 0.64, cy - ri * 0.06], [cx + ri, cy + ri * 0.5], [peak[0] + ri * 0.1, cy + ri * 0.5]]);
  ctx.fill();
  ctx.fillStyle = navy;
  ctx.fillRect(cx - ri, cy + ri * 0.48, ri * 2, ri);
  ctx.restore();
  ctx.strokeStyle = cream;
  ctx.lineWidth = R * 0.016;
  disc(ctx, cx, cy, ri);
  ctx.stroke();

  // Cinta con el nombre.
  const bw = R * 1.58;
  const bh = R * 0.3;
  const by = cy + R * 0.2;
  const tail = R * 0.2;
  ctx.fillStyle = '#c9b88f';
  for (const dir of [-1, 1]) {
    const x0 = cx + dir * (bw / 2 - R * 0.08);
    poly(ctx, [
      [x0, by + bh * 0.22],
      [x0 + dir * tail, by + bh * 0.22],
      [x0 + dir * (tail - bh * 0.34), by + bh * 0.72],
      [x0 + dir * tail, by + bh * 1.22],
      [x0, by + bh * 1.22],
    ]);
    ctx.fill();
  }
  ctx.fillStyle = '#8f7f5c';
  for (const dir of [-1, 1]) {
    const x0 = cx + dir * (bw / 2 - R * 0.08);
    poly(ctx, [
      [x0, by + bh],
      [x0 + dir * R * 0.08, by + bh],
      [x0, by + bh * 1.22],
    ]);
    ctx.fill();
  }
  ctx.fillStyle = cream;
  ctx.fillRect(cx - bw / 2, by, bw, bh);
  ctx.fillStyle = navy;
  const ns = fitSize(ctx, 'VIENTO SUR', disp, bw * 0.84, bh * 0.9, 0.08);
  put(ctx, 'VIENTO SUR', cx, by + bh / 2 + capHeight(ctx, disp, ns) / 2, disp, ns, { align: 'center', track: 0.08 });

  ctx.restore();
}

// ---- 3. Ilustración geométrica: sol, montañas, olas -----------------------

function ridge(rnd: () => number, x0: number, x1: number, base: number, amp: number, step: number): Pt[] {
  const pts: Pt[] = [];
  let x = x0 - step * rnd();
  let up = rnd() < 0.5;
  while (x < x1 + step) {
    pts.push([x, base - (up ? amp * (0.62 + 0.38 * rnd()) : amp * (0.06 + 0.22 * rnd()))]);
    x += step * (0.72 + 0.5 * rnd());
    up = !up;
  }
  pts.push([x, base]);
  return pts;
}

function drawSol(ctx: Ctx, w: number, h: number): void {
  const deep = '#1d4352';
  const pad = Math.min(w, h) * 0.07;
  const aspect = clamp(w / h, 0.66, 2.5);
  const b = fitBox(w, h, aspect, pad);
  const s = Math.min(b.w, b.h);
  const r = Math.min(b.w / 2, b.h * 0.56);
  const frame = (inset: number) => {
    const x = b.x + inset;
    const y = b.y + inset;
    const fw = b.w - inset * 2;
    const fh = b.h - inset * 2;
    const k = Math.max(0, r - inset);
    ctx.beginPath();
    ctx.moveTo(x, y + fh);
    ctx.lineTo(x, y + k);
    ctx.arcTo(x, y, x + k, y, k);
    ctx.lineTo(x + fw - k, y);
    ctx.arcTo(x + fw, y, x + fw, y + k, k);
    ctx.lineTo(x + fw, y + fh);
    ctx.closePath();
  };
  const rnd = rng(11);
  ctx.save();
  ctx.save();
  frame(s * 0.03);
  ctx.clip();
  ctx.fillStyle = '#f8e9c9';
  ctx.fillRect(b.x, b.y, b.w, b.h);

  const cx = b.x + b.w / 2;
  const horizon = b.y + b.h * 0.7;
  const rs = Math.min(b.w * 0.3, b.h * 0.3);
  const sy = horizon - rs * 1.02;

  // Halo de anillos finos alrededor del sol.
  ctx.strokeStyle = 'rgba(226, 88, 52, 0.28)';
  ctx.lineWidth = s * 0.004;
  for (let i = 1; i <= 3; i++) {
    disc(ctx, cx, sy, rs * (1 + i * 0.2));
    ctx.stroke();
  }
  const g = ctx.createLinearGradient(0, sy - rs, 0, sy + rs);
  g.addColorStop(0, '#f8b93f');
  g.addColorStop(1, '#e2452f');
  ctx.fillStyle = g;
  disc(ctx, cx, sy, rs);
  ctx.fill();
  // Franjas retro: cortes que crecen hacia abajo.
  ctx.fillStyle = '#f8e9c9';
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const yy = sy + rs * (0.12 + i * 0.185);
    ctx.fillRect(cx - rs * 1.1, yy, rs * 2.2, rs * (0.035 + t * 0.075));
  }

  // Tres cordones de montaña, del más lejano al más cercano.
  const layers: [number, number, string, string | null][] = [
    [0.3, 0.34, '#eda25a', null],
    [0.22, 0.27, '#3f8a86', '#337672'],
    [0.13, 0.2, deep, '#16343f'],
  ];
  for (const [ampK, stepK, color, shade] of layers) {
    const pts = ridge(rnd, b.x, b.x + b.w, horizon, s * ampK, s * stepK);
    ctx.fillStyle = color;
    poly(ctx, [[b.x - s, horizon + 2], ...pts, [b.x + b.w + s, horizon + 2]]);
    ctx.fill();
    if (shade) {
      // Cara en sombra: de cada pico hacia el valle de su derecha.
      ctx.fillStyle = shade;
      for (let i = 1; i < pts.length - 1; i++) {
        if (pts[i][1] < pts[i - 1][1] && pts[i][1] < pts[i + 1][1]) {
          const [px, py] = pts[i];
          const [vx, vy] = pts[i + 1];
          poly(ctx, [
            [px, py],
            [vx, vy],
            [vx, horizon + 2],
            [px + (vx - px) * 0.28, horizon + 2],
          ]);
          ctx.fill();
        }
      }
    }
  }

  // Agua: bandas con borde de ola.
  const bands = ['#2b6f7a', '#3f8a86', '#75b3a6', '#2b6f7a', deep];
  const bandH = (b.y + b.h - horizon) / (bands.length - 0.6);
  bands.forEach((c, i) => {
    const y0 = horizon + i * bandH * 0.92;
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y + b.h + 2);
    ctx.lineTo(b.x, y0);
    if (i === 0) ctx.lineTo(b.x + b.w, y0);
    else {
      const wl = s * 0.11;
      let x = b.x - (i % 2) * wl * 0.5;
      while (x < b.x + b.w) {
        ctx.quadraticCurveTo(x + wl / 2, y0 + wl * 0.36, x + wl, y0);
        x += wl;
      }
    }
    ctx.lineTo(b.x + b.w, b.y + b.h + 2);
    ctx.closePath();
    ctx.fill();
  });
  // Reflejo del sol en el agua.
  ctx.fillStyle = '#f8cf74';
  for (let i = 0; i < 4; i++) {
    const ww = rs * (1.1 - i * 0.26);
    rr(ctx, cx - ww / 2, horizon + bandH * (0.3 + i * 0.5), ww, s * 0.012, s * 0.006);
    ctx.fill();
  }
  ctx.restore();

  // Doble contorno.
  ctx.strokeStyle = deep;
  ctx.lineJoin = 'round';
  ctx.lineWidth = s * 0.014;
  frame(s * 0.03);
  ctx.stroke();
  ctx.strokeStyle = '#e2583a';
  ctx.lineWidth = s * 0.008;
  frame(0);
  ctx.stroke();
  ctx.restore();
}

// ---- 4. Tipografía grande, estilo póster suizo ----------------------------

function drawPoster(ctx: Ctx, w: number, h: number): void {
  const ink = '#111111';
  const red = '#e5352b';
  const pad = Math.min(w, h) * 0.075;
  const x0 = pad;
  const x1 = w - pad;
  const cw = x1 - x0;
  const wide = w / h > 1.9;
  const lines = wide ? ['forma sigue función.'] : ['forma', 'sigue', 'función.'];
  const bold = sans(700);
  const reg = sans(400);
  const small = clamp(Math.min(cw * 0.027, h * 0.034), 5, 400);
  const lh = small * 1.34;
  const top = pad;
  const bottom = h - pad;
  const rule = Math.max(1, small * 0.11);
  const headH = lh * 2.6;
  const footH = lh * 3.9;

  ctx.save();
  const track = -0.045;
  const availH = bottom - top - headH - footH;
  let size = Infinity;
  for (const l of lines) size = Math.min(size, fitSize(ctx, l, bold, cw, Infinity, track));
  const leading = 0.86;
  size = Math.min(size, availH / (lines.length * leading + 0.1));
  const cap = capHeight(ctx, bold, size);
  const blockH = (lines.length - 1) * size * leading + cap;
  const baseLast = bottom - footH - size * 0.2;
  const blockTop = baseLast - blockH;

  // Disco rojo detrás del texto: el único acento.
  const freeH = blockTop - (top + headH);
  const dr = wide ? cap * 0.7 : clamp(freeH * 0.6 + size * 0.34, cap * 0.72, cw * 0.3);
  const dy = wide ? baseLast - cap - dr * 0.1 : blockTop + cap * 0.2 - dr * 0.3;
  ctx.fillStyle = red;
  disc(ctx, x1 - dr, Math.max(dy, top + headH + dr + small * 0.4), dr);
  ctx.fill();

  ctx.fillStyle = ink;
  lines.forEach((l, i) => {
    // Compensa el hombro izquierdo de la letra para alinear óptico al margen.
    put(ctx, l, x0 - size * 0.035, baseLast - (lines.length - 1 - i) * size * leading, bold, size, { track });
  });

  // Cabecera.
  ctx.fillRect(x0, top, cw, rule * 2.4);
  const hy = top + rule * 2.4 + lh * 1.25;
  put(ctx, 'N.º 12', x0, hy, bold, small);
  put(ctx, 'Muestra anual de diseño gráfico', x0 + cw * (wide ? 0.25 : 0.34), hy, reg, small);
  put(ctx, '2027', x1, hy, bold, small, { align: 'right' });

  // Pie en columnas sobre la misma retícula.
  const fy = bottom - footH + lh * 0.9;
  ctx.fillRect(x0, fy - lh * 0.2, cw, rule);
  const cols: [number, string[]][] = wide
    ? [
        [0, ['14.03 — 27.04', 'Martes a domingo']],
        [0.25, ['Centro Cultural Ribera', 'Av. Costanera 1250, Rosario']],
        [0.6, ['Afiches, tipografía', 'e identidad visual']],
        [0.84, ['Entrada libre', 'y gratuita']],
      ]
    : [
        [0, ['14.03 —', '27.04']],
        [0.34, ['Centro Cultural', 'Ribera, Rosario']],
        [0.74, ['Entrada', 'libre']],
      ];
  for (const [k, rows] of cols) {
    rows.forEach((t, i) => put(ctx, t, x0 + cw * k, fy + lh * (1.15 + i), i === 0 ? bold : reg, small));
  }
  ctx.restore();
}

// ---- 5. Patrón memphis (fullBleed) ----------------------------------------

function drawMemphis(ctx: Ctx, w: number, h: number): void {
  const colors = ['#ff5d8f', '#ffc23d', '#18b7a6', '#3b5bf5'];
  const ink = '#15151c';
  const rnd = rng(2024);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.fillStyle = '#f8f0e2';
  ctx.fillRect(0, 0, w, h);

  const cell = Math.min(w, h) / 3.3;
  const cols = Math.ceil(w / cell) + 1;
  const rows = Math.ceil(h / cell) + 1;
  const ox = (w - cols * cell) / 2;
  const oy = (h - rows * cell) / 2;
  const u = cell / 100;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Confeti chico entre las piezas grandes.
  for (let i = 0; i < cols * rows * 3; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const k = rnd();
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rnd() * TAU);
    if (k < 0.45) {
      ctx.fillStyle = ink;
      disc(ctx, 0, 0, 1.6 * u);
      ctx.fill();
    } else if (k < 0.75) {
      ctx.strokeStyle = colors[Math.floor(rnd() * 4)];
      ctx.lineWidth = 2.2 * u;
      line(ctx, -4 * u, 0, 4 * u, 0);
    } else {
      ctx.fillStyle = colors[Math.floor(rnd() * 4)];
      poly(ctx, [
        [-3 * u, 2.6 * u],
        [0, -3 * u],
        [3 * u, 2.6 * u],
      ]);
      ctx.fill();
    }
    ctx.restore();
  }

  const shapes: ((c: string, c2: string) => void)[] = [
    // garabato
    (c) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = 6.5 * u;
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        const x = (t - 0.5) * 64 * u;
        const y = Math.sin(t * TAU * 2.5) * 9 * u;
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    },
    // círculo con contorno desfasado
    (c) => {
      ctx.fillStyle = c;
      disc(ctx, 0, 0, 19 * u);
      ctx.fill();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.6 * u;
      disc(ctx, 6 * u, -6 * u, 19 * u);
      ctx.stroke();
    },
    // triángulo
    (c, c2) => {
      ctx.fillStyle = c2;
      poly(ctx, [
        [-17 * u, 20 * u],
        [5 * u, -22 * u],
        [27 * u, 20 * u],
      ]);
      ctx.fill();
      ctx.fillStyle = c;
      poly(ctx, [
        [-24 * u, 16 * u],
        [-2 * u, -26 * u],
        [20 * u, 16 * u],
      ]);
      ctx.fill();
    },
    // grilla de puntos
    () => {
      ctx.fillStyle = ink;
      for (let i = 0; i < 4; i++)
        for (let j = 0; j < 4; j++) {
          disc(ctx, (i - 1.5) * 10 * u, (j - 1.5) * 10 * u, 2.1 * u);
          ctx.fill();
        }
    },
    // medio círculo
    (c) => {
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.arc(0, 0, 22 * u, Math.PI, 0);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = ink;
      ctx.fillRect(-22 * u, 3.5 * u, 44 * u, 2.6 * u);
    },
    // zigzag
    (c) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = 5.5 * u;
      ctx.lineJoin = 'miter';
      ctx.beginPath();
      for (let i = 0; i < 7; i++) {
        const x = (i - 3) * 10 * u;
        const y = i % 2 ? -8 * u : 8 * u;
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
      ctx.lineJoin = 'round';
    },
    // anillo grueso
    (c) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = 8.5 * u;
      disc(ctx, 0, 0, 16 * u);
      ctx.stroke();
    },
    // rectángulo rayado
    (c) => {
      ctx.fillStyle = c;
      ctx.fillRect(-18 * u, -18 * u, 36 * u, 36 * u);
      ctx.save();
      ctx.beginPath();
      ctx.rect(-12 * u, -12 * u, 36 * u, 36 * u);
      ctx.clip();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 2 * u;
      ctx.lineCap = 'butt';
      for (let i = -8; i < 9; i++) line(ctx, (i * 7 - 30) * u, 30 * u, (i * 7 + 30) * u, -30 * u);
      ctx.restore();
    },
    // cruz
    (c) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = 8 * u;
      ctx.lineCap = 'butt';
      line(ctx, -15 * u, 0, 15 * u, 0);
      line(ctx, 0, -15 * u, 0, 15 * u);
      ctx.lineCap = 'round';
    },
    // cuarto de arco
    (c, c2) => {
      ctx.strokeStyle = c;
      ctx.lineWidth = 8 * u;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.arc(-14 * u, 14 * u, 30 * u, -Math.PI / 2, 0);
      ctx.stroke();
      ctx.strokeStyle = c2;
      ctx.beginPath();
      ctx.arc(-14 * u, 14 * u, 16 * u, -Math.PI / 2, 0);
      ctx.stroke();
      ctx.lineCap = 'round';
    },
  ];

  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      // Índice salteado: evita que dos vecinos repitan forma o color.
      const si = (i * 3 + j * 7 + ((i * j) % 3)) % shapes.length;
      const ci = (i * 2 + j * 3) % colors.length;
      const stripe = shapes[si] === shapes[3];
      ctx.save();
      ctx.translate(ox + (i + 0.5 + (j % 2 ? 0.25 : -0.25)) * cell + (rnd() - 0.5) * cell * 0.22, oy + (j + 0.5) * cell + (rnd() - 0.5) * cell * 0.22);
      ctx.rotate(stripe ? (rnd() - 0.5) * 0.5 : (rnd() - 0.5) * 1.5);
      const k = 1.05 + rnd() * 0.3;
      ctx.scale(k, k);
      shapes[si](colors[ci], colors[(ci + 1 + (j % 2)) % colors.length]);
      ctx.restore();
    }
  }
  ctx.restore();
}

// ---- 6. Ondas en degradé (fullBleed) --------------------------------------

function mix(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (s: number) => Math.round(((pa >> s) & 255) + (((pb >> s) & 255) - ((pa >> s) & 255)) * t);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

function ramp(stops: string[], t: number): string {
  const x = clamp(t, 0, 1) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return mix(stops[i], stops[i + 1], x - i);
}

function drawOndas(ctx: Ctx, w: number, h: number): void {
  const stops = ['#0a1733', '#172f63', '#3b3f95', '#7b459c', '#c44a8c', '#f0606d', '#f98f63', '#fcbd74', '#fde7b4'];
  const s = Math.min(w, h);
  const n = Math.round(clamp(h / (s * 0.085), 9, 16));
  const rnd = rng(5);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.fillStyle = stops[0];
  ctx.fillRect(0, 0, w, h);

  // Astro detrás de las primeras ondas.
  const mr = s * 0.13;
  const mx = w * 0.72;
  const my = h * 0.2;
  const halo = ctx.createRadialGradient(mx, my, mr * 0.9, mx, my, mr * 3.2);
  halo.addColorStop(0, 'rgba(253, 231, 180, 0.28)');
  halo.addColorStop(1, 'rgba(253, 231, 180, 0)');
  ctx.fillStyle = halo;
  disc(ctx, mx, my, mr * 3.2);
  ctx.fill();
  ctx.fillStyle = '#fde7b4';
  disc(ctx, mx, my, mr);
  ctx.fill();

  for (let i = 0; i < n; i++) {
    const t = (i + 1) / n;
    const y0 = h * (0.2 + 0.8 * Math.pow(i / n, 0.92));
    const amp = s * (0.03 + 0.025 * rnd());
    const wl = s * (0.85 + 0.9 * rnd());
    const ph = rnd() * TAU;
    const amp2 = amp * 0.45;
    const wl2 = wl * 0.43;
    const ph2 = rnd() * TAU;
    const yAt = (x: number, off: number) => y0 + off + amp * Math.sin((x / wl) * TAU + ph) + amp2 * Math.sin((x / wl2) * TAU + ph2);
    const step = Math.max(2, s / 160);
    const trace = (off: number) => {
      ctx.beginPath();
      ctx.moveTo(-step, yAt(-step, off));
      for (let x = 0; x <= w + step; x += step) ctx.lineTo(x, yAt(x, off));
    };
    trace(0);
    ctx.lineTo(w + step, h + 2);
    ctx.lineTo(-step, h + 2);
    ctx.closePath();
    ctx.fillStyle = ramp(stops, t);
    ctx.fill();
    // Dos líneas de eco bajo la cresta, como curvas de nivel.
    ctx.strokeStyle = ramp(stops, t + 0.11);
    ctx.lineWidth = Math.max(0.75, s * 0.0028);
    for (const k of [0.018, 0.034]) {
      ctx.globalAlpha = k < 0.02 ? 0.75 : 0.4;
      trace(s * k);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  grain(ctx, 0, 0, w, h, 0.05);
  ctx.restore();
}

// ---- 7. Gradiente mesh con tipografía (fullBleed) -------------------------

function drawMesh(ctx: Ctx, w: number, h: number): void {
  const d = Math.hypot(w, h);
  const s = Math.min(w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.fillStyle = '#1a0b4d';
  ctx.fillRect(0, 0, w, h);
  const blobs: [number, number, number, string][] = [
    [0.12, 0.1, 0.62, '#5a2bff'],
    [0.95, 0.12, 0.6, '#ff2e93'],
    [0.86, 0.98, 0.62, '#ff9838'],
    [0.02, 1.02, 0.56, '#12c8ff'],
    [0.52, 0.5, 0.34, '#b43cff'],
    [0.66, 0.28, 0.22, '#ffd166'],
  ];
  for (const [bx, by, br, c] of blobs) {
    const g = ctx.createRadialGradient(bx * w, by * h, 0, bx * w, by * h, br * d);
    g.addColorStop(0, c);
    g.addColorStop(0.55, c + '99');
    g.addColorStop(1, c + '00');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  const pad = s * 0.075;
  const white = '#ffffff';
  // Órbitas: la marca hecha gesto.
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = Math.max(1, s * 0.0028);
  const ox = w - pad - s * 0.2;
  const oy = pad + s * 0.27;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.ellipse(ox, oy, s * (0.1 + i * 0.065), s * (0.1 + i * 0.065) * 0.42, -0.5, 0, TAU);
    ctx.stroke();
  }
  ctx.fillStyle = white;
  disc(ctx, ox, oy, s * 0.03);
  ctx.fill();
  disc(ctx, ox + s * 0.215 * Math.cos(-0.5), oy + s * 0.215 * Math.sin(-0.5), s * 0.011);
  ctx.fill();

  const small = clamp(s * 0.026, 5, 200);
  // Cabecera.
  ctx.fillStyle = white;
  disc(ctx, pad + small * 0.55, pad + small * 0.48, small * 0.55);
  ctx.fill();
  put(ctx, 'ÓRBITA', pad + small * 1.7, pad + small * 0.85, sans(700), small, { track: 0.3 });

  // Titular abajo a la izquierda.
  const wide = w / h > 1.9;
  const lines = wide ? ['todo fluye.'] : ['todo', 'fluye.'];
  const bold = sans(700);
  const track = -0.05;
  const maxW = (w - pad * 2) * (wide ? 0.62 : 0.96);
  let size = Infinity;
  for (const l of lines) size = Math.min(size, fitSize(ctx, l, bold, maxW, Infinity, track));
  size = Math.min(size, (h - pad * 2) * (wide ? 0.5 : 0.26));
  const footY = h - pad;
  const subY = footY - small * 1.6;
  const base = subY - small * 2.6;
  lines.forEach((l, i) => put(ctx, l, pad - size * 0.035, base - (lines.length - 1 - i) * size * 0.88, bold, size, { track }));
  ctx.fillRect(pad, subY - small * 1.25, w - pad * 2, Math.max(1, small * 0.08));
  const foot = sans(600);
  const fw = put(ctx, 'FESTIVAL DE MÚSICA ELECTRÓNICA', pad, footY, foot, small, { track: 0.18 });
  if (fw + textWidth(ctx, 'ROSARIO — ARGENTINA', foot, small, 0.18) + small * 3 < w - pad * 2) {
    put(ctx, 'ROSARIO — ARGENTINA', w - pad, footY, foot, small, { track: 0.18, align: 'right' });
  }
  put(ctx, '12 · 13 · 14 FEB 2027', w - pad, pad + small * 0.85, foot, small, { track: 0.18, align: 'right' });
  grain(ctx, 0, 0, w, h, 0.07);
  ctx.restore();
}

// ---- 8. Ilustración lineal monoline ---------------------------------------

/** Contorno de un cardón (abierto abajo). `arms`: [lado, altura de salida,
 *  largo horizontal, altura de la punta] relativos a la altura total. */
function cactusPath(ctx: Ctx, c: number, base: number, height: number, a: number, arms: [number, number, number, number][]): void {
  const top = base - height + a;
  const b = a * 0.72;
  const arm = (side: number): void => {
    const def = arms.find((k) => k[0] === side);
    if (!def) return;
    const ya = base - height * def[1];
    const xo = c + side * (a + height * def[2]);
    const yt = base - height * def[3];
    if (side < 0) {
      // Subiendo por el lado izquierdo del tronco.
      ctx.lineTo(c - a, ya + b);
      ctx.arcTo(xo - b, ya + b, xo - b, yt, b * 1.9);
      ctx.lineTo(xo - b, yt);
      ctx.arc(xo, yt, b, Math.PI, 0);
      ctx.arcTo(xo + b, ya - b, c - a, ya - b, b * 0.5);
      ctx.lineTo(c - a, ya - b);
    } else {
      // Bajando por el lado derecho.
      ctx.lineTo(c + a, ya - b);
      ctx.arcTo(xo - b, ya - b, xo - b, yt, b * 0.5);
      ctx.lineTo(xo - b, yt);
      ctx.arc(xo, yt, b, Math.PI, 0);
      ctx.arcTo(xo + b, ya + b, c + a, ya + b, b * 1.9);
      ctx.lineTo(c + a, ya + b);
    }
  };
  ctx.moveTo(c - a, base);
  arm(-1);
  ctx.lineTo(c - a, top);
  ctx.arc(c, top, a, Math.PI, 0);
  arm(1);
  ctx.lineTo(c + a, base);
}

function drawMonoline(ctx: Ctx, w: number, h: number): void {
  const ink = '#1b2a3a';
  const pad = Math.min(w, h) * 0.07;
  const b = fitBox(w, h, clamp(w / h, 0.82, 2.3), pad);
  const s = Math.min(b.w, b.h);
  const lw = s * 0.0115;
  const X = (k: number) => b.x + b.w * k;
  const Y = (k: number) => b.y + b.h * k;
  const horizon = Y(0.74);
  const ground = horizon;
  const cx = X(0.5);
  const sunX = X(0.545);
  const R = Math.min(b.w * 0.2, b.h * 0.27);

  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const cacti: { c: number; h: number; a: number; arms: [number, number, number, number][] }[] = [
    { c: X(0.15), h: b.h * 0.5, a: s * 0.036, arms: [[-1, 0.42, 0.13, 0.74], [1, 0.56, 0.12, 0.9]] },
    { c: X(0.87), h: b.h * 0.3, a: s * 0.027, arms: [[1, 0.4, 0.16, 0.8]] },
  ];
  const allCacti = () => {
    for (const k of cacti) {
      cactusPath(ctx, k.c, ground, k.h, k.a, k.arms);
      ctx.closePath();
    }
  };

  // Todo lo del fondo se recorta para no pasar por detrás de los cardones.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  allCacti();
  ctx.clip('evenodd');

  const mts: Pt[] = (
    [
      [0.03, 0],
      [0.12, 0.5],
      [0.19, 0.3],
      [0.31, 0.92],
      [0.4, 0.5],
      [0.47, 0.66],
      [0.6, 0.2],
      [0.7, 0.78],
      [0.78, 0.46],
      [0.85, 0.6],
      [0.97, 0],
    ] as Pt[]
  ).map(([kx, ky]) => [X(0.29 + ((kx - 0.03) / 0.94) * 0.53), horizon - ky * R * 0.92]);

  // Sol: sólo asoma por encima de las montañas.
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, 0);
  ctx.lineTo(w, horizon);
  for (let i = mts.length - 1; i >= 0; i--) ctx.lineTo(mts[i][0], mts[i][1] - lw * 1.6);
  ctx.lineTo(0, horizon);
  ctx.closePath();
  ctx.clip();
  const sy = horizon - R * 0.62;
  for (const k of [1, 0.74, 0.48]) {
    disc(ctx, sunX, sy, R * k);
    ctx.stroke();
  }
  // Rayos cortos, sólo en el arco de arriba.
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * (1.1 + (i / 8) * 0.8);
    const r1 = R * (i % 2 ? 1.25 : 1.34);
    line(ctx, sunX + Math.cos(a) * R * 1.15, sy + Math.sin(a) * R * 1.15, sunX + Math.cos(a) * r1, sy + Math.sin(a) * r1);
  }
  ctx.restore();

  poly(ctx, mts, false);
  ctx.stroke();
  // Aristas: una línea interior por pico, para dar volumen.
  for (let i = 1; i < mts.length - 1; i++) {
    const [px, py] = mts[i];
    if (py < mts[i - 1][1] && py < mts[i + 1][1]) {
      const hgt = horizon - py;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + hgt * 0.1, py + hgt * 0.34);
      ctx.lineTo(px - hgt * 0.04, py + hgt * 0.58);
      ctx.lineTo(px + hgt * 0.08, py + hgt * 0.86);
      ctx.stroke();
    }
  }
  ctx.restore();

  // Horizonte, interrumpido en la base de cada cardón.
  let gx = X(0);
  for (const k of [...cacti].sort((p, q) => p.c - q.c)) {
    line(ctx, gx, ground, k.c - k.a, ground);
    gx = k.c + k.a;
  }
  line(ctx, gx, ground, X(1), ground);
  // Capas del llano: trazos sueltos que se acortan hacia abajo.
  const l1 = ground + b.h * 0.045;
  const l2 = ground + b.h * 0.09;
  line(ctx, X(0.24), l1, X(0.52), l1);
  line(ctx, X(0.57), l1, X(0.62), l1);
  line(ctx, X(0.7), l1, X(0.8), l1);
  line(ctx, X(0.36), l2, X(0.66), l2);
  line(ctx, X(0.3), l2, X(0.325), l2);

  for (const k of cacti) {
    ctx.beginPath();
    cactusPath(ctx, k.c, ground, k.h, k.a, k.arms);
    ctx.stroke();
    // Costilla central, a trazos.
    ctx.save();
    ctx.setLineDash([k.h * 0.09, k.h * 0.07]);
    line(ctx, k.c, ground - k.h * 0.08, k.c, ground - k.h * 0.86);
    ctx.restore();
  }

  // Piedras apoyadas en las capas del llano.
  for (const [kx, kr, yy] of [
    [0.3, 0.02, l1],
    [0.335, 0.012, l1],
    [0.6, 0.016, l2],
  ]) {
    ctx.beginPath();
    ctx.arc(X(kx), yy, s * kr, Math.PI, 0);
    ctx.stroke();
  }
  // Pájaros.
  for (const [kx, ky, k] of [
    [0.76, 0.16, 1],
    [0.83, 0.1, 0.7],
    [0.69, 0.08, 0.55],
  ]) {
    const x = X(kx);
    const y = Y(ky);
    const q = s * 0.03 * k;
    ctx.beginPath();
    ctx.moveTo(x - q, y - q * 0.2);
    ctx.quadraticCurveTo(x - q * 0.45, y - q * 0.75, x, y);
    ctx.quadraticCurveTo(x + q * 0.45, y - q * 0.75, x + q, y - q * 0.2);
    ctx.stroke();
  }
  // Destellos.
  for (const [kx, ky, k] of [
    [0.2, 0.1, 1],
    [0.29, 0.2, 0.55],
    [0.1, 0.24, 0.6],
  ]) {
    star(ctx, X(kx), Y(ky), s * 0.03 * k, 4, 0.28, 0);
    ctx.fill();
  }

  // Leyenda.
  const ty = Y(0.93);
  const f = sans(700);
  const size = Math.min(s * 0.05, fitSize(ctx, 'DESIERTO ADENTRO', f, b.w * 0.62, Infinity, 0.42));
  const tw = put(ctx, 'DESIERTO ADENTRO', cx, ty, f, size, { align: 'center', track: 0.42 });
  const cap = capHeight(ctx, f, size);
  const gap = size * 0.9;
  line(ctx, X(0.03), ty - cap / 2, cx - tw / 2 - gap, ty - cap / 2);
  line(ctx, cx + tw / 2 + gap, ty - cap / 2, X(0.97), ty - cap / 2);
  put(ctx, 'Salta · 24° 47′ S · 1.187 m s. n. m.', cx, Y(0.995), mono(500), Math.min(s * 0.026, size * 0.56), { align: 'center', track: 0.06 });
  ctx.restore();
}

// ---- 9. Etiqueta de bebida (fullBleed) ------------------------------------

function citrusSlice(ctx: Ctx, cx: number, cy: number, r: number, rind: string, pith: string, flesh: string, flesh2: string): void {
  ctx.save();
  ctx.fillStyle = rind;
  disc(ctx, cx, cy, r);
  ctx.fill();
  ctx.fillStyle = pith;
  disc(ctx, cx, cy, r * 0.9);
  ctx.fill();
  const n = 9;
  const ro = r * 0.8;
  const ri = r * 0.1;
  ctx.lineJoin = 'round';
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * TAU - Math.PI / 2 + 0.1;
    const a1 = ((i + 1) / n) * TAU - Math.PI / 2 - 0.1;
    const am = (a0 + a1) / 2;
    ctx.beginPath();
    ctx.moveTo(cx + ri * Math.cos(am), cy + ri * Math.sin(am));
    ctx.lineTo(cx + ro * Math.cos(a0), cy + ro * Math.sin(a0));
    ctx.arc(cx, cy, ro, a0, a1);
    ctx.closePath();
    ctx.fillStyle = flesh;
    ctx.strokeStyle = flesh;
    ctx.lineWidth = r * 0.05;
    ctx.fill();
    ctx.stroke();
    // Gajos interiores: dos gotas más claras por segmento.
    ctx.fillStyle = flesh2;
    for (const [kr, ka, kl] of [
      [0.55, -0.12, 0.13],
      [0.42, 0.14, 0.09],
    ]) {
      const a = am + ka;
      ctx.save();
      ctx.translate(cx + r * kr * Math.cos(a), cy + r * kr * Math.sin(a));
      ctx.rotate(a);
      ctx.beginPath();
      ctx.ellipse(0, 0, r * kl, r * kl * 0.3, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.restore();
}

function barcode(ctx: Ctx, x: number, y: number, w: number, h: number, ink: string): void {
  const rnd = rng(42);
  const widths: number[] = [];
  let total = 0;
  while (widths.length < 58) {
    const k = 1 + Math.floor(rnd() * 3);
    widths.push(k);
    total += k;
  }
  const unit = w / total;
  let xx = x;
  ctx.fillStyle = ink;
  widths.forEach((k, i) => {
    if (i % 2 === 0) ctx.fillRect(xx, y, k * unit * 0.98, h);
    xx += k * unit;
  });
}

function drawEtiqueta(ctx: Ctx, w: number, h: number): void {
  const coral = '#ff6a55';
  const coralDark = '#ef523f';
  const cream = '#fff4e2';
  const green = '#12463c';
  const yellow = '#ffc83d';
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.fillStyle = coral;
  ctx.fillRect(0, 0, w, h);

  // Fondo: lluvia de gajos y hojas, apenas más oscuros que el coral.
  const s = Math.min(w, h);
  const cell = s * 0.15;
  const rnd = rng(9);
  for (let j = -1; j * cell * 0.86 < h + cell; j++) {
    for (let i = -1; i * cell < w + cell; i++) {
      const x = (i + (j % 2 ? 0.5 : 0)) * cell;
      const y = j * cell * 0.86;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rnd() * TAU);
      if ((i + j * 2) % 3 === 0) {
        ctx.fillStyle = coralDark;
        ctx.beginPath();
        ctx.arc(0, 0, cell * 0.27, Math.PI, 0);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = coral;
        ctx.lineWidth = cell * 0.022;
        for (let k = 1; k < 5; k++) {
          const a = Math.PI + (k / 5) * Math.PI;
          line(ctx, 0, 0, cell * 0.24 * Math.cos(a), cell * 0.24 * Math.sin(a));
        }
      } else if ((i + j * 2) % 3 === 1) {
        ctx.fillStyle = '#ff8068';
        ctx.beginPath();
        ctx.moveTo(-cell * 0.22, 0);
        ctx.quadraticCurveTo(0, -cell * 0.17, cell * 0.22, 0);
        ctx.quadraticCurveTo(0, cell * 0.17, -cell * 0.22, 0);
        ctx.fill();
      } else {
        ctx.fillStyle = coralDark;
        disc(ctx, 0, 0, cell * 0.05);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // Panel frontal con cabeza en arco, concéntrico con la rodaja.
  const RATIO = 1.5;
  const pw = Math.min(w * 0.86, (h * 0.88) / RATIO);
  const ph = pw * RATIO;
  const px = (w - pw) / 2;
  const py = (h - ph) / 2;
  const v = pw / 100;
  const cx = w / 2;
  const panel = (inset: number) => {
    const x = px + inset;
    const y = py + inset;
    const ww = pw - inset * 2;
    const hh = ph - inset * 2;
    const k = ww / 2;
    ctx.beginPath();
    ctx.moveTo(x, y + hh);
    ctx.lineTo(x, y + k);
    ctx.arc(x + k, y + k, k, Math.PI, 0);
    ctx.lineTo(x + ww, y + hh);
    ctx.closePath();
  };
  ctx.fillStyle = 'rgba(120, 22, 10, 0.22)';
  ctx.save();
  ctx.translate(v * 1.6, v * 1.8);
  panel(0);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = cream;
  panel(0);
  ctx.fill();
  ctx.strokeStyle = green;
  ctx.lineWidth = v * 0.7;
  panel(v * 3);
  ctx.stroke();

  const scy = py + 50 * v;
  ctx.fillStyle = green;
  arcText(ctx, 'FRESCA & CÍA. · SODA ARTESANAL', cx, scy, 39.5 * v, sans(700), 4.5 * v, { track: 0.3 });
  citrusSlice(ctx, cx, scy, 30 * v, '#ff7a4f', '#fff0d6', '#ff5964', '#ff8a8f');
  // Hojita sobre la rodaja.
  ctx.save();
  ctx.translate(cx + 25 * v, scy + 20 * v);
  ctx.rotate(-0.7);
  ctx.fillStyle = green;
  ctx.beginPath();
  ctx.moveTo(-11 * v, 0);
  ctx.quadraticCurveTo(0, -8.5 * v, 11 * v, 0);
  ctx.quadraticCurveTo(0, 8.5 * v, -11 * v, 0);
  ctx.fill();
  ctx.strokeStyle = cream;
  ctx.lineWidth = v * 0.6;
  line(ctx, -7.5 * v, 0, 7.5 * v, 0);
  ctx.restore();

  const disp = display();
  ctx.fillStyle = green;
  const ts = fitSize(ctx, 'POMELO', disp, 78 * v, 40 * v, 0.03);
  const cap = capHeight(ctx, disp, ts);
  const ty = py + 90 * v + cap;
  put(ctx, 'POMELO', cx, ty, disp, ts, { align: 'center', track: 0.03 });
  ctx.fillStyle = coralDark;
  put(ctx, 'rosado', cx, ty + 15.5 * v, serif(700, true), 15 * v, { align: 'center', track: -0.01 });
  ctx.fillStyle = green;
  const fy = py + ph - 9.5 * v;
  ctx.fillRect(px + 12 * v, fy - 6.2 * v, 76 * v, v * 0.5);
  put(ctx, 'SIN CONSERVANTES', px + 12 * v, fy, sans(700), 3.2 * v, { track: 0.22 });
  put(ctx, '330 ml', px + 88 * v, fy, sans(700), 3.2 * v, { track: 0.12, align: 'right' });

  // Paneles laterales (envolvente de lata/botella): sólo si hay lugar.
  const flank = px;
  if (flank > pw * 0.62) {
    const fw = Math.min(flank * 0.74, pw * 1.05);
    const u = Math.min(fw / 100, v * 1.25);
    // Izquierda: ingredientes.
    const lx = flank / 2 - fw / 2;
    let y = h / 2 - 34 * u;
    ctx.fillStyle = cream;
    put(ctx, 'INGREDIENTES', lx, y, sans(700), 4.6 * u, { track: 0.3 });
    y += 4 * u;
    ctx.fillRect(lx, y, fw, u * 0.5);
    y += 10 * u;
    y = paragraph(ctx, 'Agua carbonatada, jugo de pomelo rosado (12 %), azúcar de caña, jengibre, ralladura de lima y una pizca de sal marina.', lx, y, fw, 7.6 * u, sans(500), 5.2 * u);
    y += 15 * u;
    ctx.fillStyle = yellow;
    put(ctx, 'Sin colorantes.', lx, y, serif(700, true), 9 * u);
    put(ctx, 'Sin vueltas.', lx, y + 11.5 * u, serif(700, true), 9 * u);
    y += 22 * u;
    ctx.strokeStyle = cream;
    ctx.fillStyle = cream;
    ctx.lineWidth = u * 0.6;
    const tags = ['VEGANO', 'SIN TACC', '100 % FRUTA'];
    let tx = lx;
    for (const t of tags) {
      const tw = textWidth(ctx, t, sans(700), 3.4 * u, 0.16) + 7 * u;
      if (tx + tw > lx + fw + 1) break;
      rr(ctx, tx, y, tw, 9 * u, 4.5 * u);
      ctx.stroke();
      put(ctx, t, tx + 3.5 * u, y + 5.8 * u, sans(700), 3.4 * u, { track: 0.16 });
      tx += tw + 3 * u;
    }

    // Derecha: bajada, código de barras y pie legal.
    const rx = w - flank / 2 - fw / 2;
    y = h / 2 - 30 * u;
    ctx.fillStyle = cream;
    const big = serif(700, true);
    const bs = Math.min(15 * u, fitSize(ctx, 'bien fría.', big, fw * 0.9));
    put(ctx, 'Tomala', rx, y, big, bs);
    put(ctx, 'bien fría.', rx, y + bs * 1.05, big, bs);
    y += bs * 1.05 + 12 * u;
    const bw = Math.min(fw, 62 * u);
    rr(ctx, rx, y, bw, 27 * u, 2.5 * u);
    ctx.fill();
    barcode(ctx, rx + 5 * u, y + 4 * u, bw - 10 * u, 14.5 * u, green);
    ctx.fillStyle = green;
    put(ctx, '7 790001 042713', rx + bw / 2, y + 24 * u, mono(500), 3.6 * u, { align: 'center', track: 0.08 });
    y += 37 * u;
    ctx.fillStyle = cream;
    paragraph(ctx, 'Elaborado por Fresca & Cía. S.R.L. — Luján de Cuyo, Mendoza. Industria argentina. Lote 0427.', rx, y, fw, 5.8 * u, sans(500), 3.8 * u);
  }
  grain(ctx, 0, 0, w, h, 0.035);
  ctx.restore();
}

// ---- 10. Pantalla de app (fullBleed) --------------------------------------

const UI = {
  bg: '#0b0d16',
  side: '#10121d',
  card: '#161a29',
  card2: '#20253a',
  text: '#f4f5fa',
  muted: '#8c93ab',
  lime: '#c8f53a',
  violet: '#7b5cff',
  coral: '#ff6b6b',
  cyan: '#39d5ff',
};

function uiRing(ctx: Ctx, cx: number, cy: number, r: number, lw: number, pct: number, track: string, color: string | CanvasGradient): void {
  ctx.save();
  ctx.lineWidth = lw;
  ctx.strokeStyle = track;
  disc(ctx, cx, cy, r);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + TAU * pct);
  ctx.stroke();
  ctx.restore();
}

/** Ícono de recorrido: un trazo sinuoso con origen y destino. */
function uiRoute(ctx: Ctx, x: number, y: number, s: number, color: string, seed: number): void {
  const rnd = rng(seed);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = s * 0.06;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const pts: Pt[] = [];
  for (let i = 0; i < 5; i++) pts.push([x + s * (0.22 + i * 0.14), y + s * (0.34 + rnd() * 0.32)]);
  ctx.beginPath();
  smooth(ctx, pts);
  ctx.stroke();
  disc(ctx, pts[0][0], pts[0][1], s * 0.07);
  ctx.fill();
  disc(ctx, pts[4][0], pts[4][1], s * 0.07);
  ctx.fill();
  ctx.restore();
}

const RUNS: [string, string, string, string][] = [
  ['Costanera Sur', 'Hoy · 42:10 · 5′08″/km', '8,2 km', UI.lime],
  ['Bosques de Palermo', 'Ayer · 31:45 · 5′17″/km', '6,0 km', UI.cyan],
  ['Parque Centenario', 'Jueves · 55:02 · 5′24″/km', '10,2 km', UI.coral],
  ['Reserva Ecológica', 'Martes · 26:30 · 5′18″/km', '5,0 km', UI.violet],
  ['Vuelta al lago', 'Lunes · 38:12 · 5′27″/km', '7,0 km', UI.lime],
  ['Circuito KDT', 'Domingo · 1:04:40 · 5′23″/km', '12,0 km', UI.cyan],
];

function uiRunRow(ctx: Ctx, x: number, y: number, w: number, i: number): void {
  const [title, sub, km, color] = RUNS[i % RUNS.length];
  ctx.fillStyle = UI.card2;
  rr(ctx, x, y + 6, 44, 44, 14);
  ctx.fill();
  uiRoute(ctx, x, y + 6, 44, color, i + 3);
  ctx.fillStyle = UI.text;
  put(ctx, title, x + 58, y + 25, sans(600), 15);
  put(ctx, km, x + w, y + 25, sans(700), 15, { align: 'right' });
  ctx.fillStyle = UI.muted;
  put(ctx, sub, x + 58, y + 44, sans(400), 12);
}

function uiHeroGradient(ctx: Ctx, x: number, y: number, w: number, h: number): CanvasGradient {
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, '#6d4bff');
  g.addColorStop(0.55, '#b14dff');
  g.addColorStop(1, '#ff6b6b');
  return g;
}

function drawAppPhone(ctx: Ctx, W: number, H: number): void {
  const x0 = 22;
  const cw = W - 44;
  // Barra de estado.
  ctx.fillStyle = UI.text;
  put(ctx, '9:41', 30, 37, sans(700), 15);
  for (let i = 0; i < 4; i++) {
    rr(ctx, W - 88 + i * 6, 34 - i * 2.6, 4, 4 + i * 2.6, 1);
    ctx.fill();
  }
  ctx.strokeStyle = UI.text;
  ctx.lineWidth = 1.2;
  rr(ctx, W - 56, 25, 25, 12.5, 4);
  ctx.stroke();
  rr(ctx, W - 54, 27, 18, 8.5, 2.2);
  ctx.fill();

  // Saludo.
  ctx.fillStyle = UI.muted;
  put(ctx, 'Buen día,', x0 + 2, 82, sans(500), 14);
  ctx.fillStyle = UI.text;
  put(ctx, 'Valentina', x0 + 2, 112, sans(700), 28, { track: -0.02 });
  ctx.fillStyle = uiHeroGradient(ctx, W - 70, 68, 46, 46);
  disc(ctx, W - 47, 92, 23);
  ctx.fill();
  ctx.fillStyle = '#fff';
  put(ctx, 'VR', W - 47, 97.5, sans(700), 15, { align: 'center' });

  // Tarjeta principal.
  let y = 134;
  const hh = 172;
  ctx.fillStyle = uiHeroGradient(ctx, x0, y, cw, hh);
  rr(ctx, x0, y, cw, hh, 30);
  ctx.fill();
  ctx.save();
  rr(ctx, x0, y, cw, hh, 30);
  ctx.clip();
  ctx.strokeStyle = 'rgba(255,255,255,0.13)';
  ctx.lineWidth = 1.4;
  for (let i = 1; i < 6; i++) {
    disc(ctx, x0 + cw - 20, y + hh + 10, i * 34);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = 'rgba(255,255,255,0.82)';
  put(ctx, 'OBJETIVO SEMANAL', x0 + 24, y + 40, sans(700), 11, { track: 0.16 });
  ctx.fillStyle = '#fff';
  const nw = put(ctx, '32,4', x0 + 22, y + 104, sans(700), 60, { track: -0.04 });
  put(ctx, 'km', x0 + 28 + nw, y + 104, sans(600), 21);
  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  put(ctx, 'de 40 km · te faltan 7,6', x0 + 24, y + 136, sans(500), 13.5);
  uiRing(ctx, x0 + cw - 68, y + hh / 2, 40, 11, 0.81, 'rgba(255,255,255,0.24)', '#fff');
  ctx.fillStyle = '#fff';
  put(ctx, '81%', x0 + cw - 68, y + hh / 2 + 6, sans(700), 17, { align: 'center' });
  y += hh + 16;

  const tabTop = H - 96;
  // Fichas de métricas.
  if (H > 740) {
    const chips: [string, string, string][] = [
      ['RITMO', '5′12″', UI.lime],
      ['TIEMPO', '2 h 48', UI.cyan],
      ['KCAL', '2.140', UI.coral],
    ];
    const gw = (cw - 20) / 3;
    chips.forEach(([label, val, c], i) => {
      const cx = x0 + i * (gw + 10);
      ctx.fillStyle = UI.card;
      rr(ctx, cx, y, gw, 76, 20);
      ctx.fill();
      ctx.fillStyle = c;
      disc(ctx, cx + 18, y + 22, 4);
      ctx.fill();
      ctx.fillStyle = UI.muted;
      put(ctx, label, cx + 28, y + 26, sans(700), 10.5, { track: 0.12 });
      ctx.fillStyle = UI.text;
      put(ctx, val, cx + 14, y + 57, sans(700), 21, { track: -0.02 });
    });
    y += 76 + 26;
  } else y += 8;

  // Actividad de la semana.
  if (tabTop - y > 200) {
    ctx.fillStyle = UI.text;
    put(ctx, 'Actividad', x0 + 2, y + 16, sans(700), 19, { track: -0.01 });
    ctx.fillStyle = UI.muted;
    put(ctx, 'Esta semana', x0 + cw - 2, y + 15, sans(500), 13, { align: 'right' });
    y += 30;
    const ch = Math.min(176, tabTop - y - 14);
    ctx.fillStyle = UI.card;
    rr(ctx, x0, y, cw, ch, 24);
    ctx.fill();
    const vals = [0.42, 0.7, 0.3, 0.86, 0.55, 1, 0.22];
    const days = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
    const bw = 22;
    const gap = (cw - 44 - bw * 7) / 6;
    const maxH = ch - 74;
    vals.forEach((val, i) => {
      const bx = x0 + 22 + i * (bw + gap);
      const bh = maxH * val;
      const by = y + ch - 36 - bh;
      const hot = i === 5;
      ctx.fillStyle = hot ? UI.lime : '#2a3049';
      rr(ctx, bx, by, bw, bh, 9);
      ctx.fill();
      ctx.fillStyle = hot ? UI.text : UI.muted;
      put(ctx, days[i], bx + bw / 2, y + ch - 14, sans(hot ? 700 : 500), 12, { align: 'center' });
      if (hot) {
        ctx.fillStyle = UI.text;
        rr(ctx, bx + bw / 2 - 24, by - 27, 48, 21, 10.5);
        ctx.fill();
        ctx.fillStyle = UI.bg;
        put(ctx, '12,1 km', bx + bw / 2, by - 12.5, sans(700), 10.5, { align: 'center' });
      }
    });
    y += ch + 24;
  }

  // Últimas salidas: tantas filas como entren.
  if (tabTop - y > 96) {
    ctx.fillStyle = UI.text;
    put(ctx, 'Últimas salidas', x0 + 2, y + 16, sans(700), 19, { track: -0.01 });
    ctx.fillStyle = UI.lime;
    put(ctx, 'Ver todas', x0 + cw - 2, y + 15, sans(600), 13, { align: 'right' });
    y += 28;
    for (let i = 0; y + 58 < tabTop + 6 && i < RUNS.length; i++) {
      uiRunRow(ctx, x0 + 2, y, cw - 4, i);
      y += 62;
    }
  }

  // Barra de navegación flotante.
  const ty = H - 92;
  const fade = ctx.createLinearGradient(0, ty - 40, 0, ty + 20);
  fade.addColorStop(0, 'rgba(11,13,22,0)');
  fade.addColorStop(1, UI.bg);
  ctx.fillStyle = fade;
  ctx.fillRect(0, ty - 40, W, H - ty + 40);
  ctx.fillStyle = '#1b2031';
  rr(ctx, x0, ty, cw, 62, 31);
  ctx.fill();
  const slots = 5;
  for (let i = 0; i < slots; i++) {
    const ix = x0 + (cw / slots) * (i + 0.5);
    const iy = ty + 31;
    ctx.strokeStyle = i === 0 ? UI.lime : UI.muted;
    ctx.fillStyle = i === 0 ? UI.lime : UI.muted;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (i === 0) {
      poly(ctx, [
        [ix - 10, iy - 1],
        [ix, iy - 10],
        [ix + 10, iy - 1],
        [ix + 10, iy + 10],
        [ix - 10, iy + 10],
      ]);
      ctx.fill();
    } else if (i === 1) {
      for (let k = 0; k < 3; k++) line(ctx, ix - 8 + k * 8, iy + 9, ix - 8 + k * 8, iy + 3 - k * 5);
    } else if (i === 2) {
      ctx.fillStyle = UI.lime;
      disc(ctx, ix, iy, 23);
      ctx.fill();
      ctx.strokeStyle = UI.bg;
      ctx.lineWidth = 2.6;
      line(ctx, ix - 8, iy, ix + 8, iy);
      line(ctx, ix, iy - 8, ix, iy + 8);
    } else if (i === 3) {
      ctx.beginPath();
      ctx.moveTo(ix, iy + 10);
      ctx.bezierCurveTo(ix - 14, iy - 2, ix - 8, iy - 12, ix, iy - 5);
      ctx.bezierCurveTo(ix + 8, iy - 12, ix + 14, iy - 2, ix, iy + 10);
      ctx.stroke();
    } else {
      disc(ctx, ix, iy - 4, 5);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ix, iy + 13, 10, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }
  }
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  rr(ctx, W / 2 - 62, H - 13, 124, 4.5, 2.25);
  ctx.fill();
}

function uiCard(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  ctx.fillStyle = UI.card;
  rr(ctx, x, y, w, h, 22);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  rr(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 22);
  ctx.stroke();
}

function uiChart(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  uiCard(ctx, x, y, w, h);
  ctx.fillStyle = UI.text;
  put(ctx, 'Distancia por día', x + 26, y + 40, sans(700), 19, { track: -0.01 });
  ctx.fillStyle = UI.muted;
  put(ctx, 'Últimas dos semanas, en kilómetros', x + 26, y + 62, sans(400), 13);
  // Leyenda.
  const lx = x + w - 26;
  ctx.fillStyle = UI.muted;
  const lw2 = put(ctx, 'Semana pasada', lx, y + 40, sans(500), 13, { align: 'right' });
  ctx.fillStyle = UI.violet;
  disc(ctx, lx - lw2 - 11, y + 35.5, 4.5);
  ctx.fill();
  if (w > 560) {
    ctx.fillStyle = UI.muted;
    const lw1 = put(ctx, 'Esta semana', lx - lw2 - 34, y + 40, sans(500), 13, { align: 'right' });
    ctx.fillStyle = UI.lime;
    disc(ctx, lx - lw2 - 34 - lw1 - 11, y + 35.5, 4.5);
    ctx.fill();
  }

  const gx = x + 62;
  const gy = y + 92;
  const gw = w - 62 - 30;
  const gh = h - 92 - 52;
  const ticks = 4;
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= ticks; i++) {
    const yy = gy + (gh * i) / ticks;
    line(ctx, gx, yy, gx + gw, yy);
    ctx.fillStyle = UI.muted;
    put(ctx, String((ticks - i) * 4), gx - 14, yy + 4.5, sans(500), 12, { align: 'right' });
  }
  const days = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
  const a = [5.2, 8.1, 3.5, 10.2, 6.4, 12.1, 4.2];
  const b = [4.1, 5.5, 6.8, 5.0, 8.6, 7.2, 9.4];
  const toPts = (vals: number[]): Pt[] => vals.map((val, i) => [gx + (gw * i) / (vals.length - 1), gy + gh - (gh * val) / 16]);
  const pa = toPts(a);
  const pb = toPts(b);
  days.forEach((d, i) => {
    ctx.fillStyle = i === 5 ? UI.text : UI.muted;
    put(ctx, d, pa[i][0], gy + gh + 28, sans(i === 5 ? 700 : 500), 13, { align: 'center' });
  });
  // Semana pasada: línea a trazos.
  ctx.save();
  ctx.strokeStyle = UI.violet;
  ctx.lineWidth = 2.4;
  ctx.setLineDash([7, 7]);
  ctx.beginPath();
  smooth(ctx, pb);
  ctx.stroke();
  ctx.restore();
  // Esta semana: área + línea.
  const fill = ctx.createLinearGradient(0, gy, 0, gy + gh);
  fill.addColorStop(0, 'rgba(200,245,58,0.34)');
  fill.addColorStop(1, 'rgba(200,245,58,0)');
  ctx.fillStyle = fill;
  ctx.beginPath();
  smooth(ctx, pa);
  ctx.lineTo(gx + gw, gy + gh);
  ctx.lineTo(gx, gy + gh);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = UI.lime;
  ctx.lineWidth = 3.4;
  ctx.lineCap = 'round';
  ctx.beginPath();
  smooth(ctx, pa);
  ctx.stroke();
  // Punto destacado con etiqueta.
  const [hx, hy] = pa[5];
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 5]);
  line(ctx, hx, hy, hx, gy + gh);
  ctx.setLineDash([]);
  ctx.fillStyle = UI.bg;
  disc(ctx, hx, hy, 8.5);
  ctx.fill();
  ctx.strokeStyle = UI.lime;
  ctx.lineWidth = 3.4;
  disc(ctx, hx, hy, 6.5);
  ctx.stroke();
  ctx.fillStyle = UI.text;
  rr(ctx, hx - 44, hy - 50, 88, 32, 10);
  ctx.fill();
  poly(ctx, [
    [hx - 7, hy - 19],
    [hx + 7, hy - 19],
    [hx, hy - 11],
  ]);
  ctx.fill();
  ctx.fillStyle = UI.bg;
  put(ctx, '12,1 km', hx, hy - 29, sans(700), 14, { align: 'center' });
}

function uiGoal(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  uiCard(ctx, x, y, w, h);
  ctx.fillStyle = UI.text;
  put(ctx, 'Objetivo semanal', x + 26, y + 40, sans(700), 19, { track: -0.01 });
  const r = Math.min((h - 110) / 2, w * 0.2, 70);
  const cx = x + 30 + r + 8;
  const cy = y + 62 + (h - 62) / 2 - 6;
  const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  g.addColorStop(0, UI.lime);
  g.addColorStop(1, UI.cyan);
  uiRing(ctx, cx, cy, r, r * 0.26, 0.81, UI.card2, g);
  ctx.fillStyle = UI.text;
  put(ctx, '81%', cx, cy + r * 0.14, sans(700), r * 0.42, { align: 'center', track: -0.02 });
  const tx = cx + r + 34;
  ctx.fillStyle = UI.text;
  const nw = put(ctx, '32,4', tx, cy - 4, sans(700), 38, { track: -0.03 });
  ctx.fillStyle = UI.muted;
  put(ctx, '/ 40 km', tx + nw + 8, cy - 4, sans(500), 16);
  put(ctx, 'Te faltan 7,6 km', tx, cy + 22, sans(400), 14);
  ctx.fillStyle = UI.lime;
  const up = '↑ 12 % vs. la semana pasada';
  put(ctx, up, tx, cy + 46, sans(600), fitSize(ctx, up, sans(600), x + w - 22 - tx, 13));
}

function uiRuns(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  uiCard(ctx, x, y, w, h);
  ctx.fillStyle = UI.text;
  put(ctx, 'Últimas salidas', x + 26, y + 40, sans(700), 19, { track: -0.01 });
  ctx.fillStyle = UI.lime;
  put(ctx, 'Ver todas', x + w - 26, y + 40, sans(600), 13, { align: 'right' });
  let yy = y + 58;
  for (let i = 0; yy + 60 < y + h - 8 && i < RUNS.length; i++) {
    if (i) {
      ctx.fillStyle = 'rgba(255,255,255,0.06)';
      ctx.fillRect(x + 84, yy, w - 110, 1);
    }
    uiRunRow(ctx, x + 26, yy + 3, w - 52, i);
    yy += 64;
  }
}

function uiWeek(ctx: Ctx, x: number, y: number, w: number, h: number): void {
  uiCard(ctx, x, y, w, h);
  ctx.fillStyle = UI.text;
  put(ctx, 'Minutos activos', x + 26, y + 40, sans(700), 19, { track: -0.01 });
  ctx.fillStyle = UI.muted;
  put(ctx, 'Promedio: 24 min por día', x + 26, y + 62, sans(400), 13);
  const vals = [0.42, 0.7, 0.3, 0.86, 0.55, 1, 0.22];
  const days = ['L', 'M', 'M', 'J', 'V', 'S', 'D'];
  const bw = Math.min(34, (w - 52) / 10);
  const gap = (w - 52 - bw * 7) / 6;
  const maxH = h - 132;
  vals.forEach((val, i) => {
    const bx = x + 26 + i * (bw + gap);
    const bh = maxH * val;
    const hot = i === 5;
    ctx.fillStyle = hot ? UI.lime : '#2a3049';
    rr(ctx, bx, y + h - 46 - bh, bw, bh, Math.min(10, bw / 2));
    ctx.fill();
    ctx.fillStyle = hot ? UI.text : UI.muted;
    put(ctx, days[i], bx + bw / 2, y + h - 22, sans(hot ? 700 : 500), 13, { align: 'center' });
  });
}

function drawAppDesktop(ctx: Ctx, W: number, H: number): void {
  const full = W >= 1180;
  const SW = full ? 236 : 78;
  ctx.fillStyle = UI.side;
  ctx.fillRect(0, 0, SW, H);
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(SW - 1, 0, 1, H);

  // Marca.
  ctx.fillStyle = UI.lime;
  rr(ctx, 22, 26, 36, 36, 11);
  ctx.fill();
  ctx.strokeStyle = UI.bg;
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  poly(ctx, [[29, 45], [35, 45], [38, 36], [43, 53], [46, 45], [51, 45]], false);
  ctx.stroke();
  if (full) {
    ctx.fillStyle = UI.text;
    put(ctx, 'Pulso', 70, 52, sans(700), 22, { track: -0.02 });
  }
  const nav = ['Resumen', 'Actividades', 'Rutas', 'Objetivos', 'Comunidad', 'Ajustes'];
  nav.forEach((label, i) => {
    const y = 108 + i * 52;
    const on = i === 0;
    if (on) {
      ctx.fillStyle = UI.card2;
      rr(ctx, 14, y - 4, SW - 28, 44, 13);
      ctx.fill();
    }
    const ix = 40;
    const iy = y + 18;
    ctx.strokeStyle = on ? UI.lime : UI.muted;
    ctx.fillStyle = on ? UI.lime : UI.muted;
    ctx.lineWidth = 2;
    if (i === 0) {
      for (const [dx, dy] of [[-8, -8], [1.5, -8], [-8, 1.5], [1.5, 1.5]]) {
        rr(ctx, ix + dx, iy + dy, 6.5, 6.5, 2);
        ctx.fill();
      }
    } else if (i === 1) {
      for (let k = 0; k < 3; k++) line(ctx, ix - 7 + k * 7, iy + 8, ix - 7 + k * 7, iy + 2 - k * 4.5);
    } else if (i === 2) {
      ctx.beginPath();
      smooth(ctx, [[ix - 9, iy + 6], [ix - 3, iy - 6], [ix + 3, iy + 4], [ix + 9, iy - 7]]);
      ctx.stroke();
    } else if (i === 3) {
      disc(ctx, ix, iy, 8.5);
      ctx.stroke();
      disc(ctx, ix, iy, 3);
      ctx.fill();
    } else if (i === 4) {
      disc(ctx, ix - 4, iy - 3, 4);
      ctx.stroke();
      disc(ctx, ix + 6, iy - 1, 3);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ix - 4, iy + 12, 8, Math.PI * 1.2, Math.PI * 1.8);
      ctx.stroke();
    } else {
      line(ctx, ix - 8, iy - 5, ix + 8, iy - 5);
      line(ctx, ix - 8, iy + 5, ix + 8, iy + 5);
      ctx.fillStyle = UI.side;
      disc(ctx, ix + 3, iy - 5, 3.2);
      ctx.fill();
      ctx.stroke();
      disc(ctx, ix - 3, iy + 5, 3.2);
      ctx.fill();
      ctx.stroke();
    }
    if (full) {
      ctx.fillStyle = on ? UI.text : UI.muted;
      put(ctx, label, 66, y + 23, sans(on ? 700 : 500), 15);
    }
  });
  if (full && H > 640) {
    const py = H - 168;
    ctx.fillStyle = uiHeroGradient(ctx, 16, py, SW - 32, 144);
    rr(ctx, 16, py, SW - 32, 144, 20);
    ctx.fill();
    ctx.fillStyle = '#fff';
    put(ctx, 'Pulso Pro', 34, py + 38, sans(700), 18);
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    put(ctx, 'Planes de entrenamiento', 34, py + 62, sans(500), 12.5);
    put(ctx, 'a tu medida.', 34, py + 79, sans(500), 12.5);
    ctx.fillStyle = '#fff';
    rr(ctx, 34, py + 96, 104, 30, 15);
    ctx.fill();
    ctx.fillStyle = '#3a22a8';
    put(ctx, 'Probar gratis', 86, py + 116, sans(700), 12.5, { align: 'center' });
  }

  const P = 34;
  const mx = SW + P;
  const mw = W - mx - P;
  // Encabezado.
  ctx.fillStyle = UI.text;
  put(ctx, 'Resumen semanal', mx, 64, sans(700), 31, { track: -0.025 });
  ctx.fillStyle = UI.muted;
  put(ctx, 'Semana del 8 al 14 de marzo', mx, 90, sans(400), 14.5);
  const ax = W - P - 23;
  ctx.fillStyle = uiHeroGradient(ctx, ax - 23, 36, 46, 46);
  disc(ctx, ax, 60, 23);
  ctx.fill();
  ctx.fillStyle = '#fff';
  put(ctx, 'VR', ax, 65.5, sans(700), 15, { align: 'center' });
  if (mw > 720) {
    const sw = Math.min(300, mw * 0.3);
    const sx = ax - 23 - 18 - sw;
    ctx.fillStyle = UI.card;
    rr(ctx, sx, 38, sw, 44, 22);
    ctx.fill();
    ctx.strokeStyle = UI.muted;
    ctx.lineWidth = 2;
    disc(ctx, sx + 24, 59, 6.5);
    ctx.stroke();
    line(ctx, sx + 29, 64, sx + 33, 68);
    ctx.fillStyle = UI.muted;
    put(ctx, 'Buscar rutas, personas…', sx + 44, 65, sans(400), 14);
  }

  // Tarjetas de métricas.
  const stats: [string, string, string, string][] = [
    ['Distancia', '32,4 km', '+12 %', UI.lime],
    ['Ritmo medio', '5′12″/km', '−8 s', UI.cyan],
    ['Tiempo activo', '2 h 48 min', '+21 min', UI.coral],
    ['Desnivel', '412 m', '+64 m', UI.violet],
  ];
  const n = mw >= 1300 ? 4 : mw >= 620 ? 3 : 2;
  const gap = 20;
  const sy = 118;
  const sh = 132;
  const sw = (mw - gap * (n - 1)) / n;
  for (let i = 0; i < n; i++) {
    const [label, val, delta, c] = stats[i];
    const x = mx + i * (sw + gap);
    if (i === 0) {
      ctx.fillStyle = uiHeroGradient(ctx, x, sy, sw, sh);
      rr(ctx, x, sy, sw, sh, 22);
      ctx.fill();
    } else uiCard(ctx, x, sy, sw, sh);
    ctx.fillStyle = i === 0 ? 'rgba(255,255,255,0.85)' : UI.muted;
    put(ctx, label, x + 24, sy + 38, sans(500), 14);
    ctx.fillStyle = i === 0 ? '#fff' : UI.text;
    const vs = Math.min(34, fitSize(ctx, val, sans(700), sw - 48, 34, -0.03));
    put(ctx, val, x + 24, sy + 84, sans(700), vs, { track: -0.03 });
    const dw = textWidth(ctx, delta, sans(700), 12) + 18;
    ctx.fillStyle = i === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(200,245,58,0.13)';
    rr(ctx, x + 24, sy + 97, dw, 22, 11);
    ctx.fill();
    ctx.fillStyle = i === 0 ? '#fff' : UI.lime;
    put(ctx, delta, x + 33, sy + 112.5, sans(700), 12);
    // Mini tendencia.
    if (sw - 48 - textWidth(ctx, val, sans(700), vs, -0.03) > 130) {
      const rnd = rng(30 + i);
      const pts: Pt[] = [];
      for (let k = 0; k < 7; k++) pts.push([x + sw - 112 + k * 14.5, sy + 104 - (k * 5 + rnd() * 26)]);
      ctx.strokeStyle = i === 0 ? '#fff' : c;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      smooth(ctx, pts);
      ctx.stroke();
    }
  }

  const y2 = sy + sh + gap;
  const rest = H - y2 - P;
  if (mw >= 1020) {
    const rw = Math.min(420, mw * 0.34);
    uiChart(ctx, mx, y2, mw - rw - gap, rest);
    const gh = Math.min(250, rest * 0.4);
    uiGoal(ctx, mx + mw - rw, y2, rw, gh);
    uiRuns(ctx, mx + mw - rw, y2 + gh + gap, rw, rest - gh - gap);
  } else {
    const chH = Math.max(280, rest * 0.46);
    uiChart(ctx, mx, y2, mw, chH);
    const low = rest - chH - gap;
    if (mw >= 760) {
      const gw = mw * 0.46;
      const tall = low > 250 + gap + 190;
      uiGoal(ctx, mx, y2 + chH + gap, gw, tall ? 250 : low);
      if (tall) uiWeek(ctx, mx, y2 + chH + gap + 250 + gap, gw, low - 250 - gap);
      uiRuns(ctx, mx + gw + gap, y2 + chH + gap, mw - gw - gap, low);
    } else {
      const gh = Math.min(230, low * 0.42);
      uiGoal(ctx, mx, y2 + chH + gap, mw, gh);
      uiRuns(ctx, mx, y2 + chH + gap + gh + gap, mw, low - gh - gap);
    }
  }
}

function drawApp(ctx: Ctx, w: number, h: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.fillStyle = UI.bg;
  ctx.fillRect(0, 0, w, h);
  // Se diseña en "puntos" y se escala: el layout es el de un dispositivo real.
  if (w / h < 0.64) {
    const u = w / 390;
    ctx.scale(u, u);
    drawAppPhone(ctx, 390, h / u);
  } else {
    const u = Math.min(h / 900, w / 1000);
    ctx.scale(u, u);
    drawAppDesktop(ctx, w / u, h / u);
  }
  ctx.restore();
}

// ---- 11. Tarjeta personal (fullBleed) -------------------------------------

/** Isotipo de "Estudio Margen": una página con sus márgenes. */
function margenMark(ctx: Ctx, x: number, y: number, s: number, ink: string, accent: string): void {
  ctx.save();
  ctx.strokeStyle = ink;
  ctx.lineWidth = s * 0.075;
  ctx.lineJoin = 'miter';
  ctx.strokeRect(x, y, s, s);
  ctx.lineWidth = s * 0.04;
  line(ctx, x + s * 0.3, y, x + s * 0.3, y + s);
  line(ctx, x, y + s * 0.3, x + s, y + s * 0.3);
  ctx.fillStyle = accent;
  ctx.fillRect(x + s * 0.3 + s * 0.09, y + s * 0.3 + s * 0.09, s * 0.7 - s * 0.2, s * 0.7 - s * 0.2);
  ctx.restore();
}

function drawTarjeta(ctx: Ctx, w: number, h: number): void {
  const paper = '#f4f0e7';
  const green = '#163c34';
  const accent = '#e2633b';
  const ink = '#1a1f1d';
  const landscape = w >= h * 1.05;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.clip();
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, w, h);

  const contact = ['lucia@estudiomargen.ar', '+54 11 5555 0142', 'estudiomargen.ar'];
  if (landscape) {
    const bw = Math.min(w * 0.36, h * 0.9);
    ctx.fillStyle = green;
    ctx.fillRect(0, 0, bw, h);
    const pad = h * 0.11;
    const ms = Math.min(bw - pad * 2, h * 0.3);
    margenMark(ctx, pad, pad, ms, paper, accent);
    ctx.fillStyle = paper;
    const ws = Math.min(h * 0.075, fitSize(ctx, 'margen', sans(700), bw - pad * 2));
    put(ctx, 'estudio', pad, h - pad - ws * 1.08, sans(400), ws, { track: -0.02 });
    put(ctx, 'margen', pad, h - pad, sans(700), ws, { track: -0.02 });

    const tx = bw + pad;
    const tw = w - tx - pad;
    ctx.fillStyle = ink;
    const nf = serif(400);
    const ns = Math.min(h * 0.14, fitSize(ctx, 'Lucía Ferreyra', nf, tw * 0.94));
    const capN = capHeight(ctx, nf, ns);
    put(ctx, 'Lucía Ferreyra', tx - ns * 0.02, pad + capN, nf, ns, { track: -0.015 });
    ctx.fillStyle = accent;
    const rs = Math.min(h * 0.042, fitSize(ctx, 'DIRECTORA DE ARTE', sans(700), tw * 0.8, Infinity, 0.26));
    put(ctx, 'DIRECTORA DE ARTE', tx, pad + capN + h * 0.1, sans(700), rs, { track: 0.26 });
    ctx.fillStyle = ink;
    const cs = Math.min(h * 0.046, fitSize(ctx, contact[0], mono(400), tw * 0.72));
    contact.forEach((t, i) => put(ctx, t, tx, h - pad - (contact.length - 1 - i) * cs * 1.62, mono(400), cs));
    ctx.fillRect(tx, h - pad - contact.length * cs * 1.62 - cs * 0.3, h * 0.11, Math.max(1, h * 0.006));
    // Dirección en vertical sobre el borde derecho, si hay ancho.
    if (tw > h * 1.25) {
      ctx.save();
      ctx.translate(w - pad, h - pad);
      ctx.rotate(-Math.PI / 2);
      ctx.fillStyle = '#7d827c';
      put(ctx, 'THAMES 1885 · PALERMO · BUENOS AIRES', 0, 0, sans(600), h * 0.028, { track: 0.24 });
      ctx.restore();
    }
  } else {
    const bh = Math.min(h * 0.44, w * 0.95);
    ctx.fillStyle = green;
    ctx.fillRect(0, 0, w, bh);
    const pad = w * 0.11;
    const ms = Math.min(bh - pad * 2, w * 0.3);
    margenMark(ctx, pad, pad, ms, paper, accent);
    ctx.fillStyle = paper;
    const ws = w * 0.075;
    put(ctx, 'estudio', w - pad, bh - pad - ws * 1.08, sans(400), ws, { track: -0.02, align: 'right' });
    put(ctx, 'margen', w - pad, bh - pad, sans(700), ws, { track: -0.02, align: 'right' });

    const tw = w - pad * 2;
    const lowH = h - bh - pad * 1.9;
    // En formatos casi cuadrados no hay alto para el nombre en dos líneas.
    const names = lowH > w * 0.62 ? ['Lucía', 'Ferreyra'] : ['Lucía Ferreyra'];
    ctx.fillStyle = ink;
    const nf = serif(400);
    const ns = Math.min(w * 0.15, lowH * (names.length > 1 ? 0.2 : 0.24), fitSize(ctx, names[names.length - 1], nf, tw));
    const capN = capHeight(ctx, nf, ns);
    let y = bh + pad * 0.95 + capN;
    names.forEach((t, i) => {
      if (i) y += ns * 1.02;
      put(ctx, t, pad - ns * 0.02, y, nf, ns, { track: -0.015 });
    });
    ctx.fillStyle = accent;
    const rs = Math.min(w * 0.04, lowH * 0.06, fitSize(ctx, 'DIRECTORA DE ARTE', sans(700), tw * 0.9, Infinity, 0.26));
    put(ctx, 'DIRECTORA DE ARTE', pad, y + rs * 2.5, sans(700), rs, { track: 0.26 });
    ctx.fillStyle = ink;
    const cs = Math.min(w * 0.046, lowH * 0.072, fitSize(ctx, contact[0], mono(400), tw * 0.9));
    contact.forEach((t, i) => put(ctx, t, pad, h - pad - (contact.length - 1 - i) * cs * 1.62, mono(400), cs));
    ctx.fillRect(pad, h - pad - contact.length * cs * 1.62 - cs * 0.3, w * 0.11, Math.max(1, w * 0.006));
  }
  grain(ctx, 0, 0, w, h, 0.045);
  ctx.restore();
}

// ---- 12. Lema deportivo, estilo colegial ----------------------------------

function drawVarsity(ctx: Ctx, w: number, h: number): void {
  const cream = '#f5edd9';
  const gold = '#f1b32b';
  const pad = Math.min(w, h) * 0.07;
  const b = fitBox(w, h, 1.34, pad);
  const u = b.w / 100;
  const cx = b.x + b.w / 2;
  const disp = display();
  ctx.save();
  ctx.lineJoin = 'round';

  // Arco superior.
  const R = 92 * u;
  const acy = b.y + 15 * u + R;
  const top = 'BARRIO SUR';
  // El tamaño sale del ángulo que queremos cubrir (unos 62°).
  const probe = 20 * u;
  const spanAt = (textWidth(ctx, top, disp, probe, 0.07) / R) * 1;
  const size = Math.min(26 * u, (probe * 1.02) / spanAt);
  ctx.fillStyle = gold;
  arcText(ctx, top, cx + 0.9 * u, acy + 1.1 * u, R, disp, size, { track: 0.07 });
  ctx.fillStyle = cream;
  arcText(ctx, top, cx, acy, R, disp, size, { track: 0.07 });

  // Franja central: estrellas + lema.
  const my = b.y + 39.5 * u;
  const mid = 'CLUB SOCIAL Y DEPORTIVO';
  const ms = fitSize(ctx, mid, sans(700), 58 * u, 4.2 * u, 0.3);
  ctx.fillStyle = cream;
  const mw = put(ctx, mid, cx, my, sans(700), ms, { align: 'center', track: 0.3 });
  const mc = capHeight(ctx, sans(700), ms);
  ctx.fillStyle = gold;
  for (const dir of [-1, 1]) {
    star(ctx, cx + dir * (mw / 2 + 5 * u), my - mc / 2, 2.1 * u);
    ctx.fill();
  }
  ctx.strokeStyle = cream;
  ctx.lineWidth = Math.max(1, 0.5 * u);
  for (const dir of [-1, 1]) line(ctx, cx + dir * (mw / 2 + 10 * u), my - mc / 2, cx + dir * 50 * u, my - mc / 2);

  // Palabra grande con sombra maciza.
  const word = 'ATLETISMO';
  const ws = fitSize(ctx, word, disp, 98 * u, 30 * u, 0.04);
  const wc = capHeight(ctx, disp, ws);
  const wy = my + 6.5 * u + wc;
  ctx.fillStyle = gold;
  put(ctx, word, cx + 0.9 * u, wy + 1.1 * u, disp, ws, { align: 'center', track: 0.04 });
  ctx.fillStyle = cream;
  put(ctx, word, cx, wy, disp, ws, { align: 'center', track: 0.04 });

  // Pie.
  const fy = wy + 9.5 * u;
  ctx.strokeStyle = cream;
  ctx.lineWidth = Math.max(1, 0.5 * u);
  line(ctx, cx - 50 * u, fy - 4.6 * u, cx + 50 * u, fy - 4.6 * u);
  ctx.fillStyle = cream;
  const fs = fitSize(ctx, 'FUNDADO EN 1994', sans(700), 43 * u, 3.9 * u, 0.3);
  put(ctx, 'BUENOS AIRES', cx - 50 * u, fy + 1.4 * u, sans(700), fs, { track: 0.3 });
  put(ctx, 'FUNDADO EN 1994', cx + 50 * u, fy + 1.4 * u, sans(700), fs, { track: 0.3, align: 'right' });
  ctx.fillStyle = gold;
  star(ctx, cx, fy, 2.3 * u);
  ctx.fill();
  ctx.restore();
}

// ============================================================ catálogo ====

export const DEMO_ARTS: DemoArt[] = [
  { id: 'badge-retro', name: 'Badge Viento Sur', tone: 'any', fullBleed: false, draw: drawBadge },
  { id: 'emblema-cumbre', name: 'Emblema Cumbre', tone: 'dark', fullBleed: false, draw: drawEmblema },
  { id: 'sol-geometrico', name: 'Sol geométrico', tone: 'any', fullBleed: false, draw: drawSol },
  { id: 'poster-suizo', name: 'Póster suizo', tone: 'light', fullBleed: false, draw: drawPoster },
  { id: 'monoline-desierto', name: 'Monoline Desierto', tone: 'light', fullBleed: false, draw: drawMonoline },
  { id: 'varsity-barrio-sur', name: 'Colegial Barrio Sur', tone: 'dark', fullBleed: false, draw: drawVarsity },
  { id: 'patron-memphis', name: 'Patrón Memphis', tone: 'any', fullBleed: true, draw: drawMemphis },
  { id: 'ondas', name: 'Ondas al atardecer', tone: 'any', fullBleed: true, draw: drawOndas },
  { id: 'mesh-orbita', name: 'Gradiente Órbita', tone: 'any', fullBleed: true, draw: drawMesh },
  { id: 'etiqueta-pomelo', name: 'Etiqueta Pomelo', tone: 'any', fullBleed: true, draw: drawEtiqueta },
  { id: 'app-pulso', name: 'App Pulso', tone: 'any', fullBleed: true, draw: drawApp },
  { id: 'tarjeta-margen', name: 'Tarjeta Margen', tone: 'any', fullBleed: true, draw: drawTarjeta },
];

type Kind = 'apparel' | 'wrap' | 'screen' | 'paper' | 'any';

// Preferencias por tipo de producto, en orden. Cada entrada puede restringir
// la proporción en la que ese arte luce: [id, aspectMin, aspectMax].
const PREFS: Record<Kind, [string, number, number][]> = {
  apparel: [
    ['badge-retro', 0.6, 1.7],
    ['emblema-cumbre', 0, 1.15],
    ['varsity-barrio-sur', 1.15, 1.7],
    ['emblema-cumbre', 0, 99],
    ['poster-suizo', 0.55, 1.25],
    ['monoline-desierto', 1.25, 99],
    ['poster-suizo', 0.55, 99],
    ['sol-geometrico', 0, 99],
  ],
  wrap: [
    ['etiqueta-pomelo', 0.45, 99],
    ['patron-memphis', 0, 99],
    ['ondas', 0, 99],
  ],
  screen: [
    ['app-pulso', 0, 99],
    ['mesh-orbita', 0, 99],
  ],
  paper: [
    ['tarjeta-margen', 1.45, 2.05],
    ['tarjeta-margen', 0.5, 0.67],
    ['mesh-orbita', 0, 99],
    ['poster-suizo', 0, 99],
    ['sol-geometrico', 0, 99],
  ],
  any: [
    ['sol-geometrico', 0.6, 2.6],
    ['badge-retro', 0, 99],
    ['mesh-orbita', 0, 99],
  ],
};

/** Elige un arte adecuado para una zona imprimible. Determinista: la misma
 *  zona siempre arranca con el mismo diseño. */
export function pickDemoArt(opts: { aspect: number; tone?: 'light' | 'dark'; kind?: 'apparel' | 'wrap' | 'screen' | 'paper' | 'any' }): DemoArt {
  const aspect = opts.aspect > 0 && Number.isFinite(opts.aspect) ? opts.aspect : 1;
  const byId = (id: string) => DEMO_ARTS.find((a) => a.id === id);
  const toneOk = (a: DemoArt) => !opts.tone || a.tone === 'any' || a.tone === opts.tone;
  const list = PREFS[opts.kind ?? 'any'];
  const fits = list.filter(([id, lo, hi]) => {
    const a = byId(id);
    return !!a && toneOk(a) && aspect >= lo && aspect <= hi;
  });
  // Con tono pedido, primero los pensados para ese tono (no los comodín).
  const exact = opts.tone ? fits.find(([id]) => byId(id)?.tone === opts.tone) : undefined;
  const chosen = exact ?? fits[0] ?? list.find(([id]) => toneOk(byId(id) as DemoArt));
  return (chosen && byId(chosen[0])) || DEMO_ARTS[0];
}
