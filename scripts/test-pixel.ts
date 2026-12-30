// Pruebas del núcleo puro del Generador de Pixel Art: node scripts/test-pixel.ts
import assert from 'node:assert/strict';
import { hexToRgb, rgbToHex } from '../src/color.ts';
import { PALETTES } from '../src/palettes.ts';
import * as px from '../src/pixelize.ts';
import type { Cell, PixelGrid, RawSVG } from '../src/pixelize.ts';
import { bayerMatrix, ditherToPalette } from '../src/pixeldither.ts';
import { applyEdits, editsFromJSON, editsToJSON, recordEdits, remapEdits, type EditLayer } from '../src/pixeledits.ts';
import { buildPattern, patternSize, patternToSVG } from '../src/pixelpattern.ts';
import { nearestInPalette, oklabToRgb, quantize, rgbToOklab } from '../src/pixelquant.ts';
import * as pdoc from '../src/pixelartdoc.ts';
import { brushCells, constrain, drawPoints, drawShape, fillAt } from '../src/pixelartdraw.ts';
import { exportPlan, svgText } from '../src/pixelartexport.ts';
import * as tools from '../src/pixeltools.ts';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FALLA ${name}\n${(e as Error).stack}`);
  }
}

// ---------- ayudas ----------
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const R = '#FF0000';
const G = '#00FF00';
const B = '#0000FF';
/** '.' = transparente; r/g/b = color. */
function grid(...lines: string[]): PixelGrid {
  const map: Record<string, Cell> = { '.': null, r: R, g: G, b: B };
  return { cols: lines[0].length, rows: lines.length, cells: [...lines.join('')].map((c) => map[c]) };
}
function show(g: PixelGrid): string[] {
  const s = g.cells.map((c) => (c == null ? '.' : c === R ? 'r' : c === G ? 'g' : c === B ? 'b' : '?')).join('');
  return Array.from({ length: g.rows }, (_, y) => s.slice(y * g.cols, (y + 1) * g.cols));
}
function randomGrid(cols: number, rows: number, seed: number, colors: Cell[]): PixelGrid {
  const r = rng(seed);
  return { cols, rows, cells: Array.from({ length: cols * rows }, () => colors[Math.floor(r() * colors.length)]) };
}
function image(w: number, h: number, at: (x: number, y: number) => number[]): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(at(x, y), (y * w + x) * 4);
  return d;
}
/** Reemplaza al DOMParser del navegador para los SVG que genera la herramienta. */
function rawFrom(svg: string): RawSVG {
  const attr = (tag: string, n: string) => new RegExp(` ${n}="([^"]*)"`).exec(tag)?.[1] ?? null;
  const meta = /<metadata id="dt-pixelart">(.*?)<\/metadata>/s.exec(svg)?.[1];
  return {
    viewBox: attr(svg, 'viewBox'),
    config: meta ? JSON.parse(meta.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')) : null,
    rects: [...svg.matchAll(/<rect [^>]*>/g)].map(([t]) => ({
      x: attr(t, 'x'),
      y: attr(t, 'y'),
      width: attr(t, 'width'),
      height: attr(t, 'height'),
      fill: attr(t, 'fill'),
    })),
    hasOtherShapes: false,
    hasTransforms: false,
  };
}
const points = (ps: tools.Point[]) => ps.map((p) => `${p.x},${p.y}`);
const NOBG = { alphaThreshold: 0, bg: null, bgTolerance: 0 };

// ---------- pixelize: muestreo ----------

// Copia del bucle original de gridFromImage (antes de separar los pasos).
function legacy(data: ArrayLike<number>, sw: number, sh: number, cols: number, rows: number, opts: px.GridOpts): Cell[] {
  const pal = opts.palette?.map((h) => hexToRgb(h)) ?? null;
  const bg = opts.bg ? hexToRgb(opts.bg) : null;
  const max2 = (441.6729559300637 * opts.bgTolerance) ** 2;
  const d2 = (r: number, g: number, b: number, c: { r: number; g: number; b: number }) =>
    (r - c.r) ** 2 + (g - c.g) ** 2 + (b - c.b) ** 2;
  const cells: Cell[] = [];
  for (let cy = 0; cy < rows; cy++) {
    const y0 = Math.floor((cy * sh) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * sh) / rows));
    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.floor((cx * sw) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * sw) / cols));
      let [sr, sg, sb, sa, n] = [0, 0, 0, 0, 0];
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = (y * sw + x) * 4;
          let a = data[p + 3];
          if (bg && a > 0 && d2(data[p], data[p + 1], data[p + 2], bg) <= max2) a = 0;
          sr += data[p] * a;
          sg += data[p + 1] * a;
          sb += data[p + 2] * a;
          sa += a;
          n++;
        }
      }
      if (sa === 0 || sa / (n * 255) < opts.alphaThreshold) {
        cells.push(null);
        continue;
      }
      let [r, g, b] = [Math.round(sr / sa), Math.round(sg / sa), Math.round(sb / sa)];
      if (opts.grayscale) r = g = b = Math.round((r + g + b) / 3);
      if (pal) {
        let best = pal[0];
        for (const c of pal) if (d2(r, g, b, c) <= d2(r, g, b, best)) best = c;
        ({ r, g, b } = best);
      }
      cells.push(rgbToHex(r, g, b).toUpperCase());
    }
  }
  return cells;
}

test('muestreo + cuantización da lo mismo que el gridFromImage original', () => {
  const r = rng(7);
  const data = image(61, 43, (x, y) => [x * 4, y * 5, r() * 255, r() < 0.3 ? 0 : r() * 255]);
  for (const palette of [null, ...PALETTES.map((p) => p.colors)]) {
    for (const grayscale of [false, true]) {
      for (const bg of [null, '#101010']) {
        const opts = { grayscale, palette, alphaThreshold: 0.35, bg, bgTolerance: 0.3 };
        const got = px.quantizeSamples(px.samplePixels(data, 61, 43, 17, 12, opts), opts);
        assert.deepEqual(got.cells, legacy(data, 61, 43, 17, 12, opts));
      }
    }
  }
});

test('gridSizeFor: tope de alto sin deformar', () => {
  assert.deepEqual(px.gridSizeFor(100, 50, 40), { cols: 40, rows: 20 });
  assert.deepEqual(px.gridSizeFor(12, 1200, 200), { cols: 10, rows: 1000 });
  assert.deepEqual(px.gridSizeFor(1, 1200, 200), { cols: 1, rows: 1000 });
});

test('quitar fondo: global borra también adentro, edges sólo lo conectado al borde', () => {
  // anillo rojo de 5×5 sobre blanco, con el centro blanco
  const data = image(7, 7, (x, y) => {
    const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
    return d === 2 ? [255, 0, 0, 255] : [255, 255, 255, 255];
  });
  const run = (bgMode?: px.BgMode) => {
    const s = px.samplePixels(data, 7, 7, 7, 7, { alphaThreshold: 0.5, bg: '#FFFFFF', bgTolerance: 0.1, bgMode });
    return [s.filled[0], s.filled[1 * 7 + 1], s.filled[3 * 7 + 3]];
  };
  assert.deepEqual(run(), [0, 1, 0]); // default sin cambios
  assert.deepEqual(run('global'), [0, 1, 0]);
  assert.deepEqual(run('edges'), [0, 1, 1]);
});

test('edges atraviesa el marco transparente de un PNG', () => {
  const data = image(5, 5, (x, y) =>
    x === 0 || y === 0 || x === 4 || y === 4 ? [0, 0, 0, 0] : x === 2 && y === 2 ? [255, 0, 0, 255] : [255, 255, 255, 255],
  );
  const s = px.samplePixels(data, 5, 5, 5, 5, { alphaThreshold: 0.5, bg: '#FFFFFF', bgTolerance: 0.1, bgMode: 'edges' });
  assert.equal(s.filled.reduce((a, b) => a + b, 0), 1);
});

test('pickCorner: primera esquina opaca, si no la más opaca', () => {
  assert.equal(px.pickCorner([[1, 2, 3, 255], [9, 9, 9, 255]]), '#010203');
  assert.equal(px.pickCorner([[0, 0, 0, 0], [9, 9, 9, 255]]), '#090909');
  assert.equal(px.pickCorner([[1, 1, 1, 10], [2, 2, 2, 90], [0, 0, 0, 0]]), '#020202');
  assert.equal(px.pickCorner([[0, 0, 0, 0]]), '#FFFFFF');
});

// ---------- pixelize: SVG y PNG ----------
test('mergeRects cubre exacto, sin superponer, y fusiona', () => {
  assert.equal(px.mergeRects(grid('rrr', 'rrr', 'bb.')).length, 2);
  for (let seed = 1; seed <= 20; seed++) {
    const g = randomGrid(23, 17, seed, [null, R, R, G]);
    const back: Cell[] = new Array(g.cells.length).fill(null);
    for (const r of px.mergeRects(g)) {
      for (let y = r.y; y < r.y + r.h; y++) {
        for (let x = r.x; x < r.x + r.w; x++) {
          assert.equal(back[y * g.cols + x], null, 'superpuesto');
          back[y * g.cols + x] = r.color;
        }
      }
    }
    assert.deepEqual(back, g.cells);
  }
});

test('SVG ida y vuelta: fusionado y perCell, con y sin configuración', () => {
  for (const perCell of [false, true]) {
    for (const cfg of [undefined, { cols: 31, rows: 19, nota: 'a < b & c' }]) {
      const g = randomGrid(31, 19, 5, [null, R, R, R, B]);
      const svg = px.gridToSVG(g, 10, ['x -- y'], cfg, { perCell });
      const res = px.gridFromRawSVG(rawFrom(svg));
      assert.ok(res.ok);
      assert.deepEqual(res.grid, g);
      assert.deepEqual(res.config, cfg ?? null);
      const count = svg.match(/<rect /g)!.length;
      if (perCell) assert.equal(count, 31 * 19);
      else assert.ok(count < g.cells.filter(Boolean).length);
      assert.equal(svg.includes('transparent'), perCell);
    }
  }
  const flat = randomGrid(200, 200, 1, [R]);
  assert.equal(px.gridToSVG(flat, 1).match(/<rect /g)!.length, 1);
});

test('grilla vacía propia se puede reimportar', () => {
  const g = grid('...', '...');
  const res = px.gridFromRawSVG(rawFrom(px.gridToSVG(g, 1, undefined, { cols: 3, rows: 2 })));
  assert.ok(res.ok);
  assert.deepEqual(res.grid, g);
});

test('importar SVG ajeno: errores descriptivos', () => {
  const rect = { x: '0', y: '0', width: '1', height: '1', fill: '#f00' };
  const raw: RawSVG = { viewBox: '0 0 4 4', config: null, rects: [rect], hasOtherShapes: false, hasTransforms: false };
  const err = (o: Partial<RawSVG>) => {
    const res = px.gridFromRawSVG({ ...raw, ...o });
    return res.ok ? 'ok' : res.error;
  };
  const good = px.gridFromRawSVG(raw);
  assert.ok(good.ok);
  assert.equal(good.grid.cells[0], R);
  assert.match(err({ viewBox: '0 0 1000 1000' }), /demasiado grande: 1000 × 1000/);
  assert.match(err({ config: { cols: 1e9, rows: 1e9 } }), /demasiado grande/);
  assert.match(err({ viewBox: null }), /viewBox/);
  assert.match(err({ viewBox: '0 0 4.5 4' }), /número entero/);
  assert.match(err({ hasOtherShapes: true }), /formas/);
  assert.match(err({ rects: [] }), /ningún cuadrado/);
  assert.match(err({ rects: [{ ...rect, x: '0.5' }] }), /alineados/);
  assert.match(err({ rects: [{ ...rect, width: '100%' }] }), /alineados/);
  assert.match(err({ rects: [{ ...rect, x: '4' }] }), /fuera del lienzo/);
  assert.match(err({ rects: [{ ...rect, fill: 'url(#g)' }] }), /color plano/);
});

test('maxPngScale y pngSizeFor', () => {
  assert.equal(px.maxPngScale({ cols: 200, rows: 200 }), 81);
  assert.equal(px.maxPngScale({ cols: 16, rows: 1000 }), 16);
  const s = px.pngSizeFor({ cols: 64, rows: 32 }, { cm: 20, dpi: 300 });
  assert.equal(s.scale, 37); // 2362,2 px / 64 = 36,9
  assert.deepEqual([s.width, s.height, s.heightCm, s.limited], [2368, 1184, 10, false]);
  assert.ok(Math.abs((s.width / s.dpi) * 2.54 - 20) < 1e-9);
  const h = px.pngSizeFor({ cols: 64, rows: 32 }, { cm: 20, dpi: 300, side: 'height' });
  assert.deepEqual([h.widthCm, h.heightCm], [40, 20]);
  const big = px.pngSizeFor({ cols: 200, rows: 200 }, { cm: 500, dpi: 300 });
  assert.deepEqual([big.scale, big.limited], [81, true]);
  assert.throws(() => px.pngSizeFor({ cols: 1, rows: 1 }, { cm: 0, dpi: 300 }));
});

// ---------- pixelquant ----------
test('OKLab: valores de referencia e ida y vuelta', () => {
  const near = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 2e-3, `${a} vs ${b}`));
  near(rgbToOklab(255, 255, 255), [1, 0, 0]);
  near(rgbToOklab(255, 0, 0), [0.628, 0.2249, 0.1258]);
  near(rgbToOklab(0, 0, 255), [0.452, -0.0325, -0.3115]);
  const r = rng(3);
  for (let i = 0; i < 2000; i++) {
    const c = [0, 0, 0].map(() => Math.floor(r() * 256)) as [number, number, number];
    assert.deepEqual(oklabToRgb(...rgbToOklab(...c)), c);
  }
});

test('nearestInPalette: OKLab y RGB pueden elegir distinto; OKLab elige el mínimo', () => {
  const r = rng(11);
  const hex = () => rgbToHex(r() * 255, r() * 255, r() * 255).toUpperCase();
  let differ = 0;
  for (let i = 0; i < 300; i++) {
    const pal = [hex(), hex(), hex(), hex()];
    const c = hex();
    const lab = (h: string) => rgbToOklab(...(Object.values(hexToRgb(h)) as [number, number, number]));
    const d = (h: string) => Math.hypot(...lab(h).map((v, k) => v - lab(c)[k]));
    const ok = nearestInPalette(c, pal);
    assert.ok(pal.every((p) => d(ok) <= d(p) + 1e-12));
    if (nearestInPalette(c, pal, 'rgb') !== ok) differ++;
  }
  assert.ok(differ > 0);
});

test('quantize: pocos colores quedan exactos; máscara; sin píxeles', () => {
  const q = quantize([255, 0, 0, 255, 0, 0, 0, 0, 255, 9, 9, 9], 4, { mask: [1, 1, 1, 0] });
  assert.deepEqual(q.palette, [R, B]);
  assert.deepEqual([...q.indices], [0, 0, 1, -1]);
  assert.deepEqual(quantize([], 4).palette, []);
});

test('quantize: separa grupos, determinista e independiente del orden', () => {
  const r = rng(21);
  const bases = [[200, 40, 40], [40, 180, 60], [50, 60, 200], [230, 220, 90]];
  const list = Array.from({ length: 4000 }, (_, i) => bases[i % 4].map((v) => Math.round(v + r() * 16 - 8)));
  const q = quantize(list.flat(), 4);
  assert.equal(q.palette.length, 4);
  for (let k = 0; k < 4; k++) {
    const idx = new Set(list.map((_, i) => i).filter((i) => i % 4 === k).map((i) => q.indices[i]));
    assert.equal(idx.size, 1);
    const c = hexToRgb(q.palette[[...idx][0]]);
    assert.ok(Math.hypot(c.r - bases[k][0], c.g - bases[k][1], c.b - bases[k][2]) < 5);
  }
  assert.deepEqual(quantize(list.flat(), 4).palette, q.palette);
  assert.deepEqual(quantize([...list].reverse().flat(), 4).palette, q.palette);
});

test('quantize: respeta N, límites 2..32 y colores fijos', () => {
  const r = rng(5);
  const noise = Array.from({ length: 60000 }, () => Math.floor(r() * 256)); // 20.000 colores: usa cubetas
  for (const [n, want] of [[2, 2], [16, 16], [32, 32], [1, 2], [99, 32]]) assert.equal(quantize(noise, n).palette.length, want);
  const q = quantize(noise, 8, { fixed: ['#123456', '#abcdef'] });
  assert.equal(q.palette.length, 8);
  assert.deepEqual(q.palette.slice(0, 2), ['#123456', '#ABCDEF']);
  assert.equal(quantize(noise, 2, { fixed: [R, G, B] }).palette.length, 3);
});

test('quantizeSamples con maxColors reduce la grilla y mantiene lo transparente', () => {
  const data = image(32, 32, (x, y) => [x * 8, y * 8, 128, x < 4 ? 0 : 255]);
  const s = px.samplePixels(data, 32, 32, 32, 32, { ...NOBG, alphaThreshold: 0.5 });
  for (const dither of [null, { mode: 'floyd', strength: 1 } as const]) {
    const g = px.quantizeSamples(s, { grayscale: false, palette: null, maxColors: 6, dither });
    assert.equal(px.distinctColors(g).length, 6);
    assert.equal(g.cells.filter((c) => c == null).length, 4 * 32);
  }
});

// ---------- pixeldither ----------
test('matrices de Bayer: 4×4 conocida y 8×8 permutación', () => {
  assert.deepEqual(bayerMatrix(4), [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]);
  assert.deepEqual([...bayerMatrix(8)].sort((a, b) => a - b), Array.from({ length: 64 }, (_, i) => i));
});

test('dithering: conserva el tono medio, intensidad 0 = sin tramado, respeta transparentes', () => {
  const pal = ['#000000', '#FFFFFF'];
  const flat = (v: number) => px.samplePixels(image(64, 64, (x) => [v, v, v, x === 0 ? 0 : 255]), 64, 64, 64, 64, { ...NOBG, alphaThreshold: 0.5 });
  for (const mode of ['bayer4', 'bayer8', 'floyd'] as const) {
    for (const v of [64, 128, 191]) {
      const out = ditherToPalette(flat(v), pal, { mode, strength: 1 });
      const on = out.filter((i) => i === 1).length / (63 * 64);
      assert.ok(Math.abs(on - v / 255) < 0.04, `${mode} ${v}: ${on}`);
      assert.equal(out.filter((i) => i === -1).length, 64);
    }
    assert.ok(ditherToPalette(flat(100), pal, { mode, strength: 0 }).every((i) => i <= 0));
  }
});

// ---------- pixeledits ----------
test('capa de retoques: aplicar, registrar y JSON', () => {
  const base = grid('rr', 'rr');
  const edits: EditLayer = new Map([[1, B], [2, null]]);
  const out = applyEdits(base, edits);
  assert.deepEqual(show(out), ['rb', '.r']);
  assert.deepEqual(show(base), ['rr', 'rr']);
  assert.deepEqual(recordEdits(new Map(), base, out), edits);
  assert.deepEqual(show(applyEdits(grid('gg', 'gg'), edits)), ['gb', '.g']); // sobrevive a otra paleta
  assert.deepEqual(editsFromJSON(JSON.parse(JSON.stringify(editsToJSON(edits)))), edits);
  assert.equal(editsFromJSON([[-1, R], [0, 'rojo'], 'x', [1.5, R]]).size, 0);
});

test('remapEdits: exacto a igual tamaño, ida y vuelta ×2, y nada desaparece al achicar', () => {
  const size = { cols: 10, rows: 10 };
  const edits: EditLayer = new Map([[0, R], [55, null], [99, B]]);
  assert.deepEqual(remapEdits(edits, size, size), edits);
  const up = remapEdits(edits, size, { cols: 20, rows: 20 });
  assert.equal(up.size, 12);
  assert.deepEqual(remapEdits(up, { cols: 20, rows: 20 }, size), edits);
  const down = remapEdits(edits, size, { cols: 3, rows: 3 });
  assert.deepEqual([...down].sort((a, b) => a[0] - b[0]), [[0, R], [4, null], [8, B]]);
  const r = rng(9);
  for (let i = 0; i < 50; i++) {
    const to = { cols: 1 + Math.floor(r() * 30), rows: 1 + Math.floor(r() * 30) };
    const m = remapEdits(new Map([[Math.floor(r() * 100), G]]), size, to);
    assert.ok(m.size >= 1);
    assert.ok([...m.keys()].every((k) => Number.isInteger(k) && k >= 0 && k < to.cols * to.rows));
  }
});

// ---------- pixeltools ----------
test('línea y trazo: sin huecos en cualquier dirección', () => {
  assert.deepEqual(points(tools.linePoints({ x: 0, y: 0 }, { x: 3, y: 0 })), ['0,0', '1,0', '2,0', '3,0']);
  const r = rng(2);
  for (let i = 0; i < 200; i++) {
    const p = () => ({ x: r() * 60 - 5, y: r() * 60 - 5 });
    const [a, b] = [p(), p()];
    const s = tools.interpolateStroke(a, b);
    assert.deepEqual(s[0], { x: Math.floor(a.x), y: Math.floor(a.y) });
    assert.deepEqual(s.at(-1), { x: Math.floor(b.x), y: Math.floor(b.y) });
    for (let k = 1; k < s.length; k++) {
      assert.equal(Math.max(Math.abs(s[k].x - s[k - 1].x), Math.abs(s[k].y - s[k - 1].y)), 1);
    }
  }
});

test('rectángulo y elipse', () => {
  const draw = (ps: tools.Point[], w: number, h: number) =>
    show(tools.paintPoints({ cols: w, rows: h, cells: new Array(w * h).fill(null) }, ps, R));
  const [a, b] = [{ x: 4, y: 3 }, { x: 1, y: 1 }]; // esquinas en cualquier orden
  assert.deepEqual(draw(tools.rectPoints(a, b), 5, 4), ['.....', '.rrrr', '.r..r', '.rrrr']);
  assert.equal(tools.rectPoints(a, b, true).length, 12);
  assert.deepEqual(draw(tools.ellipsePoints({ x: 0, y: 0 }, { x: 6, y: 6 }), 7, 7), [
    '..rrr..', '.r...r.', 'r.....r', 'r.....r', 'r.....r', '.r...r.', '..rrr..',
  ]);
  for (const [w, h] of [[1, 1], [1, 9], [2, 40], [9, 4], [30, 12]]) {
    const ps = tools.ellipsePoints({ x: 0, y: 0 }, { x: w - 1, y: h - 1 }, true);
    const set = new Set(points(ps));
    assert.ok(ps.every((p) => set.has(`${w - 1 - p.x},${p.y}`) && set.has(`${p.x},${h - 1 - p.y}`)), 'simétrica');
    assert.equal(Math.min(...ps.map((p) => p.y)), 0);
    assert.equal(Math.max(...ps.map((p) => p.x)), w - 1);
  }
});

test('balde contiguo y global, reemplazar color', () => {
  const g = grid('r.r', 'r.r', '.rr');
  assert.deepEqual(show(tools.floodFill(g, 0, 0, B)), ['b.r', 'b.r', '.rr']);
  assert.deepEqual(show(tools.floodFill(g, 0, 0, B, { contiguous: false })), ['b.b', 'b.b', '.bb']);
  assert.deepEqual(show(tools.floodFill(g, 1, 0, G)), ['rgr', 'rgr', '.rr']);
  assert.deepEqual(show(tools.floodFill(g, 9, 9, G)), show(g));
  assert.deepEqual(show(tools.replaceColor(g, '#ff0000', null)), ['...', '...', '...']);
  assert.equal(tools.floodFill(randomGrid(1000, 250, 1, [R]), 500, 100, B).cells.every((c) => c === B), true);
});

test('espejo, desplazar, recortar, pincel y simetría', () => {
  const g = grid('rg.', '..b');
  assert.deepEqual(show(tools.mirrorGrid(g, 'x')), ['.gr', 'b..']);
  assert.deepEqual(show(tools.mirrorGrid(g, 'y')), ['..b', 'rg.']);
  assert.deepEqual(show(tools.shiftGrid(g, 1, 0)), ['.rg', '...']);
  assert.deepEqual(show(tools.shiftGrid(g, -1, 1, true)), ['.b.', 'g.r']);
  assert.deepEqual(tools.cropToContent(grid('....', '..r.', '.g..')), { grid: grid('.r', 'g.'), x: 1, y: 1 });
  assert.equal(tools.cropToContent(grid('..')), null);
  assert.deepEqual(show(tools.paintPoints(grid('...', '...', '...'), [{ x: 0, y: 1 }], R, 3)), ['rr.', 'rr.', 'rr.']);
  assert.deepEqual(points(tools.mirrorPoints([{ x: 0, y: 0 }], { cols: 4, rows: 3 }, ['x', 'y'])), ['0,0', '3,0', '0,2', '3,2']);
  assert.equal(tools.mirrorPoints([{ x: 1, y: 0 }], { cols: 3, rows: 1 }, ['x']).length, 1);
});

// ---------- pixelpattern ----------
test('patrón: símbolos únicos, conteo, medida y lámina', () => {
  const p = buildPattern(grid('rrb', '.rb'));
  assert.deepEqual(p.colors.map((c) => [c.hex, c.count]), [[R, 3], [B, 2]]);
  assert.equal(p.total, 5);
  const many: PixelGrid = { cols: 400, rows: 1, cells: Array.from({ length: 400 }, (_, i) => rgbToHex(i >> 8, i & 255, 0)) };
  assert.equal(new Set(buildPattern(many).colors.map((c) => c.symbol)).size, 400);
  assert.deepEqual(patternSize({ cols: 100, rows: 50 }, 1.8), { widthMm: 180, heightMm: 90 });

  const g = randomGrid(25, 12, 4, [null, R, G]);
  const filled = g.cells.filter(Boolean).length;
  for (const colored of [true, false]) {
    const svg = patternToSVG(g, { cellMm: 2, colored, title: 'A & B' });
    const symbols = [...svg.matchAll(/<g class="symbols".*?<\/g>/gs)].join('').match(/<text /g)!.length;
    assert.equal(symbols, filled);
    const guides = /class="guides" d="([^"]*)"/.exec(svg)![1];
    assert.equal(guides.match(/V/g)!.length, 4); // 0, 10, 20 y el borde (25)
    assert.equal(guides.match(/H/g)!.length, 3); // 0, 10 y el borde (12)
    assert.match(svg, /A &amp; B/);
    assert.match(svg, /Terminado: 5 × 2,4 cm/);
    assert.match(svg, /^<svg [^>]*width="[\d.]+mm"/);
    for (const c of buildPattern(g).colors) assert.ok(svg.includes(`${c.hex} · ${c.count}<`));
  }
});

// ---------- palettes ----------
test('paletas: ids intactos y nombres propios únicos', () => {
  assert.deepEqual(PALETTES.map((p) => p.id), Array.from({ length: 12 }, (_, i) => `p${i}`));
  assert.equal(new Set(PALETTES.map((p) => p.title)).size, 12);
  for (const p of PALETTES) assert.equal(p.name, `${p.title} · ${p.colors.length} colores`);
});

// ---------- pixelartdoc ----------
const S = pdoc.DEFAULT_SETTINGS;
const solid = (cols: number, rows: number, c: Cell): PixelGrid => ({ cols, rows, cells: new Array(cols * rows).fill(c) });

test('documento: los retoques sobreviven a bajar y volver a subir la resolución', () => {
  const start = pdoc.composeDoc(S, solid(16, 16, R), []);
  const noisy = randomGrid(16, 16, 3, [R, R, R, G, B, null]);
  const edited = pdoc.editDoc(start, noisy);
  assert.equal(pdoc.lostEdits(edited), 0);
  assert.equal(pdoc.editDoc(edited, noisy), edited); // sin cambios no hay entrada nueva
  const small = pdoc.rebuildDoc(edited, S, solid(5, 5, R));
  assert.ok(pdoc.lostEdits(small) > 0);
  const back = pdoc.rebuildDoc(small, S, solid(16, 16, R));
  assert.deepEqual(back.grid.cells, noisy.cells);
  assert.equal(pdoc.lostEdits(back), 0);
  // otra paleta: cambia la base, los retoques quedan
  const other = pdoc.rebuildDoc(edited, S, solid(16, 16, G));
  noisy.cells.forEach((c, i) => assert.equal(other.grid.cells[i], c === R ? G : c));
  assert.equal(pdoc.clearEdits(other).edits.size, 0);
});

test('encuadre: mueve los retoques con el dibujo y se repite al volver a pixelar', () => {
  const raw = grid('....', '.rg.', '....');
  const doc = pdoc.editDoc(pdoc.composeDoc(S, raw, []), grid('....', '.b..', '....')); // pinta uno, borra otro
  assert.deepEqual([...doc.edits.values()], [B, null]);
  const flipped = pdoc.frameDoc(doc, { t: 'flip', axis: 'x' });
  assert.deepEqual(show(flipped.grid), ['....', '..b.', '....']);
  assert.equal(flipped.edits.size, 2);
  assert.deepEqual(show(pdoc.rebuildDoc(flipped, S, raw).grid), show(flipped.grid));
  assert.equal(pdoc.frameDoc(flipped, { t: 'flip', axis: 'x' }).ops.length, 0);

  const right = pdoc.frameDoc(doc, { t: 'shift', dx: 1 / 4, dy: 0 });
  assert.deepEqual(show(right.grid), ['....', '..b.', '....']);
  const home = pdoc.frameDoc(right, { t: 'shift', dx: -1 / 4, dy: 0 });
  assert.equal(home.ops.length, 0);
  assert.deepEqual(show(home.grid), show(doc.grid));

  const crop = pdoc.cropOp(raw)!;
  const cropped = pdoc.frameDoc(pdoc.composeDoc(S, raw, []), crop);
  assert.deepEqual(show(cropped.grid), ['rg']);
  assert.deepEqual(show(pdoc.rebuildDoc(cropped, S, raw).grid), ['rg']);
  const double = grid('........', '........', '..rrgg..', '..rrgg..', '........', '........');
  assert.deepEqual(show(pdoc.rebuildDoc(cropped, S, double).grid), ['rrgg', 'rrgg']);
  assert.equal(pdoc.cropOp(cropped.grid), null);
});

test('sesión: ida y vuelta, y datos rotos', () => {
  const g = randomGrid(31, 17, 8, [null, R, R, G, B]);
  assert.deepEqual(pdoc.unpackGrid(JSON.parse(JSON.stringify(pdoc.packGrid(g)))), g);
  const small = pdoc.rebuildDoc(pdoc.editDoc(pdoc.composeDoc(S, solid(31, 17, R), []), g), S, solid(9, 5, R));
  const data = { doc: pdoc.frameDoc(small, { t: 'flip', axis: 'y' }), prefs: { ...pdoc.DEFAULT_PREFS, cm: 12.5 }, source: null, imageId: 'x' };
  assert.deepEqual(pdoc.sessionFromJSON(JSON.parse(JSON.stringify(pdoc.sessionToJSON(data)))), data);
  const raw = JSON.parse(JSON.stringify(pdoc.sessionToJSON({ ...data, doc: small })));
  // recargar con la resolución baja no pierde los retoques finos
  assert.deepEqual(pdoc.rebuildDoc(pdoc.sessionFromJSON(raw)!.doc, S, solid(31, 17, R)).grid, g);

  assert.equal(pdoc.sessionFromJSON(null), null);
  assert.equal(pdoc.sessionFromJSON({ v: 2, base: { cols: 2, rows: 2, colors: ['rojo'], runs: [0, 4] } }), null);
  assert.equal(pdoc.unpackGrid({ cols: 2, rows: 2, colors: [R], runs: [0, 5] }), null);
  assert.equal(pdoc.unpackGrid({ cols: 1e6, rows: 1e6, colors: [R], runs: [0, 1e12] }), null);
  const odd = pdoc.sessionFromJSON({ ...raw, settings: { cols: 9999, bgColor: 'x', paletteId: 'p99', dither: 7 }, prefs: 4, ops: [{ t: 'crop' }], edits: { cols: 2, rows: 2, list: [[50, R], [1, B]] } })!;
  assert.deepEqual([odd.doc.settings.cols, odd.doc.settings.bgColor, odd.doc.settings.paletteId, odd.doc.settings.dither], [200, '#FFFFFF', 'original', 'none']);
  assert.deepEqual([odd.doc.ops.length, odd.doc.origin.edits.size], [0, 1]);
});

test('sesión v1: conserva la métrica vieja y recupera los retoques', () => {
  const saved = grid('rr', 'b.');
  const old = pdoc.legacySession({ v: 1, state: { cols: 20, cellPx: 9, brush: '#abcdef' }, grid: saved, img: null })!;
  assert.deepEqual([old.settings.cols, old.settings.metric, old.prefs.cellPx, old.prefs.brush], [20, 'rgb', 9, '#ABCDEF']);
  assert.deepEqual(old.grid, saved);
  assert.equal(pdoc.legacySession({ v: 1, grid: { cols: 3, rows: 3, cells: [] } }), null);
  const base: PixelGrid = { cols: 2, rows: 2, cells: ['#FA0505', R, R, R] };
  assert.deepEqual(pdoc.guessEdits(base, saved), new Map([[2, B], [3, null]]));
});

test('una grilla importada se puede volver a colorear', () => {
  const g = randomGrid(12, 9, 2, [null, R, G, B]);
  const s = pdoc.samplesFromGrid(g);
  assert.deepEqual(px.quantizeSamples(s, pdoc.quantizeOpts(S, null)), g);
  const two = px.quantizeSamples(s, pdoc.quantizeOpts({ ...S, reduce: true, maxColors: 2, fixedColors: [G] }, null));
  assert.equal(px.distinctColors(two).length, 2);
  assert.ok(two.cells.includes(G));
  assert.deepEqual(pdoc.parseHexList('1abc9c, #1ABC9C\nzz #e74c3c'), ['#1ABC9C', '#E74C3C']);
});

// ---------- pixelartdraw ----------
test('dibujo: pincel par en espejo, máscara, balde y Shift', () => {
  const o = { color: R, size: 1, axes: [] as tools.MirrorAxis[], mask: null as string | null };
  const blank = solid(8, 3, null);
  for (const size of [1, 2, 3, 4]) {
    const g = drawPoints(blank, [{ x: 2, y: 1 }], { ...o, size, axes: ['x'] });
    assert.deepEqual(g, tools.mirrorGrid(g, 'x'), `simétrico con pincel ${size}`);
    assert.equal(brushCells([{ x: 2, y: 1 }, { x: 3, y: 1 }], size).length, size * (size + 1));
  }
  const g = grid('rgr', 'rgr');
  assert.deepEqual(show(drawPoints(g, [{ x: 0, y: 0 }, { x: 1, y: 0 }], { ...o, color: B, mask: G })), ['rbr', 'rgr']);
  assert.deepEqual(show(fillAt(g, { x: 0, y: 0 }, { ...o, color: B, axes: ['x'] }, true)), ['bgb', 'bgb']);
  assert.deepEqual(show(fillAt(g, { x: 0, y: 0 }, { ...o, color: B, mask: G }, true)), show(g));
  assert.deepEqual(show(drawShape(solid(4, 3, null), 'rect', { x: 0, y: 0 }, { x: 3, y: 2 }, o, false)), ['rrrr', 'r..r', 'rrrr']);
  assert.deepEqual(constrain('line', { x: 0, y: 0 }, { x: 9, y: 2 }), { x: 9, y: 0 });
  assert.deepEqual(constrain('line', { x: 5, y: 5 }, { x: 1, y: 8 }), { x: 1, y: 9 });
  assert.deepEqual(constrain('rect', { x: 5, y: 5 }, { x: 2, y: 6 }), { x: 2, y: 8 });
});

// ---------- pixelartexport ----------
test('plan de exportación: px, cm y máximo del navegador', () => {
  const size = { cols: 64, rows: 32 };
  const p = pdoc.DEFAULT_PREFS;
  const a = exportPlan(size, p);
  assert.deepEqual([a.width, a.height, a.dpi, a.limited], [1024, 512, 300, false]);
  assert.ok(Math.abs(a.widthCm - 8.67) < 0.01);
  const b = exportPlan(size, { ...p, sizeMode: 'cm', cm: 20 });
  assert.deepEqual([b.width, b.widthCm, b.heightCm], [2368, 20, 10]);
  const c = exportPlan({ cols: 200, rows: 200 }, { ...p, cellPx: 400 });
  assert.deepEqual([c.scale, c.limited], [81, true]);
});

test('SVG exportado: se reimporta con sus ajustes, también en cm', () => {
  const g = randomGrid(20, 10, 6, [null, R, G]);
  const s = { ...S, paletteId: 'custom', customPalette: [R, G], dither: 'floyd' as const };
  for (const sizeMode of ['px', 'cm'] as const) {
    const svg = svgText(g, s, { ...pdoc.DEFAULT_PREFS, sizeMode, cm: 15 });
    assert.match(svg, sizeMode === 'cm' ? /width="15cm" height="7.5cm"/ : /width="320" height="160"/);
    const res = px.gridFromRawSVG(rawFrom(svg));
    assert.ok(res.ok);
    assert.deepEqual(res.grid, g);
    assert.deepEqual(pdoc.readSettings(res.config), { ...s, cols: 20 });
    assert.equal(pdoc.readPrefs(res.config).sizeMode, sizeMode);
  }
});

console.log(`\n${passed} bien, ${failed} con fallas`);
if (failed) process.exitCode = 1;
