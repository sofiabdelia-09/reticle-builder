// Pruebas de la lógica de color. Correr con: node scripts/test-color.ts
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as color from '../src/color.ts';
import * as spaces from '../src/colorspaces.ts';
import { CSS_COLORS, formatColor, nearestColorName, parseColor } from '../src/colorparse.ts';
import * as contrast from '../src/contrast.ts';
import { simulateColorVision } from '../src/colorvision.ts';
import { extractPalette } from '../src/paletteextract.ts';
import { ACTIVE_PALETTE_KEY, PALETTES_KEY, createPaletteStore } from '../src/palettestore.ts';
import * as exp from '../src/paletteexport.ts';
import * as ui from '../src/colorconverter-model.ts';
import { buildAseBlob, buildAseGroupsBlob } from '../src/ase.ts';

type RGB = color.RGB;
const rgb = (r: number, g: number, b: number): RGB => ({ r, g, b });
const near = (a: number, b: number, eps: number, msg = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} ≉ ${b} (±${eps})`);
const nearRgb = (a: RGB, b: RGB, eps: number, msg = '') => {
  for (const k of ['r', 'g', 'b'] as const) near(a[k], b[k], eps, `${msg} ${k}`);
};
/** Muestreo del cubo RGB. */
function* cube(step: number): Generator<RGB> {
  for (let r = 0; r <= 255; r += step)
    for (let g = 0; g <= 255; g += step) for (let b = 0; b <= 255; b += step) yield rgb(r, g, b);
}
const lightness = (hex: string) => {
  const c = color.hexToRgb(hex);
  return color.rgbToHsl(c.r, c.g, c.b).l;
};
const HARMONIES = ['complementario', 'analogo', 'triada', 'split', 'tetrada', 'mono'] as const;

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (err) {
    failed++;
    console.error(`FALLA ${name}\n      ${(err as Error).message}`);
  }
}

// ---------- color.ts ----------
await test('color: entradas fuera de rango y NaN', () => {
  assert.deepEqual(color.hslToRgb(400, 100, 50), rgb(255, 170, 0));
  assert.deepEqual(color.hslToRgb(-320, 100, 50), rgb(255, 170, 0));
  assert.deepEqual(color.hslToRgb(360, 100, 50), rgb(255, 0, 0));
  assert.deepEqual(color.hslToRgb(0, 500, 50), rgb(255, 0, 0));
  assert.deepEqual(color.hslToRgb(NaN, NaN, NaN), rgb(0, 0, 0));
  assert.deepEqual(color.cmykToRgb(150, 0, 0, 150), rgb(0, 0, 0));
  assert.deepEqual(color.cmykToRgb(-50, 0, 0, 0), rgb(255, 255, 255));
  assert.deepEqual(color.cmykToRgb(NaN, NaN, NaN, NaN), rgb(255, 255, 255));
  assert.deepEqual(color.rgbToCmyk(300, -5, NaN), { c: 0, m: 100, y: 100, k: 0 });
  assert.deepEqual(color.rgbToHsl(300, -5, NaN), { h: 0, s: 100, l: 50 });
  assert.equal(color.rgbToHex(NaN, 300, -1), '#00ff00');
  assert.equal(color.normalizeHue(-1e-20), 0);
});

await test('color: ida y vuelta RGB → HSL / CMYK → RGB exacta', () => {
  for (const c of cube(15)) {
    const h = color.rgbToHsl(c.r, c.g, c.b);
    assert.deepEqual(color.hslToRgb(h.h, h.s, h.l), c);
    const k = color.rgbToCmyk(c.r, c.g, c.b);
    assert.deepEqual(color.cmykToRgb(k.c, k.m, k.y, k.k), c);
  }
});

await test('harmony mono: 5 distintas, ordenadas y con el color base', () => {
  assert.deepEqual(color.harmony(rgb(255, 255, 255), 'mono').at(-1), '#FFFFFF');
  assert.deepEqual(color.harmony(rgb(0, 0, 0), 'mono')[0], '#000000');
  for (const c of cube(15)) {
    for (const fn of [color.harmony, spaces.harmonyOklch]) {
      const m = fn(c, 'mono');
      const base = color.formatHex(c);
      assert.equal(new Set(m).size, 5, `${base}: ${m}`);
      assert.ok(m.includes(base), `${base}: ${m}`);
    }
    const ls = color.harmony(c, 'mono').map(lightness);
    ls.forEach((l, i) => assert.ok(i === 0 || l > ls[i - 1], `${ls}`));
  }
  // en el rango medio no cambia respecto de antes: base al centro, ±15 y ±30
  assert.deepEqual(color.lightnessLadder(50, 15, 8, 95), [20, 35, 50, 65, 80]);
});

await test('formatHsl / formatCmyk / formatRgb', () => {
  const teal = rgb(26, 188, 156);
  assert.equal(color.formatHsl(teal), 'hsl(168.1, 75.7%, 42%)');
  assert.equal(color.formatHsl(teal, 0), 'hsl(168, 76%, 42%)');
  assert.equal(color.formatHsl(rgb(255, 0, 1), 0), 'hsl(0, 100%, 50%)'); // 359,8 → 0, no 360
  assert.equal(color.formatCmyk(teal), 'cmyk(86.2%, 0%, 17%, 26.3%)');
  assert.equal(color.formatRgb(teal), 'rgb(26, 188, 156)');
});

await test('HslState: conserva tono y saturación, y siempre reproduce el RGB', () => {
  const prev = { h: 200, s: 60, l: 50 };
  assert.deepEqual(color.hslStateFromRgb(rgb(0, 0, 0), prev), { h: 200, s: 60, l: 0 });
  assert.deepEqual(color.hslStateFromRgb(rgb(255, 255, 255), prev), { h: 200, s: 60, l: 100 });
  const gray = color.hslStateFromRgb(rgb(128, 128, 128), prev);
  assert.equal(gray.h, 200);
  assert.equal(gray.s, 0); // un gris de verdad no puede declarar saturación
  // bajar L a 0 y volver recupera el color
  const black = { ...prev, l: 0 };
  const kept = color.hslStateFromRgb(color.rgbFromHslState(black), black);
  assert.deepEqual(color.rgbFromHslState({ ...kept, l: 50 }), color.rgbFromHslState(prev));
  // casi negro: sin deriva por redondeo
  const dark = { h: 200, s: 60, l: 0.4 };
  assert.deepEqual(color.hslStateFromRgb(color.rgbFromHslState(dark), dark), dark);
  for (const c of cube(51)) {
    assert.deepEqual(color.rgbFromHslState(color.hslStateFromRgb(c, prev)), c);
  }
});

// ---------- colorspaces.ts ----------
await test('OKLCH y Lab: valores de referencia publicados', () => {
  const red = spaces.rgbToOklch(rgb(255, 0, 0));
  near(red.L, 0.62796, 1e-4);
  near(red.C, 0.25768, 1e-4);
  near(red.h, 29.234, 1e-2);
  const d65 = spaces.rgbToLab(rgb(255, 0, 0));
  near(d65.L, 53.24, 0.02);
  near(d65.a, 80.09, 0.02);
  near(d65.b, 67.2, 0.02);
  const d50 = spaces.rgbToLab(rgb(255, 0, 0), 'D50');
  near(d50.L, 54.29, 0.02);
  near(d50.a, 80.8, 0.02);
  near(d50.b, 69.89, 0.02);
  const white = spaces.rgbToLab(rgb(255, 255, 255));
  near(white.L, 100, 1e-4);
  near(white.a, 0, 1e-3);
  near(white.b, 0, 1e-3);
  assert.equal(spaces.rgbToOklch(rgb(120, 120, 120)).C, 0);
});

await test('OKLab, OKLCH y Lab (D65/D50): ida y vuelta exacta', () => {
  for (const c of cube(15)) {
    assert.deepEqual(spaces.oklabToRgb(spaces.rgbToOklab(c)), c);
    assert.deepEqual(spaces.oklchToRgb(spaces.rgbToOklch(c)), c);
    assert.deepEqual(spaces.labToRgb(spaces.rgbToLab(c)), c);
    assert.deepEqual(spaces.labToRgb(spaces.rgbToLab(c, 'D50'), 'D50'), c);
    assert.ok(spaces.inSrgbGamut(spaces.rgbToOklch(c)));
  }
});

await test('fuera de sRGB: baja el croma y conserva L y tono', () => {
  const wild = { L: 0.7, C: 0.4, h: 150 };
  assert.equal(spaces.inSrgbGamut(wild), false);
  const back = spaces.rgbToOklch(spaces.oklchToRgb(wild));
  near(back.L, 0.7, 0.005);
  near(back.h, 150, 1.5);
  assert.ok(back.C < 0.4);
  assert.deepEqual(spaces.oklchToRgb({ L: NaN, C: NaN, h: NaN }), rgb(0, 0, 0));
});

await test('deltaE', () => {
  assert.equal(spaces.deltaE(rgb(9, 9, 9), rgb(9, 9, 9)), 0);
  near(spaces.deltaE(rgb(0, 0, 0), rgb(255, 255, 255)), 1, 1e-4);
});

await test('harmonyOklch: luminosidad pareja y color base exacto', () => {
  for (const c of [rgb(26, 188, 156), rgb(255, 0, 0), rgb(255, 255, 0), rgb(40, 40, 90)]) {
    const L = spaces.rgbToOklch(c).L;
    for (const type of HARMONIES) {
      const out = spaces.harmonyOklch(c, type);
      assert.equal(out.length, color.harmony(c, type).length);
      assert.ok(out.includes(color.formatHex(c)));
      if (type === 'mono') continue;
      for (const hex of out) near(spaces.rgbToOklch(color.hexToRgb(hex)).L, L, 0.006, `${type} ${hex}`);
    }
  }
});

await test('tinta total y avisos', () => {
  assert.equal(spaces.totalInk({ c: 90, m: 80, y: 70, k: 100 }), 340);
  assert.equal(spaces.totalInk({ c: 900, m: NaN, y: -3, k: 10 }), 110);
  assert.equal(spaces.inkWarning({ c: 90, m: 80, y: 70, k: 100 })?.kind, 'tinta');
  assert.equal(spaces.inkWarning({ c: 100, m: 100, y: 100, k: 0 }), null); // 300 justo
  assert.equal(spaces.inkWarning(color.rgbToCmyk(0, 255, 0))?.kind, 'saturado');
  assert.equal(spaces.inkWarning(color.rgbToCmyk(0, 255, 255))?.kind, 'saturado');
  assert.equal(spaces.inkWarning(color.rgbToCmyk(140, 130, 120)), null);
  let max = 0;
  for (const c of cube(5)) max = Math.max(max, spaces.totalInk(color.rgbToCmyk(c.r, c.g, c.b)));
  max = Math.max(max, spaces.totalInk(color.rgbToCmyk(1, 0, 0)));
  assert.ok(max < 300, `el CMYK derivado de RGB llegó a ${max}`);
});

// ---------- colorparse.ts ----------
await test('parseColor: 148 nombres CSS, contrastados con la tabla de three', () => {
  assert.equal(CSS_COLORS.size, 148);
  const ref = THREE.Color.NAMES as Record<string, number>;
  assert.equal(Object.keys(ref).length, 148);
  for (const [name, value] of Object.entries(ref)) {
    assert.equal(CSS_COLORS.get(name), `#${value.toString(16).padStart(6, '0')}`, name);
  }
});

await test('parseColor: formatos aceptados', () => {
  const cases: [string, RGB, number, string][] = [
    ['#abc', rgb(170, 187, 204), 1, 'hex'],
    ['#abcf', rgb(170, 187, 204), 1, 'hex'],
    ['#1ABC9C', rgb(26, 188, 156), 1, 'hex'],
    ['#1abc9c00', rgb(26, 188, 156), 0, 'hex'],
    ['  1abc9c ', rgb(26, 188, 156), 1, 'hex'],
    ['rgb(26, 188, 156)', rgb(26, 188, 156), 1, 'rgb'],
    ['rgb(26 188 156 / 50%)', rgb(26, 188, 156), 0.5, 'rgb'],
    ['rgba(26,188,156,.5)', rgb(26, 188, 156), 0.5, 'rgb'],
    ['RGB(100% 0% 50%)', rgb(255, 0, 128), 1, 'rgb'],
    ['rgb(300, -5, 0);', rgb(255, 0, 0), 1, 'rgb'],
    ['hsl(400, 100%, 50%)', rgb(255, 170, 0), 1, 'hsl'],
    ['hsl(120deg 100% 50%)', rgb(0, 255, 0), 1, 'hsl'],
    ['hsl(.5turn 100 50)', rgb(0, 255, 255), 1, 'hsl'],
    ['hsla(120, 100%, 50%, 0.25)', rgb(0, 255, 0), 0.25, 'hsl'],
    ['cmyk(0%, 100%, 100%, 0%)', rgb(255, 0, 0), 1, 'cmyk'],
    ['cmyk(0 100 100 0)', rgb(255, 0, 0), 1, 'cmyk'],
    ['device-cmyk(0 1 1 0)', rgb(255, 0, 0), 1, 'cmyk'],
    ['oklch(0.62796 0.25768 29.234)', rgb(255, 0, 0), 1, 'oklch'],
    ['oklch(62.796% 0.25768 29.234 / 0.5)', rgb(255, 0, 0), 0.5, 'oklch'],
    ['oklch(1 none none)', rgb(255, 255, 255), 1, 'oklch'],
    ['lab(54.29 80.8 69.89)', rgb(255, 0, 0), 1, 'lab'],
    ['26 188 156', rgb(26, 188, 156), 1, 'rgb'],
    ['26, 188,156', rgb(26, 188, 156), 1, 'rgb'],
    ['Tomato', rgb(255, 99, 71), 1, 'name'],
    ['rebeccapurple', rgb(102, 51, 153), 1, 'name'],
  ];
  for (const [text, c, alpha, format] of cases) {
    const p = parseColor(text);
    assert.ok(p, `no reconoció ${text}`);
    nearRgb(p.rgb, c, text.startsWith('oklch') || text.startsWith('lab') ? 1 : 0, text);
    near(p.alpha, alpha, 1e-9, text);
    assert.equal(p.format, format, text);
  }
});

await test('parseColor: rechaza lo que no es un color', () => {
  const bad = ['', '#', '#12', '#12345', '#1234567', '#ggg', 'hola', 'rgb()', 'rgb(1,2)', 'rgb(1,2,3,4,5)',
    'rgb(1 2 3 / 4 / 5)', 'rgb(1,,3)', 'rgb(a b c)', 'rgb(10deg 2 3)', 'hsl(10% 2% 3%)', 'cmyk(1 2 3)',
    '26 188', '26 188 300', '1 2 3 4', 'constructor', 'foo(1 2 3)', 'rgb(1 2 3'];
  for (const t of bad) assert.equal(parseColor(t), null, t);
});

await test('formatColor ↔ parseColor: ida y vuelta (±1 por canal)', () => {
  for (const c of cube(17)) {
    for (const f of ['hex', 'rgb', 'hsl', 'cmyk', 'oklch', 'lab', 'name'] as const) {
      const text = formatColor(c, f);
      const back = parseColor(text);
      assert.ok(back, text);
      nearRgb(back.rgb, c, f === 'hex' || f === 'rgb' || f === 'name' ? 0 : 1, text);
    }
  }
  for (const f of ['hex', 'rgb', 'hsl', 'oklch', 'lab', 'name'] as const) {
    near(parseColor(formatColor(rgb(255, 99, 71), f, 0.5))!.alpha, 0.5, 0.003, f);
  }
  assert.equal(formatColor(rgb(255, 99, 71), 'name'), 'tomato');
  assert.equal(formatColor(rgb(1, 2, 3), 'name'), '#010203');
});

await test('nearestColorName', () => {
  const cases: [RGB, string][] = [
    [rgb(0, 0, 0), 'Negro'], [rgb(255, 255, 255), 'Blanco'], [rgb(250, 5, 5), 'Rojo'],
    [rgb(128, 128, 130), 'Gris'], [rgb(26, 188, 156), 'Verde azulado'], [rgb(135, 206, 240), 'Celeste'],
    [rgb(110, 20, 40), 'Bordó'],
  ];
  for (const [c, name] of cases) assert.equal(nearestColorName(c), name);
});

// ---------- contrast.ts ----------
await test('contraste WCAG', () => {
  const W = rgb(255, 255, 255);
  near(contrast.contrastRatio(rgb(0, 0, 0), W), 21, 1e-9);
  const g76 = contrast.wcagLevels(rgb(0x76, 0x76, 0x76), W);
  near(g76.ratio, 4.54, 0.005);
  assert.equal(g76.normal, 'AA');
  assert.equal(g76.large, 'AAA');
  const g77 = contrast.wcagLevels(rgb(0x77, 0x77, 0x77), W); // 4,478: no llega
  assert.equal(g77.normal, null);
  assert.equal(g77.large, 'AA');
  assert.equal(contrast.formatContrast(4.4999), '4,49:1');
  assert.deepEqual(contrast.bestTextColor(rgb(255, 255, 0)), rgb(0, 0, 0));
  assert.deepEqual(contrast.bestTextColor(rgb(0, 0, 128)), W);
});

await test('adjustToContrast: cumple, conserva el tono y es mínimo', () => {
  const same = contrast.adjustToContrast(rgb(0, 0, 0), rgb(255, 255, 255), 4.5);
  assert.deepEqual(same.rgb, rgb(0, 0, 0));
  for (const bg of cube(85)) {
    for (const fg of [rgb(26, 188, 156), rgb(230, 60, 60), rgb(128, 128, 128)]) {
      const r = contrast.adjustToContrast(fg, bg, 4.5);
      assert.ok(r.reached && r.ratio >= 4.5);
      near(contrast.contrastRatio(r.rgb, bg), r.ratio, 1e-12);
      // ningún color con un cambio de L claramente menor cumple
      const o = spaces.rgbToOklch(fg);
      const moved = Math.abs(spaces.rgbToOklch(r.rgb).L - o.L);
      for (let d = 0; d < moved - 0.006; d += 0.004) {
        for (const l of [o.L - d, o.L + d]) {
          const c = spaces.oklchToRgb({ ...o, L: l });
          assert.ok(contrast.contrastRatio(c, bg) < 4.5, `había uno más cerca para ${JSON.stringify(bg)}`);
        }
      }
    }
  }
  const teal = contrast.adjustToContrast(rgb(26, 188, 156), rgb(255, 255, 255), 4.5).rgb;
  near(spaces.rgbToOklch(teal).h, spaces.rgbToOklch(rgb(26, 188, 156)).h, 2);
  const no = contrast.adjustToContrast(rgb(200, 0, 0), rgb(128, 128, 128), 7);
  assert.equal(no.reached, false);
  assert.deepEqual(no.rgb, rgb(0, 0, 0));
});

// ---------- colorvision.ts ----------
await test('daltonismo: grises intactos y confusiones esperadas', () => {
  const d = (a: RGB, b: RGB, t: Parameters<typeof simulateColorVision>[1]) =>
    spaces.deltaE(simulateColorVision(a, t), simulateColorVision(b, t));
  const red = rgb(200, 60, 50);
  const green = rgb(110, 125, 45);
  const [blue, teal] = [rgb(60, 110, 200), rgb(0, 130, 140)];
  for (const t of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
    for (const v of [0, 100, 255]) nearRgb(simulateColorVision(rgb(v, v, v), t), rgb(v, v, v), 1, t);
  }
  const normal = spaces.deltaE(red, green);
  assert.ok(d(red, green, 'protanopia') < normal * 0.75);
  assert.ok(d(red, green, 'deuteranopia') < normal * 0.6);
  assert.ok(d(red, green, 'tritanopia') > normal * 0.6);
  assert.ok(d(blue, teal, 'tritanopia') < spaces.deltaE(blue, teal) * 0.6);
});

// ---------- paletteextract.ts ----------
const image = (runs: [number, number, number, number, number][]): Uint8ClampedArray =>
  new Uint8ClampedArray(runs.flatMap(([n, ...px]) => Array.from({ length: n }, () => px).flat()));

await test('extractPalette: exacta, ordenada, ignora transparentes', () => {
  const img = image([[60, 200, 30, 40, 255], [500, 0, 255, 0, 0], [30, 20, 40, 220, 255], [10, 250, 250, 240, 255]]);
  const out = extractPalette(img, 3);
  assert.deepEqual(out.map((c) => c.hex), ['#C81E28', '#1428DC', '#FAFAF0']);
  assert.deepEqual(out.map((c) => c.share), [0.6, 0.3, 0.1]);
  assert.equal(extractPalette(img, 8).length, 3);
  assert.deepEqual(extractPalette(img, 0), []);
  assert.deepEqual(extractPalette(img, NaN), []);
  assert.deepEqual(extractPalette(image([[9, 1, 2, 3, 0]]), 4), []);
});

await test('extractPalette: determinista e independiente del orden de los píxeles', () => {
  const px: number[][] = [];
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 20000; i++) px.push([rnd() * 255, rnd() * 200, rnd() * 255, 255].map(Math.floor));
  const a = extractPalette(new Uint8ClampedArray(px.flat()), 6);
  assert.equal(a.length, 6);
  assert.deepEqual(extractPalette(new Uint8ClampedArray(px.flat()), 6), a);
  assert.deepEqual(extractPalette(new Uint8ClampedArray(px.reverse().flat()), 6), a);
  near(a.reduce((s, c) => s + c.share, 0), 1, 1e-9);
});

// ---------- palettestore.ts ----------
function memory(init: Record<string, string> = {}) {
  const data = new Map(Object.entries(init));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    legacy: () => JSON.parse(data.get(ACTIVE_PALETTE_KEY)!) as unknown,
    data,
  };
}

await test('paletas: migra la lista vieja y mantiene dt-palette como strings HEX', () => {
  const st = memory({ [ACTIVE_PALETTE_KEY]: '["#1abc9c","#FF0000",7,"nada"]' });
  const s = createPaletteStore(st);
  assert.equal(s.active().name, 'Mi paleta');
  assert.deepEqual(s.active().colors, [{ hex: '#1ABC9C' }, { hex: '#FF0000' }]);
  assert.ok(s.addColor('#00f0f0', 'Cian'));
  assert.deepEqual(st.legacy(), ['#1ABC9C', '#FF0000', '#00F0F0']);
  s.createPalette('Otra', [{ hex: '#111111' }]);
  assert.deepEqual(st.legacy(), ['#111111']);
  const again = createPaletteStore(st);
  assert.deepEqual(again.state(), s.state());
});

await test('paletas: colores (duplicados, renombrar, mover, borrar y deshacer)', () => {
  const st = memory();
  const s = createPaletteStore(st);
  assert.equal(s.addColors([{ hex: '#aaaaaa' }, { hex: 'AAAAAA' }, { hex: '#bbbbbb' }, { hex: 'x' }]), 2);
  assert.equal(s.addColor('#BBBBBB'), false);
  s.addColor('#cccccc');
  assert.ok(s.moveColor(2, 0));
  assert.ok(s.renameColor(0, ' Gris '));
  assert.deepEqual(st.legacy(), ['#CCCCCC', '#AAAAAA', '#BBBBBB']);
  const before = s.active();
  assert.equal(s.undoDelete(), false);
  assert.ok(s.removeColor(0));
  assert.equal(before.colors.length, 3); // lo devuelto antes no muta
  assert.ok(s.canUndo() && s.undoDelete());
  assert.deepEqual(s.active(), before);
  assert.equal(s.canUndo(), false);
  assert.equal(s.removeColor(9), false);
  assert.equal(s.moveColor(0, 3), false);
});

await test('paletas: crear, duplicar, mover, borrar y deshacer', () => {
  const s = createPaletteStore(memory());
  const a = s.active().id;
  s.renamePalette(a, 'A');
  s.addColor('#aaaaaa');
  const copy = s.duplicatePalette(a)!;
  assert.equal(s.active().name, 'A (copia)');
  s.addColor('#bbbbbb');
  s.selectPalette(a);
  assert.equal(s.active().colors.length, 1);
  s.movePalette(1, 0);
  assert.deepEqual(s.state().palettes.map((p) => p.id), [copy, a]);
  s.removePalette(copy);
  assert.equal(s.state().activeId, a);
  // borrar la única deja una vacía; deshacer la saca
  const only = s.active();
  s.removePalette(a);
  assert.equal(s.state().palettes.length, 1);
  assert.equal(s.active().colors.length, 0);
  s.undoDelete();
  assert.deepEqual(s.state(), { palettes: [only], activeId: a });
  assert.equal(s.removePalette('no-existe'), false);
});

await test('paletas: almacenamiento roto, sin cupo o ausente', () => {
  const st = memory({ [PALETTES_KEY]: '{roto', [ACTIVE_PALETTE_KEY]: '["#123456"]' });
  assert.deepEqual(createPaletteStore(st).active().colors, [{ hex: '#123456' }]);
  const odd = memory({ [PALETTES_KEY]: '{"palettes":[null,{"id":"x","colors":[null,{"hex":"#abcdef"}]}],"activeId":3}' });
  assert.deepEqual(createPaletteStore(odd).active(), { id: 'x', name: 'Mi paleta', colors: [{ hex: '#ABCDEF' }] });
  const full = createPaletteStore({ getItem: () => null, setItem: () => { throw new Error('quota'); } });
  assert.ok(full.addColor('#123456'));
  assert.equal(full.isSaved(), false);
  assert.ok(createPaletteStore(null).addColor('#123456'));
});

// ---------- paletteexport.ts / ase.ts ----------
const palette = {
  name: 'Marca & "Co"',
  colors: [
    { hex: '#1ABC9C', name: 'Verde Añil' }, { hex: '#FF0000', name: 'verde anil' },
    { hex: '#0000FF' }, { hex: '#FFFFFF', name: '<Blanco>' },
  ],
};

await test('exportar CSS y JSON', () => {
  assert.equal(
    exp.paletteToCss(palette),
    '/* Marca & "Co" */\n:root {\n  --verde-anil: #1ABC9C;\n  --verde-anil-2: #FF0000;\n  --color-3: #0000FF;\n  --blanco: #FFFFFF;\n}',
  );
  const clash = exp.paletteToCss({ name: 'x', colors: ['a', 'a', 'a 2'].map((name) => ({ hex: '#000000', name })) });
  assert.deepEqual([...clash.matchAll(/--([\w-]+):/g)].map((m) => m[1]), ['a', 'a-3', 'a-2']);
  assert.deepEqual(JSON.parse(exp.paletteToJson(palette)), palette);
  assert.equal(exp.paletteFileName(palette, 'ase'), 'marca-co.ase');
  assert.equal(exp.paletteFileName({ name: '¡!', colors: [] }, 'svg'), 'paleta.svg');
});

await test('exportar SVG: una muestra por color y texto escapado', () => {
  const svg = exp.paletteToSvg(palette);
  assert.deepEqual([...svg.matchAll(/<rect[^>]*fill="(#\w{6})"/g)].map((m) => m[1]), palette.colors.map((c) => c.hex));
  assert.ok(svg.includes('Marca &amp; &quot;Co&quot;') && svg.includes('&lt;Blanco&gt;'));
  assert.ok(!/NaN|undefined/.test(svg + exp.paletteToSvg({ name: 'vacía', colors: [] })));
});

interface AseBlock { type: number; name?: string; model?: string; rgb?: number[]; kind?: number }
/** Lector de .ase independiente del escritor. */
async function readAse(blob: Blob): Promise<AseBlock[]> {
  const buf = Buffer.from(await blob.arrayBuffer());
  assert.equal(buf.toString('latin1', 0, 4), 'ASEF');
  assert.deepEqual([buf.readUInt16BE(4), buf.readUInt16BE(6)], [1, 0]);
  const blocks: AseBlock[] = [];
  let o = 12;
  while (o < buf.length) {
    const block: AseBlock = { type: buf.readUInt16BE(o) };
    const end = o + 6 + buf.readUInt32BE(o + 2);
    let p = o + 6;
    if (p < end) {
      const n = buf.readUInt16BE(p);
      p += 2;
      const units = Array.from({ length: n }, (_, i) => buf.readUInt16BE(p + i * 2));
      assert.equal(units.pop(), 0, 'falta el null final');
      block.name = String.fromCharCode(...units);
      p += n * 2;
    }
    if (p < end) {
      block.model = buf.toString('latin1', p, p + 4);
      block.rgb = [4, 8, 12].map((d) => Math.round(buf.readFloatBE(p + d) * 255));
      block.kind = buf.readUInt16BE(p + 16);
      p += 18;
    }
    assert.equal(p, end, 'la longitud del bloque no coincide');
    blocks.push(block);
    o = end;
  }
  assert.equal(o, buf.length);
  assert.equal(buf.readUInt32BE(8), blocks.length);
  return blocks;
}

await test('.ase con grupo y nombres, releído en big-endian', async () => {
  const c = (name: string, ...v: number[]): AseBlock => ({ type: 1, name, model: 'RGB ', rgb: v, kind: 2 });
  assert.deepEqual(await readAse(exp.paletteToAse(palette)), [
    { type: 0xc001, name: 'Marca & "Co"' },
    c('Verde Añil', 26, 188, 156), c('verde anil', 255, 0, 0), c('#0000FF', 0, 0, 255), c('<Blanco>', 255, 255, 255),
    { type: 0xc002 },
  ]);
  const two = await readAse(buildAseGroupsBlob([{ name: 'A', colors: [] }, { name: '\u0000', colors: [{ hex: '#ffffff' }] }]));
  assert.deepEqual(two.map((b) => b.name), ['A', undefined, 'Paleta', '#FFFFFF', undefined]);
});

await test('.ase: los nombres que puso la persona llegan tal cual, del guardado al archivo', async () => {
  const st = memory();
  const store = createPaletteStore(st);
  store.renamePalette(store.active().id, 'Remeras Otoño ’26');
  store.addColors([{ hex: '#1ABC9C' }, { hex: '#C0392B' }, { hex: '#222222' }]);
  store.renameColor(0, 'Verde Ñandú');
  store.renameColor(1, 'Rojo DTF 100 %');
  // se relee lo guardado, como al recargar la página
  const saved = createPaletteStore(st);
  const blob = exp.paletteToAse(saved.active());
  const bytes = Buffer.from(await blob.arrayBuffer());
  /** Largo (con el null final) + UTF-16BE + null: como va escrito en el bloque. */
  const field = (text: string): Buffer => {
    const out = Buffer.alloc(2 + (text.length + 1) * 2);
    out.writeUInt16BE(text.length + 1, 0);
    for (let i = 0; i < text.length; i++) out.writeUInt16BE(text.charCodeAt(i), 2 + i * 2);
    return out;
  };
  for (const name of ['Remeras Otoño ’26', 'Verde Ñandú', 'Rojo DTF 100 %']) {
    assert.ok(bytes.includes(field(name)), `falta "${name}" en los bytes`);
  }
  assert.ok(!bytes.includes(field('#1ABC9C')), 'el HEX no reemplaza al nombre');
  // grupo = paleta; sin nombre propio, el color va con su HEX
  const blocks = await readAse(blob);
  assert.deepEqual(blocks.map((b) => [b.type, b.name]), [
    [0xc001, 'Remeras Otoño ’26'], [1, 'Verde Ñandú'], [1, 'Rojo DTF 100 %'], [1, '#222222'], [0xc002, undefined],
  ]);
  // las demás salidas
  assert.ok(exp.paletteToCss(saved.active()).includes('--verde-nandu: #1ABC9C;'));
  assert.equal(JSON.parse(exp.paletteToJson(saved.active())).colors[0].name, 'Verde Ñandú');
  const svg = exp.paletteToSvg(saved.active());
  assert.ok(svg.includes('>Verde Ñandú</text>') && svg.includes('>Remeras Otoño ’26</text>'));
});

await test('buildAseBlob: mismos bytes que siempre', async () => {
  const hex = Buffer.from(await buildAseBlob(['#ff0000']).arrayBuffer()).toString('hex');
  assert.equal(
    hex,
    '41534546' + '00010000' + '00000001' + '0001' + '00000024' + '0008' +
      '0023004600460030003000300030' + '0000' + '52474220' + '3f800000' + '00000000' + '00000000' + '0002',
  );
});

// ---------- colorconverter-model.ts ----------
const teal = ui.modelFromRgb(rgb(26, 188, 156));

await test('modelo: el grupo editado conserva lo tipeado y los demás se derivan', () => {
  // negro con tinta de más: el RGB es 0,0,0 y no puede recordar C, M ni Y
  const rich = ui.editCmyk(teal, { c: 80, m: 70, y: 70, k: 100 });
  assert.deepEqual(rich.rgb, rgb(0, 0, 0));
  assert.deepEqual(rich.cmyk, { c: 80, m: 70, y: 70, k: 100 });
  assert.equal(spaces.inkWarning(rich.cmyk)?.kind, 'tinta');
  assert.deepEqual(ui.editCmyk(rich, { k: 90 }).cmyk, { c: 80, m: 70, y: 70, k: 90 });
  assert.deepEqual(ui.modelFromRgb(rgb(255, 0, 0), rich).cmyk, { c: 0, m: 100, y: 100, k: 0 });
  assert.equal(ui.cmykText(rich.cmyk), 'cmyk(80%, 70%, 70%, 100%)');
});

await test('modelo: el tono sobrevive a grises, negro y blanco', () => {
  const grey = ui.editHsl(teal, { s: 0 });
  assert.equal(grey.rgb.r, grey.rgb.g);
  near(ui.editHsl(grey, { s: teal.hsl.s }).hsl.h, teal.hsl.h, 1e-9);
  assert.deepEqual(ui.editHsl(grey, { s: teal.hsl.s }).rgb, teal.rgb);
  for (const l of [0, 100]) {
    assert.deepEqual(ui.editHsl(ui.editHsl(teal, { l }), { l: teal.hsl.l }).rgb, teal.rgb);
  }
  const flat = ui.editOklch(teal, { C: 0 });
  assert.deepEqual(ui.editOklch(flat, { C: teal.oklch.C }).rgb, teal.rgb);
  near(ui.modelFromRgb(rgb(90, 90, 90), teal).oklch.h, teal.oklch.h, 1e-9);
});

await test('modelo: OKLCH fuera de sRGB se avisa, y un RGB nunca dispara el aviso', () => {
  assert.equal(spaces.inSrgbGamut(ui.editOklch(teal, { C: 0.4 }).oklch), false);
  for (const c of cube(17)) assert.ok(spaces.inSrgbGamut(ui.modelFromRgb(c).oklch), color.formatHex(c));
});

await test('modelo: texto pegado, con las tintas de cmyk()', () => {
  assert.equal(ui.editText(teal, 'no es un color'), null);
  assert.deepEqual(ui.editText(teal, 'coral')?.model.rgb, rgb(255, 127, 80));
  for (const text of ['cmyk(75, 68, 67, 100)', 'cmyk(75% 68% 67% 100%)', 'device-cmyk(.75 .68 .67 1)']) {
    const c = ui.editText(teal, text)!.model.cmyk;
    near(spaces.totalInk(c), 310, 1e-9, text);
  }
  assert.deepEqual(ui.editText(teal, 'rgb(255, 0, 0)')?.model.cmyk, { c: 0, m: 100, y: 100, k: 0 });
});

await test('modelo: casi iguales, pares confundidos, claves y grupos .ase', () => {
  assert.equal(ui.almostEqual('#1ABC9C', ['#FF0000', '#1ABC9D']), '#1ABC9D');
  assert.equal(ui.almostEqual('#1ABC9C', ['#1ABC9C']), null);
  assert.deepEqual(ui.confusedPairs(['#000000', '#FFFFFF'], 'protanopia'), []);
  // rojo y verde de igual luminosidad: el caso clásico
  const red = rgb(190, 90, 70);
  const seen = simulateColorVision(red, 'deuteranopia');
  assert.equal(ui.confusedPairs([color.formatHex(red), color.formatHex(seen)], 'deuteranopia').length, 1);
  assert.deepEqual(ui.colorKeys([{ hex: '#A' }, { hex: '#B' }, { hex: '#A' }]), ['#A/1', '#B/1', '#A/2']);
  const groups = ui.aseGroups([
    { id: '1', name: 'A', colors: [{ hex: '#FF0000', name: 'Rojo' }] },
    { id: '2', name: 'Vacía', colors: [] },
    { id: '3', name: 'B', colors: [{ hex: '#EE0000', name: 'Rojo' }] },
  ]);
  assert.deepEqual(groups.map((g) => [g.name, g.colors[0].name]), [['A', 'Rojo'], ['B', 'Rojo 2']]);
  // el desempate no le cambia el nombre a uno que ya era único
  const clash = ui.aseGroups([
    { id: '1', name: 'A', colors: [{ hex: '#FF0000', name: 'Rojo' }, { hex: '#FE0000', name: 'Rojo' }] },
    { id: '2', name: 'B', colors: [{ hex: '#EE0000', name: 'Rojo 2' }] },
  ]);
  assert.deepEqual(clash.map((g) => g.colors.map((c) => c.name)), [['Rojo', 'Rojo 3'], ['Rojo 2']]);
});

console.log(`\n${passed} bien, ${failed} con fallas`);
if (failed) process.exitCode = 1;
