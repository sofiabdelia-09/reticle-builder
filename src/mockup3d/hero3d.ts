// Visor 3D de la portada: el motor del Estudio con un producto girando y un
// arte de ejemplo. El inicio lo importa con `import()` (nunca estático), así
// three.js baja aparte y no pesa en la primera carga.
import { createStudio } from './studio.ts';
import { pickDemoArt } from './demoart.ts';
import { defaultOptions, getProduct, resolvePrintAreas } from './registry.ts';
import type { OptionValue, PrintArea, ProductDef } from './types.ts';

export interface Hero3d {
  setProduct: (id: string) => void;
  dispose: () => void;
}

const ART_CAP = 1024; // lado mayor del lienzo de arte: alcanza para la portada

function kindOf(def: ProductDef, area: PrintArea): 'apparel' | 'wrap' | 'screen' | 'paper' | 'any' {
  if (/wrap|label|etiqueta/i.test(area.id)) return 'wrap';
  if (def.category === 'indumentaria') return 'apparel';
  if (def.category === 'dispositivos') return 'screen';
  if (def.category === 'papeleria') return 'paper';
  if (def.category === 'packaging') return 'wrap';
  return area.width / area.height > 1.9 ? 'wrap' : 'any';
}

function artFor(def: ProductDef, options: Record<string, OptionValue>): Record<string, HTMLCanvasElement> {
  const out: Record<string, HTMLCanvasElement> = {};
  for (const area of resolvePrintAreas(def, options)) {
    const k = Math.min(1, ART_CAP / Math.max(area.width, area.height));
    const c = document.createElement('canvas');
    c.width = Math.round(area.width * k);
    c.height = Math.round(area.height * k);
    const ctx = c.getContext('2d');
    if (ctx) {
      const art = pickDemoArt({ aspect: area.width / area.height, tone: 'light', kind: kindOf(def, area) });
      // Un motivo suelto respira un poco; un estampado a sangre cubre la zona.
      const fill = art.fullBleed ? 1 : 0.86;
      const w = c.width * fill;
      const h = c.height * fill;
      ctx.translate((c.width - w) / 2, (c.height - h) / 2);
      art.draw(ctx, w, h);
    }
    out[area.id] = c;
  }
  return out;
}

/** Lanza si no hay WebGL: quien llama muestra otra cosa. */
export function mountHero3d(host: HTMLElement, productId: string): Hero3d {
  const studio = createStudio({ host });
  studio.setScene('studio-dark');
  studio.setBackdrop({ type: 'transparent' });
  studio.setShadowStrength(0.55);
  // El motor pone un damero para que el fondo transparente se lea como tal;
  // acá el producto flota sobre la portada.
  studio.canvas.style.background = 'none';
  host.style.background = 'none';

  const setProduct = (id: string): void => {
    const def = getProduct(id);
    if (!def) return;
    const options = defaultOptions(def);
    studio.setProduct(def, options, artFor(def, options));
    studio.resetView();
    studio.setAutoRotate(true);
  };
  setProduct(productId);

  return { setProduct, dispose: () => studio.dispose() };
}
