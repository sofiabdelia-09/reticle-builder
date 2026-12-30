// CONTRATO del Estudio 3D de mockups. Todos los módulos de `src/mockup3d/`
// se programan contra estas interfaces. No cambiar firmas sin actualizar a
// todos los consumidores (motor, materiales, editor de arte, productos, UI).
//
// Convenciones de escena:
// - 1 unidad = 1 metro. Y arriba. El FRENTE del producto mira a +Z.
// - El producto se centra en X/Z. Si `placement` es 'ground' apoya en y = 0;
//   si es 'floating' queda centrado alrededor de y = 0 (el motor lo levanta).
// - El motor encuadra la cámara según el bounding box: el tamaño absoluto
//   sólo importa para que las proporciones y las texturas de detalle sean
//   creíbles.

import type * as THREE from 'three';

// ---------------------------------------------------------------- arte ----

/** Zona imprimible de un producto. Cada una tiene su propio lienzo 2D. */
export interface PrintArea {
  id: string; // 'front', 'back', 'wrap', 'screen'…
  label: string; // en español, para la UI ("Frente", "Espalda")
  /** Tamaño del lienzo de arte en px. La proporción DEBE ser la proporción
   *  física de la zona en el modelo. Lado mayor recomendado: 2048. */
  width: number;
  height: number;
  /** Medida real de la zona, para mostrar en la UI y exportar a escala. */
  physicalCm: { w: number; h: number };
  /** Dibujo opcional de guías en el editor 2D (silueta, zona segura, asa…).
   *  Se dibuja por encima del arte, sólo en el editor; nunca va a la textura. */
  drawGuide?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  /** Subzonas con nombre ("Escudo", "Pecho centro"…): el editor las ofrece
   *  como ubicaciones de un clic, alinea respecto de ellas y las usa de imán. */
  placements?: Placement[];
  /** Líneas de referencia con nombre ("Línea de axilas"): imán + alinear. */
  guides?: GuideLine[];
}

/** Subzona rectangular dentro de una zona imprimible. Coordenadas
 *  normalizadas 0..1 respecto de la zona (x a la derecha, y hacia abajo). */
export interface Placement {
  id: string;
  label: string; // español
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Línea de referencia: `axis: 'x'` es vertical (posición en x), 'y' horizontal. */
export interface GuideLine {
  id: string;
  label: string;
  axis: 'x' | 'y';
  pos: number; // 0..1 respecto de la zona
}

/** Arma subzonas a partir de medidas en cm (más cómodo al definir un producto). */
export function placementsCm(
  area: { w: number; h: number },
  items: { id: string; label: string; x: number; y: number; w: number; h: number }[],
): Placement[] {
  return items.map((p) => ({ id: p.id, label: p.label, x: p.x / area.w, y: p.y / area.h, w: p.w / area.w, h: p.h / area.h }));
}

// ----------------------------------------------------------- materiales ----

export type SurfaceKind =
  | 'cotton' // jersey de remera
  | 'fleece' // frisa de buzo
  | 'canvas' // lona (tote, gorra)
  | 'neoprene' // mousepad
  | 'ceramic' // taza
  | 'glossy-paper'
  | 'matte-paper'
  | 'cardboard' // cartón kraft
  | 'plastic' // plástico brillante
  | 'soft-plastic' // TPU / silicona mate
  | 'rubber'
  | 'metal' // aluminio pintado / anodizado
  | 'chrome' // metal pulido
  | 'glass'
  | 'screen' // pantalla emisiva de dispositivo
  | 'wood';

export interface SurfaceOpts {
  color?: string | number; // color base (HEX). Cada `kind` trae un default.
  roughness?: number; // pisa el default del kind
  metalness?: number;
  /** Repeticiones del detalle (trama/grano) por metro de UV. Default por kind. */
  detailScale?: number;
  side?: THREE.Side;
}

export interface PrintableOpts extends SurfaceOpts {
  /** Cómo se ve la tinta sobre la superficie.
   *  'ink' = se funde con el material (DTG/sublimado), toma su relieve.
   *  'vinyl' = capa apenas más lisa y brillante (DTF/vinilo).
   *  'gloss' = laminado brillante. 'emissive' = pantalla encendida. */
  finish?: 'ink' | 'vinyl' | 'gloss' | 'emissive';
}

/** Fábrica de materiales PBR compartida (la implementa `materials.ts`). */
export interface MaterialKit {
  /** Material sin impresión. Usa el atributo `uv` para el detalle. */
  surface(kind: SurfaceKind, opts?: SurfaceOpts): THREE.MeshPhysicalMaterial;
  /** Material con impresión: mezcla `art` (alfa premultiplicado NO; alfa
   *  recto) sobre el color base. Muestrea `art` con el atributo de geometría
   *  **`artUv`** (vec2): la zona imprimible ocupa [0,1]² (v = 1 arriba);
   *  fuera de ese rango no se imprime nada. El detalle (trama, normal map)
   *  sigue usando `uv`. La geometría DEBE traer ambos atributos. */
  printable(kind: SurfaceKind, art: THREE.Texture, opts?: PrintableOpts): THREE.MeshPhysicalMaterial;
  /** Cambia el color base de un material creado por el kit. */
  setColor(mat: THREE.Material, color: string | number): void;
  /** Libera las texturas de detalle cacheadas. */
  dispose(): void;
}

// ------------------------------------------------------------ productos ----

export type OptionValue = string | number | boolean;

/** Opcional en cualquier opción: si devuelve false, el control se oculta
 *  (p. ej. el diámetro sólo con la forma redonda). El valor se conserva. */
interface OptionVisibility {
  showWhen?: (options: Record<string, OptionValue>) => boolean;
}

export type ProductOption = OptionVisibility &
  (
    | { id: string; label: string; type: 'color'; default: string; swatches?: string[] }
    | { id: string; label: string; type: 'select'; default: string; choices: { value: string; label: string }[] }
    | { id: string; label: string; type: 'range'; default: number; min: number; max: number; step: number }
    | { id: string; label: string; type: 'toggle'; default: boolean }
  );

export interface CameraView {
  id: string; // 'front', 'three-quarter', 'back', 'detail', 'top'…
  label: string; // español
  /** Posición y objetivo en metros, en el sistema del producto ya ubicado
   *  (después de que el motor lo apoya/levanta). */
  position: [number, number, number];
  target: [number, number, number];
  fov?: number; // grados; default 35
}

export interface ProductBuildContext {
  THREE: typeof import('three');
  kit: MaterialKit;
  /** Una textura por zona imprimible (por `PrintArea.id`). Transparente donde
   *  no hay arte. Ya viene configurada (sRGB, anisotropía); no la dispongas. */
  art: Record<string, THREE.Texture>;
  /** Valores actuales de las opciones (por `ProductOption.id`). */
  options: Record<string, OptionValue>;
}

export interface ProductInstance {
  /** Raíz del producto. Las mallas deben tener castShadow/receiveShadow. */
  object: THREE.Object3D;
  /** Aplica una opción en vivo (p. ej. cambiar un color). Devolver `false`
   *  si esa opción requiere reconstruir: el motor llama a `build` de nuevo. */
  setOption?: (id: string, value: OptionValue) => boolean;
  /** Libera geometrías y materiales propios (no las texturas de `ctx.art`). */
  dispose(): void;
}

export interface ProductDef {
  id: string; // kebab-case, igual al nombre del archivo
  name: string; // español ("Remera", "Taza")
  category: 'indumentaria' | 'hogar' | 'papeleria' | 'packaging' | 'dispositivos' | 'accesorios';
  description: string; // una línea, español
  /** Orden en la galería (menor = primero). */
  order: number;
  /** Ícono SVG (string, viewBox 0 0 48 48, trazo `currentColor`, sin fill). */
  icon: string;
  placement: 'ground' | 'floating';
  printAreas: PrintArea[];
  /** Opcional: zonas que dependen de las opciones (tamaños con otra
   *  proporción o medida). Mismos `id` que `printAreas`, que queda como
   *  default. Usar `resolvePrintAreas(def, options)` de `registry.ts` en vez
   *  de leer `printAreas` directo. Una opción que cambia las zonas debe
   *  reconstruir (`setOption` → false) y el anfitrión vuelve a llamar a
   *  `editor.setAreas` + `studio.setProduct` (el motor conserva la cámara). */
  areasFor?: (options: Record<string, OptionValue>) => PrintArea[];
  options: ProductOption[];
  /** La primera vista es la inicial. Al menos 3. */
  views: CameraView[];
  /** Opcional: vistas que dependen de las opciones (tamaños que cambian el
   *  encuadre). Mismos `id`, `label` y orden que `views`; el motor las usa
   *  para posicionar la cámara y la UI sigue listando `views`. */
  viewsFor?: (options: Record<string, OptionValue>) => CameraView[];
  build(ctx: ProductBuildContext): ProductInstance;
}

// ---------------------------------------------------------------- motor ----

export interface ScenePreset {
  id: string;
  label: string; // español
  /** Miniatura CSS para el selector (un `background` válido). */
  swatch: string;
  /** Si el fondo de la escena es oscuro (para adaptar HUD/overlays). */
  dark: boolean;
}

export type Backdrop =
  | { type: 'scene' } // el fondo propio del preset de escena
  | { type: 'transparent' }
  | { type: 'color'; color: string }
  | { type: 'gradient'; from: string; to: string };

export interface RenderOpts {
  width: number;
  height: number;
  transparent?: boolean; // fuerza fondo transparente en este render
  type?: 'image/png' | 'image/jpeg' | 'image/webp';
  quality?: number;
}

export interface TurntableOpts {
  width: number;
  height: number;
  seconds: number; // duración de una vuelta completa
  fps: number;
  onProgress?: (p: number) => void; // 0..1
}

export interface ArtHit {
  areaId: string;
  u: number; // 0..1 dentro de la zona imprimible (u a la derecha)
  v: number; // 0..1, 0 = arriba del lienzo de arte (ya invertido)
}

/** Motor 3D (lo implementa `studio.ts` con `createStudio`). */
export interface Studio {
  readonly canvas: HTMLCanvasElement;
  readonly scenes: ScenePreset[];

  /** Monta un producto. `artCanvases` trae un lienzo por zona imprimible. */
  setProduct(def: ProductDef, options: Record<string, OptionValue>, artCanvases: Record<string, HTMLCanvasElement>): void;
  setOption(id: string, value: OptionValue): void;
  /** Avisar que el lienzo de arte de esa zona cambió (resube la textura). */
  invalidateArt(areaId?: string): void;

  setScene(id: string): void;
  setBackdrop(b: Backdrop): void;
  /** 0..1 */
  setShadowStrength(v: number): void;
  setFloorReflection(v: number): void;
  /** Exposición / intensidad de luz, 0..2 (1 = default). */
  setExposure(v: number): void;
  /** Rotación de la iluminación alrededor del producto, en grados. */
  setLightAngle(deg: number): void;

  /** Mueve la cámara (animado) a una vista del producto o a una libre. */
  setView(view: CameraView | string, animate?: boolean): void;
  resetView(): void;
  setAutoRotate(on: boolean): void;
  /** Distancia focal equivalente: fov en grados. */
  setFov(deg: number): void;

  /** Qué punto del arte hay bajo el cursor (para arrastrar sobre el modelo). */
  pickArt(clientX: number, clientY: number): ArtHit | null;
  /** Deshabilita la órbita mientras la UI arrastra arte sobre el modelo. */
  setOrbitEnabled(on: boolean): void;

  /** Render fuera de pantalla a la resolución pedida, con la vista actual. */
  renderToBlob(opts: RenderOpts): Promise<Blob>;
  /** Graba una vuelta completa (WebM) con la vista actual como arranque. */
  recordTurntable(opts: TurntableOpts): Promise<Blob>;

  /** Se llama en cada frame dibujado (para HUD/medidores). */
  onFrame: (() => void) | null;
  resize(): void;
  dispose(): void;
}

export interface StudioInit {
  /** Contenedor donde el motor inserta su <canvas> (lo llena al 100%). */
  host: HTMLElement;
}

// ------------------------------------------------------- editor de arte ----

/** Estado serializable del arte de UNA zona (lo define el editor). */
export type ArtAreaState = unknown;

/** Editor 2D de capas por zona imprimible (lo implementa `arteditor.ts`). */
export interface ArtEditor {
  /** Lienzos finales (sólo el arte, fondo transparente), uno por zona. Son
   *  los que consume el motor como textura. Estables mientras no cambie el
   *  producto. */
  readonly canvases: Record<string, HTMLCanvasElement>;
  /** Cambia de producto: crea lienzos para sus zonas. `state` restaura. */
  setAreas(areas: PrintArea[], state?: Record<string, ArtAreaState>): void;
  setActiveArea(id: string): void;
  readonly activeArea: string;
  /** Color del producto, para pintar el fondo del editor (no va al lienzo). */
  setSurfaceColor(color: string): void;
  addImageFile(file: File): Promise<void>;
  addText(text?: string): void;
  /** Mueve la capa seleccionada (o la de arriba) a un punto del lienzo; para
   *  arrastrar el arte directamente sobre el modelo 3D. u,v en 0..1. */
  moveSelectionTo(areaId: string, u: number, v: number): void;
  /** Selecciona la capa bajo ese punto. Devuelve si había alguna. */
  selectAt(areaId: string, u: number, v: number): boolean;
  hasContent(areaId?: string): boolean;
  undo(): void;
  redo(): void;
  serialize(): Record<string, ArtAreaState>;
  /** Exporta el arte de una zona a PNG transparente a su tamaño nativo. */
  exportArea(areaId: string): Promise<Blob>;
  destroy(): void;
}

export interface ArtEditorInit {
  /** Donde va el lienzo interactivo del editor. */
  stageHost: HTMLElement;
  /** Donde va el panel de capas y propiedades. */
  panelHost: HTMLElement;
  /** El lienzo final de esa zona cambió (redibujado). */
  onChange: (areaId: string) => void;
  /** Cambió algo persistible (para autosave). */
  onCommit?: () => void;
  /** El usuario cambió de zona desde las pestañas del panel del editor. */
  onAreaChange?: (areaId: string) => void;
}
