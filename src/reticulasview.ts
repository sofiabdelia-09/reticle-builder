import { rulerStep, type Spot } from './reticulaspages.ts';
import { MM_PER_UNIT, type Unit } from './types.ts';
import { button } from './ui/controls.ts';
import { el } from './ui/dom.ts';

// Visor de la retícula: zoom, paneo, reglas en la unidad de trabajo y medidas de
// lo que está bajo el cursor. El dibujo llega en mm y se mueve con un transform,
// así que se ve nítido a cualquier zoom.

const SVG_NS = 'http://www.w3.org/2000/svg';
/** px de pantalla por mm al 100 % (el mm de CSS). */
const REAL_SIZE = 96 / 25.4;
const MAX_ZOOM = 64;
const BUTTON_ZOOM = 1.4;
/** Cuánto de la hoja queda siempre a la vista al desplazarla, en px. */
const KEEP_VISIBLE = 48;
const TAP_SLOP = 5;

/** Zona que ocupa el dibujo, en mm. */
export interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ViewerOptions {
  spotAt: (x: number, y: number) => Spot | null;
  describe: (spot: Spot) => string;
  /** Alto tapado abajo por la barra de información, en px. */
  bottomInset: () => number;
}

export interface Viewer {
  el: HTMLElement;
  setContent: (svg: string, bounds: Bounds, unit: Unit, label: string) => void;
  destroy: () => void;
}

export function createViewer(o: ViewerOptions): Viewer {
  const root = el('div', 'rt-view');
  root.tabIndex = 0;
  root.setAttribute('role', 'group');
  root.setAttribute('aria-roledescription', 'visor');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'rt-svg');
  svg.setAttribute('aria-hidden', 'true');
  const world = document.createElementNS(SVG_NS, 'g');
  const drawing = document.createElementNS(SVG_NS, 'g');
  const highlight = document.createElementNS(SVG_NS, 'rect');
  highlight.setAttribute('class', 'rt-highlight');
  world.append(drawing, highlight);
  svg.append(world);
  const rulerX = el('canvas', 'rt-ruler rt-ruler--x');
  const rulerY = el('canvas', 'rt-ruler rt-ruler--y');
  const corner = el('span', 'rt-ruler-corner');
  for (const r of [rulerX, rulerY, corner]) r.setAttribute('aria-hidden', 'true');
  const tip = el('div', 'rt-tip');
  tip.hidden = true;

  const hud = el('div', 'ui-hud ui-hud--tr rt-zoom');
  const percent = el('span', 'rt-percent');
  const fitBtn = button({ label: 'Ver la hoja entera', icon: 'fit', variant: 'ghost', iconOnly: true, onClick: () => fit() });
  const out = button({ label: 'Alejar', icon: 'minus', variant: 'ghost', iconOnly: true, onClick: () => zoomCenter(1 / BUTTON_ZOOM) });
  const into = button({ label: 'Acercar', icon: 'plus', variant: 'ghost', iconOnly: true, onClick: () => zoomCenter(BUTTON_ZOOM) });
  for (const b of [out, into]) b.classList.add('rt-zoom-step');
  hud.append(out, percent, into, fitBtn);
  root.append(svg, rulerX, rulerY, corner, tip, hud);

  let bounds: Bounds = { x: 0, y: 0, w: 1, h: 1 };
  let unit: Unit = 'mm';
  let scale = 1; // px por mm
  let ox = 0; // posición de la esquina de la hoja, en px
  let oy = 0;
  let fitted = true;
  let width = 0;
  let height = 0;
  let cursor: { x: number; y: number } | null = null;

  // Con un canvas oculto (celular) el ancho da 0 y la regla no ocupa lugar.
  const rulerSize = (): number => rulerY.offsetWidth;

  /** Hueco libre para encuadrar la hoja. */
  function area(): { x: number; y: number; w: number; h: number } {
    const r = rulerSize();
    const pad = r ? 20 : 12;
    const bottom = Math.max(pad, o.bottomInset() + 8);
    const box = (top: number) => ({
      x: r + pad, y: top, w: Math.max(20, width - r - 2 * pad), h: Math.max(20, height - top - bottom),
    });
    const a = box(r + pad);
    // si la hoja quedaría debajo de los botones de zoom, arranca más abajo
    const right = a.x + (a.w + bounds.w * scaleFor(a)) / 2;
    const covered = r > 0 && right > hud.offsetLeft - 8;
    return covered ? box(hud.offsetTop + hud.offsetHeight + 8) : a;
  }
  const scaleFor = (a: { w: number; h: number }): number => Math.min(a.w / bounds.w, a.h / bounds.h);
  const fitScale = (): number => scaleFor(area());

  function fit(): void {
    if (!width || !height) return;
    const a = area();
    fitted = true;
    scale = scaleFor(a);
    ox = a.x + (a.w - bounds.w * scale) / 2 - bounds.x * scale;
    oy = a.y + (a.h - bounds.h * scale) / 2 - bounds.y * scale;
    paint();
  }

  function clampPan(): void {
    const keep = (origin: number, start: number, size: number, view: number): number => {
      const k = Math.min(KEEP_VISIBLE, size * scale);
      return Math.min(view - k - start * scale, Math.max(k - (start + size) * scale, origin));
    };
    ox = keep(ox, bounds.x, bounds.w, width);
    oy = keep(oy, bounds.y, bounds.h, height);
  }

  function zoomAt(x: number, y: number, factor: number): void {
    const min = fitScale() / 4;
    const next = Math.min(Math.max(REAL_SIZE * MAX_ZOOM, min), Math.max(min, scale * factor));
    ox = x - ((x - ox) * next) / scale;
    oy = y - ((y - oy) * next) / scale;
    scale = next;
    fitted = false;
    clampPan();
    paint();
  }
  const zoomCenter = (factor: number): void => zoomAt(width / 2, height / 2, factor);

  function panBy(dx: number, dy: number): void {
    ox += dx;
    oy += dy;
    fitted = false;
    clampPan();
    paint();
  }

  // ---- dibujo: a lo sumo una vez por cuadro ----
  let frame = 0;
  function paint(): void {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function draw(): void {
    frame = 0;
    world.setAttribute('transform', `matrix(${scale} 0 0 ${scale} ${ox} ${oy})`);
    const p = (scale / REAL_SIZE) * 100;
    percent.textContent = `${p < 10 ? p.toFixed(1).replace('.', ',') : Math.round(p)} %`;
    hud.classList.toggle('is-fitted', fitted);
    drawSpot();
    if (rulerSize()) {
      const css = getComputedStyle(root);
      drawRuler(rulerX, true, css);
      drawRuler(rulerY, false, css);
    }
  }

  function drawRuler(cv: HTMLCanvasElement, horizontal: boolean, css: CSSStyleDeclaration): void {
    const dpr = window.devicePixelRatio || 1;
    const w = cv.offsetWidth;
    const h = cv.offsetHeight;
    // cambiar el tamaño reserva memoria de nuevo: sólo si hace falta
    if (cv.width !== Math.round(w * dpr)) cv.width = Math.round(w * dpr);
    if (cv.height !== Math.round(h * dpr)) cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const length = horizontal ? w : h;
    const thick = horizontal ? h : w;
    const origin = horizontal ? ox - cv.offsetLeft : oy - cv.offsetTop;
    const line = (at: number, from: number): void => {
      if (horizontal) g.fillRect(Math.round(at), from, 1, thick - from);
      else g.fillRect(from, Math.round(at), thick - from, 1);
    };

    const pxPerUnit = scale * MM_PER_UNIT[unit];
    const step = rulerStep(pxPerUnit, 56);
    const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    g.font = `10px ${css.fontFamily}`;
    g.textBaseline = 'middle';
    const muted = css.getPropertyValue('--muted');
    const minor = css.getPropertyValue('--field-border');
    const first = Math.floor(-origin / pxPerUnit / step) - 1;
    const last = Math.ceil((length - origin) / pxPerUnit / step);
    for (let i = first; i <= last; i++) {
      const at = origin + i * step * pxPerUnit;
      g.fillStyle = minor;
      for (let k = 1; k < 5; k++) line(at + (k * step * pxPerUnit) / 5, thick - 4);
      g.fillStyle = muted;
      line(at, thick - 9);
      const text = (i * step).toFixed(digits).replace('.', ',');
      if (horizontal) {
        g.fillText(text, at + 4, 7);
      } else {
        g.save();
        g.translate(7, at - 4);
        g.rotate(-Math.PI / 2);
        g.fillText(text, 0, 0);
        g.restore();
      }
    }
    if (cursor) {
      g.fillStyle = css.getPropertyValue('--accent');
      line(horizontal ? cursor.x - cv.offsetLeft : cursor.y - cv.offsetTop, 0);
    }
  }

  function drawSpot(): void {
    const spot = cursor && o.spotAt((cursor.x - ox) / scale, (cursor.y - oy) / scale);
    highlight.style.display = spot ? '' : 'none';
    tip.hidden = !spot;
    if (!spot || !cursor) return;
    const { x, y, w, h } = spot.rect;
    for (const [k, v] of Object.entries({ x, y, width: w, height: h })) highlight.setAttribute(k, String(v));
    tip.textContent = o.describe(spot);
    // al costado del cursor, sin salirse del visor
    const left = cursor.x + 14 + tip.offsetWidth > width - 8 ? cursor.x - 14 - tip.offsetWidth : cursor.x + 14;
    const top = cursor.y + 14 + tip.offsetHeight > height - 8 ? cursor.y - 14 - tip.offsetHeight : cursor.y + 14;
    tip.style.transform = `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`;
  }

  // ---- cursor, arrastre y pellizco ----
  const pointers = new Map<number, { x: number; y: number }>();
  let moved = false;
  let start = { x: 0, y: 0 };
  const local = (ev: MouseEvent): { x: number; y: number } => {
    const r = root.getBoundingClientRect();
    return { x: ev.clientX - r.left - root.clientLeft, y: ev.clientY - r.top - root.clientTop };
  };
  const setCursor = (p: { x: number; y: number } | null): void => {
    cursor = p;
    paint();
  };

  root.addEventListener('pointerdown', (ev) => {
    if (hud.contains(ev.target as Node) || ev.button > 1) return;
    if (ev.button === 1) ev.preventDefault(); // sin el desplazamiento automático de Windows
    root.setPointerCapture(ev.pointerId);
    const p = local(ev);
    pointers.set(ev.pointerId, p);
    if (pointers.size === 1) {
      moved = false;
      start = p;
    } else {
      moved = true;
      setCursor(null);
    }
  });
  root.addEventListener('pointermove', (ev) => {
    const p = local(ev);
    const prev = pointers.get(ev.pointerId);
    if (!prev) {
      if (ev.pointerType !== 'touch') setCursor(hud.contains(ev.target as Node) ? null : p);
      return;
    }
    if (pointers.size === 1) {
      if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < TAP_SLOP) return;
      moved = true;
      root.classList.add('is-panning');
      cursor = null;
      panBy(p.x - prev.x, p.y - prev.y);
    } else if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== ev.pointerId)![1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(p.x - other.x, p.y - other.y);
      panBy((p.x - prev.x) / 2, (p.y - prev.y) / 2);
      if (before > 0 && after > 0) zoomAt((p.x + other.x) / 2, (p.y + other.y) / 2, after / before);
    }
    pointers.set(ev.pointerId, p);
  });
  const release = (ev: PointerEvent): void => {
    if (!pointers.delete(ev.pointerId)) return;
    if (!pointers.size) root.classList.remove('is-panning');
    // un toque (sin arrastrar) mide lo que hay debajo
    if (ev.type === 'pointerup' && !moved) setCursor(local(ev));
  };
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);
  root.addEventListener('pointerleave', (ev) => {
    if (ev.pointerType !== 'touch') setCursor(null);
  });
  root.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      const p = local(ev);
      if (ev.shiftKey) {
        panBy(-(ev.deltaX || ev.deltaY), 0);
        return;
      }
      const lines = ev.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      // el pellizco del trackpad llega como rueda + ctrl, con deltas chicos
      const k = ev.ctrlKey ? 0.01 : 0.0018;
      const dy = Math.max(-240, Math.min(240, ev.deltaY * lines));
      zoomAt(p.x, p.y, Math.exp(-dy * k));
    },
    { passive: false },
  );
  root.addEventListener('dblclick', (ev) => {
    if (!hud.contains(ev.target as Node)) fit();
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.target !== root || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const pan = 60;
    const keys: Record<string, () => void> = {
      '+': () => zoomCenter(BUTTON_ZOOM),
      '=': () => zoomCenter(BUTTON_ZOOM),
      '-': () => zoomCenter(1 / BUTTON_ZOOM),
      '0': fit,
      ArrowLeft: () => panBy(pan, 0),
      ArrowRight: () => panBy(-pan, 0),
      ArrowUp: () => panBy(0, pan),
      ArrowDown: () => panBy(0, -pan),
    };
    const run = keys[ev.key];
    if (!run) return;
    ev.preventDefault();
    run();
  });

  const observer = new ResizeObserver(() => {
    const w = root.clientWidth;
    const h = root.clientHeight;
    // si no estaba encuadrada, el centro de lo que se veía sigue en el centro
    ox += (w - width) / 2;
    oy += (h - height) / 2;
    width = w;
    height = h;
    if (fitted) {
      fit();
    } else {
      clampPan();
      paint();
    }
  });
  observer.observe(root);

  return {
    el: root,
    setContent(content, next, nextUnit, label) {
      drawing.innerHTML = content;
      const same = (['x', 'y', 'w', 'h'] as const).every((k) => Math.abs(next[k] - bounds[k]) < 1e-6);
      bounds = next;
      unit = nextUnit;
      corner.textContent = nextUnit;
      root.setAttribute('aria-label', label);
      // otra hoja: se encuadra; la misma: se respeta el zoom que tenía
      if (!same || fitted) fit();
      else paint();
    },
    destroy() {
      observer.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}
