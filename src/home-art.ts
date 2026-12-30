// Muestras del inicio: un resultado típico de cada herramienta, dibujado a mano
// en SVG. Son decorativas (la tarjeta ya dice todo en texto) y toman los colores
// de los tokens por clase (.f-* relleno, .s-* trazo; ver styles/tools/home.css).
import type { ToolId } from './tools.ts';

const svg = (w: number, h: number, body: string): string =>
  `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false">${body}</svg>`;

const rect = (x: number, y: number, w: number, h: number, cls: string, rx = 0): string =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}"${rx ? ` rx="${rx}"` : ''} class="${cls}"/>`;

// ---------------------------------------------------------------- mockup ----

/** El mismo diseño (sol y horizonte) sobre cada producto, centrado en 0,0. */
const artwork = (x: number, y: number, scale: number): string => `
  <g transform="translate(${x} ${y}) scale(${scale})">
    <path d="M-30 6a30 30 0 0160 0z" class="f-accent"/>
    <path d="M-30 13h60M-23 20h46M-14 27h28" class="s-accent2" stroke-width="4"/>
  </g>`;

const mockup = svg(
  480,
  240,
  `
  <defs>
    <linearGradient id="hm-cloth" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" class="stop-lit"/><stop offset="1" class="stop-shade"/>
    </linearGradient>
    <linearGradient id="hm-mug" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" class="stop-lit"/><stop offset="1" class="stop-shade"/>
    </linearGradient>
  </defs>
  <ellipse cx="240" cy="208" rx="206" ry="22" class="f-floor"/>
  <ellipse cx="240" cy="208" rx="206" ry="22" class="s-line"/>
  <path d="M59 218.500A206 22 0 00421 218.5" class="s-accent" stroke-width="2"/>
  <path d="M414 213l8 5-6 7" class="s-accent" stroke-width="2"/>

  <path d="M205 30l-38 14q-17 6-25 24l-20 38 34 17 12-20v101q72 9 144 0V103l12 20 34-17-20-38q-8-18-25-24L275 30q-35 26-70 0z" fill="url(#hm-cloth)"/>
  <path d="M205 30q35 26 70 0l7 3q-42 34-84 0z" class="f-shade"/>
  <path d="M168 103q-1-14-5-24M312 103q1-14 5-24M186 206q4-30-2-52M296 206q-5-26 1-44" class="s-shade" stroke-width="2"/>
  ${artwork(240, 112, 1.15)}

  <path d="M414 156h9a17 17 0 010 34h-9" class="s-lit" stroke-width="8"/>
  <path d="M356 142v62q0 10 30 10t30-10v-62z" fill="url(#hm-mug)"/>
  <ellipse cx="386" cy="142" rx="30" ry="7" class="f-shade"/>
  ${artwork(383, 178, 0.55)}

  <path d="M62 140l34-12 34 12-34 12z" class="f-lit"/>
  <path d="M62 140l34 12v64l-34-13z" class="f-mid"/>
  <path d="M130 140l-34 12v64l34-13z" class="f-shade"/>
  <g transform="matrix(1 .36 0 1 79 178)">${artwork(0, 0, 0.42)}</g>`,
);

// ------------------------------------------------------------------- dtf ----

const star = (x: number, y: number, s: number): string =>
  `<path transform="translate(${x} ${y}) scale(${s})" d="M0-10l2.9 6.1 6.7.8-4.9 4.6 1.3 6.600L0 4.900l-6 3.2 1.3-6.6-4.9-4.6 6.7-.8z" class="f-warn"/>`;

const bolt = (x: number, y: number): string =>
  `<path transform="translate(${x} ${y})" d="M4-20l-14 23h9l-4 17L10-5H1z" class="f-accent2"/>`;

const flower = (x: number, y: number): string =>
  `<g transform="translate(${x} ${y})">${[0, 72, 144, 216, 288]
    .map((a) => `<circle cy="-8" r="6.5" transform="rotate(${a})" class="f-accent3"/>`)
    .join('')}<circle r="4.5" class="f-warn"/></g>`;

/** Caja de una pieza ya acomodada. */
const piece = (x: number, y: number, w: number, h: number): string => rect(x, y, w, h, 'f-piece s-piece', 3);

const dtf = svg(
  280,
  170,
  `
  ${rect(28, 18, 232, 118, 'f-sheet s-line', 4)}
  ${piece(34, 24, 72, 72)}${artwork(70, 58, 0.95)}
  ${piece(110, 24, 72, 72)}${artwork(146, 58, 0.95)}
  ${piece(186, 24, 32, 52)}${bolt(202, 50)}
  ${piece(222, 24, 32, 52)}${bolt(238, 50)}
  ${[34, 72, 110, 148].map((x) => piece(x, 100, 34, 30) + star(x + 17, 115, 1)).join('')}
  ${piece(186, 80, 32, 50)}${flower(202, 105)}
  ${piece(222, 80, 32, 50)}${flower(238, 105)}
  <path d="M28 148h232M28 144v8M260 144v8M18 18v118M14 18h8M14 136h8" class="s-muted"/>
  <rect x="110" y="140" width="68" height="16" class="f-canvas"/>
  <text x="144" y="152" text-anchor="middle" class="f-muted">1 metro</text>`,
);

// ------------------------------------------------------------- retículas ----

const modules = (x0: number, y0: number, cols: number, rows: number, w: number, h: number, gap: number): string => {
  let out = '';
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) out += rect(x0 + c * (w + gap), y0 + r * (h + gap), w, h, 'f-module s-module');
  }
  return out;
};

const lines = (x: number, y: number, w: number, n: number): string => {
  let d = '';
  for (let i = 0; i < n; i++) d += `M${x} ${y + i * 6}h${i === n - 1 ? w * 0.6 : w}`;
  return `<path d="${d}" class="s-ink" stroke-width="2"/>`;
};

// Doble página: a la izquierda la retícula sola, a la derecha ya diagramada.
const reticulas = svg(
  280,
  170,
  `
  ${rect(30, 14, 108, 142, 'f-page s-line')}
  ${rect(142, 14, 108, 142, 'f-page s-line')}
  ${modules(40, 24, 3, 5, 26, 20, 5)}
  ${modules(152, 24, 3, 5, 26, 20, 5)}
  ${rect(152, 24, 88, 45, 'f-accent')}
  ${rect(152, 74, 57, 9, 'f-ink')}
  ${lines(152, 101, 26, 7)}
  ${lines(183, 101, 26, 7)}
  ${rect(214, 74, 26, 45, 'f-accent2')}`,
);

// ----------------------------------------------------------------- color ----

// Los valores son la conversión real del verde de la marca (--accent).
const color = svg(
  280,
  170,
  `
  ${rect(28, 18, 96, 96, 'f-accent', 10)}
  <text x="140" y="34" class="f-text">#33FF88</text>
  <text x="140" y="58" class="f-muted">RGB  51 255 136</text>
  <text x="140" y="82" class="f-muted">CMYK 80 0 47 0</text>
  <text x="140" y="106" class="f-muted">HSL  145 100 60</text>
  ${['f-accent', 'f-accent2', 'f-accent3', 'f-danger', 'f-warn']
    .map((c, i) => rect(28 + i * 45.5, 126, 40, 26, c, 6))
    .join('')}`,
);

// ----------------------------------------------------------------- pixel ----

// Una letra por celda: c sombrero, b mancha, d sombra, s tallo, o contorno.
const SPRITE = [
  '....oooooo....',
  '..ooccbbccoo..',
  '.occccbbcccco.',
  '.obbccccccbbo.',
  'occbbccccbbcco',
  'occcccbbcccddo',
  'obbcccbbccddbo',
  'oddddddddddddo',
  '.ooossssssooo.',
  '...osossoso...',
  '...osossoso...',
  '...osssssso...',
  '....oooooo....',
];
const SPRITE_FILL: Record<string, string> = {
  o: 'f-panel2',
  c: 'f-danger',
  b: 'f-text',
  d: 'f-accent3',
  s: 'f-warn',
};

const pixel = ((): string => {
  const cell = 10;
  const x0 = (280 - SPRITE[0].length * cell) / 2;
  const y0 = (170 - SPRITE.length * cell) / 2;
  let cells = '';
  SPRITE.forEach((row, r) =>
    [...row].forEach((ch, c) => {
      if (SPRITE_FILL[ch]) cells += rect(x0 + c * cell, y0 + r * cell, cell, cell, SPRITE_FILL[ch]);
    }),
  );
  // Se pasa del viewBox (el svg tiene overflow visible) para llegar a los bordes
  // de la tarjeta con cualquier proporción.
  let grid = '';
  for (let x = -300; x <= 580; x += cell) grid += `M${x} -60v290`;
  for (let y = (y0 % cell) - 60; y <= 230; y += cell) grid += `M-300 ${y}h880`;
  return svg(280, 170, `<path d="${grid}" class="s-grid"/>${cells}<path d="${grid}" class="s-grid"/>`);
})();

// ---------------------------------------------------------------- fuentes ----

/** Nodo de la curva, como en un editor de glifos. */
const node = (x: number, y: number): string => rect(x - 3, y - 3, 6, 6, 'f-canvas s-accent');

const fonts = svg(
  280,
  170,
  `
  <path d="M20 34h240M20 66h240M20 130h240" class="s-line"/>
  <path d="M20 130h240" class="s-accent2"/>
  <path d="M54 68h18v8c5-7 12-10 21-10 17 0 27 11 27 29v35h-18V98c0-10-5-16-14-16s-16 6-16 17v31H54z" class="f-text"/>
  <path d="M61 54c0-11 6-17 14-17 9 0 13 7 20 7 4 0 6-2 6-6h11c0 11-6 17-14 17-9 0-13-7-20-7-4 0-6 2-6 6z" class="f-accent"/>
  <path fill-rule="evenodd" d="M180 66a32 32 0 100 64 32 32 0 000-64zm0 16a16 16 0 110 32 16 16 0 010-32z" class="f-glyph s-accent"/>
  <path d="M196 68h18v62h-18z" class="f-glyph s-accent"/>
  <path d="M158 66h44M148 78v40" class="s-accent2"/>
  <g class="f-accent2"><circle cx="158" cy="66" r="2.5"/><circle cx="202" cy="66" r="2.5"/><circle cx="148" cy="78" r="2.5"/><circle cx="148" cy="118" r="2.5"/></g>
  ${node(180, 66)}${node(148, 98)}${node(180, 130)}${node(214, 68)}${node(214, 130)}${node(196, 130)}`,
);

export const HOME_ART: Record<ToolId, string> = { mockup, dtf, reticulas, color, pixel, fonts };
