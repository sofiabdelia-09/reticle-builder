// Pruebas de la lógica del Constructor de Retículas: node scripts/test-reticulas.ts
import assert from 'node:assert/strict';
import * as G from '../src/grid.ts';
import { GRID_PRESETS, applyGridPreset } from '../src/gridpresets.ts';
import { buildPDF } from '../src/gridpdf.ts';
import { buildSVG } from '../src/svg.ts';
import {
  DEFAULT_CONFIG, PAGE_SIZES_MM, fromMM, orientationApplies, toMM,
  type GridConfig, type PageSizeId, type Unit,
} from '../src/types.ts';

const cfg = (over: Partial<GridConfig> = {}): GridConfig => ({ ...DEFAULT_CONFIG, ...over });
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const fields = (c: GridConfig) => G.validateGrid(c).errors.map((e) => e.field);
const ids = (svg: string) => [...svg.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const noMargins = { marginTop: 0, marginBottom: 0, marginInner: 0, marginOuter: 0 };

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FALLA ${name}\n      ${(e as Error).message}`);
  }
}

test('personalizada + horizontal respeta 300 × 200', () => {
  const c = cfg({ pageSize: 'Personalizada', customW: 300, customH: 200, orientation: 'horizontal' });
  assert.deepEqual(G.pageDimsMM(c), { w: 300, h: 200 });
  assert.deepEqual(G.pageDimsMM(cfg({ orientation: 'horizontal' })), { w: 297, h: 210 });
});

test('formatos nuevos: medidas y orientación', () => {
  const dims = (pageSize: PageSizeId, orientation: 'vertical' | 'horizontal' = 'vertical') =>
    G.pageDimsMM(cfg({ pageSize, orientation }));
  assert.deepEqual(dims('A0'), { w: 841, h: 1189 });
  assert.deepEqual(dims('A1', 'horizontal'), { w: 841, h: 594 });
  assert.deepEqual(dims('B5'), { w: 176, h: 250 });
  assert.deepEqual(dims('Tarjeta 90×50 mm', 'horizontal'), { w: 90, h: 50 });
  assert.equal(orientationApplies('A4'), true);
  assert.equal(orientationApplies('1920×1080 px'), false);
  for (const [w, h] of [[1080, 1350], [1080, 1920], [1920, 1080]]) {
    const svg = buildSVG(cfg({ unit: 'px', pageSize: `${w}×${h} px` as PageSizeId }), { absolute: true });
    assert.ok(svg.includes(`width="${w}px" height="${h}px"`));
  }
});

test('tope de módulos: 1000×1000 no genera nada y explica por qué', () => {
  const c = cfg({ columns: 1000, rows: 1000, gutterColumn: 0, gutterRow: 0 });
  const g = G.computeGrid(c);
  assert.equal(g.valid, false);
  assert.equal(g.modules.length, 0);
  assert.equal(G.validateGrid(c).errors[0].message, 'Máximo 10 filas con 1000 columnas (tope de 10000 módulos)');
  assert.equal(G.computeGrid({ ...c, rows: 10 }).modules.length, 10000);
  assert.deepEqual(fields({ ...c, columns: 1e9 }), ['columns']);
});

test('"máximo N columnas" es exacto: N entra, N+1 no', () => {
  for (const gutterColumn of [1, 5, 7.3, 20]) {
    const c = cfg({ columns: 900, gutterColumn });
    const { errors } = G.validateGrid(c);
    assert.equal(errors[0].field, 'columns');
    const n = Number(/^Máximo (\d+) columnas? con este medianil$/.exec(errors[0].message)![1]);
    assert.ok(G.validateGrid({ ...c, columns: n }).ok);
    assert.ok(!G.validateGrid({ ...c, columns: n + 1 }).ok);
  }
});

test('validateGrid señala el campo', () => {
  assert.deepEqual(G.validateGrid(cfg()), { ok: true, errors: [] });
  assert.deepEqual(fields(cfg({ marginOuter: 300 })), ['marginOuter']);
  assert.deepEqual(fields(cfg({ marginTop: -1 })), ['marginTop']);
  assert.deepEqual(fields(cfg({ columns: 0 })), ['columns']);
  assert.deepEqual(fields(cfg({ pageSize: 'Personalizada', customW: 0 })).includes('customW'), true);
  assert.deepEqual(fields(cfg({ bleedMM: -3 })), ['bleedMM']);
  assert.deepEqual(fields(cfg({ baseline: { enabled: true, stepPt: 0, offsetMM: 0 } })), ['baseline.stepPt']);
  // en cuadrícula sin márgenes, los márgenes no cuentan
  assert.deepEqual(fields(cfg({ gridType: 'cuadricula', marginOuter: 300 })), []);
  const tiny = cfg({ gridType: 'cuadricula', cellWidth: 0.001 });
  assert.equal(G.validateGrid(tiny).errors[0].message, 'Celda demasiado chica: mínimo 0,105 mm');
  assert.ok(G.validateGrid({ ...tiny, cellWidth: 0.105 }).ok);
});

test('exportación inválida no lleva texto; la vista previa sí', () => {
  for (const c of [cfg({ marginInner: 500 }), cfg({ gridType: 'cuadricula', cellWidth: 0 })]) {
    assert.ok(!buildSVG(c, { absolute: true }).includes('<text'));
    assert.ok(buildSVG(c).includes('<text'));
  }
});

test('describeGrid: 2,7 columnas son 2', () => {
  const d = G.describeGrid(cfg({ columns: 2.7 }));
  assert.equal(d.columns, 2);
  near(d.moduleW, (210 - 35 - 5) / 2);
  assert.deepEqual(d.warnings, ['2,7 columnas: se dibujan 2']);
});

test('describeGrid: cuadrícula con sobrante y celdas cortadas', () => {
  const d = G.describeGrid(cfg({ gridType: 'cuadricula' })); // A4, celdas de 10 mm
  assert.deepEqual([d.columns, d.rows, d.cutCells], [21, 29, 21]);
  assert.equal(d.leftoverW, 0);
  near(d.leftoverH, 7);
  assert.deepEqual(d.warnings, ['Sobran 7 mm abajo']);
});

test('contorno de la hoja: sale sólo con fondo, y adentro', () => {
  const off = buildSVG(cfg({ pageFill: false }), { absolute: true });
  assert.ok(!off.includes('#c9ced6') && !ids(off).includes('hoja'));
  assert.ok(buildSVG(cfg({ pageFill: false })).includes('#c9ced6'), 'en la vista previa se mantiene');
  const on = buildSVG(cfg(), { absolute: true });
  const m = /<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"[^>]*#c9ced6" stroke-width="([\d.]+)"/.exec(on)!;
  const [x, w, s] = m.slice(1).map(Number);
  near(x - s / 2, 0, 1e-5);
  near(x + w + s / 2, 210, 1e-5);
});

test('valores rotos nunca dan NaN, infinito ni viewBox 0; ok ⇒ geometría válida', () => {
  const bad = [NaN, -5, 0, Infinity, -Infinity, undefined as unknown as number, 1e12, 3];
  const keys = ['customW', 'customH', 'columns', 'rows', 'gutterColumn', 'gutterRow', 'cellWidth',
    'cellHeight', 'marginTop', 'marginBottom', 'marginInner', 'marginOuter', 'bleedMM'] as const;
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  let oks = 0;
  for (let i = 0; i < 4000; i++) {
    const c = cfg({
      pageSize: 'Personalizada', gridType: rnd(2) ? 'modular' : 'cuadricula',
      unit: (['mm', 'cm', 'px', 'pt', 'in'] as Unit[])[rnd(5)], gridUseMargins: !!rnd(2),
      showLines: true, cropMarks: !!rnd(2),
      baseline: { enabled: !!rnd(2), stepPt: bad[rnd(8)], offsetMM: bad[rnd(8)] },
    });
    for (const k of keys) if (rnd(3) === 0) c[k] = bad[rnd(8)];
    for (const out of [buildSVG(c), buildSVG(c, { absolute: true }), String.fromCharCode(...buildPDF(c).slice(0, 5000))]) {
      assert.ok(!/NaN|Infinity|undefined/.test(out), JSON.stringify(c));
    }
    const [, w, h] = /viewBox="0 0 (\S+) (\S+)"/.exec(buildSVG(c))!;
    assert.ok(Number(w) > 0 && Number(h) > 0);
    const { ok } = G.validateGrid(c);
    if (ok) {
      oks++;
      assert.ok(G.describeGrid(c).valid, JSON.stringify(c));
    }
  }
  assert.ok(oks > 50, `muy pocos casos válidos (${oks})`);
});

test('toMM / fromMM: ida y vuelta sin pérdida', () => {
  for (const u of ['mm', 'cm', 'px', 'pt', 'in'] as Unit[]) near(toMM(fromMM(20, u), u), 20, 1e-12);
  near(toMM(1, 'in'), 25.4);
  near(fromMM(25.4, 'pt'), 72);
});

test('SVG exportado: tamaño real y capas con id', () => {
  const c = cfg({ showLines: true, baseline: { enabled: true, stepPt: 12, offsetMM: 0 } });
  const svg = buildSVG(c, { absolute: true });
  assert.ok(svg.includes('width="210mm" height="297mm"'));
  assert.deepEqual(ids(svg), ['hoja', 'modulos', 'columnas', 'filas', 'linea-base', 'margenes']);
  assert.deepEqual(ids(buildSVG(c)), []);
  assert.equal(count(svg, /<g[ >]/g), count(svg, /<\/g>/g));
  const w = Number(/width="([\d.]+)in"/.exec(buildSVG(cfg({ unit: 'in' }), { absolute: true }))![1]);
  near(toMM(w, 'in'), 210, 1e-4);
});

test('línea base: paso, desplazamiento y apagada por defecto', () => {
  assert.equal(G.computeBaseline(cfg()).lines.length, 0);
  const { area, lines } = G.computeBaseline(cfg({ baseline: { enabled: true, stepPt: 12, offsetMM: 2 } }));
  near(lines[0], 22);
  near(lines[1] - lines[0], (12 * 25.4) / 72);
  assert.equal(lines.length, Math.floor(255 / ((12 * 25.4) / 72)) + 1);
  assert.ok(lines.at(-1)! <= area.y + area.h + 1e-6);
});

test('sangrado y marcas: sólo en exportación', () => {
  const c = cfg({ bleedMM: 3, cropMarks: true });
  const f = G.exportFrameMM(c);
  assert.deepEqual([f.w, f.h, f.pad, f.bleed, f.cropMarks.length], [226, 313, 8, 3, 8]);
  const svg = buildSVG(c, { absolute: true });
  assert.ok(svg.includes('viewBox="0 0 226 313"') && svg.includes('translate(8 8)'));
  assert.ok(svg.includes('<rect x="-3" y="-3" width="216" height="303"'));
  assert.ok(ids(svg).includes('marcas-de-corte'));
  assert.equal(buildSVG(c), buildSVG(cfg()));
  assert.equal(G.exportFrameMM(cfg({ bleedMM: 3 })).w, 216);
  // ninguna marca pisa el área de sangrado
  for (const m of f.cropMarks) {
    const out = m.x + m.w <= -3 || m.x >= 213 || m.y + m.h <= -3 || m.y >= 300;
    assert.ok(out, JSON.stringify(m));
  }
});

test('márgenes clásicos', () => {
  const m = G.marginsFromRatio({ w: 180, h: 270 }, '2:3:4:6');
  assert.deepEqual([m.inner, m.top, m.outer, m.bottom], [20, 30, 40, 60]);
  assert.deepEqual(G.marginsFromRatio({ w: 180, h: 270 }, 'van-de-graaf'), m);
  for (const page of [{ w: 210, h: 297 }, { w: 500, h: 100 }]) {
    for (const kind of ['2:3:4:6', 'van-de-graaf', 'aurea'] as const) {
      const k = G.marginsFromRatio(page, kind);
      assert.ok(k.inner + k.outer < page.w && k.top + k.bottom < page.h);
      if (kind === '2:3:4:6') continue;
      near((page.w - k.inner - k.outer) / (page.h - k.top - k.bottom), page.w / page.h);
    }
  }
  const a = G.marginsFromRatio({ w: 210, h: 297 }, 'aurea');
  near(a.outer / a.inner, (1 + Math.sqrt(5)) / 2);
});

test('doble página: márgenes espejados', () => {
  const s = G.computeSpread(cfg());
  assert.deepEqual([s.w, s.h, s.right.offsetX, s.valid], [420, 297, 210, true]);
  const { left, right } = s;
  near(210 - left.grid.margin.x - left.grid.margin.w, 20); // interno contra el lomo
  near(right.grid.margin.x, 20);
  near(left.grid.margin.x, 15);
  assert.equal(left.square, null);
  assert.ok(G.computeSpread(cfg({ gridType: 'cuadricula' })).left.square!.valid);
});

test('presets: válidos, y aplicables en otra unidad y otra hoja', () => {
  assert.equal(new Set(GRID_PRESETS.map((p) => p.id)).size, 8);
  for (const p of GRID_PRESETS) {
    assert.deepEqual(G.validateGrid(cfg(p.config)).errors, [], p.id);
    for (const pageSize of Object.keys(PAGE_SIZES_MM) as PageSizeId[]) {
      const next = applyGridPreset(cfg({ unit: 'in', pageSize }), p);
      assert.equal(next.unit, 'in');
      assert.deepEqual(G.validateGrid(next).errors, [], `${p.id} en ${pageSize}`);
    }
  }
  const web = GRID_PRESETS.find((p) => p.id === 'web-12')!;
  near(fromMM(G.describeGrid(cfg(web.config)).moduleW, 'px'), 78);
  near(toMM(applyGridPreset(cfg({ unit: 'cm' }), web).gutterColumn, 'cm'), toMM(24, 'px'));
});

function readPDF(c: GridConfig) {
  const text = Buffer.from(buildPDF(c)).toString('latin1');
  const box = (name: string) =>
    new RegExp(`/${name} \\[([^\\]]+)\\]`).exec(text)![1].split(' ').map(Number);
  return { text, box };
}

test('PDF: estructura, xref y largo del stream', () => {
  const { text } = readPDF(cfg({ showLines: true }));
  assert.ok(text.startsWith('%PDF-1.6\n') && text.endsWith('%%EOF\n'));
  const xref = Number(/startxref\n(\d+)/.exec(text)![1]);
  assert.equal(text.slice(xref, xref + 4), 'xref');
  const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((o, i) => assert.ok(text.startsWith(`${i + 1} 0 obj\n`, o)));
  const len = Number(/\/Length (\d+)/.exec(text)![1]);
  const start = text.indexOf('stream\n') + 7;
  assert.equal(text.slice(start + len, start + len + 10), '\nendstream');
});

test('PDF: tamaño real, cajas y mismas capas y formas que el SVG', () => {
  const c = cfg({
    showLines: true, rows: 4, bleedMM: 3, cropMarks: true,
    baseline: { enabled: true, stepPt: 12, offsetMM: 0 },
  });
  const { text, box } = readPDF(c);
  const size = (b: number[]) => [(b[2] - b[0]) * 25.4 / 72, (b[3] - b[1]) * 25.4 / 72];
  const same = (a: number[], b: number[]) => a.forEach((v, i) => near(v, b[i], 1e-4));
  same(size(box('MediaBox')), [226, 313]);
  same(size(box('BleedBox')), [216, 303]);
  same(size(box('TrimBox')), [210, 297]);
  const svg = buildSVG(c, { absolute: true });
  assert.deepEqual([...text.matchAll(/\/OCG \/Name \(([^)]+)\)/g)].map((m) => m[1]), ids(svg));
  assert.equal(count(text, / re [BfS]$/gm), count(svg, /<rect /g));
  assert.equal(count(text, / l S$/gm), count(svg, /<line /g));
});

test('PDF: hoja de 10 m usa UserUnit', () => {
  const { text, box } = readPDF(cfg({ pageSize: 'Personalizada', customW: 1000, customH: 10000 }));
  const u = Number(/\/UserUnit (\d+)/.exec(text)![1]);
  assert.ok(box('MediaBox')[3] <= 14400);
  near(box('MediaBox')[3] * u * 25.4 / 72, 10000, 1e-3);
});

console.log(`\n${passed} pasaron, ${failed} fallaron`);
if (failed) process.exitCode = 1;
