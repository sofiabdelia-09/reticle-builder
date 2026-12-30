// ESTUDIO 3D DE MOCKUPS — la herramienta entera (`#/mockup`).
//
// Este módulo es el anfitrión: arma la interfaz y conecta tres piezas que no
// se conocen entre sí: el motor 3D (`studio.ts`), el editor de arte 2D
// (`arteditor.ts`) y el catálogo de productos (`registry.ts`). El estado
// canónico es una `Session` (producto, opciones por producto, escena, ajustes
// y arte serializado) que se guarda sola en localStorage.
import './studio.css';
import { createStudio, type StudioEngine } from './studio.ts';
import { createArtEditor, type ArtAreaData, type ArtLayer, type ImageLayer, type SelectionAction } from './arteditor.ts';
import { PRODUCTS, defaultOptions, getProduct, resolvePrintAreas } from './registry.ts';
import { DEMO_ARTS, pickDemoArt, type DemoArt } from './demoart.ts';
import { zipStore } from './zip.ts';
import { createColorPicker } from '../colorpicker.ts';
import { icon } from './ui-icons.ts';
import { clearSession, defaultSession, hydrateArt, imageStore, loadSession, pruneImages, saveSession, type BgMode, type ImgFormat, type Session, type TabId, type ViewMode } from './ui-session.ts';
import type { ArtAreaState, ArtHit, Backdrop, CameraView, OptionValue, PrintArea, ProductDef, ProductOption, Studio } from './types.ts';

/** Ganchos mínimos para tests automáticos (sólo en dev). */
export interface M3Hooks {
  studio: Studio;
  session: Session;
  productId: () => string;
  products: () => string[];
  selectProduct: (id: string) => Promise<void>;
  isDemo: () => boolean;
  layerCount: () => number;
  art: () => Record<string, ArtAreaState>;
  flushSave: () => void;
  webgl: boolean;
}

declare global {
  interface Window {
    __m3?: M3Hooks;
  }
}

// --------------------------------------------------------------- helpers ----

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, html: string, title?: string): HTMLButtonElement {
  const b = el('button', cls);
  b.type = 'button';
  b.innerHTML = html;
  if (title) {
    b.title = title;
    if (!b.textContent?.trim()) b.setAttribute('aria-label', title);
  }
  return b;
}

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));

function slug(s: string): string {
  return (
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'vista'
  );
}

function fmtCm(v: number): string {
  return (Math.round(v * 10) / 10).toString().replace('.', ',');
}

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return 1;
  const n = parseInt(m[1], 16);
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

function isTyping(t: EventTarget | null): boolean {
  const e = t as HTMLElement | null;
  if (!e || !e.tagName) return false;
  if (e.tagName === 'INPUT') {
    const type = (e as HTMLInputElement).type;
    return type !== 'range' && type !== 'checkbox' && type !== 'radio' && type !== 'file';
  }
  return e.tagName === 'TEXTAREA' || e.tagName === 'SELECT' || e.isContentEditable;
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// Distancia focal equivalente (sensor de 24 mm de alto) ↔ fov vertical.
const focalToFov = (mm: number): number => (2 * Math.atan(12 / mm) * 180) / Math.PI;
const DEFAULT_FOCAL = 38; // ≈ 35° de fov, el default del motor

const CATEGORY_LABEL: Record<ProductDef['category'], string> = {
  indumentaria: 'Indumentaria',
  hogar: 'Hogar',
  papeleria: 'Papelería',
  packaging: 'Packaging',
  dispositivos: 'Dispositivos',
  accesorios: 'Accesorios',
};
const CATEGORY_ORDER: ProductDef['category'][] = ['indumentaria', 'accesorios', 'hogar', 'papeleria', 'packaging', 'dispositivos'];

interface SizePreset {
  id: string;
  label: string;
  w: number;
  h: number;
}
const SIZE_PRESETS: SizePreset[] = [
  { id: 'ig', label: 'Instagram', w: 1080, h: 1080 },
  { id: 'ig45', label: 'Retrato 4:5', w: 1080, h: 1350 },
  { id: 'hd', label: 'Full HD', w: 1920, h: 1080 },
  { id: '4k', label: '4K', w: 3840, h: 2160 },
  { id: 'shop', label: 'Tienda', w: 2000, h: 2000 },
  { id: 'custom', label: 'A medida', w: 0, h: 0 },
];

const SHORTCUTS: Array<[string, string]> = [
  ['1 – 9', 'Cambiar de vista'],
  ['R', 'Volver a la vista'],
  ['Espacio', 'Girar automáticamente'],
  ['F', 'Pantalla completa'],
  ['Ctrl + Z', 'Deshacer'],
  ['Ctrl + Shift + Z', 'Rehacer'],
  ['Ctrl + V', 'Pegar una imagen'],
  ['Ctrl + E', 'Exportar imagen'],
  ['Supr', 'Borrar la capa seleccionada'],
  ['← ↑ ↓ →', 'Mover la capa seleccionada'],
  ['+ / −', 'Agrandar o achicar la capa'],
  ['Esc', 'Soltar la selección'],
  ['?', 'Esta ayuda'],
];

// ------------------------------------------------------------- arte demo ----
// El arte de ejemplo es una capa de imagen más del editor (así se puede mover
// y aparece en la lista de capas), reconocible por el prefijo de su id. En la
// sesión guardada su dataURL se cambia por un marcador y se regenera al
// cargar: es procedural, no tiene sentido gastar cuota de localStorage en él.

const DEMO_ID = 'm3demo-';
const DEMO_SRC = 'm3demo:';
const DEMO_CAP = 1200;
// El arte demo es procedural y caro de dibujar y codificar: cada (arte,
// tamaño) se hace una sola vez por sesión de página.
const demoCache = new Map<string, string>();
const DEMO_CACHE_MAX = 8;

const isDemoLayer = (l: ArtLayer): boolean => l.id.startsWith(DEMO_ID);

function drawDemo(art: DemoArt, w: number, h: number): string {
  const cw = Math.max(1, Math.round(w));
  const ch = Math.max(1, Math.round(h));
  const key = `${art.id}:${cw}x${ch}`;
  const hit = demoCache.get(key);
  if (hit) {
    // Se reinserta para que el descarte sea por uso reciente.
    demoCache.delete(key);
    demoCache.set(key, hit);
    return hit;
  }
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d');
  if (ctx) art.draw(ctx, cw, ch);
  const url = c.toDataURL('image/png');
  demoCache.set(key, url);
  if (demoCache.size > DEMO_CACHE_MAX) demoCache.delete(demoCache.keys().next().value as string);
  return url;
}

function demoKind(def: ProductDef, area: PrintArea): 'apparel' | 'wrap' | 'screen' | 'paper' | 'any' {
  if (/screen|pantalla/i.test(area.id)) return 'screen';
  if (/wrap|label|etiqueta/i.test(area.id)) return 'wrap';
  if (def.category === 'indumentaria') return 'apparel';
  if (def.category === 'dispositivos') return 'screen';
  if (def.category === 'papeleria') return 'paper';
  if (def.category === 'packaging') return 'wrap';
  return area.width / area.height > 1.9 ? 'wrap' : 'any';
}

// Motivos a sangre que funcionan como "la otra cara" (dorso de una tarjeta).
const DEMO_SECOND = ['mesh-orbita', 'patron-memphis', 'ondas'];

function makeDemoLayer(def: ProductDef, area: PrintArea, tone: 'light' | 'dark', avoid?: Set<string>): ImageLayer {
  let art = pickDemoArt({ aspect: area.width / area.height, tone, kind: demoKind(def, area) });
  if (avoid?.has(art.id)) {
    const other = DEMO_SECOND.map((id) => DEMO_ARTS.find((d) => d.id === id)).find((d) => d && !avoid.has(d.id));
    if (other) art = other;
  }
  const k = Math.min(1, DEMO_CAP / Math.max(area.width, area.height));
  const nw = Math.round(area.width * k);
  const nh = Math.round(area.height * k);
  // Un estampado a sangre cubre la zona; un motivo suelto respira un poco.
  const fill = art.fullBleed ? 1 : 0.86;
  return {
    id: DEMO_ID + art.id,
    name: `Ejemplo · ${art.name}`,
    type: 'image',
    src: drawDemo(art, nw, nh),
    nw,
    nh,
    x: area.width / 2,
    y: area.height / 2,
    w: area.width * fill,
    h: area.height * fill,
    rotation: 0,
    opacity: 1,
    blend: 'normal',
    flipH: false,
    flipV: false,
    locked: false,
    hidden: false,
    lockAspect: true,
    removeBg: false,
    bgColor: '#FFFFFF',
    bgTolerance: 0.18,
    tile: false,
    tileGap: 0,
  };
}

function asArea(v: unknown): ArtAreaData | null {
  const a = v as ArtAreaData | null;
  return a && typeof a === 'object' && Array.isArray(a.layers) ? a : null;
}

function areaHasContent(v: unknown): boolean {
  const a = asArea(v);
  return !!a && (a.bgOn || a.layers.length > 0);
}

/** Estado → lo que va a localStorage (sin los píxeles del arte demo). */
function packArt(state: Record<string, ArtAreaState>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, raw] of Object.entries(state)) {
    const a = asArea(raw);
    if (!a) continue;
    out[id] = {
      ...a,
      layers: a.layers.map((l) => (l.type === 'image' && isDemoLayer(l) ? { ...l, src: DEMO_SRC + l.id.slice(DEMO_ID.length) } : l)),
    };
  }
  return out;
}

/** Inverso de `packArt`: vuelve a dibujar el arte demo. */
function unpackArt(saved: Record<string, unknown>): Record<string, ArtAreaState> {
  const out: Record<string, ArtAreaState> = {};
  for (const [id, raw] of Object.entries(saved)) {
    const a = asArea(raw);
    if (!a) continue;
    const layers: ArtLayer[] = [];
    for (const l of a.layers) {
      if (l && l.type === 'image' && typeof l.src === 'string' && l.src.startsWith(DEMO_SRC)) {
        const art = DEMO_ARTS.find((d) => d.id === l.src.slice(DEMO_SRC.length));
        if (!art) continue;
        // Proporcional: una sesión vieja puede traer un tamaño mayor al tope.
        const nw = clamp(Number(l.nw) || 1024, 16, 4096);
        const nh = clamp(Number(l.nh) || 1024, 16, 4096);
        const k = Math.min(1, DEMO_CAP / Math.max(nw, nh));
        layers.push({ ...l, src: drawDemo(art, nw * k, nh * k) });
      } else if (l) {
        layers.push(l);
      }
    }
    out[id] = { ...a, layers };
  }
  return out;
}

/** Huella del arte sin los píxeles, para saber si el usuario lo tocó. */
const artSig = (state: Record<string, ArtAreaState>): string =>
  JSON.stringify(state, (k, v: unknown) => (k === 'src' && typeof v === 'string' ? v.length : v));

// Mismo criterio que el editor: caja rotada de la capa.
function layerHit(l: ArtLayer, px: number, py: number): boolean {
  const dx = px - l.x;
  const dy = py - l.y;
  const c = Math.cos(l.rotation);
  const s = Math.sin(l.rotation);
  return Math.abs(dx * c + dy * s) <= l.w / 2 && Math.abs(-dx * s + dy * c) <= l.h / 2;
}

// --------------------------------------------------------- motor ausente ----

/** Motor nulo para cuando no hay WebGL: la app sigue sirviendo como editor
 *  2D (y para exportar el diseño) sin llenar el código de `if (studio)`. */
function nullStudio(): Studio {
  const no = (): Promise<never> => Promise.reject(new Error('Este navegador no tiene WebGL: no se puede renderizar el mockup 3D.'));
  const noop = (): void => {};
  return {
    canvas: document.createElement('canvas'),
    scenes: [],
    setProduct: noop,
    setOption: noop,
    invalidateArt: noop,
    setScene: noop,
    setBackdrop: noop,
    setShadowStrength: noop,
    setFloorReflection: noop,
    setExposure: noop,
    setLightAngle: noop,
    setView: noop,
    resetView: noop,
    setAutoRotate: noop,
    setFov: noop,
    pickArt: () => null,
    setOrbitEnabled: noop,
    renderToBlob: no,
    recordTurntable: no,
    onFrame: null,
    resize: noop,
    dispose: noop,
  };
}

// ------------------------------------------------------------------ app ----

export function mountMockup3d(app: HTMLElement): () => void {
  // "Empezar de cero" desmonta y vuelve a montar: es la forma más segura de
  // garantizar que no quede estado viejo en ningún rincón.
  let stop: () => void = () => {};
  const restart = (): void => {
    stop(); // guarda la sesión al salir…
    clearSession(); // …y recién ahí se borra
    stop = start(app, restart);
  };
  stop = start(app, restart);
  return () => stop();
}

function start(app: HTMLElement, restart: () => void): () => void {
  const disposers: Array<() => void> = [];
  const on = <T extends EventTarget>(t: T, type: string, fn: (ev: never) => void, opts?: AddEventListenerOptions | boolean): void => {
    t.addEventListener(type, fn as EventListener, opts);
    disposers.push(() => t.removeEventListener(type, fn as EventListener, opts));
  };
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number): number => {
    const id = window.setTimeout(() => {
      timers.delete(id);
      if (!dead) fn();
    }, ms);
    timers.add(id);
    return id;
  };
  let dead = false;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const isMobile = (): boolean => window.matchMedia?.('(max-width: 760px)').matches ?? false;

  const restored = loadSession();
  const session: Session = restored ?? defaultSession();

  // ---------------------------------------------------------------- DOM ----
  window.__mk3dReady = false;
  app.innerHTML = '';
  const root = el('div', 'tool-m3');
  root.innerHTML = `
    <header class="m3-topbar">
      <div class="m3-top-left">
        <a class="back-link m3-back" href="#/" title="Volver al inicio">← <span>Inicio</span></a>
        <h1 class="m3-title"><span>Estudio de </span>Mockups <em>3D</em></h1>
        <nav class="mk-switch" aria-label="Modo del generador de mockups">
          <a href="#/mockup" class="is-active" aria-current="page" title="Productos 3D listos para vestir con tu diseño"><span class="mk-long">Estudio 3D</span><span class="mk-short">3D</span></a>
          <a href="#/mockup-foto" title="Diseñá sobre la foto de tu propia prenda"><span class="mk-long">Desde una foto</span><span class="mk-short">Foto</span></a>
        </nav>
      </div>
      <div class="m3-top-actions">
        <button type="button" class="m3-iconbtn" data-act="help" title="Atajos de teclado (?)" aria-label="Atajos de teclado">${icon('help')}</button>
        <button type="button" class="m3-iconbtn" data-act="restart" title="Empezar de cero" aria-label="Empezar de cero">${icon('restart')}</button>
        <button type="button" class="m3-btn m3-upload" data-act="upload" data-job title="Subí tu diseño (PNG, JPG, SVG o WebP). También podés arrastrarlo o pegarlo.">${icon('upload')}<span>Subí tu diseño</span></button>
        <button type="button" class="m3-btn m3-primary" data-act="export" data-job title="Exportar la imagen del mockup (Ctrl+E)">${icon('download')}<span>Exportar</span></button>
      </div>
    </header>
    <div class="m3-body">
      <aside class="m3-gallery" aria-label="Productos">
        <div class="m3-gal-head">
          <h2>Productos</h2>
          <button type="button" class="m3-iconbtn m3-gal-toggle" data-act="gallery" title="Achicar / expandir la galería" aria-label="Achicar o expandir la galería">${icon('chevron', 16)}</button>
        </div>
        <div class="m3-gal-list"></div>
      </aside>
      <main class="m3-main">
        <div class="m3-work" data-mode="3d">
          <section class="m3-viewer" aria-label="Vista 3D del producto">
            <div class="m3-viewer-host"></div>
            <div class="m3-hud m3-hud-tl">
              <strong class="m3-hud-name"></strong>
              <span class="m3-hud-meter" title="Medida de la zona imprimible activa">${icon('ruler', 13)}<span></span></span>
            </div>
            <div class="m3-hud m3-hud-views" role="toolbar" aria-label="Vistas del producto"></div>
            <div class="m3-hud m3-hud-tools" role="toolbar" aria-label="Cámara">
              <button type="button" class="m3-hbtn" data-act="spin" title="Girar automáticamente (Espacio)" aria-label="Girar automáticamente" aria-pressed="false">${icon('spin')}</button>
              <button type="button" class="m3-hbtn" data-act="reset" title="Volver a la vista (R)" aria-label="Volver a la vista">${icon('target')}</button>
              <button type="button" class="m3-hbtn" data-act="full" title="Pantalla completa (F)" aria-label="Pantalla completa">${icon('expand')}</button>
            </div>
            <p class="m3-tip">${icon('hand', 15)}<span>Arrastrá el diseño para ubicarlo · arrastrá el fondo para girar</span></p>
            <div class="m3-hud m3-selbar" role="toolbar" aria-label="Capa seleccionada" hidden>
              <span class="m3-selbar-name"></span>
              <span class="m3-selbar-sep"></span>
              <button type="button" class="m3-hbtn" data-sel="shrink" title="Achicar (−)" aria-label="Achicar">${icon('minus')}</button>
              <button type="button" class="m3-hbtn" data-sel="grow" title="Agrandar (+)" aria-label="Agrandar">${icon('plus')}</button>
              <button type="button" class="m3-hbtn" data-sel="rotateLeft" title="Girar 15° a la izquierda" aria-label="Girar a la izquierda">${icon('rotl')}</button>
              <button type="button" class="m3-hbtn" data-sel="rotateRight" title="Girar 15° a la derecha" aria-label="Girar a la derecha">${icon('rotr')}</button>
              <span class="m3-selbar-sep"></span>
              <button type="button" class="m3-hbtn" data-sel="center" title="Centrar en la zona" aria-label="Centrar en la zona">${icon('center')}</button>
              <button type="button" class="m3-hbtn" data-sel="contain" title="Ajustar al tamaño de la zona" aria-label="Ajustar al tamaño de la zona">${icon('fit')}</button>
              <button type="button" class="m3-hbtn m3-selbar-extra" data-sel="duplicate" title="Duplicar" aria-label="Duplicar">${icon('copy')}</button>
              <button type="button" class="m3-hbtn m3-selbar-del" data-sel="remove" title="Borrar la capa (Supr)" aria-label="Borrar la capa">${icon('trash')}</button>
              <span class="m3-selbar-sep"></span>
              <button type="button" class="m3-hbtn" data-sel="deselect" title="Soltar la selección (Esc)" aria-label="Soltar la selección">${icon('close')}</button>
            </div>
            <div class="m3-busy" hidden><span class="m3-spinner"></span><span class="m3-busy-text">Armando el producto…</span></div>
            <div class="m3-lost" role="alert" hidden>
              <span class="m3-spinner"></span>
              <strong>Se perdió la vista 3D</strong>
              <span class="m3-lost-text"></span>
              <button type="button" class="m3-btn m3-primary" data-act="reload" hidden>Recargar la página</button>
            </div>
            <div class="m3-nogl" hidden>
              <strong>Tu navegador no tiene WebGL disponible</strong>
              <span>La vista 3D necesita aceleración gráfica. Probá activar la aceleración por hardware o usar otro navegador. Mientras tanto podés armar tu diseño en el editor 2D y exportarlo.</span>
            </div>
          </section>
          <section class="m3-editor" aria-label="Editor del diseño"></section>
          <div class="m3-modes" role="tablist" aria-label="Modo de trabajo">
            <button type="button" class="m3-mode" data-mode="3d" role="tab" title="Ver el producto en 3D">${icon('cube', 16)}<span>3D</span></button>
            <button type="button" class="m3-mode m3-mode-split" data-mode="split" role="tab" title="3D y editor lado a lado">${icon('split', 16)}<span>Dividido</span></button>
            <button type="button" class="m3-mode" data-mode="2d" role="tab" title="Editar el diseño en plano">${icon('brush', 16)}<span>Editor</span></button>
          </div>
          <div class="m3-toast" role="status" aria-live="polite" hidden></div>
        </div>
      </main>
      <aside class="m3-panel">
        <div class="m3-tabs" role="tablist" aria-label="Secciones del panel">
          <span class="m3-sheet-grip" aria-hidden="true"></span>
          <button type="button" class="m3-tab" data-tab="design" role="tab" id="m3-tab-design" aria-controls="m3-pane-design">${icon('brush')}<span>Diseño</span></button>
          <button type="button" class="m3-tab" data-tab="product" role="tab" id="m3-tab-product" aria-controls="m3-pane-product">${icon('box')}<span>Producto</span></button>
          <button type="button" class="m3-tab" data-tab="scene" role="tab" id="m3-tab-scene" aria-controls="m3-pane-scene">${icon('sun')}<span>Escena</span></button>
          <button type="button" class="m3-tab" data-tab="export" role="tab" id="m3-tab-export" aria-controls="m3-pane-export">${icon('download')}<span>Exportar</span></button>
          <button type="button" class="m3-sheet-toggle" data-act="sheet" title="Agrandar / achicar el panel" aria-label="Agrandar o achicar el panel">${icon('sheet', 16)}</button>
        </div>
        <div class="m3-panes">
          <div class="m3-pane" data-pane="design" role="tabpanel" id="m3-pane-design" aria-labelledby="m3-tab-design">
            <p class="m3-savewarn" role="status" hidden>${icon('warn', 16)}<span></span></p>
            <div class="m3-cta">
              <div class="m3-cta-text">
                <strong>Estás viendo un diseño de ejemplo</strong>
                <span>Subí el tuyo y lo ves al instante sobre el producto. También podés arrastrarlo a cualquier parte o pegarlo con Ctrl+V.</span>
              </div>
              <button type="button" class="m3-btn m3-primary m3-cta-btn" data-act="upload">${icon('upload')}<span>Subí tu diseño</span></button>
            </div>
            <div class="m3-editor-panel"></div>
          </div>
          <div class="m3-pane" data-pane="product" role="tabpanel" id="m3-pane-product" aria-labelledby="m3-tab-product"></div>
          <div class="m3-pane" data-pane="scene" role="tabpanel" id="m3-pane-scene" aria-labelledby="m3-tab-scene"></div>
          <div class="m3-pane" data-pane="export" role="tabpanel" id="m3-pane-export" aria-labelledby="m3-tab-export"></div>
        </div>
      </aside>
    </div>
    <div class="m3-drop" hidden><div>${icon('upload', 34)}<strong>Soltá tu diseño</strong><span>Se aplica directo sobre el producto</span></div></div>
    <div class="m3-modal" hidden>
      <div class="m3-modal-card" role="dialog" aria-modal="true" aria-label="Atajos de teclado">
        <header><h2>Atajos de teclado</h2><button type="button" class="m3-iconbtn" data-act="help-close" title="Cerrar" aria-label="Cerrar">${icon('close')}</button></header>
        <dl class="m3-keys">${SHORTCUTS.map(([k, d]) => `<div><dt>${k.split(' + ').map((p) => `<kbd>${p}</kbd>`).join('<i>+</i>')}</dt><dd>${d}</dd></div>`).join('')}</dl>
        <p class="m3-modal-foot">En la vista 3D: arrastrá para girar, rueda o pellizco para acercar, clic derecho para desplazar y doble clic para volver a la vista.</p>
      </div>
    </div>
    <div class="m3-modal m3-confirm" hidden>
      <div class="m3-modal-card m3-confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="m3-confirm-title" aria-describedby="m3-confirm-text">
        <span class="m3-confirm-icon">${icon('warn', 22)}</span>
        <h2 id="m3-confirm-title"></h2>
        <p id="m3-confirm-text"></p>
        <div class="m3-confirm-actions">
          <button type="button" class="m3-btn" data-confirm="no">Cancelar</button>
          <button type="button" class="m3-btn m3-danger" data-confirm="yes"></button>
        </div>
      </div>
    </div>
    <input type="file" class="m3-file" accept="image/png,image/jpeg,image/svg+xml,image/webp,image/gif" multiple hidden />
  `;
  app.appendChild(root);

  const q = <T extends HTMLElement>(sel: string): T => root.querySelector<T>(sel)!;
  const work = q<HTMLElement>('.m3-work');
  const viewer = q<HTMLElement>('.m3-viewer');
  const viewerHost = q<HTMLElement>('.m3-viewer-host');
  const editorStage = q<HTMLElement>('.m3-editor');
  const editorPanel = q<HTMLElement>('.m3-editor-panel');
  const galleryEl = q<HTMLElement>('.m3-gallery');
  const galList = q<HTMLElement>('.m3-gal-list');
  const viewsEl = q<HTMLElement>('.m3-hud-views');
  const hudName = q<HTMLElement>('.m3-hud-name');
  const hudMeter = q<HTMLElement>('.m3-hud-meter span');
  const busyEl = q<HTMLElement>('.m3-busy');
  const toastEl = q<HTMLElement>('.m3-toast');
  const dropEl = q<HTMLElement>('.m3-drop');
  const modalEl = q<HTMLElement>('.m3-modal');
  const confirmEl = q<HTMLElement>('.m3-confirm');
  const selBar = q<HTMLElement>('.m3-selbar');
  const selName = q<HTMLElement>('.m3-selbar-name');
  const fileInput = q<HTMLInputElement>('.m3-file');
  const ctaEl = q<HTMLElement>('.m3-cta');
  const tipEl = q<HTMLElement>('.m3-tip');
  const saveWarnEl = q<HTMLElement>('.m3-savewarn');
  const lostEl = q<HTMLElement>('.m3-lost');
  const tabsEl = q<HTMLElement>('.m3-tabs');
  const modesEl = q<HTMLElement>('.m3-modes');
  const spinBtn = q<HTMLButtonElement>('[data-act="spin"]');
  const fullBtn = q<HTMLButtonElement>('[data-act="full"]');
  const panes: Record<TabId, HTMLElement> = {
    design: q('[data-pane="design"]'),
    product: q('[data-pane="product"]'),
    scene: q('[data-pane="scene"]'),
    export: q('[data-pane="export"]'),
  };

  // -------------------------------------------------------------- motor ----
  let studio: Studio;
  let webgl = true;
  try {
    studio = createStudio({ host: viewerHost });
  } catch (err) {
    console.warn('[mockup3d] no se pudo crear el motor 3D', err);
    webgl = false;
    studio = nullStudio();
    viewerHost.replaceChildren(); // el canvas a medio crear, si quedó
    q<HTMLElement>('.m3-nogl').hidden = false;
    root.classList.add('is-nogl');
    session.mode = '2d';
  }

  // ------------------------------------------------------------- estado ----
  let def: ProductDef = PRODUCTS[0];
  let options: Record<string, OptionValue> = {};
  let areas: PrintArea[] = [];
  let artCache: Record<string, ArtAreaState> = {};
  /** Arte de zonas que el producto actual no tiene (el dorso de la remera
   *  mientras mirás una taza): vuelve cuando un producto tiene esa zona. */
  const stash: Record<string, ArtAreaState> = {};
  /** De dónde salió el arte que se ve: el último producto donde el usuario lo
   *  editó. Adaptar de zona en zona achica y recentra (pierde), así que al
   *  pasear por la galería sin tocar nada siempre se parte de este original,
   *  y volver al producto de origen lo recupera intacto. */
  let artSource: { defId: string; areas: PrintArea[]; art: Record<string, ArtAreaState> } | null = null;
  let mountSig = '';
  let viewId: string | null = null; // null = el usuario orbitó a mano
  let lastViewId = '';
  let autoRotate = false;
  let mountSeq = 0;
  let saveTimer = 0;
  let quotaWarned = false;
  /** Hasta que el primer montaje no cargó el arte restaurado, el editor está
   *  vacío: guardar en esa ventana pisaría la sesión con nada. */
  let hydrated = false;
  /** Hay un producto a medio montar: lo que depende de él no se toca. */
  let mounting = false;
  let artChanges = 0;
  let frames = 0;
  let lastFrame = 0;
  let stripPending = false;
  let demoTone: 'light' | 'dark' = 'light';
  const productPickers: Array<{ destroy: () => void }> = [];
  const scenePickers: Array<{ destroy: () => void }> = [];

  // -------------------------------------------------------------- toast ----
  let toastTimer = 0;
  function toast(msg: string, kind: 'ok' | 'error' | 'info' = 'info'): void {
    toastEl.textContent = msg;
    toastEl.dataset.kind = kind;
    toastEl.hidden = false;
    // Reinicia la animación de entrada aunque ya hubiera un mensaje.
    toastEl.classList.remove('is-in');
    void toastEl.offsetWidth;
    toastEl.classList.add('is-in');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = later(() => {
      toastEl.classList.remove('is-in');
      toastTimer = later(() => (toastEl.hidden = true), 220);
    }, kind === 'error' ? 5200 : 3200);
  }

  function humanError(err: unknown): string {
    const m = err instanceof Error ? err.message : String(err);
    return /[a-záéíóú]/i.test(m) && m.length < 140 ? m : 'Algo salió mal. Probá de nuevo.';
  }

  // ------------------------------------------------------------- editor ----
  const editor = createArtEditor({
    stageHost: editorStage,
    panelHost: editorPanel,
    onChange: (areaId) => {
      artChanges++;
      if (areaId === guideArea) paintZoneGuide(areaId);
      studio.invalidateArt(areaId);
    },
    onCommit: () => {
      artCache = editor.serialize();
      // Una capa nueva en una zona que la cámara no muestra "no aparece".
      const n = asArea(artCache[editor.activeArea])?.layers.length ?? 0;
      if (n > activeLayerCount && hydrated && !mounting) focusArea(editor.activeArea);
      activeLayerCount = n;
      syncDemoUi();
      checkDemoReplaced();
      scheduleSave();
      touchPreview();
    },
    onAreaChange: (areaId) => {
      updateMeter();
      focusArea(areaId);
    },
  });

  const editorVisible = (): boolean => editorStage.getClientRects().length > 0;
  let activeLayerCount = 0;

  // ------------------------------------------- guía de la zona al arrastrar ----
  /** Zona cuyo límite se está mostrando sobre el modelo (mientras se arrastra
   *  una capa en 3D). Se pinta sobre el lienzo de arte ya renderizado, justo
   *  antes de subirlo como textura. Los píxeles que tapa se guardan en dos
   *  tiras para devolverlos al soltar, sin pedirle nada al editor (un
   *  redibujo forzado ensuciaría el historial). */
  let guideArea: string | null = null;
  let guideSaved: { areaId: string; t: number; rows: HTMLCanvasElement; cols: HTMLCanvasElement } | null = null;

  function paintZoneGuide(areaId: string): void {
    const cv = editor.canvases[areaId];
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    const W = cv.width;
    const H = cv.height;
    // Grosor en texels: sobre el modelo quedan unos 2–3 px de pantalla.
    const t = Math.max(6, Math.round(Math.max(W, H) / 150));
    const d = t * 4;
    if (!guideSaved || guideSaved.areaId !== areaId || guideSaved.rows.width !== W || guideSaved.cols.height !== H) {
      const rows = document.createElement('canvas');
      rows.width = W;
      rows.height = t * 2;
      const cols = document.createElement('canvas');
      cols.width = t * 2;
      cols.height = H;
      guideSaved = { areaId, t, rows, cols };
    }
    const rc = guideSaved.rows.getContext('2d');
    const cc = guideSaved.cols.getContext('2d');
    if (!rc || !cc) {
      guideSaved = null;
      return;
    }
    rc.clearRect(0, 0, W, t * 2);
    rc.drawImage(cv, 0, 0, W, t, 0, 0, W, t);
    rc.drawImage(cv, 0, H - t, W, t, 0, t, W, t);
    cc.clearRect(0, 0, t * 2, H);
    cc.drawImage(cv, 0, 0, t, H, 0, 0, t, H);
    cc.drawImage(cv, W - t, 0, t, H, t, 0, t, H);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = t;
    ctx.setLineDash([d, d]);
    // Tramos alternados oscuro / claro: se lee sobre cualquier color.
    ctx.strokeStyle = 'rgba(8, 12, 10, 0.8)';
    ctx.lineDashOffset = d;
    ctx.strokeRect(t / 2, t / 2, W - t, H - t);
    ctx.strokeStyle = '#22d3ee';
    ctx.lineDashOffset = 0;
    ctx.strokeRect(t / 2, t / 2, W - t, H - t);
    ctx.restore();
  }

  /** Saca la guía: devuelve al lienzo los píxeles guardados. */
  function clearZoneGuide(): void {
    guideArea = null;
    const g = guideSaved;
    guideSaved = null;
    if (!g) return;
    const cv = editor.canvases[g.areaId];
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx || cv.width !== g.rows.width || cv.height !== g.cols.height) return;
    const { t } = g;
    const W = cv.width;
    const H = cv.height;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'copy';
    const put = (src: HTMLCanvasElement, sx: number, sy: number, w: number, h: number, dx: number, dy: number): void => {
      // 'copy' sólo dentro del recorte: reemplaza esos píxeles (alfa incluido).
      ctx.save();
      ctx.beginPath();
      ctx.rect(dx, dy, w, h);
      ctx.clip();
      ctx.drawImage(src, sx, sy, w, h, dx, dy, w, h);
      ctx.restore();
    };
    put(g.cols, 0, 0, t, H, 0, 0);
    put(g.cols, t, 0, t, H, W - t, 0);
    put(g.rows, 0, 0, W, t, 0, 0);
    put(g.rows, 0, t, W, t, 0, H - t);
    ctx.restore();
    studio.invalidateArt(g.areaId);
  }

  // ---------------------------------------------- la cámara sigue a la zona ----
  /** Cuánto de esa zona muestra la cámara actual (rayos sobre una grilla). */
  function areaShown(areaId: string): number {
    const r = studio.canvas.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return 0;
    let n = 0;
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        const hit = studio.pickArt(r.left + r.width * (0.18 + 0.16 * i), r.top + r.height * (0.18 + 0.16 * j));
        if (hit?.areaId === areaId) n++;
      }
    }
    return n;
  }

  /** Si la zona activa no se ve desde donde está la cámara, va a una vista
   *  que la muestre: editar la espalda mirando el frente es editar a ciegas. */
  function focusArea(areaId: string): void {
    const a = areas.find((x) => x.id === areaId);
    if (!a || !webgl || job || ctxLost || viewer.getClientRects().length === 0) return;
    if (areaShown(areaId) > 0) return;
    const views = def.views;
    let target = views.find((v) => v.id === areaId) ?? views.find((v) => slug(v.label) === slug(a.label));
    if (!target) {
      // Sin vista con ese nombre: se prueban todas (sin dibujar) y gana la
      // que más zona muestra.
      let best = 0;
      for (const v of views) {
        studio.setView(v.id, false);
        const n = areaShown(areaId);
        if (n > best) {
          best = n;
          target = v;
        }
      }
      if (!target) {
        if (viewId) studio.setView(viewId, false);
        return;
      }
      if (viewId) studio.setView(viewId, false); // para animar desde donde estaba
      else {
        // Cámara libre: la pose original no se puede recuperar, va directo.
        viewId = lastViewId = target.id;
        studio.setView(target.id, false);
        syncViews();
        return;
      }
    }
    if (target.id === viewId) return;
    if (autoRotate) setAutoRotate(false);
    goView(target.id);
  }

  /** Barra flotante sobre el 3D con las acciones de la capa elegida. Con el
   *  lienzo 2D a la vista no hace falta: ahí están las manijas del editor. */
  function syncSelBar(): void {
    const selNow = webgl && !editorVisible() ? editor.selection() : null;
    selBar.hidden = !selNow;
    work.classList.toggle('has-selbar', !!selNow);
    if (!selNow) return;
    selName.textContent = selNow.name;
    selName.title = selNow.name;
    for (const b of selBar.querySelectorAll<HTMLButtonElement>('[data-sel]')) {
      const act = b.dataset.sel;
      b.disabled = selNow.locked && act !== 'deselect' && act !== 'duplicate';
    }
    hideTip();
  }
  editor.onSelection = syncSelBar;
  on(selBar, 'click', (ev: MouseEvent) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-sel]');
    if (b) editor.actOnSelection(b.dataset.sel as SelectionAction);
  });

  function layersOf(state: Record<string, ArtAreaState>): ArtLayer[] {
    return Object.values(state).flatMap((a) => asArea(a)?.layers ?? []);
  }

  /** El arte es sólo nuestro ejemplo (el usuario todavía no puso nada suyo). */
  function isPureDemo(state: Record<string, ArtAreaState> = artCache): boolean {
    const all = layersOf(state);
    return all.length > 0 && all.every(isDemoLayer) && !Object.values(state).some((a) => asArea(a)?.bgOn);
  }

  function syncDemoUi(): void {
    const demo = isPureDemo();
    ctaEl.hidden = !demo;
    root.classList.toggle('is-demo', demo);
  }

  function primaryColor(): string | null {
    const o = def.options.find((x) => x.type === 'color');
    return o ? String(options[o.id] ?? o.default) : null;
  }

  function toneNow(): 'light' | 'dark' {
    const c = primaryColor();
    return c && luminance(c) < 0.2 ? 'dark' : 'light';
  }

  function demoState(): Record<string, ArtAreaState> {
    demoTone = toneNow();
    // En papelería se ven las dos caras a la vez (la tarjeta suelta del
    // primer plano muestra el dorso): ahí va un ejemplo por zona.
    const targets = def.category === 'papeleria' ? areas : areas.slice(0, 1);
    const out: Record<string, ArtAreaState> = {};
    const used = new Set<string>();
    for (const a of targets) {
      const layer = makeDemoLayer(def, a, demoTone, used);
      used.add(layer.id.slice(DEMO_ID.length));
      const data: ArtAreaData = { v: 1, w: a.width, h: a.height, bgOn: false, bgColor: '#FFFFFF', layers: [layer] };
      out[a.id] = data;
    }
    return out;
  }

  function withoutDemo(state: Record<string, ArtAreaState>): Record<string, ArtAreaState> {
    const out: Record<string, ArtAreaState> = {};
    for (const [id, raw] of Object.entries(state)) {
      const a = asArea(raw);
      if (a) out[id] = { ...a, layers: a.layers.filter((l) => !isDemoLayer(l)) };
    }
    return out;
  }

  function setArt(state: Record<string, ArtAreaState>): void {
    const active = editor.activeArea;
    editor.setAreas(areas, state);
    if (areas.some((a) => a.id === active)) editor.setActiveArea(active);
    artCache = editor.serialize();
    activeLayerCount = asArea(artCache[editor.activeArea])?.layers.length ?? 0;
    syncDemoUi();
    updateMeter();
  }

  /** Apenas aparece una imagen del usuario, el ejemplo se va solo. Cubre
   *  también los caminos internos del editor (su botón, soltar, pegar). */
  function checkDemoReplaced(): void {
    if (stripPending) return;
    const all = layersOf(artCache);
    if (!all.some(isDemoLayer) || !all.some((l) => l.type === 'image' && !isDemoLayer(l))) return;
    stripPending = true;
    later(() => {
      stripPending = false;
      setArt(withoutDemo(editor.serialize()));
      scheduleSave();
    }, 0);
  }

  // ------------------------------------------------------------ guardado ----
  function scheduleSave(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = later(flushSave, 500);
  }

  function flushSave(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = 0;
    if (!hydrated) return;
    session.productId = def.id;
    session.options[def.id] = { ...options };
    session.art = packArt(editor.serialize());
    setUnsaved(saveSession(session));
  }

  /** Aviso fijo mientras el diseño no esté guardado (el toast sale una vez). */
  function setUnsaved(res: 'ok' | 'no-art' | 'failed'): void {
    saveWarnEl.hidden = res === 'ok';
    if (res === 'ok') {
      quotaWarned = false;
      return;
    }
    q<HTMLElement>('.m3-savewarn span').textContent =
      res === 'no-art'
        ? 'Tu diseño no se está guardando en este navegador (no hay espacio). Exportalo antes de cerrar la pestaña.'
        : 'Este navegador no deja guardar la sesión. Exportá tu trabajo antes de cerrar la pestaña.';
    if (quotaWarned) return;
    quotaWarned = true;
    toast(res === 'no-art' ? 'El diseño no entra en el almacenamiento de este navegador: exportalo antes de cerrar.' : 'No se pudo guardar la sesión en este navegador.', 'error');
  }

  // Cuando las imágenes terminan de escribirse en IndexedDB se guarda de
  // nuevo: la sesión pasa a llevar sólo referencias (o avisa si no entraron).
  imageStore.onSettled = (ok) => {
    if (dead) return;
    if (ok) scheduleSave();
    else setUnsaved('no-art');
  };

  // ------------------------------------------------------------ producto ----
  function cleanOptions(d: ProductDef, saved: Record<string, OptionValue> | undefined): Record<string, OptionValue> {
    const out: Record<string, OptionValue> = {};
    for (const o of d.options) {
      const v = saved?.[o.id];
      if (o.type === 'color' && typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) out[o.id] = v;
      else if (o.type === 'select' && typeof v === 'string' && o.choices.some((c) => c.value === v)) out[o.id] = v;
      else if (o.type === 'range' && typeof v === 'number') out[o.id] = clamp(v, o.min, o.max);
      else if (o.type === 'toggle' && typeof v === 'boolean') out[o.id] = v;
    }
    return defaultOptions(d, out);
  }

  /** Copias propias de las zonas: `rebuildAreas` las actualiza en el lugar y
   *  no debe tocar los objetos del producto. */
  const ownAreas = (d: ProductDef, o: Record<string, OptionValue>): PrintArea[] => resolvePrintAreas(d, o).map((a) => ({ ...a }));

  function viewsNow(): CameraView[] {
    try {
      return def.viewsFor?.(options) ?? def.views;
    } catch {
      return def.views;
    }
  }

  /** Lleva el arte de un producto a las zonas de otro. Una zona se empareja
   *  por id sólo si cumple el mismo papel (misma posición: `front` principal
   *  de la remera no es el `front` secundario de la caja); el resto va en
   *  orden, la principal a la principal. Lo que no entra queda guardado. */
  function remapArt(prev: Record<string, ArtAreaState>, prevAreas: PrintArea[], next: PrintArea[]): Record<string, ArtAreaState> {
    const out: Record<string, ArtAreaState> = {};
    // Lo guardado de estas mismas zonas quedó viejo: manda el origen.
    for (const a of prevAreas) delete stash[a.id];
    const left = prevAreas.map((a) => a.id).filter((id) => areaHasContent(prev[id]));
    next.forEach((a, i) => {
      if (prevAreas[i]?.id === a.id && left.includes(a.id)) {
        out[a.id] = prev[a.id];
        left.splice(left.indexOf(a.id), 1);
      }
    });
    next.forEach((a, i) => {
      if (out[a.id]) return;
      // La zona principal nunca queda vacía si hay arte para llevar.
      if (i === 0 && left.length) {
        out[a.id] = prev[left.shift()!];
      } else if (areaHasContent(stash[a.id])) {
        out[a.id] = stash[a.id];
        delete stash[a.id];
      } else if (left.length) {
        out[a.id] = prev[left.shift()!];
      }
    });
    for (const id of left) stash[id] = prev[id];
    return out;
  }

  function setBusy(on: boolean, text = 'Armando el producto…'): void {
    busyEl.hidden = !on;
    q<HTMLElement>('.m3-busy-text').textContent = text;
  }

  function buildProduct(): void {
    studio.setProduct(def, options, editor.canvases);
    if (session.focal !== null) studio.setFov(focalToFov(session.focal));
  }

  function entrance(angle: number): void {
    const v = viewsNow()[0];
    if (!v) return;
    viewId = lastViewId = v.id;
    syncViews();
    if (reducedMotion || !webgl) {
      studio.setView(v.id, false);
      return;
    }
    // Arranca girada y un poco más lejos, y entra orbitando hasta la vista.
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const ox = (v.position[0] - v.target[0]) * 1.16;
    const oy = (v.position[1] - v.target[1]) * 1.16;
    const oz = (v.position[2] - v.target[2]) * 1.16;
    const from: CameraView = { ...v, position: [v.target[0] + ox * c + oz * s, v.target[1] + oy, v.target[2] - ox * s + oz * c] };
    studio.setView(from, false);
    requestAnimationFrame(() => {
      if (!dead && viewId === v.id) studio.setView(v.id, true);
    });
    touchPreview(1100); // cuando la cámara ya llegó
  }

  /** Monta un producto. `art` es el arte a usar (null = decidir: conservar el
   *  del usuario adaptado a las zonas nuevas, o un ejemplo acorde). */
  async function mountProduct(next: ProductDef, art: Record<string, ArtAreaState> | null, first = false): Promise<void> {
    if (job) return; // en medio de una exportación el producto no se cambia
    const seq = ++mountSeq;
    mounting = true;
    syncLock();
    const prevDef = def;
    const prevAreas = areas;
    const prevArt = first ? {} : editor.serialize();
    const prevOptions = options;
    if (!first) session.options[prevDef.id] = { ...options };
    setBusy(true);
    // Dos frames para que el spinner llegue a pintarse antes del trabajo pesado.
    await nextFrame();
    await nextFrame();
    if (dead || seq !== mountSeq) return;
    try {
      def = next;
      options = cleanOptions(next, session.options[next.id]);
      areas = ownAreas(next, options);
      let state = art;
      if (!state) {
        if (first || isPureDemo(prevArt) || !layersOf(prevArt).length) {
          state = demoState();
          artSource = null;
        } else {
          if (!artSource || artSig(prevArt) !== mountSig) artSource = { defId: prevDef.id, areas: prevAreas, art: prevArt };
          state = next.id === artSource.defId ? artSource.art : remapArt(artSource.art, artSource.areas, areas);
        }
      }
      editor.setAreas(areas, state);
      // Producto nuevo: se arranca en su zona principal (el editor conserva
      // la activa por id, y el `front` de otro producto puede ser secundario).
      if (next !== prevDef && areas[0]) editor.setActiveArea(areas[0].id);
      editor.setSurfaceColor(primaryColor() ?? '#f2f2ee');
      // La huella se anota ya: si otro montaje pisa a éste en las pausas de
      // abajo, tiene que ver este arte como "sin tocar por el usuario".
      artCache = editor.serialize();
      mountSig = artSig(artCache);
      // Se cede el hilo entre etapas pesadas (arte, modelo): el spinner sigue
      // vivo y la página no queda colgada en una sola tarea larga.
      await nextFrame();
      if (dead || seq !== mountSeq) return;
      buildProduct();
      await nextFrame();
      if (dead || seq !== mountSeq) return;
      hydrated = true;
    } catch (err) {
      console.error(`[mockup3d] no se pudo montar "${next.id}"`, err);
      toast(`No se pudo armar «${next.name}». Probá con otro producto.`, 'error');
      if (dead || seq !== mountSeq) return;
      if (first || prevDef === next) {
        // Si era el primer montaje, `hydrated` sigue en false: no se guarda
        // encima de la sesión que no se pudo cargar.
        setBusy(false);
        mounting = false;
        syncLock();
        return;
      }
      def = prevDef;
      options = prevOptions;
      areas = prevAreas;
      editor.setAreas(areas, prevArt);
      try {
        buildProduct();
      } catch {
        /* el anterior ya funcionó una vez; si ahora falla no hay más que hacer */
      }
    }
    artCache = editor.serialize();
    activeLayerCount = asArea(artCache[editor.activeArea])?.layers.length ?? 0;
    mountSig = artSig(artCache);
    session.productId = def.id;
    syncDemoUi();
    buildGallery();
    buildViews();
    buildProductTab();
    updateMeter();
    hudName.textContent = def.name;
    entrance(first ? -0.7 : -0.38);
    setBusy(false);
    mounting = false;
    syncLock();
    scheduleSave();
    touchPreview();
  }

  /** Una opción cambió las zonas imprimibles: se rearman lienzos y producto. */
  function rebuildAreas(): void {
    const nextAreas = ownAreas(def, options);
    const same =
      nextAreas.length === areas.length &&
      nextAreas.every((n, i) => {
        const a = areas[i];
        return a.id === n.id && a.width === n.width && a.height === n.height && a.physicalCm.w === n.physicalCm.w && a.physicalCm.h === n.physicalCm.h;
      });
    if (same) {
      // Mismos lienzos: no hay por qué rearmar el editor (y perder el
      // historial de deshacer). Sólo se refrescan etiqueta y guía, en el
      // lugar: el editor conserva estos mismos objetos de zona.
      nextAreas.forEach((n, i) => Object.assign(areas[i], n));
      buildProduct();
      editor.setSurfaceColor(primaryColor() ?? '#f2f2ee'); // fuerza el redibujo de la guía
      updateMeter();
      buildAreaInfo();
      return;
    }
    const prev = editor.serialize();
    areas = nextAreas;
    editor.setAreas(areas, isPureDemo(prev) ? demoState() : prev);
    buildProduct();
    artCache = editor.serialize();
    syncDemoUi();
    updateMeter();
    buildAreaInfo();
  }

  function setOptionValue(o: ProductOption, value: OptionValue, final: boolean): void {
    if (job) return;
    options[o.id] = value;
    try {
      // Con `areasFor`, cualquier opción no-color puede cambiar medidas o
      // guías: al soltar se rearma todo; mientras se arrastra, sólo el modelo.
      if (def.areasFor && o.type !== 'color' && final) rebuildAreas();
      else studio.setOption(o.id, value);
    } catch (err) {
      console.error('[mockup3d] falló una opción', err);
      toast('No se pudo aplicar esa opción.', 'error');
    }
    if (o.type !== 'color') syncOptionVisibility();
    if (o.type === 'color' && o === def.options.find((x) => x.type === 'color')) {
      editor.setSurfaceColor(String(value));
      // Un ejemplo de tinta oscura sobre producto oscuro no se ve: se cambia.
      if (final && isPureDemo() && toneNow() !== demoTone) setArt(demoState());
    }
    scheduleSave();
    touchPreview();
  }

  function updateMeter(): void {
    const a = areas.find((x) => x.id === editor.activeArea) ?? areas[0];
    hudMeter.textContent = a ? `${a.label} · ${fmtCm(a.physicalCm.w)} × ${fmtCm(a.physicalCm.h)} cm` : '';
    for (const row of panes.product.querySelectorAll<HTMLElement>('.m3-area')) row.classList.toggle('is-active', row.dataset.area === a?.id);
  }

  // ------------------------------------------------------------- galería ----
  function buildGallery(): void {
    const cats = CATEGORY_ORDER.filter((c) => PRODUCTS.some((p) => p.category === c));
    galList.replaceChildren();
    for (const c of cats) {
      const group = el('div', 'm3-gal-group');
      if (cats.length > 1) group.appendChild(el('h3', 'm3-gal-cat', CATEGORY_LABEL[c]));
      const grid = el('div', 'm3-gal-grid');
      for (const p of PRODUCTS.filter((x) => x.category === c)) {
        const card = btn('m3-card', `<span class="m3-card-icon">${p.icon}</span><span class="m3-card-name">${p.name}</span>`, `${p.name} — ${p.description}`);
        card.dataset.product = p.id;
        card.classList.toggle('is-active', p.id === def.id);
        card.setAttribute('aria-pressed', String(p.id === def.id));
        card.addEventListener('click', () => {
          if (p.id !== def.id) void mountProduct(p, null);
        });
        grid.appendChild(card);
      }
      group.appendChild(grid);
      galList.appendChild(group);
    }
    galleryEl.classList.toggle('is-collapsed', session.galleryCollapsed);
    // En la tira de mobile, que el producto elegido quede a la vista.
    if (isMobile()) galList.querySelector<HTMLElement>('.m3-card.is-active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  // -------------------------------------------------------------- vistas ----
  function buildViews(): void {
    viewsEl.replaceChildren();
    def.views.forEach((v, i) => {
      const b = btn('m3-chip', `<span>${v.label}</span>`, i < 9 ? `${v.label} (${i + 1})` : v.label);
      b.dataset.view = v.id;
      b.addEventListener('click', () => goView(v.id, true));
      viewsEl.appendChild(b);
    });
    syncViews();
  }

  function syncViews(): void {
    for (const b of viewsEl.querySelectorAll<HTMLElement>('.m3-chip')) {
      const onNow = b.dataset.view === viewId;
      b.classList.toggle('is-active', onNow);
      b.setAttribute('aria-pressed', String(onNow));
      // Si la tira no entra, la vista elegida se trae al centro (sin
      // `scrollIntoView`, que en mobile movería también la página).
      if (onNow && viewsEl.scrollWidth > viewsEl.clientWidth) {
        viewsEl.scrollTo({ left: b.offsetLeft - (viewsEl.clientWidth - b.offsetWidth) / 2, behavior: reducedMotion ? 'auto' : 'smooth' });
      }
    }
    syncViewsOverflow();
  }

  /** Marca de qué lado queda tira por ver, para desvanecer ese borde. */
  function syncViewsOverflow(): void {
    const max = viewsEl.scrollWidth - viewsEl.clientWidth;
    viewsEl.classList.toggle('more-left', viewsEl.scrollLeft > 2);
    viewsEl.classList.toggle('more-right', max - viewsEl.scrollLeft > 2);
  }
  on(viewsEl, 'scroll', syncViewsOverflow, { passive: true });
  // La rueda vertical del mouse recorre la tira (no hay barra visible).
  on(viewsEl, 'wheel', (ev: WheelEvent) => {
    if (viewsEl.scrollWidth <= viewsEl.clientWidth || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return;
    ev.preventDefault();
    viewsEl.scrollLeft += ev.deltaY;
  });
  /** En mobile el HUD (título arriba, tira de vistas abajo) tapa una parte
   *  grande del visor: el motor encuadra en la franja libre. En escritorio el
   *  HUD es chico frente al visor y el producto luce más a cuadro completo. */
  function syncInsets(): void {
    const engine = studio as Partial<StudioEngine>;
    if (!engine.setViewInsets) return;
    if (!isMobile()) {
      engine.setViewInsets({});
      return;
    }
    const vr = viewer.getBoundingClientRect();
    const modes = modesEl.getBoundingClientRect();
    const views = viewsEl.getBoundingClientRect();
    engine.setViewInsets({
      top: modes.height ? Math.max(0, modes.bottom - vr.top) : 0,
      bottom: views.height ? Math.max(0, vr.bottom - views.top) : 0,
    });
  }
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      syncViewsOverflow();
      syncSelBar();
      syncInsets();
    });
    ro.observe(viewer);
    ro.observe(viewsEl); // aparece al montar el producto: cambia el margen de abajo
    ro.observe(editorStage);
    disposers.push(() => ro.disconnect());
  }

  /** `syncArea`: el usuario eligió la vista (pastilla o tecla). Si esa vista
   *  es la de una zona («Espalda»), el editor pasa a esa zona. */
  function goView(id: string, syncArea = false): void {
    if (job) return;
    viewId = lastViewId = id;
    studio.setView(id, !reducedMotion);
    syncViews();
    if (syncArea && editor.activeArea !== id && areas.some((a) => a.id === id)) {
      editor.setActiveArea(id);
      updateMeter();
    }
    touchPreview(900);
  }

  function markFreeView(): void {
    hideTip();
    if (viewId === null) return;
    viewId = null;
    syncViews();
  }

  function setAutoRotate(v: boolean): void {
    autoRotate = v;
    studio.setAutoRotate(v);
    spinBtn.classList.toggle('is-active', v);
    spinBtn.setAttribute('aria-pressed', String(v));
    if (v) markFreeView();
  }

  function resetView(): void {
    if (autoRotate) setAutoRotate(false);
    goView(lastViewId || def.views[0]?.id || '');
  }

  /** Pantalla completa propia para donde no existe la API (Safari de
   *  iPhone): el visor ocupa toda la ventana y el mismo botón la cierra. */
  let immersive = false;
  function syncFullUi(full: boolean): void {
    fullBtn.innerHTML = icon(full ? 'shrink' : 'expand');
    fullBtn.title = full ? 'Salir de pantalla completa (F)' : 'Pantalla completa (F)';
    fullBtn.setAttribute('aria-label', full ? 'Salir de pantalla completa' : 'Pantalla completa');
    work.classList.toggle('is-full', full);
  }
  function setImmersive(v: boolean): void {
    immersive = v;
    root.classList.toggle('is-immersive', v);
    syncFullUi(v);
  }

  function toggleFullscreen(): void {
    if (immersive) return setImmersive(false);
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (!document.fullscreenEnabled || typeof work.requestFullscreen !== 'function') return setImmersive(true);
    work.requestFullscreen().catch(() => setImmersive(true));
  }

  let tipHidden = false;
  function hideTip(): void {
    if (tipHidden) return;
    tipHidden = true;
    tipEl.classList.add('is-out');
  }

  // ---------------------------------------------------------------- modos ----
  function setMode(m: ViewMode): void {
    if (!webgl) m = '2d';
    session.mode = m;
    work.dataset.mode = m;
    for (const b of root.querySelectorAll<HTMLElement>('.m3-mode')) {
      const onNow = b.dataset.mode === m;
      b.classList.toggle('is-active', onNow);
      b.setAttribute('aria-selected', String(onNow));
      b.tabIndex = onNow ? 0 : -1;
    }
    syncSelBar();
    scheduleSave();
    // Al volver a mostrar el 3D, que se vea la zona que se estaba editando.
    if (m !== '2d' && hydrated) later(() => focusArea(editor.activeArea), 80);
  }

  function setTab(t: TabId): void {
    session.tab = t;
    for (const b of root.querySelectorAll<HTMLElement>('.m3-tab')) {
      const onNow = b.dataset.tab === t;
      b.classList.toggle('is-active', onNow);
      b.setAttribute('aria-selected', String(onNow));
      b.tabIndex = onNow ? 0 : -1;
    }
    for (const [id, pane] of Object.entries(panes)) pane.hidden = id !== t;
    if (t === 'export') touchPreview(50);
    scheduleSave();
  }

  /** Flechas (y Inicio/Fin) dentro de un grupo de pestañas u opciones: mueven
   *  el foco y eligen, como espera quien navega con teclado. */
  function arrowNav(list: HTMLElement, sel: string): void {
    list.addEventListener('keydown', (ev) => {
      const dir = ev.key === 'ArrowRight' || ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowLeft' || ev.key === 'ArrowUp' ? -1 : 0;
      if (!dir && ev.key !== 'Home' && ev.key !== 'End') return;
      const items = Array.from(list.querySelectorAll<HTMLButtonElement>(sel)).filter((b) => !b.disabled && b.getClientRects().length > 0);
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      if (i < 0) return;
      ev.preventDefault();
      ev.stopPropagation(); // que las flechas no muevan además la capa elegida
      const next = ev.key === 'Home' ? items[0] : ev.key === 'End' ? items[items.length - 1] : items[(i + dir + items.length) % items.length];
      next.focus();
      next.click();
    });
  }
  arrowNav(tabsEl, '.m3-tab');
  arrowNav(modesEl, '.m3-mode');

  // ----------------------------------------------------- controles comunes ----
  function group(title: string, parent: HTMLElement): HTMLElement {
    const g = el('section', 'control-group m3-group');
    g.appendChild(el('h2', undefined, title));
    parent.appendChild(g);
    return g;
  }

  interface SliderOpts {
    min: number;
    max: number;
    step: number;
    get: () => number;
    set: (v: number, final: boolean) => void;
    fmt: (v: number) => string;
    title?: string;
  }
  function slider(label: string, o: SliderOpts): HTMLElement {
    const row = el('label', 'control-row control-row--stack m3-slider');
    if (o.title) row.title = o.title;
    const head = el('span', 'control-label');
    const val = el('span', 'pa-value', o.fmt(o.get()));
    head.append(el('span', undefined, label), val);
    const inp = el('input', 'pa-range');
    inp.type = 'range';
    inp.min = String(o.min);
    inp.max = String(o.max);
    inp.step = String(o.step);
    inp.value = String(o.get());
    inp.addEventListener('input', () => {
      o.set(Number(inp.value), false);
      val.textContent = o.fmt(Number(inp.value));
    });
    inp.addEventListener('change', () => o.set(Number(inp.value), true));
    row.append(head, inp);
    return row;
  }

  function segmented<T extends string>(choices: Array<[T, string]>, get: () => T, set: (v: T) => void, label?: string): HTMLElement {
    const seg = el('div', 'm3-seg');
    seg.setAttribute('role', 'radiogroup');
    if (label) seg.setAttribute('aria-label', label);
    const sync = (): void => {
      const all = Array.from(seg.querySelectorAll<HTMLElement>('button'));
      const cur = get();
      const any = all.some((b) => b.dataset.value === cur);
      all.forEach((b, i) => {
        const onNow = b.dataset.value === cur;
        b.classList.toggle('is-active', onNow);
        b.setAttribute('aria-checked', String(onNow));
        // Una sola parada de Tab por grupo; adentro se anda con flechas.
        b.tabIndex = onNow || (!any && i === 0) ? 0 : -1;
      });
    };
    for (const [value, text] of choices) {
      const b = btn('m3-seg-btn', text);
      b.dataset.value = value;
      b.setAttribute('role', 'radio');
      b.addEventListener('click', () => {
        set(value);
        sync();
      });
      seg.appendChild(b);
    }
    sync();
    arrowNav(seg, 'button');
    return seg;
  }

  function colorSwatch(label: string, get: () => string, set: (hex: string) => void, bag: Array<{ destroy: () => void }>): { swatch: HTMLElement; sync: () => void } {
    const p = createColorPicker({ getColor: get, getAlpha: () => 1, hasAlpha: false, onChange: (h) => set(h) });
    p.sync();
    p.swatch.classList.add('m3-picker');
    p.swatch.title = 'Elegir otro color';
    p.swatch.setAttribute('aria-label', `${label}: elegir otro color`);
    bag.push(p);
    return p;
  }

  // -------------------------------------------------------- pestaña producto ----
  let areaInfoEl: HTMLElement | null = null;

  function buildAreaInfo(): void {
    if (!areaInfoEl) return;
    areaInfoEl.replaceChildren();
    for (const a of areas) {
      const row = btn(
        'm3-area',
        `<span class="m3-area-name">${a.label}</span><span class="m3-area-size">${fmtCm(a.physicalCm.w)} × ${fmtCm(a.physicalCm.h)} cm</span><span class="m3-area-px">${a.width} × ${a.height} px</span>`,
        `Editar el diseño de «${a.label}»`,
      );
      row.dataset.area = a.id;
      row.addEventListener('click', () => {
        editor.setActiveArea(a.id);
        updateMeter();
        setTab('design');
        if (session.mode === '3d' && !isMobile()) setMode('split');
        focusArea(a.id);
      });
      areaInfoEl.appendChild(row);
    }
    updateMeter();
  }

  function buildProductTab(): void {
    for (const p of productPickers.splice(0)) p.destroy();
    const pane = panes.product;
    pane.replaceChildren();

    const head = el('div', 'm3-prod-head');
    head.innerHTML = `<span class="m3-prod-icon">${def.icon}</span><div><strong></strong><span></span></div>`;
    head.querySelector('strong')!.textContent = def.name;
    head.querySelector(':scope > div > span')!.textContent = def.description;
    pane.appendChild(head);

    if (def.options.length) {
      const g = group('Opciones', pane);
      for (const o of def.options) {
        const c = optionControl(o);
        c.dataset.opt = o.id;
        g.appendChild(c);
      }
      syncOptionVisibility();
      const reset = btn('m3-link', 'Restablecer opciones', 'Volver a las opciones de fábrica de este producto');
      reset.addEventListener('click', () => {
        delete session.options[def.id];
        void mountProduct(def, editor.serialize());
      });
      g.appendChild(reset);
    }

    const z = group(areas.length > 1 ? 'Zonas imprimibles' : 'Zona imprimible', pane);
    areaInfoEl = el('div', 'm3-areas');
    z.appendChild(areaInfoEl);
    z.appendChild(el('p', 'm3-hint', 'Medidas reales de impresión. El diseño se exporta a ese tamaño de lienzo.'));
    buildAreaInfo();
  }

  /** Oculta los controles que no aplican a la combinación actual (`showWhen`). */
  function syncOptionVisibility(): void {
    for (const o of def.options) {
      if (!o.showWhen) continue;
      const c = panes.product.querySelector<HTMLElement>(`[data-opt="${o.id}"]`);
      if (!c) continue;
      let show = true;
      try {
        show = o.showWhen(options);
      } catch {
        /* ante la duda, se muestra */
      }
      c.hidden = !show;
    }
  }

  function optionControl(o: ProductOption): HTMLElement {
    if (o.type === 'color') {
      const row = el('div', 'm3-opt');
      const hexOut = el('span', 'pa-value', String(options[o.id]).toUpperCase());
      const head = el('span', 'control-label');
      head.append(el('span', undefined, o.label), hexOut);
      const sw = el('div', 'm3-swatches');
      const sync = (): void => {
        const cur = String(options[o.id]).toLowerCase();
        hexOut.textContent = cur.toUpperCase();
        for (const b of sw.querySelectorAll<HTMLElement>('.m3-sw')) b.classList.toggle('is-active', b.dataset.color === cur);
      };
      // El picker dispara en cada movimiento: el cambio "final" (que puede
      // rearmar el ejemplo) se decide con un respiro.
      let settle = 0;
      const picker = colorSwatch(
        o.label,
        () => String(options[o.id]),
        (hex) => {
          setOptionValue(o, hex, false);
          sync();
          if (settle) clearTimeout(settle);
          settle = later(() => setOptionValue(o, String(options[o.id]), true), 450);
        },
        productPickers,
      );
      for (const c of o.swatches ?? []) {
        const b = btn('m3-sw', '', c.toUpperCase());
        b.dataset.color = c.toLowerCase();
        b.style.setProperty('--c', c);
        b.addEventListener('click', () => {
          setOptionValue(o, c, true);
          picker.sync();
          sync();
        });
        sw.appendChild(b);
      }
      sw.appendChild(picker.swatch);
      row.append(head, sw);
      sync();
      return row;
    }
    if (o.type === 'select') {
      const row = el('div', 'm3-opt');
      row.appendChild(el('span', 'control-label', o.label));
      const short = o.choices.length <= 4 && o.choices.every((c) => c.label.length <= 9);
      if (short) {
        row.appendChild(
          segmented(
            o.choices.map((c) => [c.value, c.label] as [string, string]),
            () => String(options[o.id]),
            (v) => setOptionValue(o, v, true),
            o.label,
          ),
        );
      } else {
        const wrap = el('div', 'control-row control-row--stack m3-select');
        const s = el('select');
        s.setAttribute('aria-label', o.label);
        for (const c of o.choices) {
          const op = el('option', undefined, c.label);
          op.value = c.value;
          s.appendChild(op);
        }
        s.value = String(options[o.id]);
        s.addEventListener('change', () => setOptionValue(o, s.value, true));
        wrap.appendChild(s);
        row.appendChild(wrap);
      }
      return row;
    }
    if (o.type === 'range') {
      const dec = o.step < 1 ? Math.min(3, String(o.step).split('.')[1]?.length ?? 1) : 0;
      return slider(o.label, {
        min: o.min,
        max: o.max,
        step: o.step,
        get: () => Number(options[o.id]),
        set: (v, final) => setOptionValue(o, v, final),
        fmt: (v) => v.toFixed(dec).replace('.', ','),
      });
    }
    const row = el('label', 'control-row m3-toggle');
    const inp = el('input', 'toggle-input');
    inp.type = 'checkbox';
    inp.checked = options[o.id] === true;
    inp.addEventListener('change', () => setOptionValue(o, inp.checked, true));
    row.append(el('span', 'control-label', o.label), inp);
    return row;
  }

  // ---------------------------------------------------------- pestaña escena ----
  function backdropNow(): Backdrop {
    const b = session.bg;
    if (b.mode === 'transparent') return { type: 'transparent' };
    if (b.mode === 'color') return { type: 'color', color: b.color };
    if (b.mode === 'gradient') return { type: 'gradient', from: b.from, to: b.to };
    return { type: 'scene' };
  }

  function applyBackdrop(): void {
    studio.setBackdrop(backdropNow());
    viewer.classList.toggle('is-transparent', session.bg.mode === 'transparent');
    syncHudTone();
    scheduleSave();
    touchPreview();
  }

  /** El HUD se adapta a si lo que tiene detrás es claro u oscuro. */
  function syncHudTone(): void {
    const b = session.bg;
    let dark = studio.scenes.find((s) => s.id === session.scene)?.dark ?? false;
    if (b.mode === 'color') dark = luminance(b.color) < 0.35;
    else if (b.mode === 'gradient') dark = (luminance(b.from) + luminance(b.to)) / 2 < 0.35;
    else if (b.mode === 'transparent') dark = true;
    viewer.classList.toggle('is-dark', dark);
  }

  function applySceneAll(): void {
    if (!studio.scenes.some((s) => s.id === session.scene) && studio.scenes[0]) session.scene = studio.scenes[0].id;
    studio.setScene(session.scene);
    studio.setBackdrop(backdropNow());
    studio.setShadowStrength(session.shadow);
    studio.setFloorReflection(session.reflection);
    studio.setExposure(session.exposure);
    studio.setLightAngle(session.lightAngle);
    viewer.classList.toggle('is-transparent', session.bg.mode === 'transparent');
    syncHudTone();
  }

  function buildSceneTab(): void {
    for (const p of scenePickers.splice(0)) p.destroy();
    const pane = panes.scene;
    pane.replaceChildren();
    if (!webgl) {
      pane.appendChild(el('p', 'm3-hint', 'La escena 3D no está disponible sin WebGL.'));
      return;
    }

    const g1 = group('Ambiente', pane);
    const grid = el('div', 'm3-scenes');
    for (const s of studio.scenes) {
      const b = btn('m3-scene', `<span class="m3-scene-thumb"></span><span class="m3-scene-name">${s.label}</span>`, s.label);
      b.querySelector<HTMLElement>('.m3-scene-thumb')!.style.background = s.swatch;
      b.classList.toggle('is-active', s.id === session.scene);
      b.addEventListener('click', () => {
        session.scene = s.id;
        studio.setScene(s.id);
        for (const x of grid.children) x.classList.toggle('is-active', x === b);
        syncHudTone();
        scheduleSave();
        touchPreview();
      });
      grid.appendChild(b);
    }
    g1.appendChild(grid);

    const g2 = group('Fondo', pane);
    const extra = el('div', 'm3-bg-extra');
    const buildExtra = (): void => {
      for (const p of scenePickers.splice(0)) p.destroy();
      extra.replaceChildren();
      const m = session.bg.mode;
      const field = (label: string, key: 'color' | 'from' | 'to'): HTMLElement => {
        const row = el('div', 'control-row m3-colorrow');
        row.append(
          el('span', 'control-label', label),
          colorSwatch(
            `Fondo, ${label.toLowerCase()}`,
            () => session.bg[key],
            (h) => {
              session.bg[key] = h.toUpperCase();
              applyBackdrop();
            },
            scenePickers,
          ).swatch,
        );
        return row;
      };
      if (m === 'color') extra.appendChild(field('Color', 'color'));
      else if (m === 'gradient') extra.append(field('Arriba', 'from'), field('Abajo', 'to'));
      else if (m === 'transparent') extra.appendChild(el('p', 'm3-hint', 'El PNG y el WebP salen sin fondo, con la sombra incluida. Ideal para armar tus propias placas.'));
      else extra.appendChild(el('p', 'm3-hint', 'Se usa el fondo propio del ambiente elegido.'));
    };
    g2.appendChild(
      segmented<BgMode>(
        [
          ['scene', 'Ambiente'],
          ['transparent', 'Sin fondo'],
          ['color', 'Color'],
          ['gradient', 'Degradé'],
        ],
        () => session.bg.mode,
        (v) => {
          session.bg.mode = v;
          buildExtra();
          applyBackdrop();
        },
        'Fondo',
      ),
    );
    g2.appendChild(extra);
    buildExtra();

    const g3 = group('Luz y piso', pane);
    const pct = (v: number): string => `${Math.round(v * 100)} %`;
    const live = (fn: () => void): void => {
      fn();
      scheduleSave();
      touchPreview();
    };
    g3.append(
      slider('Sombra', {
        min: 0, max: 1, step: 0.01, fmt: pct, get: () => session.shadow,
        set: (v) => live(() => studio.setShadowStrength((session.shadow = v))),
      }),
      slider('Reflejo en el piso', {
        min: 0, max: 1, step: 0.01, fmt: pct, get: () => session.reflection,
        set: (v) => live(() => studio.setFloorReflection((session.reflection = v))),
      }),
      slider('Exposición', {
        min: 0.3, max: 1.8, step: 0.01, fmt: (v) => `${v >= 1 ? '+' : '−'}${Math.abs(Math.log2(Math.max(v, 0.01))).toFixed(1).replace('.', ',')} EV`, get: () => session.exposure,
        set: (v) => live(() => studio.setExposure((session.exposure = v))),
      }),
      slider('Ángulo de la luz', {
        min: -180, max: 180, step: 1, fmt: (v) => `${Math.round(v)}°`, get: () => session.lightAngle,
        set: (v) => live(() => studio.setLightAngle((session.lightAngle = v))),
      }),
    );

    const g4 = group('Cámara', pane);
    g4.append(
      slider('Distancia focal', {
        min: 20, max: 135, step: 1, fmt: (v) => `${Math.round(v)} mm`, get: () => session.focal ?? DEFAULT_FOCAL,
        title: 'Angular (20 mm) exagera la perspectiva; tele (135 mm) la aplana.',
        set: (v) => live(() => studio.setFov(focalToFov((session.focal = v)))),
      }),
    );
    const reset = btn('m3-link', 'Restablecer la escena', 'Volver al ambiente y la luz por defecto');
    reset.addEventListener('click', () => {
      const d = defaultSession();
      Object.assign(session, { scene: d.scene, bg: d.bg, shadow: d.shadow, reflection: d.reflection, exposure: d.exposure, lightAngle: d.lightAngle });
      const hadFocal = session.focal !== null;
      session.focal = null;
      applySceneAll();
      // La focal por defecto es la de cada vista: se vuelve a posar la cámara.
      if (hadFocal) studio.setFov(focalToFov(DEFAULT_FOCAL));
      buildSceneTab();
      scheduleSave();
      touchPreview();
    });
    g4.appendChild(reset);
  }

  // -------------------------------------------------------- pestaña exportar ----
  type Job = 'image' | 'copy' | 'pack' | 'video' | 'art';
  let job: Job | null = null;
  let cancelRequested = false;
  let previewTimer = 0;
  let previewBusy: Promise<void> | null = null;
  let previewUrl = '';
  let previewStale = false;
  let exportUi: {
    sizeOut: HTMLElement;
    nameOut: HTMLElement;
    custom: HTMLElement;
    transparent: HTMLInputElement;
    preview: HTMLImageElement;
    previewBox: HTMLElement;
    progress: HTMLElement;
    progressBar: HTMLElement;
    progressText: HTMLElement;
    cancel: HTMLButtonElement;
    presets: HTMLElement;
    packBtn: HTMLButtonElement;
    videoInfo: HTMLElement;
  } | null = null;

  function exportSize(): [number, number] {
    const p = SIZE_PRESETS.find((x) => x.id === session.exp.preset);
    if (p && p.id !== 'custom') return [p.w, p.h];
    return [clamp(Math.round(session.exp.w) || 1600, 64, 8192), clamp(Math.round(session.exp.h) || 1200, 64, 8192)];
  }

  const MIME: Record<ImgFormat, 'image/png' | 'image/jpeg' | 'image/webp'> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
  const wantsAlpha = (): boolean => session.exp.transparent && session.exp.format !== 'jpg';

  function viewSlug(): string {
    const v = def.views.find((x) => x.id === viewId);
    return v ? slug(v.label) : '';
  }

  /** Sale sin fondo: lo pidió la exportación o el fondo elegido es transparente. */
  const alphaOut = (): boolean => session.exp.format !== 'jpg' && (session.exp.transparent || session.bg.mode === 'transparent');

  /** Sufijo con el tamaño (y si va sin fondo): varias bajadas de la misma
   *  vista no deben pisarse ni confundirse. */
  function sizeTag(w: number, h: number): string {
    return `${w}x${h}${alphaOut() ? '-transparente' : ''}`;
  }

  function imageName(): string {
    const v = viewSlug();
    const [w, h] = exportSize();
    return `mockup-${slug(def.name)}${v ? '-' + v : ''}-${sizeTag(w, h)}.${session.exp.format}`;
  }

  function videoSize(): [number, number] {
    const [w, h] = exportSize();
    const k = Math.min(1, 1080 / Math.max(w, h));
    const even = (n: number): number => Math.max(2, Math.round((n * k) / 2) * 2);
    return [even(w), even(h)];
  }

  function syncExportUi(): void {
    const ui = exportUi;
    if (!ui) return;
    const [w, h] = exportSize();
    ui.sizeOut.textContent = `${w} × ${h} px`;
    ui.nameOut.textContent = imageName();
    ui.custom.hidden = session.exp.preset !== 'custom';
    ui.transparent.checked = wantsAlpha();
    ui.transparent.disabled = session.exp.format === 'jpg';
    ui.transparent.closest('.control-row')?.classList.toggle('is-off', session.exp.format === 'jpg');
    for (const b of ui.presets.querySelectorAll<HTMLElement>('.m3-preset')) b.classList.toggle('is-active', b.dataset.preset === session.exp.preset);
    // La caja toma la proporción de salida sin pasarse de alto.
    ui.previewBox.style.aspectRatio = `${w} / ${h}`;
    ui.previewBox.style.width = `min(100%, ${Math.round((220 * w) / h)}px)`;
    ui.previewBox.classList.toggle('is-alpha', wantsAlpha() || session.bg.mode === 'transparent');
    ui.packBtn.querySelector('.m3-more-text > span')!.textContent = `Pack de ${def.views.length} vistas (.zip)`;
    const [vw, vh] = videoSize();
    ui.videoInfo.textContent = `WebM · ${vw} × ${vh} px · 30 cuadros por segundo`;
  }

  function setJob(j: Job | null, text = ''): void {
    job = j;
    cancelRequested = false;
    root.classList.toggle('is-working', j !== null);
    for (const b of root.querySelectorAll<HTMLButtonElement>('[data-job]')) b.disabled = j !== null;
    syncLock();
    const ui = exportUi;
    if (!ui) return;
    ui.progress.hidden = j === null;
    ui.progressText.textContent = text;
    ui.progressBar.style.setProperty('--p', '0');
    ui.progress.classList.toggle('is-indeterminate', j !== 'video' && j !== 'pack');
    ui.cancel.hidden = j !== 'video' && j !== 'pack';
    ui.cancel.disabled = false;
  }

  /** Mientras se exporta no se toca nada de lo que sale en la imagen (cambiar
   *  de producto a mitad de un pack mezclaba los archivos), y mientras se
   *  monta un producto, nada que dependa de él. La galería sigue viva durante
   *  el montaje: elegir otro producto simplemente lo reemplaza. */
  function syncLock(): void {
    const busy = job !== null;
    galleryEl.inert = busy;
    for (const e of [viewer, editorStage, modesEl, panes.design, panes.product, panes.scene]) e.inert = busy || mounting;
  }

  function setProgress(p: number, text?: string): void {
    const ui = exportUi;
    if (!ui) return;
    ui.progressBar.style.setProperty('--p', String(clamp(p, 0, 1)));
    if (text) ui.progressText.textContent = text;
  }

  class Cancelled extends Error {}

  /** Corre un trabajo de exportación con la UI bloqueada y errores legibles. */
  async function runJob(j: Job, text: string, fn: () => Promise<string | void>): Promise<void> {
    if (job) return;
    if (!webgl && j !== 'art') {
      toast('Sin WebGL no se puede renderizar el mockup. Podés exportar sólo el diseño.', 'error');
      return;
    }
    if (ctxLost && j !== 'art') {
      toast('La vista 3D se está recuperando. Probá de nuevo en unos segundos.', 'error');
      return;
    }
    setTab('export');
    setJob(j, text);
    try {
      if (previewBusy) await previewBusy;
      await nextFrame();
      await nextFrame();
      const done = await fn();
      if (done) toast(done, 'ok');
    } catch (err) {
      if (dead) return; // se salió del estudio a mitad del trabajo: no hay a quién avisar
      if (err instanceof Cancelled || cancelRequested) toast('Exportación cancelada.');
      else {
        console.error('[mockup3d] falló la exportación', err);
        toast(`No se pudo exportar. ${humanError(err)}`, 'error');
      }
    } finally {
      if (!dead) {
        setJob(null);
        if (previewStale) touchPreview();
      }
    }
  }

  function exportImage(): Promise<void> {
    return runJob('image', 'Renderizando la imagen…', async () => {
      const [width, height] = exportSize();
      const blob = await studio.renderToBlob({ width, height, transparent: wantsAlpha(), type: MIME[session.exp.format], quality: 0.95 });
      if (dead) return;
      const name = imageName();
      download(blob, name);
      return `Listo: ${name}`;
    });
  }

  function copyImage(): Promise<void> {
    return runJob('copy', 'Copiando la imagen…', async () => {
      if (!navigator.clipboard || typeof ClipboardItem === 'undefined') throw new Error('Este navegador no permite copiar imágenes al portapapeles.');
      const [width, height] = exportSize();
      // El portapapeles sólo acepta PNG. El render va como promesa para que el
      // permiso siga atado al clic aunque tarde.
      const blob = studio.renderToBlob({ width, height, transparent: wantsAlpha(), type: 'image/png' });
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      } catch (err) {
        await blob.catch(() => undefined);
        throw new Error(err instanceof Error && /focus|permission|denied|allowed/i.test(err.message) ? 'El navegador no dio permiso para usar el portapapeles.' : 'No se pudo copiar la imagen al portapapeles.');
      }
      return 'Imagen copiada al portapapeles.';
    });
  }

  /** Pose actual de la cámara, si el motor la ofrece (`getView` todavía no
   *  está en el contrato: sin él, una cámara libre no se puede restaurar). */
  function cameraPose(): CameraView | null {
    try {
      return (studio as Studio & { getView?: () => CameraView | null }).getView?.() ?? null;
    } catch {
      return null;
    }
  }

  function exportPack(): Promise<void> {
    return runJob('pack', 'Preparando las vistas…', async () => {
      const [width, height] = exportSize();
      const files: { name: string; data: Uint8Array }[] = [];
      // Todo lo que define el pack se fija al empezar.
      const base = `mockup-${slug(def.name)}`;
      const tag = sizeTag(width, height);
      const format = session.exp.format;
      const alpha = wantsAlpha();
      const views = def.views;
      const wasAuto = autoRotate;
      if (wasAuto) setAutoRotate(false);
      // Con la cámara suelta (ninguna vista activa) se guarda la pose para
      // devolverla tal cual, si el motor la expone.
      const freePose = viewId === null ? cameraPose() : null;
      try {
        for (let i = 0; i < views.length; i++) {
          if (cancelRequested) throw new Cancelled();
          setProgress(i / views.length, `Vista ${i + 1} de ${views.length}: ${views[i].label}…`);
          studio.setView(views[i].id, false);
          await nextFrame();
          const blob = await studio.renderToBlob({ width, height, transparent: alpha, type: MIME[format], quality: 0.95 });
          if (dead) return;
          files.push({ name: `${base}-${String(i + 1).padStart(2, '0')}-${slug(views[i].label)}-${tag}.${format}`, data: new Uint8Array(await blob.arrayBuffer()) });
        }
      } finally {
        // El pack recorre las vistas: al terminar se vuelve a donde estaba.
        if (freePose) {
          studio.setView(freePose, false);
        } else {
          const back = viewId ?? lastViewId ?? views[0]?.id;
          if (back) studio.setView(back, false);
          viewId = back ?? null;
        }
        syncViews();
        if (wasAuto) setAutoRotate(true);
      }
      setProgress(1, 'Armando el .zip…');
      const name = `${base}-vistas-${tag}.zip`;
      download(zipStore(files), name);
      return `Listo: ${name} (${files.length} imágenes)`;
    });
  }

  function exportVideo(): Promise<void> {
    return runJob('video', 'Grabando el giro…', async () => {
      const [width, height] = videoSize();
      const wasAuto = autoRotate;
      if (wasAuto) setAutoRotate(false);
      try {
        const blob = await studio.recordTurntable({
          width,
          height,
          seconds: session.exp.videoSeconds,
          fps: 30,
          onProgress: (p) => {
            // El motor no tiene "abortar": una excepción desde acá corta la
            // grabación por su camino de error, que limpia todo.
            if (cancelRequested || dead) throw new Cancelled();
            setProgress(p, `Grabando el giro… ${Math.round(p * 100)} %`);
          },
        });
        if (dead) return;
        const name = `mockup-${slug(def.name)}-giro-${width}x${height}.${/mp4/.test(blob.type) ? 'mp4' : 'webm'}`;
        download(blob, name);
        return `Listo: ${name}`;
      } finally {
        if (wasAuto && !dead) setAutoRotate(true);
      }
    });
  }

  function exportArt(): Promise<void> {
    return runJob('art', 'Exportando el diseño…', async () => {
      const id = editor.activeArea;
      const a = areas.find((x) => x.id === id);
      if (!a || !editor.hasContent(id)) throw new Error(`La zona «${a?.label ?? id}» está vacía.`);
      const blob = await editor.exportArea(id);
      const name = `diseno-${slug(def.name)}-${slug(a.label)}-${a.width}x${a.height}.png`;
      download(blob, name);
      return `Listo: ${name} (${a.width} × ${a.height} px)`;
    });
  }

  /** Pide refrescar la miniatura de "así va a salir" (sólo si está a la vista). */
  function touchPreview(delay = 350, tries = 0): void {
    syncExportUi();
    if (!webgl || session.tab !== 'export' || !exportUi) return;
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = later(() => {
      previewTimer = 0;
      // Si el visor acaba de dibujar, la cámara todavía se está moviendo (la
      // entrada orbitando puede tardar más que `delay` en equipos lentos): se
      // espera a que se quede quieta. Con tope, porque el giro automático no para.
      if (tries < 10 && performance.now() - lastFrame < 220) {
        touchPreview(260, tries + 1);
        return;
      }
      if (job || previewBusy) {
        previewStale = true;
        return;
      }
      previewStale = false;
      previewBusy = renderPreview().finally(() => {
        previewBusy = null;
        if (previewStale && !dead) touchPreview();
      });
    }, delay);
  }

  async function renderPreview(): Promise<void> {
    const ui = exportUi;
    if (!ui) return;
    const [w, h] = exportSize();
    const k = 420 / Math.max(w, h);
    ui.previewBox.classList.add('is-loading');
    try {
      const blob = await studio.renderToBlob({ width: Math.round(w * k), height: Math.round(h * k), transparent: wantsAlpha(), type: 'image/png' });
      if (dead) return;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = URL.createObjectURL(blob);
      ui.preview.src = previewUrl;
      ui.preview.hidden = false;
    } catch {
      /* la miniatura es un extra: si falla, la exportación avisa por su lado */
    } finally {
      ui.previewBox.classList.remove('is-loading');
    }
  }

  function buildExportTab(): void {
    const pane = panes.export;
    pane.replaceChildren();

    const g1 = group('Imagen', pane);
    const previewBox = el('div', 'm3-preview');
    const preview = el('img');
    preview.alt = 'Vista previa de la exportación';
    preview.hidden = true;
    previewBox.append(preview, el('span', 'm3-spinner'));
    g1.appendChild(previewBox);

    const presets = el('div', 'm3-presets');
    for (const p of SIZE_PRESETS) {
      const b = btn('m3-preset', `<strong>${p.label}</strong><span>${p.id === 'custom' ? 'Elegí el tamaño' : `${p.w} × ${p.h}`}</span>`);
      b.dataset.preset = p.id;
      b.addEventListener('click', () => {
        session.exp.preset = p.id;
        scheduleSave();
        touchPreview();
      });
      presets.appendChild(b);
    }
    g1.appendChild(presets);

    const custom = el('div', 'm3-custom');
    const dim = (key: 'w' | 'h', label: string): HTMLElement => {
      const wrap = el('label', 'm3-dim');
      const inp = el('input');
      inp.type = 'number';
      inp.min = '64';
      inp.max = '8192';
      inp.step = '1';
      inp.value = String(session.exp[key]);
      inp.setAttribute('aria-label', label);
      inp.addEventListener('change', () => {
        session.exp[key] = clamp(Math.round(Number(inp.value)) || 1024, 64, 8192);
        inp.value = String(session.exp[key]);
        scheduleSave();
        touchPreview();
      });
      wrap.append(el('span', undefined, label), inp, el('em', undefined, 'px'));
      return wrap;
    };
    custom.append(dim('w', 'Ancho'), el('span', 'm3-dim-x', '×'), dim('h', 'Alto'));
    g1.appendChild(custom);

    const fmtRow = el('div', 'm3-opt');
    fmtRow.appendChild(el('span', 'control-label', 'Formato'));
    fmtRow.appendChild(
      segmented<ImgFormat>(
        [
          ['png', 'PNG'],
          ['jpg', 'JPG'],
          ['webp', 'WebP'],
        ],
        () => session.exp.format,
        (v) => {
          session.exp.format = v;
          scheduleSave();
          touchPreview();
        },
        'Formato',
      ),
    );
    g1.appendChild(fmtRow);

    const tRow = el('label', 'control-row m3-toggle');
    tRow.title = 'Sin fondo: el producto con su sombra sobre transparente (PNG o WebP).';
    const transparent = el('input', 'toggle-input');
    transparent.type = 'checkbox';
    transparent.addEventListener('change', () => {
      session.exp.transparent = transparent.checked;
      scheduleSave();
      touchPreview();
    });
    tRow.append(el('span', 'control-label', 'Fondo transparente'), transparent);
    g1.appendChild(tRow);

    const meta = el('p', 'm3-filemeta');
    const nameOut = el('span', 'm3-filename');
    const sizeOut = el('span');
    meta.append(nameOut, sizeOut);
    g1.appendChild(meta);

    const actions = el('div', 'm3-actions');
    const dl = btn('m3-btn m3-primary m3-wide', `${icon('download')}<span>Descargar imagen</span>`, 'Descargar la imagen del mockup (Ctrl+E)');
    dl.dataset.job = '';
    dl.dataset.act = 'export-image';
    dl.addEventListener('click', () => void exportImage());
    const cp = btn('m3-btn m3-square', icon('copy'), 'Copiar la imagen al portapapeles');
    cp.dataset.job = '';
    cp.dataset.act = 'export-copy';
    cp.addEventListener('click', () => void copyImage());
    actions.append(dl, cp);
    g1.appendChild(actions);

    const progress = el('div', 'm3-progress');
    progress.hidden = true;
    const progressText = el('span', 'm3-progress-text');
    const track = el('div', 'm3-progress-track');
    const progressBar = el('div', 'm3-progress-bar');
    track.appendChild(progressBar);
    const cancel = btn('m3-link m3-cancel', 'Cancelar');
    cancel.addEventListener('click', () => {
      cancelRequested = true;
      cancel.disabled = true;
      progressText.textContent = 'Cancelando…';
    });
    progress.append(progressText, track, cancel);
    g1.appendChild(progress);

    const g2 = group('Más formatos', pane);
    const more = (ic: string, title: string, sub: string, act: string, fn: () => void, tip: string): { b: HTMLButtonElement; sub: HTMLElement } => {
      const b = btn('m3-more', `${icon(ic, 20)}<span class="m3-more-text"><span>${title}</span><em></em></span>`, tip);
      const subEl = b.querySelector('em')!;
      subEl.textContent = sub;
      b.dataset.job = '';
      b.dataset.act = act;
      b.addEventListener('click', fn);
      g2.appendChild(b);
      return { b, sub: subEl };
    };
    const pack = more('stack', '', 'Una imagen por vista, con el tamaño y formato de arriba', 'export-pack', () => void exportPack(), 'Renderiza todas las vistas del producto y las baja en un .zip');
    const video = more('film', 'Video giratorio', '', 'export-video', () => void exportVideo(), 'Graba una vuelta completa del producto, arrancando en la vista actual');
    const secRow = el('div', 'm3-opt m3-inline');
    secRow.appendChild(el('span', 'control-label', 'Duración del giro'));
    secRow.appendChild(
      segmented(
        [
          ['4', '4 s'],
          ['6', '6 s'],
          ['10', '10 s'],
        ],
        () => String(session.exp.videoSeconds),
        (v) => {
          session.exp.videoSeconds = Number(v);
          scheduleSave();
        },
        'Duración del giro',
      ),
    );
    g2.appendChild(secRow);
    more('image', 'Sólo el diseño', 'PNG transparente de la zona activa, listo para imprimir', 'export-art', () => void exportArt(), 'Exporta el arte de la zona activa a su tamaño de lienzo, sin el producto');

    exportUi = { sizeOut, nameOut, custom, transparent, preview, previewBox, progress, progressBar, progressText, cancel, presets, packBtn: pack.b, videoInfo: video.sub };
    syncExportUi();
  }

  // ------------------------------------------------- arrastrar sobre el 3D ----
  function layerUnder(hit: ArtHit, state: Record<string, ArtAreaState>): ArtLayer | null {
    const a = areas.find((x) => x.id === hit.areaId);
    const s = asArea(state[hit.areaId]);
    if (!a || !s) return null;
    const px = hit.u * a.width;
    const py = hit.v * a.height;
    for (let i = s.layers.length - 1; i >= 0; i--) {
      const l = s.layers[i];
      if (!l.hidden && !l.locked && layerHit(l, px, py)) return l;
    }
    return null;
  }

  /** `du/dv`: del punto agarrado al centro de la capa. `u0/v0` y `hu/hv`:
   *  centro inicial y media caja de la capa, en fracción de la zona. */
  let drag: { areaId: string; du: number; dv: number; u0: number; v0: number; hu: number; hv: number; pointerId: number; moved: boolean } | null = null;
  let touchHinted = false;

  function endDrag(): void {
    if (!drag) return;
    drag = null;
    studio.setOrbitEnabled(true);
    viewer.classList.remove('is-dragging-art');
    clearZoneGuide();
  }
  let downAt: { x: number; y: number; touch: boolean } | null = null;
  let hoverRaf = 0;

  on(
    viewerHost,
    'pointerdown',
    (ev: PointerEvent) => {
      if (ev.target !== studio.canvas) return;
      downAt = { x: ev.clientX, y: ev.clientY, touch: ev.pointerType === 'touch' };
      // La órbita cancela el pointerdown y el foco quedaría en el campo de
      // texto del panel, tragándose los atajos: se suelta a mano.
      if (isTyping(document.activeElement)) (document.activeElement as HTMLElement).blur();
      const touch = ev.pointerType === 'touch';
      if (drag) {
        // Un segundo dedo es un pellizco: se suelta el diseño.
        if (touch && ev.pointerId !== drag.pointerId) endDrag();
        return;
      }
      if (ev.button !== 0) return;
      const hit = studio.pickArt(ev.clientX, ev.clientY);
      if (!hit) return;
      const layer = layerUnder(hit, editor.serialize());
      const a = areas.find((x) => x.id === hit.areaId);
      if (!layer || !a) return;
      // Con el dedo, mover el arte al primer toque sería pelearse con la
      // cámara: un toque elige la capa y recién después se la arrastra.
      if (touch && (editor.activeArea !== hit.areaId || editor.selection()?.id !== layer.id)) return;
      if (!editor.selectAt(hit.areaId, hit.u, hit.v)) return;
      // En captura: el motor ve la órbita deshabilitada antes de reaccionar.
      studio.setOrbitEnabled(false);
      const c = Math.abs(Math.cos(layer.rotation));
      const sn = Math.abs(Math.sin(layer.rotation));
      drag = {
        areaId: hit.areaId,
        du: hit.u - layer.x / a.width,
        dv: hit.v - layer.y / a.height,
        u0: layer.x / a.width,
        v0: layer.y / a.height,
        hu: (layer.w * c + layer.h * sn) / 2 / a.width,
        hv: (layer.w * sn + layer.h * c) / 2 / a.height,
        pointerId: ev.pointerId,
        moved: false,
      };
      viewer.classList.add('is-dragging-art');
      updateMeter();
      hideTip();
    },
    true,
  );

  on(window, 'pointermove', (ev: PointerEvent) => {
    if (drag) {
      if (ev.pointerId !== drag.pointerId) return;
      const hit = studio.pickArt(ev.clientX, ev.clientY);
      // Un clic sin mover sólo selecciona: no debe ensuciar el historial.
      if (!drag.moved && downAt && Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) < 3) return;
      drag.moved = true;
      if (hit && hit.areaId === drag.areaId) {
        // La capa no se sale de la zona imprimible: afuera no se imprime y
        // en 3D se vería cortada. Si es más grande que la zona (o ya
        // arrancó afuera), el rango se abre para no pegar un salto.
        const lim = (c: number, half: number, start: number): number => clamp(c, Math.min(half, 1 - half, start), Math.max(half, 1 - half, start));
        const u = lim(hit.u - drag.du, drag.hu, drag.u0);
        const v = lim(hit.v - drag.dv, drag.hv, drag.v0);
        guideArea = drag.areaId; // el límite de la zona, a la vista mientras dura
        editor.moveSelectionTo(drag.areaId, u, v);
      }
      return;
    }
    // Cursor de "agarrable" cuando hay una capa debajo (un raycast por frame).
    if (ev.target !== studio.canvas || ev.buttons || ev.pointerType === 'touch' || hoverRaf) return;
    const { clientX, clientY } = ev;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      if (dead || drag) return;
      const hit = studio.pickArt(clientX, clientY);
      viewer.classList.toggle('is-over-art', !!hit && !!layerUnder(hit, artCache));
    });
  });

  const endPointer = (ev: PointerEvent): void => {
    if (drag) {
      if (ev.pointerId !== drag.pointerId) return;
      endDrag();
    } else if (downAt) {
      const moved = Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y);
      if (moved > (downAt.touch ? 8 : 3)) {
        markFreeView();
        touchPreview(700);
      } else if (ev.type === 'pointerup') {
        // Toque sin arrastre: con el dedo elige la capa de abajo (la barra
        // flotante permite acomodarla); en el fondo, suelta la selección.
        const hit = studio.pickArt(ev.clientX, ev.clientY);
        if (hit && layerUnder(hit, editor.serialize())) {
          if (downAt.touch && editor.selectAt(hit.areaId, hit.u, hit.v) && !touchHinted) {
            touchHinted = true;
            toast('Arrastrá el diseño con el dedo para moverlo.');
          }
        } else editor.actOnSelection('deselect');
        updateMeter();
      }
    }
    downAt = null;
  };
  on(window, 'pointerup', endPointer);
  on(window, 'pointercancel', endPointer);
  on(viewerHost, 'pointerleave', () => viewer.classList.remove('is-over-art'));
  on(
    viewerHost,
    'wheel',
    () => {
      markFreeView();
      touchPreview(700);
    },
    { passive: true },
  );
  on(viewerHost, 'dblclick', () => resetView());

  // ----------------------------------------------------- subir / soltar / pegar ----
  async function addFiles(files: File[]): Promise<void> {
    const imgs = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|svg|webp|gif)$/i.test(f.name));
    if (!imgs.length) {
      if (files.length) toast('Ese archivo no es una imagen. Probá con PNG, JPG, SVG o WebP.', 'error');
      return;
    }
    if (job) {
      toast('Esperá a que termine la exportación para sumar imágenes.');
      return;
    }
    if (isPureDemo(editor.serialize())) setArt({});
    let ok = 0;
    for (const f of imgs) {
      try {
        await editor.addImageFile(f);
        ok++;
      } catch (err) {
        console.warn('[mockup3d] no se pudo leer', f.name, err);
      }
    }
    if (dead) return;
    if (!ok) {
      toast('No se pudo leer esa imagen. ¿Está dañada o es un formato raro?', 'error');
      if (!layersOf(editor.serialize()).length) setArt(demoState());
      return;
    }
    setTab('design');
    toast(!webgl ? 'Diseño aplicado.' : isMobile() ? 'Diseño aplicado. Tocalo y arrastralo para ubicarlo.' : 'Diseño aplicado. Arrastralo sobre el producto para ubicarlo.', 'ok');
    touchHinted = true;
    focusArea(editor.activeArea);
  }

  on(fileInput, 'change', () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = '';
    void addFiles(files);
  });

  // El lienzo del editor tiene su propio drop (ubica la imagen donde cae): el
  // resto de la app la recibe acá.
  const inEditorStage = (t: EventTarget | null): boolean => t instanceof Node && editorStage.contains(t);
  const hasFiles = (ev: DragEvent): boolean => Array.from(ev.dataTransfer?.types ?? []).includes('Files');
  on(root, 'dragover', (ev: DragEvent) => {
    if (!hasFiles(ev)) return;
    const mine = !inEditorStage(ev.target);
    dropEl.hidden = !mine;
    if (!mine) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
  });
  on(root, 'dragleave', (ev: DragEvent) => {
    if (!ev.relatedTarget || !root.contains(ev.relatedTarget as Node)) dropEl.hidden = true;
  });
  on(root, 'drop', (ev: DragEvent) => {
    dropEl.hidden = true;
    if (!hasFiles(ev) || inEditorStage(ev.target)) return;
    ev.preventDefault();
    void addFiles(Array.from(ev.dataTransfer?.files ?? []));
  });

  on(window, 'paste', (ev: ClipboardEvent) => {
    // Con el lienzo 2D a la vista, pegar es del editor.
    if (editorVisible()) return;
    const files = Array.from(ev.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    ev.preventDefault();
    void addFiles(files);
  });

  // --------------------------------------------------------------- acciones ----
  let helpOpener: HTMLElement | null = null;
  /** Con un diálogo abierto, lo de atrás no se enfoca ni se acciona. */
  const shell = [q<HTMLElement>('.m3-topbar'), q<HTMLElement>('.m3-body')];
  function syncShellInert(): void {
    const open = !modalEl.hidden || !confirmEl.hidden;
    for (const e of shell) e.inert = open;
  }

  function openHelp(open: boolean): void {
    if (open) helpOpener = document.activeElement as HTMLElement | null;
    modalEl.hidden = !open;
    syncShellInert();
    if (open) modalEl.querySelector<HTMLElement>('[data-act="help-close"]')?.focus();
    else helpOpener?.focus?.();
  }
  // Único enfocable del modal: Tab se queda ahí.
  on(modalEl, 'keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'Tab') return;
    ev.preventDefault();
    modalEl.querySelector<HTMLElement>('[data-act="help-close"]')?.focus();
  });

  /** Confirmación propia (el `confirm()` nativo rompe la estética y en
   *  pantalla completa directamente la cierra). */
  let confirmDone: ((ok: boolean) => void) | null = null;
  function askConfirm(title: string, text: string, okLabel: string): Promise<boolean> {
    confirmDone?.(false);
    const opener = document.activeElement as HTMLElement | null;
    q<HTMLElement>('#m3-confirm-title').textContent = title;
    q<HTMLElement>('#m3-confirm-text').textContent = text;
    q<HTMLElement>('[data-confirm="yes"]').textContent = okLabel;
    confirmEl.hidden = false;
    syncShellInert();
    q<HTMLElement>('[data-confirm="no"]').focus();
    return new Promise((resolve) => {
      confirmDone = (ok) => {
        confirmDone = null;
        confirmEl.hidden = true;
        syncShellInert();
        if (!ok) opener?.focus?.();
        resolve(ok);
      };
    });
  }
  on(confirmEl, 'click', (ev: MouseEvent) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-confirm]');
    if (b) confirmDone?.(b.dataset.confirm === 'yes');
    else if (ev.target === confirmEl) confirmDone?.(false);
  });
  // El foco no se escapa del diálogo mientras está abierto.
  on(confirmEl, 'keydown', (ev: KeyboardEvent) => {
    if (ev.key !== 'Tab') return;
    const btns = Array.from(confirmEl.querySelectorAll<HTMLElement>('[data-confirm]'));
    const i = btns.indexOf(document.activeElement as HTMLElement);
    ev.preventDefault();
    btns[(i + (ev.shiftKey ? btns.length - 1 : 1)) % btns.length]?.focus();
  });

  on(root, 'click', (ev: MouseEvent) => {
    const t = (ev.target as HTMLElement).closest<HTMLElement>('[data-act],[data-mode],[data-tab]');
    if (!t || !root.contains(t)) {
      if (ev.target === modalEl) openHelp(false);
      return;
    }
    if (t.classList.contains('m3-mode')) return setMode(t.dataset.mode as ViewMode);
    if (t.classList.contains('m3-tab')) {
      if (sheetDragged) return; // fue un arrastre de la hoja, no un toque
      // En mobile, tocar la pestaña activa pliega / despliega la hoja; ir a
      // otra la abre (plegada casi no muestra contenido).
      if (isMobile()) {
        if (session.tab === t.dataset.tab) root.classList.toggle('is-sheet-open');
        else root.classList.add('is-sheet-open');
      }
      return setTab(t.dataset.tab as TabId);
    }
    switch (t.dataset.act) {
      case 'upload':
        fileInput.click();
        break;
      case 'export':
        void exportImage();
        break;
      case 'help':
        openHelp(true);
        break;
      case 'help-close':
        openHelp(false);
        break;
      case 'restart':
        void askConfirm('¿Empezar de cero?', 'Se borra tu diseño y vuelven el producto, la escena y los ajustes por defecto. No se puede deshacer.', 'Empezar de cero').then((ok) => {
          if (ok && !dead) restart();
        });
        break;
      case 'gallery':
        session.galleryCollapsed = !session.galleryCollapsed;
        galleryEl.classList.toggle('is-collapsed', session.galleryCollapsed);
        scheduleSave();
        break;
      case 'spin':
        setAutoRotate(!autoRotate);
        break;
      case 'reset':
        resetView();
        break;
      case 'full':
        toggleFullscreen();
        break;
      case 'sheet':
        if (!sheetDragged) root.classList.toggle('is-sheet-open');
        break;
      case 'reload':
        flushSave();
        location.reload();
        break;
    }
  });

  on(document, 'fullscreenchange', () => syncFullUi(document.fullscreenElement === work || immersive));

  // La hoja inferior de mobile se abre o cierra arrastrando la tira de
  // pestañas (además del chevron).
  let sheetDrag: { y: number; id: number } | null = null;
  let sheetDragged = false;
  on(tabsEl, 'pointerdown', (ev: PointerEvent) => {
    sheetDragged = false;
    sheetDrag = isMobile() ? { y: ev.clientY, id: ev.pointerId } : null;
  });
  on(window, 'pointermove', (ev: PointerEvent) => {
    if (!sheetDrag || ev.pointerId !== sheetDrag.id) return;
    const dy = ev.clientY - sheetDrag.y;
    if (Math.abs(dy) < 24) return;
    root.classList.toggle('is-sheet-open', dy < 0);
    sheetDragged = true;
    sheetDrag = null;
  });
  const endSheetDrag = (): void => {
    sheetDrag = null;
  };
  on(window, 'pointerup', endSheetDrag);
  on(window, 'pointercancel', endSheetDrag);

  // Contexto WebGL perdido (proceso de GPU caído, pestaña en segundo plano
  // en mobile): el motor se recupera solo si el navegador lo devuelve, pero
  // mientras tanto el visor queda vacío y hay que decirlo.
  let ctxLost = false;
  let lostTimer = 0;
  const lostText = q<HTMLElement>('.m3-lost-text');
  const reloadBtn = q<HTMLElement>('[data-act="reload"]');
  on(studio.canvas, 'webglcontextlost', () => {
    ctxLost = true;
    lostEl.hidden = false;
    lostEl.classList.remove('is-stuck');
    reloadBtn.hidden = true;
    lostText.textContent = 'Recuperando…';
    if (lostTimer) clearTimeout(lostTimer);
    lostTimer = later(() => {
      lostEl.classList.add('is-stuck');
      reloadBtn.hidden = false;
      lostText.textContent = 'No volvió sola. Recargá la página para seguir: tu sesión se guarda antes de recargar.';
    }, 4000);
  });
  on(studio.canvas, 'webglcontextrestored', () => {
    ctxLost = false;
    if (lostTimer) clearTimeout(lostTimer);
    lostTimer = 0;
    lostEl.hidden = true;
  });

  let overViewer = false;
  on(viewer, 'pointerenter', () => (overViewer = true));
  on(viewer, 'pointerleave', () => (overViewer = false));

  on(window, 'keydown', (ev: KeyboardEvent) => {
    if (!root.isConnected) return;
    if (!confirmEl.hidden) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        confirmDone?.(false);
      }
      return;
    }
    if (!modalEl.hidden) {
      if (ev.key === 'Escape' || ev.key === '?') {
        ev.preventDefault();
        openHelp(false);
      }
      return;
    }
    if (isTyping(ev.target)) return;
    if (job || mounting) return; // exportando o montando: no se toca el producto
    const mod = ev.ctrlKey || ev.metaKey;
    const key = ev.key.toLowerCase();
    if (immersive && ev.key === 'Escape') {
      ev.preventDefault();
      setImmersive(false);
      return;
    }
    if (mod && key === 'e') {
      ev.preventDefault();
      void exportImage();
      return;
    }
    // Con el lienzo 2D a la vista, deshacer/rehacer lo atiende el editor.
    if (mod && (key === 'z' || key === 'y') && !editorVisible()) {
      ev.preventDefault();
      if (key === 'y' || ev.shiftKey) editor.redo();
      else editor.undo();
      return;
    }
    // Capa elegida sobre el 3D (con el lienzo oculto el editor no escucha).
    const inField = (ev.target as HTMLElement | null)?.tagName === 'INPUT'; // un deslizador con foco usa las flechas
    if (!inField && !editorVisible() && editor.selection()) {
      const SEL_KEYS: Record<string, SelectionAction> = {
        Delete: 'remove', Backspace: 'remove', Escape: 'deselect',
        ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
        '+': 'grow', '=': 'grow', '-': 'shrink', _: 'shrink',
      };
      const act: SelectionAction | undefined = mod ? (key === 'd' ? 'duplicate' : undefined) : ev.altKey ? undefined : SEL_KEYS[ev.key];
      if (act) {
        ev.preventDefault();
        editor.actOnSelection(act);
        return;
      }
    }
    if (mod || ev.altKey) return;
    if (/^[1-9]$/.test(ev.key)) {
      const v = def.views[Number(ev.key) - 1];
      if (v && webgl) {
        if (autoRotate) setAutoRotate(false);
        goView(v.id, true);
      }
    } else if (key === 'r') {
      resetView();
    } else if (key === 'f') {
      toggleFullscreen();
    } else if (ev.key === '?') {
      openHelp(true);
    } else if (ev.key === ' ') {
      // En el editor 2D el espacio es la "mano": sólo gira si el cursor está
      // sobre el 3D o el editor no está a la vista.
      // Con el foco en un control (botón, interruptor, deslizador…) el espacio
      // es de ese control.
      const onControl = !!(ev.target as HTMLElement | null)?.closest?.('button, a[href], input, select, textarea, summary, [role="button"], [tabindex]:not([tabindex="-1"])');
      if (webgl && !onControl && (overViewer || !editorVisible())) {
        ev.preventDefault();
        setAutoRotate(!autoRotate);
      }
    }
  });

  on(window, 'pagehide', () => flushSave());
  on(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushSave();
  });

  // --------------------------------------------------------------- arranque ----
  applySceneAll();
  buildSceneTab();
  buildExportTab();
  setMode(session.mode);
  setTab(session.tab);
  galleryEl.classList.toggle('is-collapsed', session.galleryCollapsed);

  studio.onFrame = () => {
    frames++;
    lastFrame = performance.now();
  };

  if (!PRODUCTS.length) {
    hudName.textContent = 'No hay productos disponibles';
    window.__mk3dReady = true;
  } else {
    // Producto estrella: la remera si existe; si no, el primero del registro.
    const star = PRODUCTS.find((p) => /remera|t-?shirt|tee/i.test(p.id)) ?? PRODUCTS[0];
    const initial = (restored && getProduct(restored.productId)) || star;
    def = initial;
    const t0 = performance.now();
    setBusy(true);
    const boot = async (): Promise<void> => {
      let art: Record<string, ArtAreaState> | null = null;
      let missing = 0;
      if (restored && initial.id === restored.productId) {
        // Las imágenes del usuario viven en IndexedDB: se traen antes de montar.
        const got = await hydrateArt(restored.art);
        if (dead) return;
        missing = got.missing;
        const un = unpackArt(got.art);
        if (layersOf(un).length || Object.values(un).some(areaHasContent)) art = un;
      }
      pruneImages(restored?.art ?? {});
      await mountProduct(initial, art, true);
      if (dead) return;
      if (restored?.artLost) toast('La vez pasada tu diseño no entró en el almacenamiento del navegador y no se pudo guardar.', 'error');
      else if (missing) toast(missing === 1 ? 'No se pudo recuperar una imagen de tu diseño.' : `No se pudieron recuperar ${missing} imágenes de tu diseño.`, 'error');
    };
    void boot().then(() => {
      // "Lista" = el producto ya se dibujó, el arte llegó a la textura y pasó
      // un rato sin frames nuevos (terminó la entrada de cámara).
      const base = artChanges;
      const poll = (): void => {
        if (dead) return;
        const now = performance.now();
        const drawn = !webgl || (frames > 0 && now - lastFrame > 350);
        const artIn = artChanges > base || !layersOf(artCache).length || now - t0 > 2500;
        if ((drawn && artIn) || now - t0 > 6000) {
          window.__mk3dReady = true;
          later(hideTip, 9000); // la pista no se queda para siempre
        } else later(poll, 60);
      };
      poll();
    });
  }

  if (import.meta.env.DEV) {
    window.__m3 = {
      studio,
      session,
      productId: () => def.id,
      products: () => PRODUCTS.map((p) => p.id),
      selectProduct: (id) => {
        const p = getProduct(id);
        return p ? mountProduct(p, null) : Promise.resolve();
      },
      isDemo: () => isPureDemo(editor.serialize()),
      layerCount: () => layersOf(editor.serialize()).length,
      art: () => editor.serialize(),
      flushSave,
      webgl,
    };
  }

  // ---------------------------------------------------------------- cleanup ----
  return () => {
    if (dead) return;
    flushSave();
    dead = true;
    mountSeq++;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    if (hoverRaf) cancelAnimationFrame(hoverRaf);
    for (const d of disposers) d();
    imageStore.onSettled = null;
    editor.onSelection = null;
    for (const p of [...productPickers, ...scenePickers]) p.destroy();
    if (document.fullscreenElement === work) void document.exitFullscreen();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    studio.onFrame = null;
    editor.destroy();
    studio.dispose();
    root.remove();
    if (window.__m3?.studio === studio) delete window.__m3;
  };
}
