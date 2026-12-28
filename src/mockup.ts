import { buildMaps, workSize, type GarmentMaps } from './mockupmaps.ts';
import { MockupRenderer } from './mockuprender.ts';
import {
  drawLayers,
  halfSize,
  hitTest,
  layerCorners,
  layerHandles,
  type Handle,
  type Layer,
  type Point,
} from './mockuplayers.ts';
import { removeSolidBackground } from './mockupbg.ts';
import { cornerColor } from './pixelize.ts';
import { createColorPicker } from './colorpicker.ts';

const SESSION_KEY = 'dt-mockup-session';
const CAP_DIM = 1000; // tope de las copias que se persisten en localStorage
const DESIGN_MAX_DIM = 4096; // lado mayor máximo al exportar sólo el diseño

type Mode = 'remera' | 'mousepad';

// Copia acotada de una imagen a dataURL PNG (conserva transparencia).
function cappedDataURL(img: HTMLImageElement, max = CAP_DIM): string {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  let w = iw;
  let h = ih;
  const m = Math.max(iw, ih);
  if (m > max) {
    const r = max / m;
    w = Math.max(1, Math.round(iw * r));
    h = Math.max(1, Math.round(ih * r));
  }
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/png');
}

// Íconos del candado de proporción (SVG a mano, heredan el color del botón).
const lockIcon = (shackle: string): string =>
  `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor" stroke="none"/><path d="${shackle}"/></svg>`;
const LOCK_CLOSED = lockIcon('M5 7V5a3 3 0 0 1 6 0v2');
const LOCK_OPEN = lockIcon('M5 7V5a3 3 0 0 1 5.6-1.5');

let idSeq = 0;
function nextId(): string {
  idSeq += 1;
  return `L${idSeq}`;
}

const TEMPLATE = `
  <div class="tool-mockup">
    <header class="topbar">
      <div class="topbar-left">
        <a class="back-link" href="#/">← Inicio</a>
        <h1>Generador de Mockups</h1>
        <nav class="mk-switch" aria-label="Modo del generador de mockups">
          <a href="#/mockup" title="Productos 3D listos para vestir con tu diseño"><span class="mk-long">Estudio 3D</span><span class="mk-short">3D</span></a>
          <a href="#/mockup-foto" class="is-active" aria-current="page" title="Diseñá sobre la foto de tu propia prenda"><span class="mk-long">Desde una foto</span><span class="mk-short">Foto</span></a>
        </nav>
      </div>
      <div class="topbar-actions">
        <div class="export-actions" id="export-actions">
          <button id="export-design" type="button" title="Sólo el diseño, en PNG con fondo transparente">Exportar diseño</button>
          <button id="export-png" type="button" class="primary" title="La prenda con el diseño aplicado">Exportar mockup</button>
        </div>
      </div>
    </header>
    <main class="layout">
      <section class="stage">
        <div id="mk-stage" class="pa-stage">
          <div class="pa-empty" id="mk-empty">
            <p>Subí la foto de la prenda (o arrastrala acá) para empezar.</p>
          </div>
          <div class="mk-canvas-wrap" id="mk-canvas-wrap" hidden>
            <canvas id="mk-canvas" class="mk-canvas"></canvas>
            <canvas id="mk-overlay" class="mk-overlay"></canvas>
          </div>
        </div>
        <p id="mk-info" class="info"></p>
      </section>
      <aside class="controls" id="mk-controls"></aside>
    </main>
    <div id="mobile-actions-slot"></div>
  </div>`;

interface State {
  garment: HTMLImageElement | null;
  garmentSrc: string | null;
  maps: GarmentMaps | null;
  layers: Layer[];
  selectedId: string | null;
  displace: number; // 0..100 (relieve)
  shade: number; // 0..100 (sombreado)
  mode: Mode;
}

export function mountMockup(app: HTMLElement): () => void {
  app.innerHTML = TEMPLATE;

  const stage = app.querySelector<HTMLElement>('#mk-stage')!;
  const empty = app.querySelector<HTMLElement>('#mk-empty')!;
  const wrap = app.querySelector<HTMLElement>('#mk-canvas-wrap')!;
  const glCanvas = app.querySelector<HTMLCanvasElement>('#mk-canvas')!;
  const overlay = app.querySelector<HTMLCanvasElement>('#mk-overlay')!;
  const info = app.querySelector<HTMLElement>('#mk-info')!;
  const controls = app.querySelector<HTMLElement>('#mk-controls')!;

  const state: State = {
    garment: null,
    garmentSrc: null,
    maps: null,
    layers: [],
    selectedId: null,
    displace: 45,
    shade: 60,
    mode: 'remera',
  };

  let renderer: MockupRenderer | null = null;
  const artCanvas = document.createElement('canvas');
  const artCtx = artCanvas.getContext('2d')!;

  let glError = false;

  // zoom de la vista (no se persiste): 1 = ajustar a la vista; >1 = acercar
  const ZOOM_MAX = 8;
  let zoom = 1;
  let renderZoom = (): void => {};

  // pickers de color activos (sus popovers viven en <body>): se destruyen en
  // cada reconstrucción del panel y al desmontar la vista.
  const pickers: { destroy: () => void }[] = [];

  // Regenera la fuente que se dibuja de una capa (con o sin fondo quitado).
  function refreshLayerSource(l: Layer): void {
    l.render = l.removeBg ? removeSolidBackground(l.img, l.bgColor, l.bgTolerance) : null;
  }

  // ---- ciclo de dibujo (coalescido con rAF) ----
  let rafId = 0;
  function requestDraw(): void {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      composite();
      renderGL();
      drawOverlay();
    });
  }

  function renderOpts() {
    return {
      displace: (state.displace / 100) * 0.08,
      shade: (state.shade / 100) * 1.5,
      mid: state.maps ? state.maps.avgLum : 0.5,
    };
  }

  function composite(): void {
    if (!state.maps) return;
    drawLayers(artCtx, state.layers);
    renderer?.setArtwork(artCanvas);
  }

  function renderGL(): void {
    if (!renderer || !state.maps) return;
    renderer.render(renderOpts());
  }

  // ---- selección (overlay) ----
  function selected(): Layer | null {
    return state.layers.find((l) => l.id === state.selectedId) ?? null;
  }

  function drawOverlay(): void {
    const octx = overlay.getContext('2d')!;
    octx.clearRect(0, 0, overlay.width, overlay.height);
    const l = selected();
    if (!l || !state.maps) return;
    const s = overlay.width / state.maps.width;
    const pts = layerCorners(l);
    octx.save();
    octx.strokeStyle = '#33ff88';
    octx.lineWidth = 1.5;
    octx.setLineDash([5, 4]);
    octx.beginPath();
    pts.forEach((p, i) => {
      const x = p.x * s;
      const y = p.y * s;
      if (i === 0) octx.moveTo(x, y);
      else octx.lineTo(x, y);
    });
    octx.closePath();
    octx.stroke();
    // tiradores de redimensión
    octx.setLineDash([]);
    octx.fillStyle = '#33ff88';
    octx.strokeStyle = '#04140a';
    octx.lineWidth = 1;
    for (const hd of layerHandles(l)) {
      const hx = hd.x * s;
      const hy = hd.y * s;
      octx.beginPath();
      octx.rect(hx - 4, hy - 4, 8, 8);
      octx.fill();
      octx.stroke();
    }
    octx.restore();
  }

  // ---- dimensionado para encajar en el escenario ----
  function fit(): void {
    if (!state.maps) return;
    const availW = stage.clientWidth - 32;
    const availH = stage.clientHeight - 32;
    if (availW <= 0 || availH <= 0) return;
    // escala base = ajustar a la vista; el zoom la multiplica
    const base = Math.min(availW / state.maps.width, availH / state.maps.height, 1);
    const scale = base * zoom;
    const w = Math.max(1, Math.round(state.maps.width * scale));
    const h = Math.max(1, Math.round(state.maps.height * scale));
    wrap.style.width = `${w}px`;
    wrap.style.height = `${h}px`;
    stage.classList.toggle('pa-zoomed', zoom > 1.001);
    overlay.width = w;
    overlay.height = h;
    drawOverlay();
  }

  // Cambia el zoom manteniendo fijo en pantalla el punto de la prenda que está
  // bajo (cx, cy) — por defecto, el centro del escenario.
  function setZoom(z: number, cx?: number, cy?: number): void {
    if (!state.maps) return;
    const next = Math.min(ZOOM_MAX, Math.max(1, z));
    if (next === zoom) return;
    const sr = stage.getBoundingClientRect();
    const ax = cx ?? sr.left + sr.width / 2;
    const ay = cy ?? sr.top + sr.height / 2;
    const before = wrap.getBoundingClientRect();
    const fx = (ax - before.left) / before.width;
    const fy = (ay - before.top) / before.height;
    zoom = next;
    fit();
    const after = wrap.getBoundingClientRect();
    stage.scrollLeft += after.left + fx * after.width - ax;
    stage.scrollTop += after.top + fy * after.height - ay;
    renderZoom();
  }

  function updateInfo(): void {
    if (!state.maps) {
      info.textContent = '';
      return;
    }
    info.textContent =
      `Lienzo ${state.maps.width} × ${state.maps.height} px  ·  ` +
      `${state.layers.length} capa${state.layers.length === 1 ? '' : 's'}`;
  }

  // ====================== carga de la prenda ======================
  function setGarment(img: HTMLImageElement, src: string): void {
    state.garment = img;
    state.garmentSrc = src;
    const maps = buildMaps(img);
    state.maps = maps;
    glCanvas.width = maps.width;
    glCanvas.height = maps.height;
    artCanvas.width = maps.width;
    artCanvas.height = maps.height;

    if (!renderer && !glError) {
      try {
        renderer = new MockupRenderer(glCanvas);
      } catch {
        glError = true;
      }
    }
    if (glError) {
      empty.hidden = false;
      empty.innerHTML = '<p>Tu navegador no soporta WebGL, necesario para el render.</p>';
      return;
    }
    renderer!.setGarment(img);
    renderer!.setDisplacement(maps.displacement);

    empty.hidden = true;
    wrap.hidden = false;
    zoom = 1;
    fit();
    composite();
    renderGL();
    drawOverlay();
    updateInfo();
    buildControls();
    scheduleSave();
  }

  function loadGarmentFile(file: File): void {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const { w, h } = workSize(img.naturalWidth, img.naturalHeight);
        // guardamos una copia acotada al tamaño de trabajo para persistir
        const src = w === img.naturalWidth ? (reader.result as string) : cappedDataURL(img, Math.max(w, h));
        setGarment(img, src);
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }

  // ====================== capas ======================
  function addLayerFile(file: File): void {
    if (!file.type.startsWith('image/') || !state.maps) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const nw = img.naturalWidth;
        const nh = img.naturalHeight;
        // tamaño inicial: ~40% del ancho de la prenda
        const scale = (0.4 * state.maps!.width) / nw;
        const layer: Layer = {
          id: nextId(),
          name: file.name.replace(/\.[^.]+$/, '') || 'capa',
          img,
          src: cappedDataURL(img),
          nw,
          nh,
          x: state.maps!.width / 2,
          y: state.maps!.height / 2,
          scaleX: scale,
          scaleY: scale,
          rotation: 0,
          opacity: 1,
          removeBg: false,
          bgColor: cornerColor(img),
          bgTolerance: 0.12,
          lockAspect: true,
          render: null,
        };
        state.layers.push(layer);
        state.selectedId = layer.id;
        requestDraw();
        updateInfo();
        buildControls();
        scheduleSave();
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  }

  function removeLayer(id: string): void {
    state.layers = state.layers.filter((l) => l.id !== id);
    if (state.selectedId === id) state.selectedId = null;
    requestDraw();
    updateInfo();
    buildControls();
    scheduleSave();
  }

  // mueve la capa en el orden de z (dir -1 = atrás, +1 = adelante)
  function reorder(id: string, dir: number): void {
    const i = state.layers.findIndex((l) => l.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= state.layers.length) return;
    const [l] = state.layers.splice(i, 1);
    state.layers.splice(j, 0, l);
    requestDraw();
    buildControls();
    scheduleSave();
  }

  // ====================== interacción en el lienzo ======================
  function toGarment(e: PointerEvent): { x: number; y: number } {
    const rect = glCanvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * (state.maps?.width ?? 0),
      y: ((e.clientY - rect.top) / rect.height) * (state.maps?.height ?? 0),
    };
  }

  interface DragState {
    id: string;
    dx: number;
    dy: number;
  }
  interface ResizeState {
    id: string;
    sx: number;
    sy: number;
    corner: boolean;
    ux: Point; // ejes locales de la capa (rotación fija durante el gesto)
    uy: Point;
    anchor: Point; // tirador opuesto, que queda fijo
    hw0: number; // semi-tamaño al empezar (para el aspecto en esquinas)
    hh0: number;
    nw: number;
    nh: number;
  }
  let dragging: DragState | null = null;
  let resizing: ResizeState | null = null;
  // desplazamiento de la vista (con zoom): arrastrando el fondo, con Espacio
  // apretado o con el botón del medio
  let panning: { x: number; y: number; left: number; top: number } | null = null;
  let spaceDown = false;

  function startPan(e: PointerEvent): void {
    overlay.setPointerCapture(e.pointerId);
    panning = { x: e.clientX, y: e.clientY, left: stage.scrollLeft, top: stage.scrollTop };
  }

  // Tirador bajo el punto (coords de la prenda), con radio ~9px de pantalla.
  function handleAt(l: Layer, px: number, py: number): Handle | null {
    if (!state.maps) return null;
    const r = (9 * state.maps.width) / overlay.width;
    for (const hd of layerHandles(l)) {
      if (Math.abs(px - hd.x) <= r && Math.abs(py - hd.y) <= r) return hd;
    }
    return null;
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (!state.maps) return;
    if (zoom > 1.001 && (spaceDown || e.button === 1)) {
      e.preventDefault();
      startPan(e);
      return;
    }
    const p = toGarment(e);
    const sel = selected();
    // 1) tirador de la capa seleccionada → redimensionar
    if (sel) {
      const hd = handleAt(sel, p.x, p.y);
      if (hd) {
        overlay.setPointerCapture(e.pointerId);
        const c = Math.cos(sel.rotation);
        const s = Math.sin(sel.rotation);
        const ux = { x: c, y: s };
        const uy = { x: -s, y: c };
        const { hw, hh } = halfSize(sel);
        resizing = {
          id: sel.id,
          sx: hd.sx,
          sy: hd.sy,
          corner: hd.corner,
          ux,
          uy,
          anchor: {
            x: sel.x - hd.sx * hw * ux.x - hd.sy * hh * uy.x,
            y: sel.y - hd.sx * hw * ux.y - hd.sy * hh * uy.y,
          },
          hw0: hw,
          hh0: hh,
          nw: sel.nw,
          nh: sel.nh,
        };
        return;
      }
    }
    // 2) cuerpo de una capa → mover / seleccionar
    const hit = hitTest(state.layers, p.x, p.y);
    if (hit) {
      overlay.setPointerCapture(e.pointerId);
      dragging = { id: hit.id, dx: p.x - hit.x, dy: p.y - hit.y };
      if (state.selectedId !== hit.id) {
        state.selectedId = hit.id;
        buildControls();
      }
      drawOverlay();
    } else {
      if (state.selectedId) {
        state.selectedId = null;
        drawOverlay();
        buildControls();
      }
      // 3) fondo → mover la vista (si hay zoom)
      if (zoom > 1.001) startPan(e);
    }
  });

  overlay.addEventListener('pointermove', (e) => {
    if (panning && overlay.hasPointerCapture(e.pointerId)) {
      stage.scrollLeft = panning.left - (e.clientX - panning.x);
      stage.scrollTop = panning.top - (e.clientY - panning.y);
      return;
    }
    if (resizing && overlay.hasPointerCapture(e.pointerId)) {
      const l = state.layers.find((x) => x.id === resizing!.id);
      if (!l) return;
      const { ux, uy, anchor, sx, sy, hw0, hh0, nw, nh, corner } = resizing;
      const p = toGarment(e);
      const ax = p.x - anchor.x;
      const ay = p.y - anchor.y;
      // distancia del ancla al puntero proyectada sobre cada eje local
      const dX = ax * ux.x + ay * ux.y;
      const dY = ax * uy.x + ay * uy.y;
      let hw = sx !== 0 ? (sx * dX) / 2 : hw0;
      let hh = sy !== 0 ? (sy * dY) / 2 : hh0;
      if (corner) {
        // esquina: un solo factor para ambos ejes → mantiene el aspecto
        let f = Math.max(hw / hw0, hh / hh0);
        if (!Number.isFinite(f) || f < 0.02) f = 0.02;
        hw = hw0 * f;
        hh = hh0 * f;
      }
      hw = Math.max(2, hw);
      hh = Math.max(2, hh);
      l.scaleX = (2 * hw) / nw;
      l.scaleY = (2 * hh) / nh;
      // reubicar el centro para que el ancla quede fija
      l.x = anchor.x + sx * hw * ux.x + sy * hh * uy.x;
      l.y = anchor.y + sx * hw * ux.y + sy * hh * uy.y;
      requestDraw();
      syncSelected();
      return;
    }
    if (dragging && overlay.hasPointerCapture(e.pointerId)) {
      const l = state.layers.find((x) => x.id === dragging!.id);
      if (!l) return;
      const p = toGarment(e);
      l.x = p.x - dragging.dx;
      l.y = p.y - dragging.dy;
      requestDraw();
      return;
    }
    // hover: cursor según esté o no sobre un tirador
    const sel = selected();
    if (sel) {
      const p = toGarment(e);
      overlay.style.cursor = handleAt(sel, p.x, p.y) ? 'crosshair' : 'grab';
    }
  });

  const endDrag = (e: PointerEvent) => {
    if (panning) {
      if (overlay.hasPointerCapture(e.pointerId)) overlay.releasePointerCapture(e.pointerId);
      panning = null;
      return;
    }
    if ((dragging || resizing) && overlay.hasPointerCapture(e.pointerId)) {
      overlay.releasePointerCapture(e.pointerId);
      dragging = null;
      resizing = null;
      scheduleSave();
    }
  };
  overlay.addEventListener('pointerup', endDrag);
  overlay.addEventListener('pointercancel', endDrag);

  // rueda = escalar la capa seleccionada; Shift+rueda = rotarla
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) return; // zoom de la vista: lo maneja el stage
    const l = selected();
    if (!l) return;
    e.preventDefault();
    if (e.shiftKey) {
      l.rotation += (e.deltaY < 0 ? -1 : 1) * (Math.PI / 90); // 2°
    } else {
      const f = e.deltaY < 0 ? 1.06 : 1 / 1.06;
      l.scaleX = Math.max(4 / l.nw, l.scaleX * f);
      l.scaleY = Math.max(4 / l.nh, l.scaleY * f);
    }
    requestDraw();
    syncSelected();
    scheduleSave();
  };
  overlay.addEventListener('wheel', onWheel, { passive: false });

  // Ctrl/⌘ + rueda (o pellizco en el trackpad) = zoom hacia el cursor. El
  // factor sale del delta, acotado, para que el pellizco sea suave y la rueda
  // del mouse no salte de más.
  const onZoomWheel = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey) || !state.maps) return;
    e.preventDefault();
    const d = Math.max(-30, Math.min(30, e.deltaY));
    setZoom(zoom * Math.exp(-d * 0.005), e.clientX, e.clientY);
  };
  stage.addEventListener('wheel', onZoomWheel, { passive: false });

  // Espacio apretado = modo "mano" para mover la vista
  const isTyping = (t: EventTarget | null): boolean => {
    const tag = (t as HTMLElement | null)?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON';
  };
  const onSpaceDown = (e: KeyboardEvent) => {
    if (e.code !== 'Space' || isTyping(e.target) || zoom <= 1.001) return;
    e.preventDefault();
    spaceDown = true;
  };
  const onSpaceUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') spaceDown = false;
  };
  window.addEventListener('keydown', onSpaceDown);
  window.addEventListener('keyup', onSpaceUp);

  // ====================== panel de controles ======================
  let syncSelected = (): void => {};

  function buildControls(): void {
    pickers.forEach((p) => p.destroy());
    pickers.length = 0;
    controls.innerHTML = '';
    syncSelected = () => {};
    renderZoom = () => {};

    // --- Prenda ---
    const gG = group('Prenda');
    const up = uploadLabel(state.garment ? 'Cambiar foto' : 'Subir foto de la prenda', 'image/*', (f) =>
      loadGarmentFile(f),
    );
    gG.appendChild(up);
    gG.appendChild(
      selectRow('Tipo', state.mode, [
        { value: 'remera', label: 'Remera / buzo (con relieve)' },
        { value: 'mousepad', label: 'Mousepad (plano)' },
      ], (v) => {
        state.mode = v as Mode;
        if (state.mode === 'mousepad') state.displace = 0;
        else if (state.displace === 0) state.displace = 45;
        buildControls();
        requestDraw();
        scheduleSave();
      }),
    );

    // --- Relieve y sombra ---
    const gR = group('Relieve y sombra');
    if (!state.garment) {
      gR.appendChild(hint('Subí la foto de la prenda para habilitar el render.'));
    }
    gR.appendChild(
      rangeRow('Fuerza de relieve', state.displace, 0, 100, 1, (v) => {
        state.displace = v;
        requestDraw();
        scheduleSave();
      }),
    );
    gR.appendChild(
      rangeRow('Intensidad de sombra', state.shade, 0, 100, 1, (v) => {
        state.shade = v;
        requestDraw();
        scheduleSave();
      }),
    );
    gR.appendChild(
      hint('El diseño toma los pliegues y sombras de la foto. El relieve deforma el dibujo; la sombra lo oscurece/aclara según la tela.'),
    );

    // --- Vista (zoom) ---
    if (state.garment) {
      const gV = group('Vista');
      const zoomHead = document.createElement('div');
      zoomHead.className = 'control-label';
      const zoomLbl = document.createElement('span');
      zoomLbl.textContent = 'Zoom';
      const zoomBadge = document.createElement('span');
      zoomBadge.className = 'pa-value';
      zoomHead.append(zoomLbl, zoomBadge);
      gV.appendChild(zoomHead);
      const zoomRow = document.createElement('div');
      zoomRow.className = 'pa-brush-row';
      const zoomOut = document.createElement('button');
      zoomOut.type = 'button';
      zoomOut.textContent = '−';
      zoomOut.title = 'Alejar';
      zoomOut.addEventListener('click', () => setZoom(zoom / 1.25));
      const zoomIn = document.createElement('button');
      zoomIn.type = 'button';
      zoomIn.textContent = '+';
      zoomIn.title = 'Acercar';
      zoomIn.addEventListener('click', () => setZoom(zoom * 1.25));
      const zoomFit = document.createElement('button');
      zoomFit.type = 'button';
      zoomFit.textContent = 'Ajustar';
      zoomFit.addEventListener('click', () => setZoom(1));
      zoomRow.append(zoomOut, zoomIn, zoomFit);
      gV.appendChild(zoomRow);
      gV.appendChild(
        hint('Ctrl/⌘ + rueda (o pellizco en el trackpad) para acercar. Con zoom, arrastrá el fondo o mantené Espacio para moverte.'),
      );
      renderZoom = () => {
        zoomBadge.textContent = `${Math.round(zoom * 100)}%`;
        zoomOut.disabled = zoom <= 1.001;
        zoomIn.disabled = zoom >= ZOOM_MAX - 0.001;
        zoomFit.disabled = zoom <= 1.001;
      };
      renderZoom();
    }

    // --- Capas ---
    const gL = group('Capas');
    const addBtn = uploadLabel('+ Agregar imágenes', 'image/*', (f) => addLayerFile(f), true);
    if (!state.garment) {
      addBtn.classList.add('mk-disabled');
    }
    gL.appendChild(addBtn);

    if (!state.layers.length) {
      gL.appendChild(hint('Las imágenes se apilan acá. Arrastrá cada una sobre la prenda para moverla; rueda para escalar, Shift+rueda para rotar.'));
    }

    // listadas de arriba (frente) hacia abajo (fondo)
    const list = document.createElement('div');
    list.className = 'mk-layers';
    for (let i = state.layers.length - 1; i >= 0; i--) {
      list.appendChild(layerRow(state.layers[i]));
    }
    gL.appendChild(list);
  }

  function layerRow(l: Layer): HTMLElement {
    const isSel = l.id === state.selectedId;
    const row = document.createElement('div');
    row.className = 'mk-layer' + (isSel ? ' is-active' : '');

    const head = document.createElement('div');
    head.className = 'mk-layer-head';
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'mk-layer-name';
    name.textContent = l.name;
    name.title = 'Seleccionar';
    name.addEventListener('click', () => {
      state.selectedId = isSel ? null : l.id;
      drawOverlay();
      buildControls();
    });
    const up = iconBtn('▲', 'Traer al frente', () => reorder(l.id, +1));
    const down = iconBtn('▼', 'Enviar al fondo', () => reorder(l.id, -1));
    const del = iconBtn('✕', 'Eliminar', () => removeLayer(l.id));
    del.classList.add('mk-del');
    head.append(name, up, down, del);
    row.appendChild(head);

    if (isSel) {
      const body = document.createElement('div');
      body.className = 'mk-layer-body';
      // candado: al editar un lado en el panel, el otro lo acompaña conservando
      // la proporción que tenga la capa en ese momento
      const lock = document.createElement('button');
      lock.type = 'button';
      lock.className = 'mk-icon mk-lock';
      const renderLock = (): void => {
        lock.innerHTML = l.lockAspect ? LOCK_CLOSED : LOCK_OPEN;
        lock.classList.toggle('is-active', l.lockAspect);
        lock.setAttribute('aria-pressed', String(l.lockAspect));
        lock.title = l.lockAspect
          ? 'Proporción bloqueada: ancho y alto cambian juntos'
          : 'Proporción libre: ancho y alto son independientes';
        lock.setAttribute('aria-label', 'Mantener proporción');
      };
      renderLock();
      lock.addEventListener('click', () => {
        l.lockAspect = !l.lockAspect;
        renderLock();
        scheduleSave();
      });
      const clampScale = (v: number): number => Math.min(SIZE_MAX, Math.max(SIZE_MIN, v)) / 100;
      const wCtl = sizeRow(
        'Ancho %',
        l.scaleX * 100,
        (v) => {
          const ratio = l.scaleY / l.scaleX;
          l.scaleX = v / 100;
          if (l.lockAspect && Number.isFinite(ratio)) {
            l.scaleY = clampScale(v * ratio);
            hCtl.set(l.scaleY * 100);
          }
          requestDraw();
          scheduleSave();
        },
        lock,
      );
      const hCtl = sizeRow('Alto %', l.scaleY * 100, (v) => {
        const ratio = l.scaleX / l.scaleY;
        l.scaleY = v / 100;
        if (l.lockAspect && Number.isFinite(ratio)) {
          l.scaleX = clampScale(v * ratio);
          wCtl.set(l.scaleX * 100);
        }
        requestDraw();
        scheduleSave();
      });
      const wRow = wCtl.row;
      const hRow = hCtl.row;
      const rotRow = rangeRow('Rotación °', Math.round((l.rotation * 180) / Math.PI), -180, 180, 'any', (v) => {
        l.rotation = (v * Math.PI) / 180;
        requestDraw();
        scheduleSave();
      });
      const opRow = rangeRow('Opacidad %', Math.round(l.opacity * 100), 0, 100, 1, (v) => {
        l.opacity = v / 100;
        requestDraw();
        scheduleSave();
      });
      body.append(wRow, hRow, rotRow, opRow);

      // quitar fondo de color sólido
      const bgToggle = toggleRow('Quitar fondo', l.removeBg, (v) => {
        l.removeBg = v;
        refreshLayerSource(l);
        buildControls();
        requestDraw();
        scheduleSave();
      });
      body.appendChild(bgToggle);

      if (l.removeBg) {
        const bgRow = document.createElement('div');
        bgRow.className = 'control-row';
        const bgName = document.createElement('span');
        bgName.className = 'control-label';
        const bgText = document.createElement('span');
        bgText.textContent = 'Color de fondo';
        bgName.appendChild(bgText);
        const picker = createColorPicker({
          getColor: () => l.bgColor,
          getAlpha: () => 1,
          hasAlpha: false,
          onChange: (hex) => {
            l.bgColor = hex.toUpperCase();
            refreshLayerSource(l);
            requestDraw();
            scheduleSave();
          },
        });
        pickers.push(picker);
        bgRow.append(bgName, picker.swatch);
        body.appendChild(bgRow);

        body.appendChild(
          rangeRow('Tolerancia %', Math.round(l.bgTolerance * 100), 0, 100, 1, (v) => {
            l.bgTolerance = v / 100;
            refreshLayerSource(l);
            requestDraw();
            scheduleSave();
          }),
        );
        body.appendChild(
          hint('Vuelve transparente el color de la esquina (o el que elijas). Ideal para diseños sobre fondo blanco.'),
        );
      }

      row.appendChild(body);

      // mantener sliders en sincronía al escalar/rotar con la rueda o los tiradores
      const rotInput = rotRow.querySelector<HTMLInputElement>('input')!;
      const rotBadge = rotRow.querySelector<HTMLElement>('.pa-value')!;
      syncSelected = () => {
        wCtl.set(l.scaleX * 100);
        hCtl.set(l.scaleY * 100);
        const rv = String(Math.round((l.rotation * 180) / Math.PI));
        rotInput.value = rv;
        rotBadge.textContent = rv;
      };
    }
    return row;
  }

  // ---- fábricas de UI (mismas clases que el resto del toolbox) ----
  function group(title: string): HTMLElement {
    const section = document.createElement('div');
    section.className = 'control-group';
    const h = document.createElement('h2');
    h.textContent = title;
    section.appendChild(h);
    controls.appendChild(section);
    return section;
  }

  function hint(text: string): HTMLElement {
    const p = document.createElement('p');
    p.className = 'pa-hint';
    p.textContent = text;
    return p;
  }

  function uploadLabel(text: string, accept: string, onFiles: (f: File) => void, multiple = false): HTMLElement {
    const label = document.createElement('label');
    label.className = 'pa-upload';
    label.textContent = text;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.hidden = true;
    input.multiple = multiple;
    input.addEventListener('change', () => {
      const files = Array.from(input.files ?? []);
      for (const f of files) onFiles(f);
      input.value = '';
    });
    label.appendChild(input);
    return label;
  }

  function iconBtn(text: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mk-icon';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function labelRow(text: string, stack = false): [HTMLElement, HTMLElement] {
    const row = document.createElement('label');
    row.className = stack ? 'control-row control-row--stack' : 'control-row';
    const name = document.createElement('span');
    name.className = 'control-label';
    const t = document.createElement('span');
    t.textContent = text;
    name.appendChild(t);
    row.appendChild(name);
    return [row, name];
  }

  // redondea a 1 decimal para mostrar (sin ensuciar el badge con 37.99999)
  const fmt = (v: number): string => String(Math.round(v * 10) / 10);

  function rangeRow(
    text: string,
    value: number,
    min: number,
    max: number,
    step: number | string,
    onChange: (v: number) => void,
  ): HTMLElement {
    const [row, name] = labelRow(text, true);
    const badge = document.createElement('span');
    badge.className = 'pa-value';
    badge.textContent = fmt(value);
    name.appendChild(badge);
    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'pa-range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      badge.textContent = fmt(v);
      onChange(v);
    });
    row.appendChild(input);
    return row;
  }

  // Como rangeRow, pero el valor es un campo numérico editable (para el ancho
  // y alto de una capa). La barra llega hasta 400 %; tipeando se puede pasar
  // de ese tope. `set` refleja un cambio hecho desde afuera (tiradores, rueda).
  const SIZE_MIN = 1;
  const SIZE_SLIDER_MAX = 400;
  const SIZE_MAX = 2000;
  function sizeRow(
    text: string,
    value: number,
    onChange: (v: number) => void,
    extra?: HTMLElement, // control adicional a la izquierda del campo (el candado)
  ): { row: HTMLElement; set: (v: number) => void } {
    // un <div> y no un <label>: con dos campos adentro, el clic en la barra
    // le robaría el foco al campo numérico
    const row = document.createElement('div');
    row.className = 'control-row control-row--stack';
    const name = document.createElement('span');
    name.className = 'control-label';
    const t = document.createElement('span');
    t.textContent = text;
    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'mk-num';
    num.min = String(SIZE_MIN);
    num.max = String(SIZE_MAX);
    num.step = 'any';
    num.inputMode = 'decimal';
    num.setAttribute('aria-label', text);
    const field = document.createElement('span');
    field.className = 'mk-num-wrap';
    if (extra) field.appendChild(extra);
    field.appendChild(num);
    name.append(t, field);
    const range = document.createElement('input');
    range.type = 'range';
    range.className = 'pa-range';
    range.min = String(SIZE_MIN);
    range.max = String(SIZE_SLIDER_MAX);
    range.step = 'any';
    range.setAttribute('aria-label', text);
    row.append(name, range);

    let cur = value;
    const show = (): void => {
      num.value = fmt(cur);
    };
    range.value = String(cur);
    show();

    range.addEventListener('input', () => {
      cur = Number(range.value);
      show();
      onChange(cur);
    });
    // mientras se tipea se aplica en vivo, sin reescribir el campo
    num.addEventListener('input', () => {
      const v = parseFloat(num.value.replace(',', '.'));
      if (!Number.isFinite(v) || v < SIZE_MIN) return;
      cur = Math.min(SIZE_MAX, v);
      range.value = String(cur);
      onChange(cur);
    });
    // al salir del campo (o Enter) se normaliza lo que quedó escrito
    num.addEventListener('change', show);
    num.addEventListener('blur', show);
    num.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') num.blur();
    });
    num.addEventListener('focus', () => num.select());

    return {
      row,
      set: (v: number) => {
        cur = v;
        range.value = String(v);
        if (document.activeElement !== num) show();
      },
    };
  }

  function toggleRow(text: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
    const [row] = labelRow(text);
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'toggle-input';
    input.checked = value;
    input.addEventListener('change', () => onChange(input.checked));
    row.appendChild(input);
    return row;
  }

  function selectRow(
    text: string,
    value: string,
    options: { value: string; label: string }[],
    onChange: (v: string) => void,
  ): HTMLElement {
    const [row] = labelRow(text, true);
    const select = document.createElement('select');
    for (const o of options) {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      select.appendChild(opt);
    }
    select.value = value;
    select.addEventListener('change', () => onChange(select.value));
    row.appendChild(select);
    return row;
  }

  buildControls();

  // ====================== drag & drop sobre el escenario ======================
  stage.addEventListener('dragover', (e) => {
    e.preventDefault();
    stage.classList.add('is-dragover');
  });
  stage.addEventListener('dragleave', () => stage.classList.remove('is-dragover'));
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('is-dragover');
    const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    if (!state.garment) loadGarmentFile(files[0]);
    else for (const f of files) addLayerFile(f);
  });

  // ====================== teclado ======================
  const onKey = (e: KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedId) {
      e.preventDefault();
      removeLayer(state.selectedId);
    }
  };
  window.addEventListener('keydown', onKey);

  // ====================== exportación ======================
  function exportPNG(): void {
    if (!renderer || !state.maps) {
      alert('Primero subí la foto de la prenda.');
      return;
    }
    composite();
    renderGL(); // sin overlay (el overlay vive en otro canvas)
    const out = document.createElement('canvas');
    out.width = glCanvas.width;
    out.height = glCanvas.height;
    out.getContext('2d')!.drawImage(glCanvas, 0, 0);
    const a = document.createElement('a');
    a.download = 'mockup.png';
    a.href = out.toDataURL('image/png');
    a.click();
  }
  app.querySelector<HTMLButtonElement>('#export-png')!.addEventListener('click', exportPNG);

  // Sólo el diseño: las capas tal como están acomodadas (posición, escala,
  // rotación, opacidad, fondo quitado), planas —sin la prenda ni su deformación
  // y sombreado—, sobre fondo transparente y recortadas a su contorno. Se
  // re-dibuja desde las imágenes fuente a la mayor resolución disponible en
  // vez de copiar el lienzo de trabajo, que está acotado al tamaño de la prenda.
  function exportDesign(): void {
    if (!state.layers.length) {
      alert('Primero agregá un diseño.');
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let k = 1; // px de salida por px de prenda
    for (const l of state.layers) {
      for (const c of layerCorners(l)) {
        minX = Math.min(minX, c.x);
        minY = Math.min(minY, c.y);
        maxX = Math.max(maxX, c.x);
        maxY = Math.max(maxY, c.y);
      }
      // escala a la que esta capa queda a su resolución nativa
      const s = Math.min(Math.abs(l.scaleX), Math.abs(l.scaleY));
      if (s > 0) k = Math.max(k, 1 / s);
    }
    const bw = maxX - minX;
    const bh = maxY - minY;
    if (!(bw > 0 && bh > 0)) return;
    k = Math.min(k, DESIGN_MAX_DIM / Math.max(bw, bh));

    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(bw * k));
    out.height = Math.max(1, Math.round(bh * k));
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(out.width / bw, out.height / bh);
    ctx.translate(-minX, -minY);
    drawLayers(ctx, state.layers, false);

    out.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.download = 'diseno.png';
      a.href = url;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }
  app.querySelector<HTMLButtonElement>('#export-design')!.addEventListener('click', exportDesign);

  // ====================== autosave en localStorage ======================
  let saveTimer: number | null = null;
  function scheduleSave(): void {
    if (saveTimer != null) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveSession, 500);
  }
  function saveSession(): void {
    if (saveTimer != null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!state.garmentSrc) return;
    const layers = state.layers.map((l) => ({
      id: l.id,
      name: l.name,
      src: l.src,
      nw: l.nw,
      nh: l.nh,
      x: l.x,
      y: l.y,
      scaleX: l.scaleX,
      scaleY: l.scaleY,
      rotation: l.rotation,
      opacity: l.opacity,
      removeBg: l.removeBg,
      bgColor: l.bgColor,
      bgTolerance: l.bgTolerance,
      lockAspect: l.lockAspect,
    }));
    const data = {
      v: 1,
      garment: state.garmentSrc,
      displace: state.displace,
      shade: state.shade,
      mode: state.mode,
      layers,
    };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(data));
    } catch {
      /* localStorage lleno: no se pudo guardar */
    }
  }

  // ====================== restaurar sesión ======================
  (function restoreSession(): void {
    let data: Record<string, unknown> | null = null;
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }
    if (!data || typeof data.garment !== 'string') return;
    if (typeof data.displace === 'number') state.displace = data.displace;
    if (typeof data.shade === 'number') state.shade = data.shade;
    if (data.mode === 'remera' || data.mode === 'mousepad') state.mode = data.mode;
    const savedLayers = Array.isArray(data.layers) ? (data.layers as Record<string, unknown>[]) : [];

    const gimg = new Image();
    gimg.onload = () => {
      setGarment(gimg, data!.garment as string);
      // Se crean las capas en orden (preserva el z-index) y la imagen se
      // decodifica en segundo plano; cada onload repinta. drawLayers ignora
      // las que aún no cargaron (drawImage es no-op con una imagen a medias).
      for (const lraw of savedLayers) {
        if (typeof lraw.src !== 'string') continue;
        const img = new Image();
        const id = typeof lraw.id === 'string' ? lraw.id : nextId();
        const layer: Layer = {
          id,
          name: typeof lraw.name === 'string' ? lraw.name : 'capa',
          img,
          src: lraw.src,
          nw: num(lraw.nw, 1),
          nh: num(lraw.nh, 1),
          x: num(lraw.x, state.maps!.width / 2),
          y: num(lraw.y, state.maps!.height / 2),
          scaleX: num(lraw.scaleX, num(lraw.scale, 1)),
          scaleY: num(lraw.scaleY, num(lraw.scale, 1)),
          rotation: num(lraw.rotation, 0),
          opacity: num(lraw.opacity, 1),
          removeBg: lraw.removeBg === true,
          bgColor: typeof lraw.bgColor === 'string' ? lraw.bgColor : '#FFFFFF',
          bgTolerance: num(lraw.bgTolerance, 0.12),
          lockAspect: lraw.lockAspect !== false,
          render: null,
        };
        const m = /^L(\d+)$/.exec(id);
        if (m) idSeq = Math.max(idSeq, Number(m[1]));
        state.layers.push(layer);
        img.onload = () => {
          if (layer.removeBg) refreshLayerSource(layer);
          requestDraw();
        };
        img.src = lraw.src;
      }
      updateInfo();
      buildControls();
      requestDraw();
    };
    gimg.src = data.garment as string;
  })();

  function num(v: unknown, def: number): number {
    return typeof v === 'number' && Number.isFinite(v) ? v : def;
  }

  // ====================== responsive / cleanup ======================
  const exportActions = app.querySelector<HTMLElement>('#export-actions')!;
  const topbarActions = app.querySelector<HTMLElement>('.topbar-actions')!;
  const mobileSlot = app.querySelector<HTMLElement>('#mobile-actions-slot')!;
  const mobileMq = window.matchMedia('(max-width: 760px)');
  function placeExportActions(): void {
    if (mobileMq.matches) mobileSlot.appendChild(exportActions);
    else topbarActions.appendChild(exportActions);
  }
  placeExportActions();
  mobileMq.addEventListener('change', placeExportActions);

  const onResize = () => fit();
  window.addEventListener('resize', onResize);

  return () => {
    saveSession();
    if (rafId) cancelAnimationFrame(rafId);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    mobileMq.removeEventListener('change', placeExportActions);
    overlay.removeEventListener('wheel', onWheel);
    stage.removeEventListener('wheel', onZoomWheel);
    window.removeEventListener('keydown', onSpaceDown);
    window.removeEventListener('keyup', onSpaceUp);
    pickers.forEach((p) => p.destroy());
    renderer?.dispose();
  };
}
