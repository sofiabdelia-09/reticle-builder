# Design Toolbox

Una suite de herramientas para diseñadores gráficos, 100% front-end y casi sin dependencias de runtime. Pensada para desplegarse como sitio estático (Vercel, Netlify, GitHub Pages, etc.).

> El repositorio se llama `reticle-builder` por su primera herramienta, pero el proyecto evolucionó a una caja de herramientas con navegación propia.

## Herramientas

### 🔳 Constructor de Retículas (`#/reticulas`)
Genera grillas editoriales y de imprenta con vista previa en vivo y exportación vectorial/bitmap.

- **Tipos de grilla:** modular / columnas (columnas, filas, medianiles independientes) y cuadrícula (por tamaño de celda, con o sin márgenes), con plantillas listas y línea base opcional.
- **Documento:** tamaños A0–A6, B5, Carta, Legal, Tabloide, tarjeta, formatos de pantalla o personalizado; orientación vertical/horizontal; lado de página (lomo interno/externo) o doble página; sangrado y marcas de corte.
- **Unidades de trabajo:** mm, cm, px, pt, in (se reconvierten al cambiar de unidad).
- **Capas:** módulos, líneas, margen y fondo de hoja, con color y opacidad configurables.
- **Exportar:** SVG (vectorial, a tamaño real en la unidad de trabajo), PDF (vectorial, a tamaño real) y PNG (1:1 en px, 300 DPI en unidades físicas). También un link que abre la misma retícula.

### 🎨 Conversor de Color (`#/color`)
Conversión en vivo entre formatos, selector visual y generación de paletas.

- **Formatos:** HEX, RGB, CMYK, HSL y OKLCH, editables, más Lab y nombre CSS para copiar. Se puede pegar un color en cualquiera de ellos.
- **Selector:** barras de Tono / Saturación / Luminosidad con gradiente en vivo.
- **Armonías:** complementario, análogo, tríada, split-complementario, tétrada y monocromático, con cálculo perceptual (OKLCH) o clásico (HSL).
- **Contraste:** niveles WCAG, ajuste automático a AA/AAA y simulación de daltonismo.
- **Imagen:** saca los colores principales de una imagen.
- **Paletas:** varias, con nombre, guardadas en el navegador (localStorage). Se pueden enviar a Pixel Art.
- **Exportar paleta:** lista HEX, variables CSS, JSON, SVG y `.ase` (Adobe Swatch Exchange) para importar en Illustrator/Photoshop.

### 🖨️ Optimizador DTF (`#/dtf`)
Arma planchas para impresión DTF acomodando los diseños en el menor espacio posible.

- **Plancha:** ancho a elección, con largo fijo o automático (rollo). Con largo fijo arma todas las planchas que hagan falta.
- **Diseños:** PNG, WebP o JPG con medida real en cm (toma los DPI del archivo) y cantidad de copias por diseño.
- **Acomodo:** separación y margen configurables, giro de 90° y recorte de bordes transparentes opcionales.
- **Cobro por metro:** en rollo optimiza la cantidad de metros enteros (1,05 m se cobra como 2), con la opción de armar cada metro por separado. Cargando el precio calcula el costo total y el promedio por pieza.
- **Espacios libres:** marca los huecos en blanco con su medida y sugiere qué copias sumar sin pagar más.
- **Pedidos:** se guardan solos en el navegador, con sus imágenes; también los datos de cada imprenta.
- **Exportar:** un PNG transparente por plancha, a tamaño real y 300 DPI, sin tope de largo; varias planchas pueden bajar en un zip.

### 👕 Estudio de Mockups 3D (`#/mockup`)
Mockups de producto sobre modelos 3D generados en código, listos para vestir con tu diseño.

- **Productos:** remera, buzo canguro, buzo cuello redondo, gorra, tote (30 × 35, 35 × 40 y 50 × 40 cm), bolsa para vino, mochila con cordón, neceser, saquito de lienzo, mousepad (rectangular o redondo), funda, taza, almohadón, póster, botella, lata, celular, laptop, cuaderno, tarjetas y caja, con colores, materiales y variantes por producto.
- **Diseño:** subí, arrastrá o pegá tu imagen; editor de capas (imagen, texto, formas) por zona imprimible, y arrastre del arte directo sobre el modelo.
- **Escena:** vistas predefinidas, órbita libre, auto-rotación y varios fondos e iluminaciones.
- **Exportar:** PNG/JPG/WebP en varios tamaños (con fondo transparente), pack de vistas en zip, video giratorio y sólo el diseño.

## Stack

- [Vite](https://vitejs.dev/) + TypeScript (vanilla, sin framework).
- Casi sin dependencias de runtime: el render 2D, las conversiones y los generadores de archivos (SVG, PNG, PDF, `.ase`, zip) están hechos a mano. Las excepciones son `opentype.js` (Constructor de Fuentes) y `three` (Estudio 3D, que sólo se baja al entrar a `#/mockup`). Cada herramienta va en su propio chunk y se carga al entrar.
- Ruteo del lado del cliente por *hash* (`#/`, `#/reticulas`, `#/color`, `#/mockup`…).

## Desarrollo

```bash
npm install
npm run dev       # servidor de desarrollo (http://localhost:5173)
npm run build     # typecheck (tsc) + build de producción a dist/
npm run preview   # sirve el build de producción
node scripts/test-dtf.ts   # pruebas de la lógica (también test-reticulas, -pixel, -color y -fuentes)
```

Para probar en un dispositivo de la misma red:

```bash
npm run dev -- --host
```

## Estructura

```
src/
  main.ts            Router por hash; carga cada herramienta bajo demanda
  tools.ts           Registro de herramientas (inicio, rutas, títulos, selector)
  route.ts           Ruta y parámetros en el hash (#/color?c=1ABC9C)
  home.ts            Página de inicio con las tarjetas de herramientas
  ui/                Kit de interfaz: barra común, controles, diálogos, avisos, íconos
  style.css          Entrada de estilos (importa src/styles/)
  styles/            tokens, base, shell, legacy, ui y uno por herramienta en tools/
  reticulas.ts       Herramienta Constructor de Retículas
    controls.ts        Panel de controles (declarativo)
    grid.ts            Geometría de las grillas (modular y cuadrícula)
    svg.ts, gridpdf.ts Generación del SVG y del PDF
    types.ts           GridConfig, unidades y tamaños de página
    reticulas*.ts      Estado, páginas, visor, menú y exportación
  colorconverter.ts  Herramienta Conversor de Color
    color.ts           Conversiones HEX/RGB/CMYK/HSL y armonías
    colorspaces.ts     OKLab, OKLCH y Lab
    palette*.ts        Paletas guardadas, exportación y extracción desde imágenes
    ase.ts             Generador de archivos .ase
  pixelart.ts        Generador de Pixel Art (módulos en pixel*.ts)
  dtf.ts             Optimizador DTF (módulos en dtf*.ts)
  fonts.ts           Constructor de Fuentes (módulos en font*.ts y glyph*.ts)
  handoff.ts         "Enviar a…" entre herramientas
  mockup3d/          Estudio de Mockups 3D (three.js)
    products/          Un producto 3D por archivo
  colorpicker.ts     Selector de color reutilizable (área SV + tono + alfa)
```

## Despliegue

Es un sitio estático de Vite: cualquier hosting estático sirve. En Vercel se autodetecta (build `npm run build`, salida `dist`) y redespliega en cada push a `main`.

## Licencia

Sin licencia definida (proyecto privado).
