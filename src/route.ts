// La ruta vive en el hash, con una query opcional: `#/color?c=1ABC9C`.

/** Ruta del hash sin la query: `/color` (o `/` si está vacío). */
export function routePath(hash = location.hash): string {
  const path = hash.replace(/^#/, '').split('?')[0].replace(/\/+$/, '');
  return path || '/';
}

/** Parámetros de la ruta actual. Son datos de afuera: validalos antes de usarlos. */
export function getRouteParams(hash = location.hash): URLSearchParams {
  const i = hash.indexOf('?');
  return new URLSearchParams(i < 0 ? '' : hash.slice(i + 1));
}

/**
 * Actualiza los parámetros de la ruta actual sin volver a montar la herramienta.
 * Los que no se nombran quedan igual; `null` o `undefined` borra el parámetro.
 * Por defecto reemplaza la entrada del historial; `push: true` suma una (volver
 * atrás sí remonta la herramienta con los parámetros anteriores).
 */
export function setRouteParams(
  params: Record<string, string | number | null | undefined>,
  opts: { push?: boolean } = {},
): void {
  const next = getRouteParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined) next.delete(k);
    else next.set(k, String(v));
  }
  const q = next.toString();
  const hash = `#${routePath()}${q ? `?${q}` : ''}`;
  if (hash === location.hash) return;
  if (opts.push) history.pushState(history.state, '', hash);
  else history.replaceState(history.state, '', hash);
}
