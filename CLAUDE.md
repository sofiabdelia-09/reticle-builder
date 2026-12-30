# CLAUDE.md

Guía para trabajar en este repositorio con Claude Code.

## Qué es

**Design Toolbox**: suite de herramientas para diseñadores, front-end puro (Vite + TypeScript vanilla, **prácticamente sin dependencias de runtime**). Se despliega como sitio estático en Vercel (redespliega en cada push a `main`). El repo se llama `reticle-builder` por razones históricas.

> **Excepción a "sin deps":** el Constructor de Fuentes usa `opentype.js` (dependencia de runtime) para escribir el binario OTF/CFF. Se **bundlea en build** (Vite lo mete en `dist/`), así que el sitio sigue siendo estático y sin backend; sólo rompe la letra de "cero deps", no el espíritu. Escribir las tablas OpenType a mano era un proyecto en sí; el resto (parseo de SVG, mapeo, UI) sí es a mano.
>
> La otra excepción es **`three`** (three.js), sólo para el Estudio de Mockups 3D. Se carga **bajo demanda** (como todas las herramientas, ver `LOADERS` en `main.ts`), así que three y todo el estudio quedan en un chunk aparte (~1,2 MB, ~370 KB gzip) y no pesan en las demás herramientas. **No importes nada de `src/mockup3d/` de forma estática desde fuera de esa carpeta**: metería three en el chunk principal.

## Comandos

```bash
npm run dev            # dev server (localhost:5173)
npm run dev -- --host  # expone en la red (para probar en el celular)
npm run build          # tsc (typecheck) + vite build → dist/
npm run preview        # sirve dist/

# pruebas de la lógica, con Node solo (sin navegador ni framework de tests)
node scripts/test-reticulas.ts
node scripts/test-pixel.ts
node scripts/test-color.ts
node scripts/test-dtf.ts
node scripts/test-fuentes.ts
```

**La verificación es el build más las pruebas**; corré las dos cosas antes de dar algo por terminado. No hay linter. `npm run build` corre `tsc` con `strict`, `noUnusedLocals` y `noUnusedParameters`, así que una variable sin usar rompe el build. Las pruebas cubren la lógica pura (no la pantalla, que se mira en el navegador), son scripts sueltos con `node:assert` que Node ejecuta directo desde TypeScript, y `tsc` no los revisa (`tsconfig.json` sólo incluye `src`). El Estudio 3D no tiene pruebas.

Si el dev server responde 504 "Outdated Optimize Dep" (suele pasar después de un `npm ci`), borrá `node_modules/.vite` y reinicialo.

## Arquitectura

SPA con **router por hash** en `main.ts`. Rutas: `#/` (home), `#/dtf`, `#/mockup` (Estudio 3D), `#/reticulas`, `#/color`, `#/pixel`, `#/fonts`; una ruta desconocida redirige a `#/`. Cada herramienta expone una función `mount(app): () => void` que arma su interfaz en el contenedor y devuelve una función de limpieza; el router la llama al cambiar de vista. **Todas se cargan bajo demanda** (`LOADERS` en `main.ts`, un `import()` por herramienta): mientras baja el chunk se muestra un estado de carga y un contador (`routeSeq`) evita **montar tarde** si se navegó a otra ruta antes de que resuelva el import. El router también pone `document.title`, vuelve el scroll arriba y lleva el foco al `<h1>`.

- **`tools.ts`** — registro único de herramientas (`TOOLS`: id, ruta, nombre, nombre corto, ícono, descripción, `tagline` para el menú, grupo, salidas). De acá salen las tarjetas del inicio, las rutas, los títulos y la navegación lateral. Agregar una herramienta = una entrada acá + su cargador en `main.ts` (y, si va en el inicio, su demo en `home-demos.ts`).
- **`route.ts`** — la ruta acepta una query dentro del hash (`#/color?c=1ABC9C`): `routePath()`, `getRouteParams()`, `setRouteParams({ c: '…' })` (reemplaza la URL sin volver a montar; `null` borra). Los parámetros vienen de afuera: validalos.
- **`ui/`** — kit de interfaz y armazón común (ver "Kit de interfaz").

- **`home.ts`** — inicio: portada con el visor 3D, tarjetas con una demo en vivo por herramienta (`TILES`), el recorrido de "Enviar a…" (`FLOW`), las razones y el cierre. `renderHome` devuelve la limpieza. **`home-demos.ts`** dibuja las demos en `<canvas>` (un solo `requestAnimationFrame`, sólo las que están a la vista; la de DTF usa el `pack()` real). El visor 3D es **`mockup3d/hero3d.ts`**: el motor del Estudio con un producto girando, que el inicio trae con `import()` para que three.js baje aparte; si no hay WebGL, la portada queda sin visor.
- **`handoff.ts`** — "Enviar a…": pasa archivos o colores de una herramienta a otra. `sendToTool(destino, paquete)` guarda el paquete y navega; `stageHandoff` sólo lo guarda; la de destino lo retira al montarse con `takeHandoff(id)` (lo lee y lo borra). Vive en IndexedDB (`dt-handoff`), con respaldo en memoria. Hoy hay dos envíos: Color → Pixel Art (la paleta activa, en `colors`) y Pixel Art → DTF (un PNG con su medida en cm).
- **`reticulas.ts`** — Constructor de Retículas: la pantalla. Mantiene un `GridDoc` y en cada cambio valida con `validateGrid`, muestra los errores junto al campo culpable, redibuja y habilita o no la exportación. Se guarda en localStorage (`dt-reticulas`). "Copiar link" pone la retícula en la URL (`#/reticulas?g=…`); una abierta por link no pisa la guardada hasta que se la toca. **Es la herramienta piloto del kit: miralo como ejemplo.** Usa:
  - **`types.ts`** — `GridConfig` (medidas en `cfg.unit`; línea base, sangrado y marcas de corte son opcionales), `MM_PER_UNIT`, `toMM` / `fromMM` (sin redondeo), `PAGE_SIZES_MM`, `orientationApplies`, `DEFAULT_CONFIG`.
  - **`reticulasdoc.ts`** — `GridDoc`, el estado de la pantalla: **las medidas viven en mm, sin redondear** (`doc.mm`), más `spread` (doble página) `ratio` (margen clásico elegido) y `base` (márgenes y medianiles propios, con la página para la que se definieron). `toConfig(doc, unidad)` / `fromConfig` lo pasan a `GridConfig`, que es lo que recibe la lógica. `parseDoc` valida campo por campo; el formato guardado lleva `v: 2` y los anteriores (un `GridConfig` plano) se siguen leyendo. `encodeDoc` / `decodeDoc`: el link (sólo lo que difiere del valor inicial, en base64url). **Los cambios que arrastran otras medidas van por funciones, no a mano:** `toggleRatio` (elegir un margen clásico; de nuevo el mismo lo desactiva y vuelven los propios), `setMeasure` (tipear un margen suelta el clásico) y `pageChanged` (la página cambió: márgenes y medianiles la acompañan) y `applyPreset`.
  - **`grid.ts`** — geometría pura: `pageDimsMM`, `computeGrid` (modular), `computeSquareGrid` (cuadrícula), `computeBaseline`, `computeSpread` (márgenes espejados), `exportFrameMM` (tamaño del archivo con sangrado y marcas), `marginsFromRatio`, `validateGrid` (errores `{ field, message }`) y `describeGrid` (lo que se dibuja y avisos que no bloquean). **Todo se calcula en milímetros.**
  - **`gridfit.ts`** — `fitLayout`: qué pasa con los márgenes y medianiles **al cambiar la página**. Los seis se escalan por el mismo factor (la raíz de la relación entre superficies), así la retícula mantiene su proporción y girar la hoja no los toca; en una página de otra forma no pasan del 40 % de su espacio; se redondean en la unidad de trabajo. Se calcula **siempre desde `doc.base`** (la plantilla o la última medida tipeada), nunca desde la página anterior: volver a la original devuelve los valores exactos. No se escalan las columnas y filas, la celda de la cuadrícula, el interlineado ni el sangrado. Un margen clásico (`ratio`) se recalcula en vez de escalarse.
  - **`gridpresets.ts`** — plantillas (`GRID_PRESETS`) y `applyGridPreset`, que conserva la unidad de trabajo y adapta a la hoja actual, con la misma regla, las que no traen la suya (están pensadas para A4). `MEASURE_KEYS`: qué campos de `GridConfig` son medidas.
  - **`svg.ts`** — `buildLayers(cfg, forExport)` arma las capas en mm y es la **fuente común del SVG y del PDF**; `buildSVG(cfg, {absolute})` genera el string SVG de una página, con un `<g id>` por capa al exportar.
  - **`gridpdf.ts`** — `buildPDF(cfg)`: PDF de una página, vectorial y a tamaño real, escrito a mano, con las capas como grupos de contenido opcional y MediaBox / BleedBox / TrimBox.
  - **`reticulaspages.ts`** — lo que se ve y se exporta, sea una página o el pliego: `buildPreview`, `buildExportSVG`, `sheetFrame` (en el pliego, sangrado y marcas van sólo por afuera, no en el lomo), `spotAt` (qué hay bajo el cursor).
  - **`reticulasexport.ts`** — `renderPNG` (lo que no entra en un canvas se arma por franjas con `encodePng`) y `renderPDF`. En doble página el SVG y el PNG salen con las dos juntas; el PDF, un zip con una por archivo.
  - **`reticulasview.ts`** — `createViewer`: zoom, paneo, reglas en la unidad de trabajo y medida bajo el cursor. **`reticulasmenu.ts`** — `createMenu`: el menú de "Exportar".
  - **`controls.ts`** — ajustes declarativos, **en el orden en que se arma una retícula**: `STEPS` describe los pasos (Página, Márgenes, Retícula, Salida), de qué lado van (`side`), sus grupos (con número de paso) y sus campos (`numbers`/`segmented`/`select`/`toggle`/`layer`/`hint`/`presets`/`ratios`/`row`) con `showWhen`/`disableWhen`; lo que no aplica se oculta, o se atenúa con un texto que dice por qué. Con lugar (≥1100px) hay dos paneles: a la izquierda plantillas, 1 Página y 2 Márgenes; a la derecha 3 Retícula, 4 Línea base y 5 Imprenta; y las capas (`onCanvas`) en una barra sobre el lienzo. Sin lugar y en el celular (`setFolded(true)`) todo va al panel derecho, con una pestaña por paso y las capas en Salida. Cada grupo se construye una sola vez y se muda de lugar. `buildControls({ left, right, canvasBar }, doc, { onChange, onPreset })` **modifica `doc` directamente** y devuelve `{ sync, refresh(errors), setFolded, destroy }`: `sync` pisa los campos con `doc` (cambio desde afuera) y `refresh` corre en cada cambio.
- **`colorconverter.ts`** — Conversor de Color: la pantalla. El color va en la URL (`#/color?c=1ABC9C`) y se lee al entrar. **Tres zonas, cada una con lo suyo:** a la izquierda (`leftPanel`), el color actual para ajustar (`editor`: plano, sliders y los campos de cada formato, que también se copian); en el lienzo, el color grande con el campo donde se escribe o pega (con "Pasarlo a" se elige en qué formato se muestra; pegar en otro lo cambia solo) y abajo las paletas; a la derecha, qué hacer con el color (pestañas Armonías, Contraste e Imagen). El editor **no es una pestaña**, para retocar el color sin salir de la que está abierta: sin lugar para dos paneles y en el celular va arriba de las pestañas, con "Valores" plegado. Usa:
  - **`colorpalettedock.ts`** — `createPaletteDock`: **todo lo de paletas está acá**, en la franja de abajo del lienzo (crear con el nombre listo para escribir, renombrar en el lugar, cambiar, duplicar, borrar y deshacer; agregar, nombrar, ordenar y quitar colores; exportar). Los colores se ordenan arrastrando con mouse o desde su menú "⋯", que en táctil es la única vía. No sumes otra pantalla para esto en el panel.
  - **`colorconverter-model.ts`** — `ColorModel`, sin DOM. El color canónico es `rgb`; `hsl`, `cmyk` y `oklch` guardan además lo que el RGB no puede representar (el tono de un gris, un CMYK con mucho negro). `editHsl` / `editCmyk` / `editOklch` / `editText` devuelven un modelo nuevo y dejan el grupo editado tal como se tipeó. También `confusedPairs` y `aseGroups`.
  - **`colorconverter-dom.ts`** — piezas de la pantalla: `keyedList`, `flip` (anima lo que se movió o apareció), `nameInput` (nombre editable en el lugar), `colorPlane`, `tile`, `formatRow`, `copyText`, `sampleImage`.
  - **`color.ts`** — conversiones puras HEX/RGB/CMYK/HSL, formatos de texto y `harmony()` (HSL).
  - **`colorspaces.ts`** — OKLab, OKLCH y Lab; `oklchToRgb` baja el croma hasta entrar en sRGB; `deltaE` (en OKLab), `harmonyOklch`, `totalInk` / `inkWarning`.
  - **`colorparse.ts`** — `parseColor` entiende un color pegado en cualquier formato (HEX, `rgb()`, `hsl()`, `cmyk()`, `oklch()`, `lab()`, nombres CSS); `formatColor`; `nearestColorName` (nombre en español).
  - **`contrast.ts`** — contraste WCAG 2.x: `wcagLevels`, `adjustToContrast`, `bestTextColor`. **`colorvision.ts`** — `simulateColorVision` (daltonismo). **`paletteextract.ts`** — `extractPalette`: colores principales de una imagen, sin azar.
  - **`palettestore.ts`** — `createPaletteStore`: varias paletas con nombre, guardadas en `dt-palettes`, con "Deshacer" del último borrado. Además escribe los HEX de la paleta activa en **`dt-palette`** (clave histórica): la lee Pixel Art, no le cambies el formato.
  - **`paletteexport.ts`** — paleta → CSS, JSON, SVG (lámina de muestras) y `.ase`. **`ase.ts`** — genera el archivo `.ase` (Adobe Swatch Exchange, binario big-endian) a mano, con grupos y nombres: el nombre que le puso la persona a cada color y a la paleta va tal cual (sin nombre, el HEX); sólo se le suma un número a los repetidos, con `uniqueNames`.
- **`pixelart.ts`** — Generador de Pixel Art: la pantalla (historial, trazos, archivos, sesión, atajos). Carga una imagen, la submuestrea a una grilla de celdas, permite dibujar encima (pincel, goma, balde, formas, espejo), **editar por color** (aislar un color y reemplazarlo/borrarlo en bloque), elegir paleta y exportar SVG o PNG (en px por celda o en cm). También reabre sus SVG exportados. Usa:
  - **`pixelartdoc.ts`** — el modelo, sin DOM. `PixelDoc` es inmutable: `base` (la `PixelGrid` que sale de la imagen, ya encuadrada), `ops` (espejar, desplazar, recortar, en fracciones), `origin` / `edits` (retoques) y `grid` (base + retoques: lo que se ve y se exporta). `Settings` define cómo se pixela y entra en el historial; `Prefs` (pincel, medidas de salida) no. También lee y escribe la sesión (`v: 2`, con lectura de la `v: 1`).
  - **`pixeledits.ts`** — la capa de retoques (`EditLayer`), aparte de la grilla. **Los retoques sobreviven a volver a pixelar:** cambiar resolución, paleta, gris o fondo rehace la base y se los vuelve a aplicar (`rebuildDoc`). En otra resolución se recalculan (`remapEdits`) siempre desde `origin`, así bajar y volver a subir no los degrada; si alguno no entra, la pantalla avisa.
  - **`pixelize.ts`** — lógica de la grilla (celdas HEX o `null` = transparente). Dos pasos: `sampleImage` (submuestreo con **promedio ponderado por alfa** + umbral de cobertura `alphaThreshold`, para que el fondo transparente de un PNG no ensucie el contorno con gris; quita el fondo) y `quantizeSamples` (gris, paleta o N colores, tramado). El primero es el caro: si sólo cambian los colores, se reusa. Además `drawGrid` (1px/celda en el canvas; con `isolate` atenúa todo salvo un color), `distinctColors`, `gridToSVG` (**SVG a mano, un `<rect>` por zona rectangular del mismo color** con `mergeRects`, viewBox en unidades de celda y los ajustes en `<metadata id="dt-pixelart">`), `parseGridSVG` (lo reimporta) y `gridToPNG`.
  - **`pixelquant.ts`** — color más cercano (`createMatcher`, distancia RGB u OKLab) y reducción a N colores (`quantize`, determinista). **`pixeldither.ts`** — tramado (Bayer 4×4 y 8×8, Floyd–Steinberg). **`palettes.ts`** — las 12 paletas de arte pixel de pixelit como HEX; el id depende de la posición.
  - **`pixeltools.ts`** — herramientas puras sobre la grilla (líneas, formas, balde, espejo, recorte). **`pixelartdraw.ts`** — qué celdas toca cada una con el pincel, la simetría y el color aislado.
  - **`pixelartexport.ts`** — `exportPlan` (medidas de salida), `pngBlob` (con DPI grabados), `svgText`. **`pixelartview.ts`** — lienzo: zoom, paneo, pellizco y puntero → celdas. **`pixelartpanel.ts`** — panel (Imagen, Colores, Dibujar, Exportar). **`pixelarticons.ts`** — íconos que el kit no trae.
  - **`pixelpattern.ts`** — patrón para punto cruz o mostacillas (símbolo por color, conteo, lámina SVG). **La lógica está lista y probada, pero todavía no la usa ninguna pantalla.**
  - En localStorage: `dt-pixelart-session`, `dt-pixelart-image` (copia reducida de la imagen, aparte porque pesa) y `dt-pixelart-palette` (paleta personalizada). Si no hay lugar para todo, se descarta la imagen y se conserva el dibujo.
- **`fonts.ts`** — Constructor de Fuentes: la pantalla. Arrastrás muchos SVGs (un glifo por archivo), se mapean a caracteres por el nombre, se previsualiza con la fuente real (via `FontFace`) y se exporta `.otf`. Autosave en localStorage (`dt-fonts-session`: el mismo formato que un `.dtfont`, con el SVG crudo, que se re-parsea al cargar). Usa:
  - **`fontsmodel.ts`** — `FontState`, sin DOM: `importGlyphs` (volver a subir una letra la reemplaza y conserva sus ajustes), `inspectFont` (qué va a la fuente, repetidos, avisos, faltantes y acentos que se pueden armar), `effectiveSpacing`, `parseSession`.
  - **`fontsmap.ts`** — mapa de caracteres, un casillero por carácter. **`fontspanel.ts`** — panel (Letra, Fuente, Espaciado, Archivos); escribe directo en el estado y avisa con `host.changed()`. **`fontsexample.ts`** — juego de letras de ejemplo.
  - **`svgpath.ts`** — parseo puro de un SVG (string) a comandos absolutos en coords SVG (Y abajo): `<path>` con todos los comandos (incluidos arcos `A` → cúbicas y las suaves `S`/`T`), formas básicas (rect/circle/ellipse/line/poly*) y `transform` acumulados de los ancestros. Sólo convierte lo que se pinta con **relleno** y reorienta los contornos para la regla nonzero. `analyzeSVG` devuelve además lo que encontró en el camino. No convierte a coords de fuente (eso es de fontbuild).
  - **`glyphvalidate.ts`** — `validateGlyphSvg`: qué se va a perder o salir distinto (trazos sin expandir, texto, imágenes, máscaras, lienzo de otro alto) y cómo arreglarlo.
  - **`glyphmap.ts`** — nombre de archivo → codepoint: un carácter suelto (`A.svg`, `ñ.svg`), `uniXXXX`/`uXXXXXX`, nombres de glifo conocidos (AGLFN: `ampersand`, `space`…) o letra + caja (`a_mayus.svg`, `a_minus.svg`: en macOS y Windows `A.svg` y `a.svg` son el mismo archivo). Lo no reconocido cae al área de uso privado (U+E000+). Editable por glifo en la UI.
  - **`glyphtemplate.ts`** — plantilla SVG con las guías de la fuente (`glyphTemplateSVG`; van en un grupo que `svgpath.ts` ignora) y `RECOMMENDED_GLYPHS`, el juego de caracteres sugerido para español.
  - **`fontproject.ts`** — el proyecto en un archivo **`.dtfont`** (JSON con `format` y `version`): SVG crudos, ajustes por letra, métricas y metadatos. Se valida campo por campo al leer.
  - **`fontbuild.ts`** — ensamblado con opentype.js. Convierte comandos SVG → coords de fuente con **flip de Y**: el tope del lienzo cae en `ascender` y el piso en `descender`, o sea **escala = (ascendente − descendente) / alto del lienzo** (no el em; con 1000/800/−200 da lo mismo). Con `scaleMode: 'common'` todas las letras usan el alto de lienzo más frecuente. Calcula el avance (modo `canvas` = ancho del viewBox, o `content` = ancho del dibujo + sidebearing) con los ajustes por glifo (`GlyphAdjust`), arma el `opentype.Font` (salida **CFF/OTF**, cúbicas nativas, sin conversión a cuadráticas; siempre con un espacio) y propone las letras acentuadas (`composeAccented`). **import de namespace** (`import * as opentype`): el paquete ESM no tiene export default.
- **`dtf.ts`** — Optimizador DTF (`#/dtf`): la pantalla y el estado. Se define la plancha (ancho + largo fijo o rollo de largo automático), se cargan diseños (PNG, WebP o JPG) con su medida real en cm y la cantidad de copias, y se acomodan ocupando el menor espacio. Exporta cada plancha como PNG transparente a 300 DPI. El pedido abierto se guarda solo, con sus imágenes; los ajustes van en `dt-dtf-settings` y el id del pedido abierto en `dt-dtf-current`. Usa:
  - **`dtfmodel.ts`** — lógica sin DOM: `Settings` (con `parseSettings`), `Design`, cómo se cobra (`billMode`, `billedUnits`, `sheetLength`, `totalCost`, `summarize`), qué archivos salen (`joinedJob`, `partJobs`) y la foto para exportar (`takeSnapshot`). `chooseLayout` conserva el último acomodo bueno: recargar o quitar una copia nunca hace pagar un metro más.
  - **`dtfpack.ts`** — lógica pura: `pack()` acomoda rectángulos con MaxRects (heurística abajo-izquierda), con giro de 90° opcional, separación y margen; prueba varios órdenes y se queda con el mejor. Opcional: copias agrupadas (`groupCopies`) o en el orden de la lista (`keepOrder`). También `freeRects` (huecos), `fillAround`, `explainUnplaced` y `mirrorPlacements`. Es acomodo por **caja rectangular**, no por silueta. Admite piezas fijas (`fixed`), que la pantalla todavía no usa.
  - **Cobro por metro:** en modo rollo, con cobro "Por metro" (por defecto, tramos de 100 cm) lo que se minimiza es la cantidad de **metros enteros**: 1,05 m se cobra como 2. `layout()` hace un acomodo rápido y, si usa más tramos que el mínimo teórico (`rollLowerBound`), lanza en diferido `packWithin` (tres heurísticas + escalada al azar con semilla fija, con tope de tiempo) para intentar entrar en un tramo menos. Corre en un Web Worker (**`dtfworker.ts`**, `packWithinAsync`: se puede cancelar y, sin Worker, calcula en el hilo principal). La plancha se muestra y se exporta completa hasta el tramo entero; el sobrante se marca como libre.
  - **`dtffill.ts`** — `suggestFill`: qué copias extra entran sin pagar más; cada sugerencia trae su acomodo ya hecho.
  - **Tramos por separado y costo:** "Cada tramo por separado" (`settings.split`) acomoda como planchas de largo fijo igual al tramo: ninguna pieza cruza de un metro al otro y se exporta un archivo por metro. El grupo "¿Cómo te cobran?" toma un precio (por metro, por tramo o por plancha según el modo) y `totalCost()` lo multiplica por lo que se cobra. **`dtfcost.ts`** reparte ese total entre los diseños según su superficie, sugiere el precio de venta con la ganancia cargada y lee precios escritos a la argentina (`parsePrice`).
  - **Exportación** (**`dtfexport.ts`**, `exportFiles`): sale siempre de una **foto** (`Snapshot`) tomada al empezar, que no comparte nada que la pantalla modifique; no leas `designs` ni `settings` desde ahí. Hay dos botones cuando lo armado tiene más de un metro o plancha: "Descargar por metro" (un PNG por tramo, por defecto en un solo `.zip`) y "Descargar todo junto" (un solo PNG con todo apilado). Los dos salen de `ExportJob`s. En rollo continuo los tramos son cortes **en píxeles** del archivo completo (`job.top`), así en la unión no se pierde ninguna fila; si alguna pieza queda cortada se pide confirmación. `drawPlacement` ajusta cada caja a píxeles enteros: un diseño a su tamaño original se copia 1:1, sin remuestreo. Se exporta a **300 DPI** con los píxeles redondeados al entero más cercano (58 × 100 cm = 6850 × 11811 px, lo mismo que hace Photoshop). A 300 DPI un cm son 118,11 px, así que 58 cm nunca da píxeles enteros: el archivo mide 57,997 cm y no hay forma de que dé justo a esa resolución. Para quien necesite la medida exacta está la opción "Medida exacta" (`settings.exact`), que exporta a 120 px/cm (304,8 DPI). "Espejar" (`settings.mirror`) da vuelta el archivo, no la vista previa.
  - **`dtfstore.ts`** — pedidos en IndexedDB (`dt-dtf`: datos e imágenes por separado) y datos de cada imprenta en localStorage (`dt-dtf-printers`). **`dtforders.ts`** — diálogo "Mis pedidos".
  - **`dtfload.ts`** — lee un diseño: medida según sus DPI y caja sin bordes transparentes. **`dtfcard.ts`** — tarjeta de un diseño. **`dtfsettings.ts`** — pestaña "Ajustes". **`dtfpreview.ts`** — vista previa de una plancha. **`dtfprint.ts`** — resumen imprimible.
- **`pngstream.ts`** — `encodePng`: codificador de PNG por franjas hecho a mano (filtro Sub + `CompressionStream('deflate')`). Evita el tope de tamaño del `<canvas>`, así un rollo de varios metros sale a 300 DPI. Si el navegador no tiene `CompressionStream`, `dtfexport.ts` cae al export por canvas, que baja los DPI en planchas muy largas. Lo usan DTF y Retículas.
- **`pngdpi.ts`** — `setPngDpi` / `readPngDpi`: escribe y lee a mano el chunk `pHYs` de un PNG (el canvas no graba DPI, y sin él los programas abren el archivo a 72 DPI). También `dpiLevel` y `crc32`.
- **`zipstore.ts`** — `zipStore`: zip sin compresión a mano, sin juntar los datos en memoria. Lo usan DTF y Retículas; el Estudio tiene el suyo (`mockup3d/zip.ts`).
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
- **`mockupbg.ts`** — quita el fondo liso de una imagen; lo usa el editor de arte del Estudio.
- **`colorpicker.ts`** — selector reutilizable (área SV + tono + alfa) en un popover anclado a `<body>`: hay que llamar a `destroy()` en la limpieza. Lo usan el Estudio, Pixel Art (color del pincel) y `colorRow()` del kit.
- **`style.css`** — sólo la lista de `@import` de `src/styles/`; **el orden es la cascada**:
  - `tokens.css` (variables), `base.css` (reset, `button` global, foco, movimiento reducido), `shell.css` (armazón `sh-`), `nav.css` (navegación lateral `nv-`), `legacy.css`, `ui.css` (kit `ui-`) y `tools/<herramienta>.css`, uno por herramienta.
  - **`legacy.css` está congelado:** son las clases viejas que usa el Estudio 3D (`.back-link`, `.control-group/-row/-label`, `.toggle-input`, `.cp-*`, `.pa-range`, `.pa-value`). Cambiar una regla de ahí, los colores base de `:root` o el `button` global cambia el aspecto del Estudio.
  - **Excepción:** el Estudio 3D trae su CSS por módulo (`mockup3d/studio.css` con prefijo `m3-`, `mockup3d/arteditor.css`), importado desde su `.ts` para que viaje en el chunk dinámico; no sumes estilos del estudio a `src/styles/`.

## Kit de interfaz

Todo lo nuevo se hace con el kit: clases `ui-` (`styles/ui.css`), helpers de `src/ui/` y el armazón `mountShell`. El aspecto está copiado de los `.m3-*` del Estudio. No uses las clases de `legacy.css` ni `alert()`/`confirm()`, y no pongas colores, radios o alturas a mano: usá los tokens (`--accent-soft/-line/-ring`, `--warn`, `--field-border`, `--fs-xs…xl`, `--sp-1…5`, `--r-xs…lg`, `--ctl-sm/md/lg`, `--shadow-1…3`, `--dur-1/2`, `--ease`, `--z-*`). En táctil las alturas de control pasan solas a 44px y los campos a 16px.

**Montar una herramienta:**

```ts
import { mountShell } from './ui/shell.ts';
import { columns, group, numberRow, segmented } from './ui/controls.ts';
import { createDropzone } from './ui/dropzone.ts';
import { downloadBlob } from './ui/download.ts';
import { el } from './ui/dom.ts';

export function mountEjemplo(app: HTMLElement): () => void {
  const shell = mountShell(app, {
    toolId: 'dtf',
    actions: [
      { id: 'export', label: 'Exportar PNG', icon: 'download', variant: 'primary', disabled: true, onClick: exportar },
    ],
    onStageResize: () => dibujar(), // en vez de escuchar `resize`
  });

  const canvas = el('div', 'ui-canvas'); // marco; sus hijos se superponen
  const info = el('p', 'ui-hud ui-hud--bottom ui-hud--info');
  const drop = createDropzone({
    title: 'Arrastrá tus diseños',
    buttonLabel: 'Elegir PNG',
    accept: 'image/png',
    multiple: true,
    target: canvas, // se puede soltar aunque el estado vacío esté oculto
    onFiles: (files) => { drop.el.hidden = true; cargar(files); },
  });
  canvas.append(drop.el, info);
  shell.stage.append(canvas);

  const ancho = numberRow({ label: 'Ancho', value: 58, min: 1, unit: 'cm', stack: true, onChange: (v) => { /* … */ } });
  shell.panel.append(group('Plancha', [
    columns(ancho),
    segmented({ label: 'Largo', value: 'auto', options: [{ value: 'auto', label: 'Rollo' }, { value: 'fijo', label: 'Fijo' }], onChange: () => {} }),
  ]));
  // ancho.setValue(60) no dispara onChange · ancho.setError('No entra') · ancho.setDisabled(true)
  // shell.action('export').disabled = false · shell.action('export').setLabel('Exportando… 40%')

  return () => { drop.destroy(); shell.destroy(); };
}
```

**Helpers** (`src/ui/`):

- `shell.ts` — `mountShell(app, { toolId, actions, layout, leftPanel, onStageResize })` → `{ root, title, stage, panel, left, action(id), setSheetOpen(open), destroy }`. `layout: 'full'` es sin panel y con el stage sin márgenes. `leftPanel: 'Nombre'` suma un segundo panel a la izquierda (`shell.left.panel`); por debajo de 1100px se oculta y `shell.left.onFold(cb)` avisa para pasar su contenido al derecho (lo usan Retículas y Color). En el celular (≤760px) el lienzo queda fijo arriba, el panel es una hoja inferior y no scrollea la página.
- `nav.ts` — `mountNav()`: la navegación lateral, igual en todas las pantallas. La monta `main.ts` una sola vez, fuera de `#app`, y le avisa la ruta con `setActive(id)`; el indicador se desliza de un ítem al otro. En escritorio es un riel de 68px que se abre encima del contenido al pasar el mouse; en el celular, un botón arriba a la izquierda que abre el menú a pantalla completa (las barras dejan 56px libres a la izquierda). Estilos en `styles/nav.css`. `brand.ts` — `brandMark()`: el isotipo.
- `controls.ts` — `group`, `columns`, `hint`, `numberRow`, `textRow`, `selectRow`, `toggleRow`, `rangeRow`, `segmented`, `colorRow` (tiene `destroy()`), `tabs`, `button`, `swatch`, `progress`. Las filas son elementos con `control`, `setValue`, `setDisabled` y `setError`. `numberRow` sólo emite valores válidos; `rangeRow` avisa con `final` si ya se soltó.
- `dialog.ts` — `confirmDialog({ title, text, okLabel, danger })` → `Promise<boolean>`, `alertDialog({ title, text, danger })`, `openDialog` para otros casos.
- `toast.ts` — `toast(texto, { kind: 'ok' | 'error', action })`. `tooltip.ts` — `tooltip(el, texto)`. `popover.ts` — `togglePopover(btn, etiqueta, contenido)`: cajita colgada de un botón, que abre hacia arriba si abajo no entra; `popoverItems([...])` arma los renglones de un menú.
- `dropzone.ts` — `createDropzone(…)`, `matchesAccept(file, accept)`. `download.ts` — `downloadBlob(blob, nombre)`, `safeFileName(texto)`.
- `icons.ts` — `icon(nombre, tamaño)` (string) e `iconEl` (elemento); trazo 1.7. `dom.ts` — `el`, `uid`, `arrowIndex`.

**Clases** (lo que no arma un helper se escribe con estas):

- Botón: `ui-btn` + `--primary` `--ghost` `--danger` `--icon` `--link` `--sm` `--lg` `--wide`; `aria-pressed="true"` lo marca. Fila de botones: `ui-btn-row`.
- Campos: `ui-field` (`--inline`, `--toggle`), `ui-label`, `ui-value`, `ui-input`, `ui-select`, `ui-textarea`, `ui-range`, `ui-toggle`, `ui-input-wrap` + `ui-unit`, `ui-field-error`, `ui-hint` (`--warn`, `--error`), `ui-cols`.
- Estructura: `ui-group` (`-head`, `-title`, `-body`), `ui-card` (`--action`, `is-active`), `ui-seg` / `ui-seg-btn`, `ui-tablist` / `ui-tab` / `ui-tabpanel`, `ui-swatches` / `ui-swatch` (color en `--c`).
- Lienzo: `ui-canvas`, `ui-checker` (transparencia), `ui-hud` (`--tl` `--tr` `--bottom` `--right` `--info`), `ui-dropzone`.
- Estado: `ui-progress`, `ui-spinner`, `ui-toast`, `ui-tooltip`, `ui-popover`, `ui-dialog`. Utilidades: `ui-sr` (sólo lector de pantalla), `ui-mono`, `ui-ic`.

## Convenciones y decisiones clave (leer antes de tocar)

- **Unidades:** la geometría de las retículas se calcula **siempre en mm**, y el estado de la pantalla también las guarda en mm sin redondear (así cambiar de unidad ida y vuelta no mueve nada). La unidad de trabajo del usuario (`cfg.unit`) sólo afecta la entrada/salida. Al **exportar**, el SVG se emite en el sistema de coordenadas de la unidad del usuario (viewBox + `width/height` en esa unidad, contenido mm envuelto en `<g transform="scale(1/f)">`). Esto es intencional: en **px** el archivo queda en px puro, sin mm que un editor a 72 dpi reinterprete (bug histórico: 800px salían como 600px). No vuelvas a poner `width` fijo en `mm`.
- **PNG:** en `px` rasteriza 1:1; en unidades físicas usa 300 DPI.
- **CMYK↔RGB no es inyectivo.** En el conversor, `renderAll(skip)` **no reescribe los campos del grupo que se está editando** (y el modelo conserva esos valores tal como se tipearon); si eliminás ese `skip`, al tipear un canal CMYK se pisan los otros. CMYK es conversión matemática (sin perfil ICC) — está aclarado en la UI, debajo de los campos.
- **Color picker:** hay un único listener global que cierra el picker activo al clic-afuera/Escape. El popover se oculta con `[hidden]` y hay una regla CSS `.cp-popover[hidden]{display:none}` **necesaria** porque `display:flex` pisaría el atributo `hidden`.
- **`.cclibs` (bibliotecas de Adobe CC):** se intentó y se descartó — Creative Cloud sólo acepta el archivo exacto que él mismo exportó (valida contra su nube por `id`/`assetId`). No se puede generar localmente. La vía a Adobe es `.ase` → abrir en Illustrator/PS → arrastrar a una CC Library.
- **Idioma:** UI y textos en **español**. Nombres de código en inglés.
- **Estilo de código:** vanilla TS, sin frameworks ni librerías (salvo las dos excepciones de arriba: `opentype.js` y `three`). Los archivos que se descargan (SVG, PNG, PDF, zip, `.ase`) se generan a mano; mantenerlo así.

## Páginas de desarrollo (`dev/`)

El dev server sirve cualquier `.html` del repo; `vite build` sólo empaqueta `index.html`, así que `dev/` **no se despliega**. Sirven para trabajar una pieza del Estudio 3D aislada:

- `/dev/mk3d-app.html` — la app completa. Parámetros: `fresh=1` (ignora la sesión guardada), `product=<id>`, `nowebgl=1` (simula que no hay WebGL), `remount=N` (monta y desmonta N veces, para cazar fugas).
- `/dev/mk3d.html` — banco de pruebas del motor con un producto. `/dev/mk3d-materials.html` — muestrario de materiales. `/dev/mk3d-editor.html` — el editor 2D solo. `/dev/mk3d-demoart.html` — artes de ejemplo.

Todas ponen `window.__mk3dReady = true` cuando terminaron de renderizar (útil para capturas automáticas con un navegador headless).

## Flujo de trabajo

- Al cambiar UI, correr en local (`npm run dev`) y verificar visualmente; para mobile, `--host`.
- Commit + push sólo cuando el usuario lo pida. Trabajar en `main` está bien (Vercel despliega desde ahí).
- Para bugs esquivos, agregar logs de diagnóstico y leer la salida en vez de teorizar.
