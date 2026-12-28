// Registro de productos: descubre `./products/*.ts` (cada archivo hace
// `export default def`). Agregar un producto es sólo sumar un archivo.

import type { OptionValue, PrintArea, ProductDef } from './types';

const modules = import.meta.glob('./products/*.ts', { eager: true }) as Record<string, { default?: unknown }>;

function isProductDef(v: unknown): v is ProductDef {
  const d = v as Partial<ProductDef> | null;
  return !!d && typeof d.id === 'string' && typeof d.build === 'function' && Array.isArray(d.printAreas) && Array.isArray(d.views);
}

const found: ProductDef[] = [];
for (const [path, mod] of Object.entries(modules)) {
  // Un archivo a medio escribir (sin default válido) no debe tumbar la galería.
  if (isProductDef(mod.default)) found.push(mod.default);
  else console.warn(`[mockup3d] ${path} no exporta un ProductDef por default; se ignora.`);
}

export const PRODUCTS: ProductDef[] = found.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

export function getProduct(id: string): ProductDef | undefined {
  return PRODUCTS.find((p) => p.id === id);
}

/** Opciones completas: los defaults del producto pisados por `partial`. */
export function defaultOptions(def: ProductDef, partial: Record<string, OptionValue> = {}): Record<string, OptionValue> {
  const out: Record<string, OptionValue> = {};
  for (const o of def.options) out[o.id] = o.default;
  return Object.assign(out, partial);
}

/** Zonas imprimibles vigentes para esas opciones (ver `ProductDef.areasFor`). */
export function resolvePrintAreas(def: ProductDef, options: Record<string, OptionValue> = {}): PrintArea[] {
  return def.areasFor ? def.areasFor(defaultOptions(def, options)) : def.printAreas;
}
