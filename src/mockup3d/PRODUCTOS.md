# Cómo escribir un producto del Estudio 3D

Un producto es **un archivo** en `src/mockup3d/products/<id>.ts` que hace `export default def` con un `ProductDef` (ver `types.ts`). El registro (`registry.ts`) lo descubre solo. El ejemplo de referencia es **`products/mousepad.ts`**: leelo entero antes de empezar, es corto.

La vara: que alguien lo mire y piense "es una foto". Silueta reconocible al instante, proporciones reales y un par de detalles que vendan realismo (costura, canto, asa, bisel).

## Anatomía

```ts
import * as THREE from 'three';
import type { ProductDef } from '../types';
import { roundedPlate, setArtUvPlanar, setShadows, disposeTree } from '../geo';

const def: ProductDef = {
  id: 'mousepad',               // = nombre del archivo, kebab-case
  name: 'Mousepad',             // español
  category: 'accesorios',
  description: 'Una línea, en español.',
  order: 40,                    // posición en la galería
  icon: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2">…</svg>',
  placement: 'ground',          // o 'floating'
  printAreas: [...],            // zonas imprimibles (default)
  options: [...],               // color / select / range / toggle
  views: [...],                 // 3+ vistas; la primera es la inicial
  build(ctx) {
    const root = new THREE.Group();
    // geometrías con `uv` (m) y, las imprimibles, `artUv`
    // materiales: ctx.kit.surface(kind, opts) / ctx.kit.printable(kind, ctx.art[areaId], opts)
    setShadows(root);
    return { object: root, setOption(id, value) { … }, dispose: () => disposeTree(root) };
  },
};
export default def;
```

`build` tiene que ser **puro y rápido** (se vuelve a llamar cada vez que cambia una opción que no es "en vivo"). No guardes estado a nivel de módulo. No dispongas `ctx.art[...]` (son del motor) ni los mapas de detalle (son del kit).

## Escala y orientación

- **1 unidad = 1 metro.** Medidas reales: una taza mide 0.095 de alto, no 1.
- **Y arriba. El frente del producto mira a +Z.** Centrado en X/Z.
- `placement: 'ground'`: la base apoya en **y = 0** (nada por debajo: el motor apoya según el bounding box, y algo que asome hace flotar todo). `'floating'`: centrado alrededor de y = 0; el motor lo levanta.
- Las `views` van en coordenadas locales del producto. Para `floating`, como si estuviera centrado en y = 0.

## `uv` y `artUv`

Toda geometría lleva **`uv` en metros** (así la trama del material no se estira; con `uv` en 0..1 la tela sale gigante). Las piezas imprimibles llevan además **`artUv`**: la zona ocupa [0,1]², v = 1 arriba, y fuera de ese rango no se imprime nada. Los helpers de `geo.ts` ya generan `uv` en metros; `artUv` lo asignás vos con:

- **`setArtUvPlanar(geo, { facing, center, width, height, rotation? })`** — cara plana o casi plana (pecho de una remera, tapa, pantalla). `width`/`height` en metros = `physicalCm / 100`. `facing` dice desde dónde se mira la cara (`'+z'` frente, `'-z'` espalda, `'+y'` desde arriba…): u siempre crece hacia la derecha del observador. Ojo: la proyección atraviesa la pieza, así que **sólo se la aplicás a la malla de esa cara** (las siluetas infladas ya vienen separadas en `front`/`back`; para un sólido, `splitByFacing`).
- **`setArtUvCylindrical(geo, { thetaCenter, thetaLength, yMin, yMax })`** — tazas, latas, botellas. Ángulos: 0 = frente (+Z), crecen hacia +X. El ancho físico de la zona es `thetaLength × radio`. La costura queda del lado opuesto y está resuelta (duplica vértices).

**La proporción del lienzo (`width/height` en px) tiene que ser la proporción física de la zona.** Lado mayor: 2048. Si no coincide, el arte sale estirado: verificalo con `art=grid` (el círculo tiene que verse redondo).

Si no hay un helper de `uv` que calce: `setUvPlanar(geo, facing)`, `setUvCylindrical(geo)` o `setUvBox(geo)` (por normal dominante; sirve para cualquier sólido).

## Helpers de `geo.ts`

| Necesito… | Usar |
|---|---|
| Placa de planta redondeada: mousepad, posavasos, celular, tablet, tarjeta, tapa | `roundedPlate({ width, depth, thickness, cornerRadius, topEdge, bottomEdge })` → `{ top, side, bottom, outline }` (tres geometrías, un material cada una). Acostada en XZ; `rotateX(Math.PI / 2)` para pararla. |
| Caja con todas las aristas redondeadas | `roundedBox(w, h, d, radius)` |
| Cuerpo de revolución: taza, lata, botella, vaso, vela | `lathe(perfil, { segments })` con el perfil `[radio, y]` recorrido de abajo hacia arriba por afuera (y, si es hueco, bajando por adentro). `filletProfile([[r, y, radio?], …])` redondea las esquinas del perfil. |
| Asa, cordón, tira, ribete, cosido | `tubeAlong(curva o puntos, { radius, radiusY?, up?, closed?, radiusAt? })` |
| **Prenda, bolsa, almohadón, media, gorro plano** | **`inflate(contorno, { depth, rim, rimShare, falloff })`** → `{ front, back }` (ver abajo) |
| Contorno simétrico desde la mitad derecha | `mirrorOutline(puntos)` |
| Contorno de rectángulo redondeado | `roundedRectOutline(w, h, r)` → `{ points, normals }` |
| Arrugas / pliegues de tela | `wrinkle([front, back], { amplitude, scale, stretch, mask })` |
| Curvar (hoja que se comba, etiqueta) | `bend(geos, { angle, along, toward })` |
| Afinar (manga, vaso cónico) | `taper(geos, { along, scaleTo })` |
| Imprimir sólo una cara de un sólido | `splitByFacing(geo, '+z')` → `{ facing, rest }` |
| Menos draw calls | `mergeGeometries([...])` (completa `uv`/`artUv` faltantes) |
| Normales sin costura entre piezas | `recomputeNormals([a, b])` (suelda por posición) |
| Sombras / limpieza | `setShadows(root)`, `disposeTree(root)` |

### Silueta inflada

Dibujás el contorno 2D de la pieza **en el plano XY, en metros** (un `THREE.Shape` con curvas, o una lista de puntos; admite agujeros) y `inflate` devuelve dos mallas densas, frente (+Z) y dorso (−Z), que comparten borde y normales: no hay costura visible y cada cara lleva su material y su zona imprimible.

- `depth`: grosor máximo de la cara (desde el plano medio). Remera colgada: 0.012–0.02. Almohadón: 0.06–0.09.
- `rim`: radio del canto redondeado. `rimShare`: cuánto del grosor se gana ya en el canto (1 = losa de canto redondo, ~0.6 = prenda, ~0.2 = almohadón panzón).
- `falloff`: a qué distancia del borde llega al grosor máximo (default: el centro de la silueta). En prendas conviene 0.05–0.08 para que el cuerpo quede parejo y no como globo.
- `thicknessAt(x, y)`: multiplicador local (más volumen en el pecho, menos en el ruedo).
- `cell`: tamaño de triángulo (default lado mayor / 90, ~8 mil vértices por cara, 50–100 ms). Subilo si la pieza es chica en pantalla.
- Las esquinas vivas del contorno (más de 28°) se conservan; las curvas se remuestrean.

Después: `wrinkle([front, back], …)` para sacarle lo "inflable" (se apaga solo cerca del canto), `bend`/`taper` para darle caída, `setArtUvPlanar(front, { facing: '+z', … })` y `setArtUvPlanar(back, { facing: '-z', … })`. Pasá **siempre las dos mallas juntas** a los deformadores para que el borde siga cerrado.

Limitaciones honestas: es un "sándwich" simétrico. No modela aberturas (cuello abierto, boca de bolsa): eso se resuelve con piezas extra encima (ribetes con `tubeAlong`, otra silueta inflada más chica para el cuello, etc.).

## Materiales: `SurfaceKind` y `finish`

`ctx.kit.surface(kind, { color, roughness?, metalness?, detailScale? })` para lo que no se imprime; `ctx.kit.printable(kind, ctx.art[areaId], { color, finish })` para la zona imprimible (la malla tiene que traer `artUv`).

| Producto | kind | finish |
|---|---|---|
| Remera, musculosa | `cotton` | `ink` (DTG/sublimado) o `vinyl` (DTF) |
| Buzo, hoodie | `fleece` | `ink` / `vinyl` |
| Tote, bolsa para vino, mochila con cordón, neceser, saquito, gorra, almohadón | `canvas` | `ink` / `vinyl` |
| Mousepad | `neoprene` | `ink` |
| Taza | `ceramic` | `gloss` |
| Póster, tarjeta, libro | `matte-paper` / `glossy-paper` | `ink` / `gloss` |
| Caja, bolsa kraft | `cardboard` | `ink` |
| Botella, funda rígida | `plastic` | `gloss` |
| Funda de silicona | `soft-plastic` | `ink` |
| Lata, botella térmica | `metal` | `ink` / `gloss` |
| Pantalla de celular / notebook | `screen` | `emissive` |
| Detalles | `rubber`, `chrome`, `glass`, `wood` | — |

- `material.clone()` **no** copia la impresión: pedile otro material al kit.
- Para cambiar el color en vivo: `ctx.kit.setColor(mat, color)`.
- En `metal`, el cepillado corre a lo largo de `u`. `glass` usa transmisión (caro): pocas mallas.
- Una malla opaca delante de una zona imprimible **bloquea el clic** (`pickArt`); lo transparente lo deja pasar.

## Zonas imprimibles

`printAreas: [{ id, label, width, height, physicalCm, drawGuide? }]`. `drawGuide` dibuja guías sólo en el editor 2D (borde real, zona segura, dónde cae el asa).

Si un tamaño cambia la proporción o la medida de la zona, definí además **`areasFor(options)`** (mismos `id`) y hacé que esa opción reconstruya. `printAreas` queda con las del default. Quien consume zonas usa `resolvePrintAreas(def, options)` de `registry.ts`.

## Vistas

Mínimo 3; ideal 4–5: una "hero" en tres cuartos (la primera), frente, dorso si hay algo que ver, desde arriba, y un **detalle** que muestre el realismo. Posición y objetivo en metros, `fov` default 35.

- El motor asume aspecto 3:2 y sólo corrige si el producto se pasa por poco: **encuadrá vos** (el producto llenando 70–80 % del cuadro).
- Una vista cuyo `id` contenga `detail`, `detalle`, `close`, `macro` o `zoom` no se toca nunca.
- Si el tamaño depende de opciones, definí **`viewsFor(options)`** (mismos `id` y orden que `views`) como hace el mousepad.

## Opciones

`color` (con `swatches`), `select`, `range`, `toggle`. En `build` leelas de `ctx.options`.

Cualquier opción admite **`showWhen: (options) => boolean`**: si da `false`, el control se oculta en la pestaña Producto (el valor se conserva). Usalo para opciones que sólo aplican a una variante: el diámetro del mousepad redondo, el color del cosido si hay cosido, la cápsula si va la botella.

Si las vistas dependen de una opción (`viewsFor`: otra pose, otro tamaño), el motor re-encuadra solo al reconstruir mientras el usuario no haya movido la cámara. Dejá aire: en la app el visor es casi cuadrado y lleva HUD encima, así que una vista que llena el 95 % en 3:2 sale cortada.

`setOption(id, value)` devuelve **`true`** si aplicó el cambio en vivo (colores con `kit.setColor`: instantáneo, sin parpadeo) y **`false`** si hay que reconstruir (cambia geometría: el motor llama a `build` de nuevo y conserva la cámara). Regla: colores en vivo, todo lo demás reconstruye.

## Arnés de desarrollo

```
http://localhost:5173/dev/mk3d.html?product=<id>&view=<id>&scene=<id>&art=grid|demo|demo:<id>|none&opt.<id>=<valor>&rot=<grados>
```

Más: `bg=transparent|#hex|#hex,#hex`, `shadow`, `refl`, `exp`, `light`, `fov`, `auto=1`. Escenas: `studio-light`, `studio-dark`, `neutral-gray`, `sunset`, `neon`, `pastel`, `kraft`, `night-spot`, `mint`, `sky`. Expone `window.__studio` (para `setOption`, `setView({ id: 'detail-x', position, target, fov })`, `pickArt`…) y `window.__mk3d`.

`product=geolab&opt.item=cushion|tee|mug|plate|star|holes|box|sheet` muestra los helpers de `geo.ts` en acción (código en `devgeolab.ts`, buen lugar para copiar recetas).

## Checklist de calidad

Con `art=grid`:
- [ ] El arte está **derecho** en cada zona (flecha hacia arriba, 0,0 arriba a la izquierda, texto no espejado), también en el dorso.
- [ ] El círculo se ve **redondo** (zona sin estirar) y el borde rojo cae donde termina la zona.
- [ ] Un clic en el centro de la zona da `pickArt` ≈ (0.5, 0.5).

Con `art=demo`, en 3+ escenas (una clara, una oscura, una de color) y todas las vistas:
- [ ] **Silueta reconocible al instante**, proporciones reales.
- [ ] Sin z-fighting (parpadeo/moteado entre superficies pegadas: separalas 0.2–0.5 mm o usá `polygonOffset`).
- [ ] Sin caras invertidas ni agujeros (zonas negras o que desaparecen al girar; mirá también el dorso y desde abajo).
- [ ] Sin costuras de luz entre piezas que deberían ser continuas (`recomputeNormals([a, b])`).
- [ ] Sombra de contacto correcta: apoya en el piso, no flota ni se hunde.
- [ ] La trama del material tiene escala creíble de cerca (vista de detalle).
- [ ] Al menos **un detalle que vende realismo** (costura, canto, bisel, etiqueta, asa, reflejo).
- [ ] Cada opción funciona: colores en vivo sin reconstruir, el resto reconstruye sin errores en consola.
- [ ] `npx tsc --noEmit` sin errores en tu archivo.
