// Modelo de capas del mockup y geometría pura (sin WebGL, sin UI).
// Todo se mide en píxeles del lienzo de trabajo (resolución de la prenda).

export interface Layer {
  id: string;
  name: string;
  img: HTMLImageElement; // imagen fuente ya decodificada
  src: string; // dataURL, para persistir en localStorage
  nw: number; // ancho natural de la imagen
  nh: number; // alto natural
  x: number; // centro X en px de la prenda
  y: number; // centro Y
  scaleX: number; // factor sobre el ancho natural
  scaleY: number; // factor sobre el alto natural
  rotation: number; // radianes
  opacity: number; // 0..1
  lockAspect: boolean; // candado: ancho y alto se editan juntos en el panel
  removeBg: boolean; // quitar fondo de color sólido
  bgColor: string; // color de fondo a quitar (HEX)
  bgTolerance: number; // 0..1
  render: HTMLCanvasElement | null; // fuente procesada (fondo quitado), o null
}

export interface Point {
  x: number;
  y: number;
}

// Ejes locales de la capa en coords del mundo (según su rotación).
function axes(l: Layer): { ux: Point; uy: Point } {
  const c = Math.cos(l.rotation);
  const s = Math.sin(l.rotation);
  return { ux: { x: c, y: s }, uy: { x: -s, y: c } };
}

// Semi-ancho / semi-alto de la capa (ya escalados).
export function halfSize(l: Layer): { hw: number; hh: number } {
  return { hw: (l.nw * l.scaleX) / 2, hh: (l.nh * l.scaleY) / 2 };
}

// Compone todas las capas (en orden de z, de atrás hacia adelante) sobre el
// contexto dado, que debe estar dimensionado a la resolución de la prenda.
// Con `clear = false` no limpia el lienzo y respeta la transformación que ya
// tenga el contexto (para exportar el diseño a otra escala / recorte).
export function drawLayers(ctx: CanvasRenderingContext2D, layers: Layer[], clear = true): void {
  if (clear) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  for (const l of layers) {
    const w = l.nw * l.scaleX;
    const h = l.nh * l.scaleY;
    ctx.save();
    ctx.globalAlpha = l.opacity;
    ctx.translate(l.x, l.y);
    ctx.rotate(l.rotation);
    ctx.drawImage(l.render ?? l.img, -w / 2, -h / 2, w, h);
    ctx.restore();
  }
}

// Las 4 esquinas de la capa (ya rotadas/escaladas) en coords de la prenda.
export function layerCorners(l: Layer): Point[] {
  const { hw, hh } = halfSize(l);
  const { ux, uy } = axes(l);
  const corner = (sx: number, sy: number): Point => ({
    x: l.x + sx * hw * ux.x + sy * hh * uy.x,
    y: l.y + sx * hw * ux.y + sy * hh * uy.y,
  });
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

export interface Handle {
  sx: number; // -1 | 0 | 1
  sy: number; // -1 | 0 | 1
  x: number; // posición en coords de la prenda
  y: number;
  corner: boolean; // true = esquina (mantiene aspecto); false = lado
}

// Los 8 tiradores (4 esquinas + 4 lados) en coords de la prenda.
export function layerHandles(l: Layer): Handle[] {
  const { hw, hh } = halfSize(l);
  const { ux, uy } = axes(l);
  const signs: Array<[number, number]> = [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
  ];
  return signs.map(([sx, sy]) => ({
    sx,
    sy,
    x: l.x + sx * hw * ux.x + sy * hh * uy.x,
    y: l.y + sx * hw * ux.y + sy * hh * uy.y,
    corner: sx !== 0 && sy !== 0,
  }));
}

// Capa más al frente cuyo rectángulo (rotado) contiene el punto, o null.
export function hitTest(layers: Layer[], px: number, py: number): Layer | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    const dx = px - l.x;
    const dy = py - l.y;
    // llevar el punto al espacio local de la capa (rotación inversa)
    const c = Math.cos(-l.rotation);
    const s = Math.sin(-l.rotation);
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    const { hw, hh } = halfSize(l);
    if (lx >= -hw && lx <= hw && ly >= -hh && ly <= hh) return l;
  }
  return null;
}
