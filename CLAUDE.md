# CLAUDE.md

Guía para trabajar en este repositorio con Claude Code.

## Qué es

**Design Toolbox**: suite de herramientas para diseñadores, front-end puro (Vite + TypeScript vanilla, **sin dependencias de runtime**). Se despliega como sitio estático en Vercel (redespliega en cada push a `main`). El repo se llama `reticle-builder` por razones históricas.

## Comandos

```bash
npm run dev            # dev server (localhost:5173)
npm run dev -- --host  # expone en la red (para probar en el celular)
npm run build          # tsc (typecheck) + vite build → dist/
npm run preview        # sirve dist/
```

No hay tests ni linter configurados. **`npm run build` es la verificación**: corre `tsc` con `strict`, `noUnusedLocals` y `noUnusedParameters`, así que una variable sin usar rompe el build. Ejecutá el build antes de dar algo por terminado.

## Arquitectura

SPA con **router por hash** en `main.ts`. Rutas: `#/` (home), `#/reticulas`, `#/color`, `#/pixel`, `#/mockup`, `#/dtf`. Cada herramienta expone una función `mount(app): () => void` que inyecta su markup en el contenedor y devuelve una función de limpieza; el router la llama al cambiar de vista. `index.html` es sólo `<div id="app"></div>`.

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
  - El estado canónico es una `PixelGrid` (celdas HEX o `null` = transparente). Cambiar resolución/gris/paleta/umbral **reconstruye** la grilla desde la imagen y resetea el historial y los retoques manuales; eso es intencional (se pixela primero, se retoca después). El historial guarda snapshots de `cells` (una entrada por trazo o por operación en bloque). La paleta personalizada se persiste en localStorage (`dt-pixelart-palette`).
- **`dtf.ts`** — Optimizador DTF (`#/dtf`). Se define la plancha (ancho + largo fijo o rollo de largo automático), se cargan diseños PNG con su medida real en cm y la cantidad de copias, y se acomodan ocupando el menor espacio. Exporta cada plancha como PNG transparente a 300 DPI. Los diseños no se persisten (sólo la configuración, en `dt-dtf-settings`). Usa:
  - **`dtfpack.ts`** — lógica pura: `pack()` acomoda rectángulos con MaxRects (heurística abajo-izquierda), con giro de 90° opcional, separación y margen; prueba varios órdenes y se queda con el mejor. Es acomodo por **caja rectangular**, no por silueta.
  - **Cobro por metro:** en modo rollo, con "Se cobra por tramo entero" (por defecto, tramos de 100 cm) lo que se minimiza es la cantidad de **metros enteros**: 1,05 m se cobra como 2. `layout()` hace un acomodo rápido y, si usa más tramos que el mínimo teórico (`rollLowerBound`), lanza en diferido `packWithin` (tres heurísticas + escalada al azar con semilla fija, con tope de tiempo) para intentar entrar en un tramo menos. La plancha se muestra y se exporta completa hasta el tramo entero; el sobrante se marca como libre.
  - **Tramos por separado y costo:** "Cada tramo por separado" (`settings.split`) acomoda como planchas de largo fijo igual al tramo: ninguna pieza cruza de un metro al otro y se exporta un archivo por metro. El grupo "Costo" toma un precio (por metro, por tramo o por plancha según el modo) y `totalCost()` lo multiplica por lo que se cobra.
  - **Exportación:** hay dos botones cuando lo armado tiene más de un metro o plancha: "Descargar por metro" (un PNG por tramo) y "Descargar todo junto" (un solo PNG con todo apilado). Los dos salen de `ExportJob`s. En rollo continuo los tramos son cortes **en píxeles** del archivo completo (`job.top`), así en la unión no se pierde ninguna fila; si alguna pieza queda cortada se pide confirmación. `drawPlacement` ajusta cada caja a píxeles enteros: un diseño a su tamaño original se copia 1:1, sin remuestreo. El tamaño del archivo en píxeles se redondea **hacia arriba** (`sizePx`): 58 cm a 300 DPI son 6850,39 px, y redondeando hacia abajo los programas mostraban 57,99 cm (y 199,99 en vez de 200).
  - **`pngstream.ts`** — `encodePng`: codificador de PNG por franjas hecho a mano (filtro Sub + `CompressionStream('deflate')`). Evita el tope de tamaño del `<canvas>`, así un rollo de varios metros sale a 300 DPI. Si el navegador no tiene `CompressionStream`, `dtf.ts` cae al export por canvas, que baja los DPI en planchas muy largas.
  - **`pngdpi.ts`** — `setPngDpi` / `readPngDpi`: escribe y lee a mano el chunk `pHYs` de un PNG (el canvas no graba DPI, y sin él los programas abren el archivo a 72 DPI).
- **`colorpicker.ts`** — selector reutilizable (área SV + tono + alfa) en un popover anclado a `<body>`.
- **`style.css`** — un único stylesheet global, tema oscuro, con media query mobile (≤760px) que pasa a scroll de documento.

## Convenciones y decisiones clave (leer antes de tocar)

- **Unidades:** la geometría de las retículas se calcula **siempre en mm**. La unidad de trabajo del usuario (`cfg.unit`) sólo afecta la entrada/salida. Al **exportar**, el SVG se emite en el sistema de coordenadas de la unidad del usuario (viewBox + `width/height` en esa unidad, contenido mm envuelto en `<g transform="scale(1/f)">`). Esto es intencional: en **px** el archivo queda en px puro, sin mm que un editor a 72 dpi reinterprete (bug histórico: 800px salían como 600px). No vuelvas a poner `width` fijo en `mm`.
- **PNG:** en `px` rasteriza 1:1; en unidades físicas usa 300 DPI.
- **CMYK↔RGB no es inyectivo.** En el conversor, `renderAll(skipGroup)` **no re-deriva los campos del grupo que se está editando**; si eliminás ese `skipGroup`, al tipear un canal CMYK se pisan los otros. CMYK es conversión matemática (sin perfil ICC) — está documentado en la UI con un tooltip.
- **Color picker:** hay un único listener global que cierra el picker activo al clic-afuera/Escape. El popover se oculta con `[hidden]` y hay una regla CSS `.cp-popover[hidden]{display:none}` **necesaria** porque `display:flex` pisaría el atributo `hidden`.
- **`.cclibs` (bibliotecas de Adobe CC):** se intentó y se descartó — Creative Cloud sólo acepta el archivo exacto que él mismo exportó (valida contra su nube por `id`/`assetId`). No se puede generar localmente. La vía a Adobe es `.ase` → abrir en Illustrator/PS → arrastrar a una CC Library.
- **Idioma:** UI y textos en **español**. Nombres de código en inglés.
- **Estilo de código:** vanilla TS, sin frameworks ni librerías. Los archivos que se descargan (SVG, PNG, `.ase`) se generan a mano; mantenerlo así.

## Flujo de trabajo

- Al cambiar UI, correr en local (`npm run dev`) y verificar visualmente; para mobile, `--host`.
- Commit + push sólo cuando el usuario lo pida. Trabajar en `main` está bien (Vercel despliega desde ahí).
- Para bugs esquivos, agregar logs de diagnóstico y leer la salida en vez de teorizar.
