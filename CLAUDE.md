# CLAUDE.md

Guía para trabajar en este repositorio con Claude Code.

## Qué es

**Design Toolbox**: suite de herramientas para diseñadores, front-end puro (Vite + TypeScript vanilla, **prácticamente sin dependencias de runtime**). Se despliega como sitio estático en Vercel (redespliega en cada push a `main`). El repo se llama `reticle-builder` por razones históricas.

> **Excepción a "sin deps":** el Constructor de Fuentes usa `opentype.js` (dependencia de runtime) para escribir el binario OTF/CFF. Se **bundlea en build** (Vite lo mete en `dist/`), así que el sitio sigue siendo estático y sin backend; sólo rompe la letra de "cero deps", no el espíritu. Escribir las tablas OpenType a mano era un proyecto en sí; el resto (parseo de SVG, mapeo, UI) sí es a mano.
>
> La otra excepción es **`three`** (three.js), sólo para el Estudio de Mockups 3D. Se carga **bajo demanda**: `main.ts` hace `import('./mockup3d/mockup3d.ts')` al entrar a `#/mockup`, así que three y todo el estudio quedan en un chunk aparte (~1,2 MB, ~370 KB gzip) y no pesan en las demás herramientas. **No importes nada de `src/mockup3d/` de forma estática desde fuera de esa carpeta**: metería three en el chunk principal.

## Comandos

```bash
npm run dev            # dev server (localhost:5173)
npm run dev -- --host  # expone en la red (para probar en el celular)
npm run build          # tsc (typecheck) + vite build → dist/
npm run preview        # sirve dist/
```

No hay tests ni linter configurados. **`npm run build` es la verificación**: corre `tsc` con `strict`, `noUnusedLocals` y `noUnusedParameters`, así que una variable sin usar rompe el build. Ejecutá el build antes de dar algo por terminado.

## Arquitectura

SPA con **router por hash** en `main.ts`. Rutas: `#/` (home), `#/reticulas`, `#/color`, `#/pixel`, `#/mockup` (Estudio 3D), `#/mockup-foto` (mockup desde una foto), `#/dtf`, `#/fonts`. Cada herramienta expone una función `mount(app): () => void` que inyecta su markup en el contenedor y devuelve una función de limpieza; el router la llama al cambiar de vista. `index.html` es sólo `<div id="app"></div>` (más un favicon SVG inline). La única ruta asíncrona es `#/mockup`: muestra un estado de carga mientras baja su chunk y usa un contador (`routeSeq`) para **no montar tarde** si se navegó a otra ruta antes de que resuelva el import.

- **`home.ts`** — grilla de tarjetas hacia cada herramienta.
- **`reticulas.ts`** — Constructor de Retículas. Mantiene un `GridConfig`, arma el panel con `buildControls`, y en cada cambio re-renderiza el SVG. Usa:
  - **`types.ts`** — `GridConfig`, `MM_PER_UNIT`, `PAGE_SIZES_MM`, `DEFAULT_CONFIG`.
  - **`grid.ts`** — geometría pura: `pageDimsMM`, `computeGrid` (modular), `computeSquareGrid` (cuadrícula). **Todo se calcula en milímetros.**
  - **`svg.ts`** — `buildSVG(cfg, {absolute})` genera el string SVG.
  - **`controls.ts`** — panel declarativo: `GROUPS` describe los campos (number/select/toggle/color) con `showWhen`/`disableWhen`; `buildControls` los construye.
- **`colorconverter.ts`** — Conversor de Color. Estado canónico: un `rgb`. Usa:
  - **`color.ts`** — conversiones puras HEX/RGB/CMYK/HSL y `harmony()`.
  - **`ase.ts`** — genera un archivo `.ase` (Adobe Swatch Exchange, binario big-endian) a mano.
- **`pixelart.ts`** — Generador de Pixel Art. Carga una imagen (upload o drag&drop), la submuestrea a una grilla de celdas, permite **editar celda por celda** con pincel/goma, **editar por color** (aislar un color y reemplazarlo/borrarlo en bloque), deshacer/rehacer (Ctrl+Z / Ctrl+Shift+Z), elegir paleta y exportar. Usa:
  - **`pixelize.ts`** — lógica pura: `gridFromImage` (submuestreo con **promedio ponderado por alfa** + umbral de cobertura `alphaThreshold`, para que el fondo transparente de un PNG no ensucie el contorno con gris; luego gris y ajuste a paleta por color más cercano, como `convertPalette` de pixelit), `drawGrid` (pinta la grilla 1px/celda en el canvas, que se escala con `image-rendering: pixelated`; con `isolate` atenúa todo salvo un color), `distinctColors`, `gridToSVG` (**SVG a mano, un `<rect>` por tramo contiguo del mismo color**, viewBox en unidades de celda), `gridToPNG`.
  - **`palettes.ts`** — las ~12 paletas de arte pixel de pixelit como HEX.
- **`fonts.ts`** — Constructor de Fuentes. Arrastrás muchos SVGs (un glifo por archivo), se mapean a caracteres por el nombre, se previsualiza con la fuente real (via `FontFace`) y se exporta `.otf`. Autosave en localStorage (`dt-fonts-session`, guarda el SVG crudo y re-parsea al cargar). Usa:
  - **`svgpath.ts`** — parseo puro de un SVG (string) a comandos absolutos en coords SVG (Y abajo): `<path>` con todos los comandos (incluidos arcos `A` → cúbicas y las suaves `S`/`T`), formas básicas (rect/circle/ellipse/line/poly*) y `transform` acumulados de los ancestros. No convierte a coords de fuente (eso es de fontbuild).
  - **`glyphmap.ts`** — nombre de archivo → codepoint: un carácter suelto (`A.svg`, `ñ.svg`), `uniXXXX`/`uXXXXXX`, o nombres de glifo conocidos (AGLFN: `ampersand`, `space`…). Lo no reconocido cae al área de uso privado (U+E000+). Editable por glifo en la UI.
  - **`fontbuild.ts`** — ensamblado con opentype.js. Convierte comandos SVG → coords de fuente (**flip de Y + escala del viewBox al em**: el tope del lienzo cae en `ascender`, el piso en `descender`), calcula el avance (modo `canvas` = ancho del viewBox, o `content` = ancho del dibujo + sidebearing), arma el `opentype.Font` (salida **CFF/OTF**, cúbicas nativas, sin conversión a cuadráticas). **import de namespace** (`import * as opentype`): el paquete ESM no tiene export default.
  - El estado canónico es una `PixelGrid` (celdas HEX o `null` = transparente). Cambiar resolución/gris/paleta/umbral **reconstruye** la grilla desde la imagen y resetea el historial y los retoques manuales; eso es intencional (se pixela primero, se retoca después). El historial guarda snapshots de `cells` (una entrada por trazo o por operación en bloque). La paleta personalizada se persiste en localStorage (`dt-pixelart-palette`).
- **`dtf.ts`** — Optimizador DTF (`#/dtf`). Se define la plancha (ancho + largo fijo o rollo de largo automático), se cargan diseños PNG con su medida real en cm y la cantidad de copias, y se acomodan ocupando el menor espacio. Exporta cada plancha como PNG transparente a 300 DPI. Los diseños no se persisten (sólo la configuración, en `dt-dtf-settings`). Usa:
  - **`dtfpack.ts`** — lógica pura: `pack()` acomoda rectángulos con MaxRects (heurística abajo-izquierda), con giro de 90° opcional, separación y margen; prueba varios órdenes y se queda con el mejor. Es acomodo por **caja rectangular**, no por silueta.
  - **Cobro por metro:** en modo rollo, con "Se cobra por tramo entero" (por defecto, tramos de 100 cm) lo que se minimiza es la cantidad de **metros enteros**: 1,05 m se cobra como 2. `layout()` hace un acomodo rápido y, si usa más tramos que el mínimo teórico (`rollLowerBound`), lanza en diferido `packWithin` (tres heurísticas + escalada al azar con semilla fija, con tope de tiempo) para intentar entrar en un tramo menos. La plancha se muestra y se exporta completa hasta el tramo entero; el sobrante se marca como libre.
  - **Tramos por separado y costo:** "Cada tramo por separado" (`settings.split`) acomoda como planchas de largo fijo igual al tramo: ninguna pieza cruza de un metro al otro y se exporta un archivo por metro. El grupo "Costo" toma un precio (por metro, por tramo o por plancha según el modo) y `totalCost()` lo multiplica por lo que se cobra.
  - **Exportación:** hay dos botones cuando lo armado tiene más de un metro o plancha: "Descargar por metro" (un PNG por tramo) y "Descargar todo junto" (un solo PNG con todo apilado). Los dos salen de `ExportJob`s. En rollo continuo los tramos son cortes **en píxeles** del archivo completo (`job.top`), así en la unión no se pierde ninguna fila; si alguna pieza queda cortada se pide confirmación. `drawPlacement` ajusta cada caja a píxeles enteros: un diseño a su tamaño original se copia 1:1, sin remuestreo. Se exporta a **300 DPI** con los píxeles redondeados al entero más cercano (58 × 100 cm = 6850 × 11811 px, lo mismo que hace Photoshop). A 300 DPI un cm son 118,11 px, así que 58 cm nunca da píxeles enteros: el archivo mide 57,997 cm y no hay forma de que dé justo a esa resolución. Para quien necesite la medida exacta está la opción "Medida exacta" (`settings.exact`), que exporta a 120 px/cm (304,8 DPI).
  - **`pngstream.ts`** — `encodePng`: codificador de PNG por franjas hecho a mano (filtro Sub + `CompressionStream('deflate')`). Evita el tope de tamaño del `<canvas>`, así un rollo de varios metros sale a 300 DPI. Si el navegador no tiene `CompressionStream`, `dtf.ts` cae al export por canvas, que baja los DPI en planchas muy largas.
  - **`pngdpi.ts`** — `setPngDpi` / `readPngDpi`: escribe y lee a mano el chunk `pHYs` de un PNG (el canvas no graba DPI, y sin él los programas abren el archivo a 72 DPI).
- **`mockup3d/`** — Estudio de Mockups 3D (`#/mockup`): productos 3D procedurales (sin assets binarios) sobre los que se aplica el diseño; se orbita, se eligen materiales, colores y escena, y se exporta imagen, pack de vistas (zip), video giratorio o sólo el diseño. Módulos:
  - **`types.ts`** — el **contrato** entre módulos (`ProductDef`, zonas imprimibles, opciones, vistas, `Studio`, editor). Leerlo primero; todo lo demás programa contra esas firmas.
  - **`mockup3d.ts`** — la app: `mountMockup3d(app): () => void`. Topbar, galería de productos, visor, panel de pestañas (Diseño / Producto / Escena / Exportar), atajos, arrastre del arte sobre el modelo, aviso sin WebGL. La limpieza libera el contexto WebGL: verificá que entrar y salir no filtre contextos.
  - **`studio.ts`** — motor three.js (`createStudio`): renderer, cámara y órbita, luces, sombras, vistas, picking sobre el arte, render de exportación. Exporta `StudioEngine` (= `Studio` + `setViewInsets`, fuera del contrato): la app le pasa los márgenes tapados por el HUD **sólo en mobile**, para encuadrar en la franja libre.
  - **`materials.ts`** — `createMaterialKit`: superficies procedurales (tela, cerámica, metal, cartón…) y materiales imprimibles que reciben la textura del arte. **`environments.ts`** — escenas (`SCENES`): fondo, luces y entorno.
  - **`geo.ts`** — kit de geometría: torneado, placas redondeadas, tubos, inflado, pliegues, y los UV del arte (`setArtUvPlanar` / `setArtUvCylindrical`).
  - **`arteditor.ts`** (+ `arteditor.css`) — editor 2D de capas por zona imprimible (imagen, texto, formas); su lienzo es la textura del 3D.
  - **`registry.ts`** — descubre los productos con `import.meta.glob('./products/*.ts', { eager: true })`. **`products/<id>.ts`** — un producto por archivo (`export default` de un `ProductDef`); agregar uno es crear el archivo. Guía en `mockup3d/PRODUCTOS.md`; referencia corta: `products/mousepad.ts`. El orden de la galería sale de `order` dentro de cada `category` (indumentaria 10–30; accesorios textiles 30–34: tote, bolsa para vino, mochila con cordón, neceser, saquito; después mousepad y funda) y el de las categorías de `CATEGORY_ORDER` en `mockup3d.ts`. Las opciones admiten `showWhen` para ocultar controles que no aplican a la variante elegida.
  - **`ui-session.ts`** — sesión en localStorage (`dt-mockup3d-session`), validada campo por campo; las imágenes subidas van aparte, a IndexedDB (`dt-mockup3d`). **`demoart.ts`** — arte de ejemplo por producto. **`zip.ts`** — zip a mano para el pack de vistas. **`ui-icons.ts`** — íconos.
  - **`dev*.ts`** + **`dev/*.html`** — páginas de desarrollo (ver abajo); no entran al build.
- **`mockup.ts`** — generador viejo por foto (`#/mockup-foto`, "Desde una foto"): se sube la foto de la prenda y el diseño toma su relieve y sombras (`mockuplayers.ts`, `mockupmaps.ts`, `mockuprender.ts`, `mockupbg.ts`). Ambos topbars comparten el conmutador `.mk-switch` (Estudio 3D / Desde una foto), con estilos en `style.css`.
- **`colorpicker.ts`** — selector reutilizable (área SV + tono + alfa) en un popover anclado a `<body>`.
- **`style.css`** — un único stylesheet global, tema oscuro, con media query mobile (≤760px) que pasa a scroll de documento. **Excepción:** el Estudio 3D trae su CSS por módulo (`mockup3d/studio.css` con prefijo `m3-`, `mockup3d/arteditor.css`), importado desde su `.ts` para que viaje en el chunk dinámico; no sumes estilos del estudio a `style.css`.

## Convenciones y decisiones clave (leer antes de tocar)

- **Unidades:** la geometría de las retículas se calcula **siempre en mm**. La unidad de trabajo del usuario (`cfg.unit`) sólo afecta la entrada/salida. Al **exportar**, el SVG se emite en el sistema de coordenadas de la unidad del usuario (viewBox + `width/height` en esa unidad, contenido mm envuelto en `<g transform="scale(1/f)">`). Esto es intencional: en **px** el archivo queda en px puro, sin mm que un editor a 72 dpi reinterprete (bug histórico: 800px salían como 600px). No vuelvas a poner `width` fijo en `mm`.
- **PNG:** en `px` rasteriza 1:1; en unidades físicas usa 300 DPI.
- **CMYK↔RGB no es inyectivo.** En el conversor, `renderAll(skipGroup)` **no re-deriva los campos del grupo que se está editando**; si eliminás ese `skipGroup`, al tipear un canal CMYK se pisan los otros. CMYK es conversión matemática (sin perfil ICC) — está documentado en la UI con un tooltip.
- **Color picker:** hay un único listener global que cierra el picker activo al clic-afuera/Escape. El popover se oculta con `[hidden]` y hay una regla CSS `.cp-popover[hidden]{display:none}` **necesaria** porque `display:flex` pisaría el atributo `hidden`.
- **`.cclibs` (bibliotecas de Adobe CC):** se intentó y se descartó — Creative Cloud sólo acepta el archivo exacto que él mismo exportó (valida contra su nube por `id`/`assetId`). No se puede generar localmente. La vía a Adobe es `.ase` → abrir en Illustrator/PS → arrastrar a una CC Library.
- **Idioma:** UI y textos en **español**. Nombres de código en inglés.
- **Estilo de código:** vanilla TS, sin frameworks ni librerías (salvo las dos excepciones de arriba: `opentype.js` y `three`). Los archivos que se descargan (SVG, PNG, `.ase`) se generan a mano; mantenerlo así.

## Páginas de desarrollo (`dev/`)

El dev server sirve cualquier `.html` del repo; `vite build` sólo empaqueta `index.html`, así que `dev/` **no se despliega**. Sirven para trabajar una pieza del Estudio 3D aislada:

- `/dev/mk3d-app.html` — la app completa. Parámetros: `fresh=1` (ignora la sesión guardada), `product=<id>`, `nowebgl=1` (simula que no hay WebGL), `remount=N` (monta y desmonta N veces, para cazar fugas).
- `/dev/mk3d.html` — banco de pruebas del motor con un producto. `/dev/mk3d-materials.html` — muestrario de materiales. `/dev/mk3d-editor.html` — el editor 2D solo. `/dev/mk3d-demoart.html` — artes de ejemplo.

Todas ponen `window.__mk3dReady = true` cuando terminaron de renderizar (útil para capturas automáticas con un navegador headless).

## Flujo de trabajo

- Al cambiar UI, correr en local (`npm run dev`) y verificar visualmente; para mobile, `--host`.
- Commit + push sólo cuando el usuario lo pida. Trabajar en `main` está bien (Vercel despliega desde ahí).
- Para bugs esquivos, agregar logs de diagnóstico y leer la salida en vez de teorizar.
