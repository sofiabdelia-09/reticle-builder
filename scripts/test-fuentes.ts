// Pruebas de la lógica del Constructor de Fuentes, sin navegador ni dependencias:
//   node scripts/test-fuentes.ts [carpeta de fuentes, por defecto ../src]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// En Node, `import * as opentype` cae en el UMD y no trae exports con nombre. Vite
// resuelve el módulo ESM; acá se apunta al mismo archivo.
const otUrl = pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('opentype.js')), 'opentype.mjs')).href;
registerHooks({
  resolve: (spec, ctx, next) => (spec === 'opentype.js' ? { url: otUrl, shortCircuit: true } : next(spec, ctx)),
});

const src = process.argv[2] ? resolve(process.argv[2]) : join(root, 'src');
const load = (f: string): Promise<any> => import(pathToFileURL(join(src, f)).href);
const opentype: any = await import(otUrl);
const S = await load('svgpath.ts');
const M = await load('glyphmap.ts');
const B = await load('fontbuild.ts');
const optional = (f: string) => load(f).catch(() => ({}));
const V = await optional('glyphvalidate.ts');
const T = await optional('glyphtemplate.ts');
const P = await optional('fontproject.ts');
const F = await optional('fontsmodel.ts');
const X = await optional('fontsexample.ts');

let failed = 0;
let passed = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FALLA ${name}\n      ${String((e as Error).message).split('\n').slice(0, 6).join('\n      ')}`);
  }
}

// ---------- ayudas ----------
const svg = (body: string, attrs = 'viewBox="0 0 1000 1000"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${body}</svg>`;
const parse = (body: string, attrs?: string) => S.parseSVG(svg(body, attrs));
const cp = (ch: string) => ch.codePointAt(0)!;
const glyph = (ch: string, body: string, extra: object = {}, attrs?: string) => ({
  codepoint: cp(ch), name: ch, parsed: parse(body, attrs), ...extra,
});
const RECT = '<rect x="200" y="100" width="300" height="700"/>';
const build = (glyphs: any[], o: any = {}) =>
  B.buildFont(glyphs, { familyName: 'Prueba', styleName: 'Regular', ...o, metrics: { ...B.DEFAULT_METRICS, ...o.metrics } });
const reread = (r: any) => opentype.parse(r.buffer);
const box = (font: any, ch: string) => {
  const b = font.charToGlyph(ch).path.getBoundingBox();
  return [b.x1, b.y1, b.x2, b.y2].map(Math.round);
};
const near = (a: number, b: number, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

// Índice de giro del contorno alrededor de un punto (lo que usa el relleno nonzero).
function winding(cmds: any[], px: number, py: number): number {
  let w = 0, sx = 0, sy = 0, cx = 0, cy = 0;
  const seg = (x: number, y: number) => {
    const side = (x - cx) * (py - cy) - (y - cy) * (px - cx);
    if (cy <= py && y > py && side > 0) w++;
    if (cy > py && y <= py && side < 0) w--;
    cx = x;
    cy = y;
  };
  for (const c of cmds) {
    if (c.type === 'M') {
      seg(sx, sy);
      cx = sx = c.x;
      cy = sy = c.y;
    } else if (c.type === 'L') seg(c.x, c.y);
    else if (c.type === 'C') {
      const [x0, y0] = [cx, cy];
      for (let i = 1; i <= 24; i++) {
        const t = i / 24, u = 1 - t;
        seg(
          u ** 3 * x0 + 3 * u * u * t * c.x1 + 3 * u * t * t * c.x2 + t ** 3 * c.x,
          u ** 3 * y0 + 3 * u * u * t * c.y1 + 3 * u * t * t * c.y2 + t ** 3 * c.y,
        );
      }
    } else if (c.type === 'Z') seg(sx, sy);
  }
  seg(sx, sy);
  return w;
}
const inked = (cmds: any[], x: number, y: number) => winding(cmds, x, y) !== 0;

// ---------- 1. espacio ----------
test('1  la fuente siempre trae un espacio de 0,28 em', () => {
  const f = reread(build([glyph('H', RECT)]));
  assert.ok(f.charToGlyphIndex(' ') > 0);
  assert.equal(f.charToGlyph(' ').advanceWidth, 280);
});
test('1  el avance del espacio generado se configura', () => {
  const r = build([glyph('H', RECT)], { spaceAdvance: 333 });
  assert.equal(r.spaceGenerated, true);
  assert.equal(reread(r).charToGlyph(' ').advanceWidth, 333);
});
test('1  space.svg vacío conserva su viewBox y su avance', () => {
  const g = { codepoint: 0x20, name: 'space', parsed: parse('', 'viewBox="0 0 400 1000"') };
  assert.equal(g.parsed.viewBox.w, 400);
  const r = build([glyph('H', RECT), g]);
  assert.equal(reread(r).charToGlyph(' ').advanceWidth, 400);
});
test('1  isExportable: espacio vacío sí, letra vacía o SVG ilegible no', () => {
  assert.equal(B.isExportable({ codepoint: 0x20, parsed: parse('') }), true);
  assert.equal(B.isExportable({ codepoint: 65, parsed: parse('') }), false);
  assert.equal(B.isExportable({ codepoint: 0x20, parsed: null }), false);
  assert.equal(B.isExportable(glyph('H', RECT)), true);
});

// ---------- 2 y 3. códigos ----------
test('2  códigos fuera de Unicode se rechazan y la etiqueta no lanza', () => {
  for (const s of ['FFFFFF', '110000', 'U+D800', 'DFFF', 'U+0', 'U+FFFF']) assert.equal(M.parseCodepointInput(s), null, s);
  for (const v of [0xffffff, -1, NaN, 0xd800, 1.5]) assert.equal(typeof M.codepointLabel(v), 'string');
  assert.equal(M.guessCodepoint('uFFFFFF.svg'), null);
  assert.equal(M.codepointLabel(0x41), 'A  U+0041');
  assert.equal(M.codepointLabel(0x10ffff - 2), '·  U+10FFFD');
});
test('2  un código inválido no rompe buildFont', () => {
  const r = build([glyph('H', RECT), { ...glyph('A', RECT), codepoint: 0xffffff }]);
  assert.equal(r.glyphWarnings[0].code, 'invalid-codepoint');
  assert.equal(r.glyphWarnings[0].index, 1);
});
test('3  regla de entrada: carácter suelto, prefijo o 4-6 dígitos', () => {
  const cases: Array<[string, number | null]> = [
    ['7', 0x37], ['a', 0x61], ['ñ', 0xf1], ['n\u0303', 0xf1], ['😀', 0x1f600],
    ['U+E9', 0xe9], ['u+00e9', 0xe9], ['uni00E9', 0xe9], ['0xAB', 0xab], ['00E9', 0xe9], ['1F600', 0x1f600], ['u00E9', 0xe9],
    ['AB', null], ['10', null], ['ABC', null], ['hola', null], ['', null],
  ];
  for (const [s, want] of cases) assert.equal(M.parseCodepointInput(s), want, s);
  assert.match(M.readCodepointInput('AB').message, /ambiguo.*U\+00AB/);
});

// ---------- 4. duplicados ----------
test('4  con duplicados gana el último y se informa el reemplazado', () => {
  const r = build([glyph('H', RECT, { name: 'viejo' }), glyph('H', '<rect x="0" y="0" width="100" height="100"/>', { name: 'nuevo' })]);
  assert.deepEqual(box(reread(r), 'H'), [0, 700, 100, 800]);
  assert.deepEqual(r.replaced, [{ index: 0, byIndex: 1, codepoint: 72, name: 'viejo' }]);
});

// ---------- 5. definiciones y <use> ----------
test('5  defs, clipPath, mask y symbol no dibujan', () => {
  const full = '<rect width="1000" height="1000"/>';
  const p = parse(`<g clip-path="url(#c)">${RECT}</g><defs><clipPath id="c">${full}</clipPath></defs><clipPath>${full}</clipPath><mask>${full}</mask><symbol>${full}</symbol>`);
  assert.equal(S.splitContours(p.cmds).length, 1);
  assert.deepEqual(p.warnings, []);
});
test('5  <use> se resuelve, con posición, y los rotos avisan', () => {
  const p = parse('<defs><rect id="r" width="10" height="20"/></defs><use xlink:href="#r" x="100" y="50"/>', 'viewBox="0 0 1000 1000" xmlns:xlink="x"');
  assert.deepEqual(S.cmdsBounds(p.cmds), { minX: 100, minY: 50, maxX: 110, maxY: 70 });
  const s = parse('<symbol id="s" viewBox="0 0 10 10"><rect width="10" height="10"/></symbol><use href="#s" width="100" height="100"/>');
  assert.deepEqual(S.cmdsBounds(s.cmds), { minX: 0, minY: 0, maxX: 100, maxY: 100 });
  assert.equal(parse('<use href="#nada"/>').warnings.length, 1);
  assert.ok(parse('<g id="a"><use href="#a"/></g>')); // referencia circular
});

// ---------- 6. visibilidad y evenodd ----------
test('6  lo invisible no se convierte (atributo, style, hoja de estilos)', () => {
  const css = '<style>.a{fill:none}.b,.c{display:none}</style>';
  for (const b of [
    '<rect width="9" height="9" fill="none"/>', '<rect width="9" height="9" style="fill: none"/>',
    '<g display="none"><rect width="9" height="9"/></g>', '<rect width="9" height="9" visibility="hidden"/>',
    '<rect width="9" height="9" opacity="0"/>', '<g fill="none"><rect width="9" height="9"/></g>',
    `${css}<rect class="a" width="9" height="9"/>`, `${css}<rect class="x c" width="9" height="9"/>`,
  ]) assert.equal(parse(b).cmds.length, 0, b);
  assert.ok(parse('<g fill="none"><rect width="9" height="9" fill="#000"/></g>').cmds.length);
  assert.ok(parse('<g visibility="hidden"><rect width="9" height="9" visibility="visible"/></g>').cmds.length);
});
test('6  evenodd: el hueco queda vacío aunque los contornos giren igual', () => {
  const ring = 'M0 0H900V900H0Z M200 200H700V700H200Z M400 400H500V500H400Z';
  const p = parse(`<path fill-rule="evenodd" d="${ring}"/>`);
  assert.deepEqual([inked(p.cmds, 100, 100), inked(p.cmds, 300, 300), inked(p.cmds, 450, 450)], [true, false, true]);
  assert.deepEqual(p.warnings, []);
  const nz = parse(`<path d="${ring}"/>`); // sin evenodd va todo relleno
  assert.ok(inked(nz.cmds, 300, 300));
});
test('6  evenodd: el hueco sobrevive hasta el .otf (con curvas)', () => {
  const c = (r: number) => `M${500 - r} 500A${r} ${r} 0 1 1 ${500 + r} 500A${r} ${r} 0 1 1 ${500 - r} 500Z`;
  const f = reread(build([glyph('O', `<path fill-rule="evenodd" d="${c(400)}${c(200)}"/>`)]));
  const cmds = f.charToGlyph('O').path.commands;
  assert.deepEqual([inked(cmds, 500, 300), inked(cmds, 200, 300)], [false, true]);
});
test('6  evenodd con contornos cruzados avisa', () => {
  const p = parse('<path fill-rule="evenodd" d="M0 0H600V600H0Z M300 300H900V900H300Z"/>');
  assert.match(p.warnings.join(), /evenodd/);
});
test('6  una forma espejada no le abre un hueco a la que tiene debajo', () => {
  const p = parse('<rect width="600" height="600"/><rect transform="matrix(-1 0 0 1 900 0)" width="600" height="600"/>');
  assert.ok(inked(p.cmds, 450, 300));
});

// ---------- 7 y 8. rect redondeado y arcos ----------
test('7  rect con rx/ry conserva las esquinas', () => {
  const p = parse('<rect width="400" height="200" rx="50"/>');
  assert.equal(p.cmds.filter((c: any) => c.type === 'C').length, 4);
  assert.equal(inked(p.cmds, 5, 5), false);
  assert.ok(inked(p.cmds, 20, 20)); // dentro del arco de radio 50
  const pill = parse('<rect width="400" height="200" rx="999"/>'); // rx ≤ w/2, ry ≤ h/2
  assert.deepEqual(S.cmdsBounds(pill.cmds), { minX: 0, minY: 0, maxX: 400, maxY: 200 });
});
test('8  arcos con banderas pegadas', () => {
  const a = parse('<path d="M10 10a1 1 0 01.5.5L20 30Z"/>').cmds;
  const b = parse('<path d="M10 10a1 1 0 0 1 0.5 0.5L20 30Z"/>').cmds;
  assert.deepEqual(a, b);
  assert.ok(a.length > 3 && a.every((c: any) => c.type === 'Z' || Number.isFinite(c.x)));
  assert.deepEqual(parse('<path d="M0 0a25 25 0 1150 0 25 25 0 11-50 0Z"/>').cmds, parse('<path d="M0 0a25 25 0 1 1 50 0a25 25 0 1 1 -50 0Z"/>').cmds);
});
test('8  todos los comandos de path, absolutos y relativos', () => {
  const abs = parse('<path d="M10 20 30 40L50 5H70V90C80 95 85 97 60 99S20 98 15 80Q12 70 11 60T10 40Z"/>').cmds;
  const rel = parse('<path d="m10 20 20 20l20-35h20v85c10 5 15 7-10 9s-40-1-45-19q-3-10-4-20t-1-20z"/>').cmds;
  const flat = (cmds: any[]) => cmds.map((c) => [c.type, c.x1, c.y1, c.x2, c.y2, c.x, c.y].filter((v) => v !== undefined).join(' '));
  const want = [
    'M 10 20', 'L 30 40', 'L 50 5', 'L 70 5', 'L 70 90', 'C 80 95 85 97 60 99', 'C 35 101 20 98 15 80',
    'Q 12 70 11 60', 'Q 10 50 10 40', 'Z',
  ];
  assert.deepEqual(flat(S.parsePathData('M10 20 30 40L50 5H70V90C80 95 85 97 60 99S20 98 15 80Q12 70 11 60T10 40Z')), want);
  assert.deepEqual(flat(abs), flat(rel));
});
test('8  arcos degenerados y datos cortados no dan NaN', () => {
  for (const d of ['M0 0A5 5 0 0 1 0 0L9 9 0 9Z', 'M0 0A0 5 0 0 1 9 0L9 9Z', 'M0 0L5 5 9', 'M0 0C1 1 2 2L3 3 4 0Z']) {
    for (const c of parse(`<path d="${d}"/>`).cmds) if (c.type !== 'Z') assert.ok(Number.isFinite(c.x + c.y), d);
  }
});

// ---------- 9 y 10. escala y métricas ----------
const H = () => glyph('H', '<rect x="100" y="100" width="500" height="700"/>');
const I = () => glyph('I', '<rect x="100" y="100" width="100" height="700"/>');
const xCropped = () => glyph('x', '<rect width="400" height="500"/>', {}, 'viewBox="0 0 400 500"');
test('9  un lienzo de otro alto genera un aviso por glifo', () => {
  const r = build([H(), I(), xCropped()]);
  assert.deepEqual(r.glyphWarnings.map((w: any) => [w.index, w.code]), [[2, 'canvas-height']]);
});
test('9  la escala común conserva el tamaño y apoya la x recortada en la baseline', () => {
  assert.deepEqual(box(reread(build([H(), I(), xCropped()])), 'x'), [0, -200, 800, 800]);
  const f = reread(build([H(), I(), xCropped()], { metrics: { scaleMode: 'common' } }));
  assert.deepEqual(box(f, 'x'), [0, 0, 400, 500]);
  assert.deepEqual(box(f, 'H'), [100, 0, 600, 700]);
});
test('10 tope y piso del lienzo caen en ascendente y descendente', () => {
  const full = glyph('H', '<rect width="1000" height="1000"/>');
  const f = reread(build([full], { metrics: { ascender: 900, descender: -300 } }));
  const [, y1, , y2] = box(f, 'H');
  assert.deepEqual([y1, y2], [-300, 900]);
});
test('10 describeMetrics ubica baseline, altura x y mayúsculas', () => {
  const d = B.describeMetrics(B.DEFAULT_METRICS);
  near(d.baseline.fromTop, 0.8);
  assert.deepEqual([d.xHeight.units, d.capHeight.units, d.warnings.length], [500, 700, 0]);
  const real = B.describeMetrics(B.DEFAULT_METRICS, [H()]);
  assert.deepEqual([real.capHeight.units, real.capHeight.measured], [700, true]);
  assert.equal(B.describeMetrics({ ...B.DEFAULT_METRICS, ascender: 900 }).warnings.length, 1);
});

// ---------- 11 y 12. estilo y nombres ----------
test('11 el estilo llega a usWeightClass, fsSelection y macStyle', () => {
  const read = (styleName: string) => {
    const t = reread(build([H()], { styleName })).tables;
    return [t.os2.usWeightClass, t.os2.fsSelection, t.head.macStyle];
  };
  assert.deepEqual(read('Regular'), [400, 0x40, 0]);
  assert.deepEqual(read('Bold'), [700, 0x20, 1]);
  assert.deepEqual(read('Italic'), [400, 0x01, 2]);
  assert.deepEqual(read('Bold Italic'), [700, 0x21, 3]);
  assert.deepEqual(read('Thin'), [100, 0x40, 0]);
  assert.deepEqual(read('Black'), [900, 0x40, 0]);
});
test('11 pesos intermedios, español y sin espacios', () => {
  const w = (s: string) => B.parseStyle(s).weightClass;
  assert.deepEqual(
    ['ExtraLight', 'Light', 'Medium', 'SemiBold', 'Extra Bold', 'Negrita', 'Seminegrita', '300', 'Display'].map(w),
    [200, 300, 500, 600, 800, 700, 600, 300, 400],
  );
  assert.equal(B.parseStyle('Negrita Itálica').italic, true);
});
test('11 los pesos no estándar llevan familia propia en Windows', () => {
  const n = reread(build([H()], { styleName: 'Black Italic' })).names.windows;
  assert.deepEqual(
    [n.fontFamily.en, n.fontSubfamily.en, n.preferredFamily.en, n.preferredSubfamily.en],
    ['Prueba Black', 'Italic', 'Prueba', 'Black Italic'],
  );
});
test('12 nombres PostScript y de archivo en ASCII', () => {
  assert.equal(B.postScriptName('Ñandú', 'Bold'), 'Nandu-Bold');
  assert.equal(B.fontFileName('Ñandú', 'Bold'), 'Nandu-Bold.otf');
  assert.equal(B.fontFileName('Mi Fuente', 'Extra Bold'), 'Mi-Fuente-Extra-Bold.otf');
  assert.equal(B.postScriptName('日本', ''), 'MiFuente-Regular');
  assert.ok(B.postScriptName('x'.repeat(100), 'y'.repeat(100)).length <= 63);
  const f = reread(build([H()], { familyName: 'Ñandú' }));
  assert.equal(f.names.windows.postScriptName.en, 'Nandu-Regular');
  assert.equal(f.names.windows.fontFamily.en, 'Ñandú');
});

// ---------- 13 y 14. nombres de archivo ----------
test('13 nombres descompuestos (macOS)', () => {
  assert.equal(M.guessCodepoint('n\u0303.svg'), 0xf1);
  assert.equal(M.guessCodepoint('A\u0301.svg'), 0xc1);
});
test('14 nombres Adobe, sufijos de caja y sufijos de copia', () => {
  const cases: Record<string, string | null> = {
    aacute: 'á', Aacute: 'Á', ntilde: 'ñ', Ntilde: 'Ñ', NTILDE: 'Ñ', udieresis: 'ü', Udieresis: 'Ü', exclamdown: '¡', questiondown: '¿',
    ampersand: '&', Ampersand: '&', AE: 'Æ', ae: 'æ', space: ' ', minus: '-', tilde: '˜', euro: '€',
    a_mayus: 'A', A_minus: 'a', 'ñ-upper': 'Ñ', 'ntilde_mayus': 'Ñ', 'Ntilde-lower': 'ñ', 'a mayúscula': 'A', plus_minus: null,
    'A copy': 'A', 'A copy 2': 'A', 'A - copia': 'A', 'A (1)': 'A', 'ntilde-01': 'ñ', 'a_mayus copy': 'A', uni00E9: 'é', u1F600: '😀',
    copyright: '©', '-': '-', logo: null, constructor: null, toString: null,
  };
  for (const [name, want] of Object.entries(cases)) {
    const got = M.guessCodepoint(`${name}.svg`);
    assert.equal(got == null ? null : String.fromCodePoint(got), want, name);
  }
});

// ---------- funciones nuevas ----------
test('validación: cada problema tiene su código y su nivel', () => {
  const v = (body: string, attrs?: string, o?: object) => {
    const r = V.validateGlyphSvg(svg(body, attrs), o);
    return [r.level, ...r.issues.map((i: any) => i.code)];
  };
  assert.deepEqual(v(RECT), ['ok']);
  assert.deepEqual(v('<path d="M0 0L9 9" fill="none" stroke="#000"/>'), ['error', 'stroke-only', 'empty']);
  assert.deepEqual(v(`${RECT}<path d="M0 0L9 9" fill="none" stroke="#000"/>`), ['warn', 'stroke-only']);
  assert.deepEqual(v('<text>A</text>'), ['error', 'text', 'empty']);
  assert.deepEqual(v(`${RECT}<image href="x"/>`), ['warn', 'image']);
  assert.deepEqual(v(`<defs><g id="r">${RECT}</g></defs><use href="#r"/>`), ['warn', 'use']);
  assert.deepEqual(v('<path d="M0 0L90 0L90 90"/>'), ['warn', 'open-contour']);
  assert.deepEqual(v('<path fill-rule="evenodd" d="M0 0H90V90H0ZM20 20H50V50H20Z"/>'), ['warn', 'evenodd']);
  assert.deepEqual(v(`<rect width="1000" height="1000" fill="#fff"/>${RECT}`), ['warn', 'background-rect']);
  assert.deepEqual(v(RECT, ''), ['warn', 'no-viewbox']);
  assert.deepEqual(v(RECT, undefined, { expectedHeight: 1200 }), ['warn', 'canvas-height']);
  assert.deepEqual(v(''), ['warn', 'empty']);
  assert.equal(V.validateGlyphSvg('<svg><g></svg>').issues[0].code, 'invalid-svg');
});
test('plantilla: guías en su lugar, y no se convierten en contornos', () => {
  const t = T.glyphTemplateSVG(B.DEFAULT_METRICS, { width: 600, label: '<&>' });
  assert.match(t, /baseline" x1="0" y1="800"/);
  assert.match(t, /altura-x" x1="0" y1="300"/);
  assert.match(t, /mayusculas" x1="0" y1="100"/);
  const p = S.parseSVG(t);
  assert.deepEqual([p.cmds.length, p.warnings.length, p.viewBox.w, p.viewBox.h], [0, 0, 600, 1000]);
  const drawn = V.validateGlyphSvg(t.replace('<g id="dibujo">', `<g id="dibujo">${RECT}`));
  assert.equal(drawn.level, 'ok');
});
test('plantilla: los nombres recomendados se reconocen y no chocan sin distinguir mayúsculas', () => {
  const all = T.RECOMMENDED_GLYPHS.flatMap((g: any) => g.glyphs);
  for (const g of all) assert.equal(M.guessCodepoint(g.fileName), g.codepoint, g.fileName);
  assert.equal(new Set(all.map((g: any) => g.fileName.toLowerCase())).size, all.length);
});
test('espaciado por glifo: márgenes, escala y desplazamiento', () => {
  const g = (extra: object) => reread(build([glyph('H', RECT, extra)]));
  let f = g({ leftBearing: 10, rightBearing: 20 });
  assert.deepEqual([box(f, 'H')[0], f.charToGlyph('H').advanceWidth], [10, 330]);
  f = g({ leftBearing: 50 }); // el lado derecho sigue siendo el del lienzo
  assert.deepEqual([box(f, 'H')[0], f.charToGlyph('H').advanceWidth], [50, 850]);
  f = g({ scale: 0.5, offsetY: 100 });
  assert.deepEqual(box(f, 'H'), [100, 100, 250, 450]);
  assert.equal(f.charToGlyph('H').advanceWidth, 500);
  const p = parse(RECT);
  assert.equal(B.computeAdvance(p, B.DEFAULT_METRICS, { adjust: { scale: 0.5 } }), 500);
  assert.equal(B.computeAdvance(p, { ...B.DEFAULT_METRICS, advanceMode: 'content' }), 420);
});
test('metadatos en la tabla name; los vacíos no figuran', () => {
  const metadata = { author: 'Ana Pérez', license: 'OFL', version: '1.2', copyright: '© 2026' };
  const n = reread(build([H()], { metadata })).names.windows;
  assert.deepEqual([n.designer.en, n.license.en, n.version.en, n.copyright.en], ['Ana Pérez', 'OFL', 'Version 1.200', '© 2026']);
  assert.equal(n.trademark, undefined);
});
test('proyecto .dtfont: ida y vuelta, y validación campo por campo', () => {
  const project = {
    family: 'Ñandú', style: 'Bold', metrics: { ...B.DEFAULT_METRICS, scaleMode: 'common' }, metadata: { author: 'Ana' },
    spaceAdvance: 300, sample: 'Hola', sampleSize: 80,
    glyphs: [{ fileName: 'H.svg', svgText: svg(RECT), codepoint: 72, auto: false, leftBearing: -5, scale: 1.1 }],
  };
  assert.deepEqual(P.parseFontProject(P.serializeFontProject(project)), { ok: true, project, warnings: [] });
  const bad = JSON.stringify({
    format: 'dtfont', version: 1, family: 3, metrics: { ascender: 'x', descender: 50 }, spaceAdvance: -1,
    glyphs: [null, { svgText: 'a', codepoint: 0xffffff }, { svgText: 'a', codepoint: 65, scale: 0 }],
  });
  const r = P.parseFontProject(bad);
  assert.equal(r.ok, true);
  assert.deepEqual([r.project.family, r.project.metrics.ascender, r.project.metrics.descender], ['Mi Fuente', 800, -200]);
  assert.deepEqual([r.project.glyphs.length, r.project.glyphs[0].scale, r.warnings.length], [1, undefined, 7]);
  for (const t of ['{', 'null', '{}', '{"format":"dtfont","version":2,"glyphs":[]}']) assert.equal(P.parseFontProject(t).ok, false, t);
});
test('acentos compuestos: centrados sobre la letra, sólo los que faltan', () => {
  const stem = '<rect x="250" y="300" width="100" height="500"/>';
  const list = [
    glyph('a', '<rect x="100" y="300" width="400" height="500"/>'), glyph('i', `${stem}<circle cx="300" cy="200" r="50"/>`),
    glyph('n', stem), glyph('ñ', stem), glyph('´', '<rect x="0" y="50" width="100" height="100"/>'),
  ];
  const out = B.composeAccented(list);
  assert.deepEqual(out.map((g: any) => String.fromCodePoint(g.codepoint)), ['á', 'í']);
  const parts = S.splitContours(out[0].parsed.cmds).map((c: any) => S.cmdsBounds(c));
  near((parts[1].minX + parts[1].maxX) / 2, 300);
  near(parts[1].maxY, 275);
  assert.equal(S.splitContours(out[1].parsed.cmds).length, 2); // palo + acento, sin punto
  assert.deepEqual([out[1].suggested, out[1].name, out[1].note], [true, 'iacute', null]);
  const again = S.parseSVG(S.parsedToSVG(out[0].parsed));
  assert.deepEqual(S.cmdsBounds(again.cmds), S.cmdsBounds(out[0].parsed.cmds));
  assert.ok(reread(build([...list, ...out])).charToGlyphIndex('á') > 0);
});

// ---------- estado de la pantalla (fontsmodel.ts) ----------
const file = (name: string, body = RECT, attrs?: string) => ({ name, text: svg(body, attrs) });
const codes = (st: any) => st.glyphs.map((g: any) => g.codepoint);

test('alta: volver a subir una letra la reemplaza y conserva sus ajustes', () => {
  const st = F.defaultState();
  F.importGlyphs(st, [file('A.svg'), file('B.svg'), file('logo.svg')]);
  assert.deepEqual(codes(st), [65, 66, 0xe000]);
  st.glyphs[0].leftBearing = 12;
  st.glyphs[1].codepoint = cp('ß'); // elegido a mano: se respeta al volver a subir el archivo
  const r = F.importGlyphs(st, [file('A_mayus.svg', '<rect width="5" height="5"/>'), file('B.svg'), file('logo.svg'), file('C.svg')]);
  assert.deepEqual([r.added.length, r.replaced.length, st.glyphs.length], [1, 3, 4]);
  assert.deepEqual(codes(st).sort((a: number, b: number) => a - b), [65, 67, cp('ß'), 0xe000]);
  const a = st.glyphs.find((g: any) => g.codepoint === 65);
  assert.deepEqual([a.leftBearing, a.fileName, a.parsed.cmds.length], [12, 'A_mayus.svg', 5]);
});
test('alta: repetidos de una misma tanda quedan los dos; lo ilegible no pisa nada', () => {
  const st = F.defaultState();
  F.importGlyphs(st, [file('A.svg'), file('A copy.svg')]);
  assert.deepEqual(codes(st), [65, 65]);
  const i = F.inspectFont(st);
  assert.deepEqual([i.ready, i.review, i.winner.get(65).fileName], [0, 1, 'A copy.svg']);
  const r = F.importGlyphs(st, [{ name: 'A.svg', text: 'roto' }]);
  assert.deepEqual([r.unreadable, st.glyphs.length], [['A.svg'], 2]);
  F.importGlyphs(st, [file('x.svg')], 65); // en el casillero de la A reemplaza a los dos
  assert.deepEqual([codes(st), st.glyphs[0].auto], [[65], false]);
});
test('revisión: space.svg vacío está listo; una letra vacía no se exporta', () => {
  const st = F.defaultState();
  F.importGlyphs(st, [file('space.svg', ''), file('H.svg'), file('I.svg', '<path stroke="#000" fill="none" d="M0 0V9"/>')]);
  const i = F.inspectFont(st);
  assert.deepEqual(st.glyphs.map((g: any) => i.reports.get(g.id).level), ['ok', 'ok', 'error']);
  assert.deepEqual([i.exported.length, i.ready, i.review], [2, 2, 1]);
  assert.ok(i.missing.includes(cp('A')) && !i.missing.includes(cp('I')) && !i.missing.includes(32));
  assert.deepEqual(F.missingInText('HI Hñ', i), [cp('I'), cp('ñ')]);
});
test('espaciado efectivo: coincide con el avance, con y sin ajustes', () => {
  const st = F.defaultState();
  F.importGlyphs(st, [file('H.svg')]);
  const g = st.glyphs[0];
  const get = () => F.effectiveSpacing(g, st, F.inspectFont(st).layout);
  assert.deepEqual(get(), { advance: 1000, left: 200, right: 500 });
  g.leftBearing = -400;
  assert.deepEqual(get(), { advance: 400, left: -400, right: 500 });
  st.metrics.advanceMode = 'content';
  assert.deepEqual(get(), { advance: 0, left: -400, right: 60 });
});
test('sesión: carga las viejas, repara códigos inválidos y no lanza con basura', () => {
  const old = JSON.stringify({
    v: 1, family: 'Vieja', style: 'Bold', metrics: { unitsPerEm: 1000, ascender: 750, descender: -250, advanceMode: 'content', sidebearing: 40 },
    sample: 'x', sampleSize: 50,
    glyphs: [
      { id: 1, fileName: 'A.svg', svgText: svg(RECT), codepoint: 65, auto: false },
      { id: 2, fileName: 'b.svg', svgText: svg(RECT), codepoint: 0x110000, auto: false },
      { id: 3, fileName: 'logo.svg', svgText: svg(RECT), codepoint: 0xe000, auto: true },
      null,
    ],
  });
  const { state, repaired } = F.parseSession(old);
  assert.deepEqual([state.family, state.metrics.ascender, repaired, codes(state)], ['Vieja', 750, 1, [65, 0xe001, 0xe000]]);
  state.glyphs[0].scale = 1.2;
  state.metadata.author = 'Yo';
  state.spaceAdvance = 300;
  const back = F.parseSession(P.serializeFontProject(state)).state;
  assert.deepEqual([back.glyphs[0].scale, back.metadata.author, back.spaceAdvance], [1.2, 'Yo', 300]);
  for (const bad of [null, '', '{', 'null', '[]', '{"glyphs":3}', '{"format":"otro","glyphs":[]}']) assert.equal(F.parseSession(bad), null);
});
test('ejemplo: todas las letras salen sin avisos y arman sus acentos', () => {
  const st = F.defaultState();
  F.importGlyphs(st, X.EXAMPLE_FILES);
  const first = F.inspectFont(st);
  assert.equal(first.review, 0);
  F.addComposed(st, [...first.suggestions.values()]);
  const i = F.inspectFont(st);
  assert.deepEqual([...first.suggestions.keys()].map((c) => String.fromCodePoint(c)).join(''), 'ÁÉÍÓÚÑ');
  assert.deepEqual(F.missingInText(X.EXAMPLE_SAMPLE, i), []);
  assert.equal(i.review, 0);
  const o = st.glyphs.find((g: any) => g.codepoint === cp('O')).parsed.cmds;
  assert.equal(winding(o, 360, 450), 0);
  assert.notEqual(winding(o, 100, 450), 0);
  assert.ok(reread(B.buildFont(i.inputs, { familyName: 'E', styleName: 'Regular', metrics: st.metrics })).charToGlyphIndex('Ñ') > 0);
});

// ---------- integración ----------
test('curvas con decimales: el contorno exportado no se corre por redondeo', () => {
  let d = 'M100.4 500.4';
  for (let i = 0; i < 40; i++) d += 'c3.4 3.4 6.8 3.4 10.2 0';
  const want = S.cmdsBounds(parse(`<path d="${d}V900.4H100.4Z"/>`).cmds);
  near(box(reread(build([glyph('H', `<path d="${d}V900.4H100.4Z"/>`)])), 'H')[2], want.maxX, 1);
});
test('ejemplos de sample-glyphs: fuente completa y legible', () => {
  const names = ['C', 'H', 'O', 'star'];
  const glyphs = names.map((name, i) => ({
    codepoint: M.guessCodepoint(`${name}.svg`) ?? 0xe000 + i, name,
    parsed: S.parseSVG(readFileSync(join(root, 'sample-glyphs', `${name}.svg`), 'utf8')),
  }));
  const f = reread(build(glyphs));
  assert.equal(f.glyphs.length, 6); // .notdef + espacio + 4
  assert.deepEqual(box(f, 'O'), [200, 0, 800, 600]);
  assert.deepEqual(box(f, 'H'), [250, 0, 750, 600]);
  assert.equal(f.charToGlyph('\ue003').name, 'star');
});
test('SVG de Illustrator: declaración, DOCTYPE, comentarios y clases', () => {
  const t = `<?xml version="1.0"?>\n<!-- x --><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://x/svg11.dtd" [<!ENTITY a "b">]>\n${svg(
    '<style type="text/css"><![CDATA[ .st0{fill:none;stroke:#000;} .st1{fill:#231F20;} ]]></style><path class="st0" d="M0 0L9 9"/><rect class="st1" width="10" height="10"/>',
  )}\n`;
  const p = S.parseSVG(t);
  assert.equal(S.splitContours(p.cmds).length, 1);
  assert.equal(p.warnings.length, 1);
  assert.equal(S.parseSVG('esto no es svg'), null);
  assert.equal(S.parseSVG('<html></html>'), null);
});

test('la rama con DOMParser (navegador) da lo mismo que la de Node', () => {
  const wrap = (n: any): any => ({
    tagName: n.tag, children: n.children.map(wrap), textContent: n.text,
    attributes: Object.entries(n.attrs).map(([name, value]) => ({ name, value })),
  });
  const t = svg(`<style>.a{fill:none}</style><rect class="a" width="9" height="9"/><g transform="scale(2)">${RECT}</g>`);
  const want = S.parseSVG(t);
  const g = globalThis as any;
  g.DOMParser = class {
    parseFromString(x: string) {
      const n = S.parseXml(x);
      return { querySelector: () => (n ? null : {}), documentElement: n && wrap(n) };
    }
  };
  try {
    assert.deepEqual(S.parseSVG(t), want);
    assert.equal(S.parseSVG('<svg>'), null);
  } finally {
    delete g.DOMParser;
  }
});

console.log(`\n${passed} pasaron, ${failed} fallaron`);
if (failed) process.exitCode = 1;
