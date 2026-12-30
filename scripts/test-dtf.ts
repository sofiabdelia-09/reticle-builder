// Pruebas de la lógica del Optimizador DTF: `node scripts/test-dtf.ts`.
// Con PACK_MODULE=<ruta> corre sólo la huella de regresión contra otra versión
// de dtfpack.ts (así se obtuvo GOLDEN, con la versión anterior al cambio).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as current from '../src/dtfpack.ts';
import type { FixedPlacement, PackItem, PackOptions, PackResult, Sheet } from '../src/dtfpack.ts';
import { crc32, dpiLevel, readPngDpi, setPngDpi } from '../src/pngdpi.ts';
import { encodePng } from '../src/pngstream.ts';
import { describeFill, suggestFill } from '../src/dtffill.ts';
import { costByDesign, parsePrice } from '../src/dtfcost.ts';
import { copyOrder, joinOrder, parseMeta, parsePresets, putPreset, splitOrder } from '../src/dtfstore.ts';
import * as model from '../src/dtfmodel.ts';
import type { Design, Settings } from '../src/dtfmodel.ts';
import { drawPlacement } from '../src/dtfexport.ts';
import { packWithinAsync } from '../src/dtfworker.ts';
import { zipStore } from '../src/zipstore.ts';

const { pack, packWithin, rollLowerBound, freeRects, explainUnplaced, mirrorPlacements } = current;

const GOLDEN = '265f629b89fdc33a';
const ROLL: PackOptions = { width: 58, height: null, gap: 0.5, margin: 0.5, rotate: true };

function random(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}
function randomItems(rnd: () => number, designs: number, copies: number): PackItem[] {
  const items: PackItem[] = [];
  for (let d = 0; d < designs; d++) {
    const w = Math.round((2 + rnd() * 38) * 10) / 10;
    const h = Math.round((2 + rnd() * 38) * 10) / 10;
    const n = 1 + Math.floor(rnd() * copies);
    for (let i = 0; i < n; i++) items.push({ id: `d${d}`, w, h });
  }
  return items;
}
const times = (id: string, w: number, h: number, n: number): PackItem[] =>
  Array.from({ length: n }, () => ({ id, w, h }));

// ---- verificador independiente de un acomodo ----
const TOL = 1e-5;
type Box = { x: number; y: number; w: number; h: number };
// separados al menos `gap` en alguno de los dos ejes
const apart = (a: Box, b: Box, gap: number): boolean =>
  b.x - (a.x + a.w) >= gap - TOL ||
  a.x - (b.x + b.w) >= gap - TOL ||
  b.y - (a.y + a.h) >= gap - TOL ||
  a.y - (b.y + b.h) >= gap - TOL;

function checkSheet(s: Sheet, o: PackOptions): void {
  s.placements.forEach((p, i) => {
    assert.ok(p.x >= o.margin - TOL && p.y >= o.margin - TOL, 'pieza sobre el margen de arriba o izquierda');
    assert.ok(p.x + p.w <= s.width - o.margin + TOL, 'pieza sobre el margen derecho');
    assert.ok(p.y + p.h <= s.height - o.margin + TOL, 'pieza sobre el margen de abajo');
    for (const q of s.placements.slice(i + 1)) assert.ok(apart(p, q, o.gap), 'piezas pisadas o muy juntas');
  });
}
// además: están todas las piezas pedidas, con su medida, ni una más
function checkResult(res: PackResult, items: PackItem[], o: PackOptions): void {
  for (const s of res.sheets) checkSheet(s, o);
  const key = (id: string, w: number, h: number): string => `${id}|${w}|${h}`;
  const got = res.sheets.flatMap((s) =>
    s.placements.filter((p) => !p.fixed).map((p) => (p.rotated ? key(p.id, p.h, p.w) : key(p.id, p.w, p.h))),
  );
  for (const id of res.unplaced) {
    const it = items.find((i) => i.id === id)!;
    got.push(key(id, it.w, it.h));
  }
  assert.deepEqual(got.sort(), items.map((i) => key(i.id, i.w, i.h)).sort());
  if (!o.rotate) assert.ok(res.sheets.every((s) => s.placements.every((p) => !p.rotated)));
}

const HARD = randomItems(random(41034), 7, 6);
const HARD_LENGTH = 307.1; // el acomodo rápido da 311,8 cm

// ---- huella de regresión: el resultado de siempre, dígito por dígito ----
function fingerprint(m: Pick<typeof current, 'pack' | 'packWithin' | 'freeRects'>): string {
  const hash = createHash('sha256');
  const rnd = random(4242);
  for (let c = 0; c < 300; c++) {
    const items = randomItems(rnd, 1 + (c % 8), 9);
    const o: PackOptions = { width: 58, height: c % 2 ? 100 : null, gap: [0.5, 0, 0.3][c % 3], margin: c % 4 ? 0.5 : 0, rotate: c % 5 > 0 };
    const res = m.pack(items, o);
    hash.update(JSON.stringify(res));
    for (const s of res.sheets) hash.update(JSON.stringify(m.freeRects(s, o.gap, o.margin, 3, 8)));
    if (!o.height) hash.update(JSON.stringify(m.packWithin(items, o, res.sheets[0].height, 10_000)));
  }
  // uno que sólo sale en la búsqueda al azar
  hash.update(JSON.stringify(m.packWithin(HARD, ROLL, HARD_LENGTH, 20_000)));
  return hash.digest('hex').slice(0, 16);
}

if (process.env.PACK_MODULE) {
  console.log(fingerprint(await import(resolve(process.env.PACK_MODULE))));
  process.exit(0);
}

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  const t0 = performance.now();
  await fn();
  passed++;
  console.log(`ok  ${name} (${Math.round(performance.now() - t0)} ms)`);
}

// ====================== acomodo ======================
await test('regresión: sin opciones nuevas el resultado es idéntico al anterior', () => {
  assert.equal(fingerprint(current), GOLDEN);
});

await test('el verificador detecta acomodos malos', () => {
  const sheet = (...boxes: Box[]): Sheet => ({
    width: 58,
    height: 100,
    placements: boxes.map((b) => ({ ...b, id: 'a', rotated: false })),
  });
  const a = { x: 0.5, y: 0.5, w: 10, h: 10 };
  checkSheet(sheet(a, { ...a, x: 11 }), ROLL);
  assert.throws(() => checkSheet(sheet(a, { ...a, x: 5 }), ROLL), /pisadas/);
  assert.throws(() => checkSheet(sheet(a, { ...a, x: 10.8 }), ROLL), /pisadas/);
  assert.throws(() => checkSheet(sheet({ ...a, x: 0.2 }), ROLL), /margen/);
  assert.throws(() => checkSheet(sheet({ ...a, x: 48 }), ROLL), /margen/);
});

await test('500 pedidos al azar, con todas las opciones: ningún acomodo inválido', () => {
  const rnd = random(77);
  for (let c = 0; c < 500; c++) {
    const items = randomItems(rnd, 1 + (c % 7), 8);
    const o: PackOptions = {
      width: 58,
      height: c % 2 ? 100 : null,
      gap: [0, 0.5, 0.3][c % 3],
      margin: c % 4 ? 0.5 : 0,
      rotate: c % 5 > 0,
      groupCopies: c % 6 > 2,
      keepOrder: c % 6 === 1 || c % 6 === 4,
    };
    const res = pack(items, o);
    checkResult(res, items, o);
    if (o.height == null) assert.ok(rollLowerBound(items, o) <= res.sheets[0].height + TOL, 'la cota no es una cota');
  }
});

await test('cota del rollo: pieza de 80×20 que sólo entra girada', () => {
  const items = times('a', 80, 20, 1);
  assert.equal(pack(items, ROLL).sheets[0].height, 81);
  assert.equal(rollLowerBound(items, ROLL), 81);
});

await test('una pieza imposible no frena la búsqueda ni infla la cota', () => {
  const big = { id: 'big', w: 60, h: 90 };
  const items = [...HARD.slice(0, 3), big, ...HARD.slice(3)];
  assert.equal(rollLowerBound(items, ROLL), rollLowerBound(HARD, ROLL));
  const res = packWithin(items, ROLL, HARD_LENGTH, 20_000)!;
  assert.ok(res, 'debería entrar en el largo pedido');
  assert.deepEqual(res.unplaced, ['big']);
  assert.ok(res.sheets[0].height <= HARD_LENGTH + TOL);
  checkResult(res, items, ROLL);
  assert.equal(packWithin([big], ROLL, 500, 50), null);
});

await test('explainUnplaced: motivo y medida máxima', () => {
  const e = explainUnplaced({ w: 58, h: 58 }, ROLL)!;
  assert.equal(e.reason, 'mide 58 cm de ancho y con el margen de 0,5 cm por lado entran hasta 57 cm');
  assert.deepEqual([e.maxW, e.maxH, e.fitsWithoutMargin], [57, 57, true]);
  assert.equal(explainUnplaced({ w: 58, h: 30 }, ROLL), null); // girado entra
  const flat = explainUnplaced({ w: 58, h: 30 }, { ...ROLL, rotate: false })!;
  assert.deepEqual([flat.maxW, flat.maxH], [57, 29.4]);
  assert.match(explainUnplaced({ w: 60, h: 70 }, ROLL)!.reason, /mide 60 cm .*57 cm, ni siquiera girado$/);
  assert.match(explainUnplaced({ w: 20, h: 120 }, { ...ROLL, height: 100 })!.reason, /mide 120 cm de largo .*99 cm/);
  // coincide siempre con lo que hace pack, y la medida máxima entra de verdad
  const rnd = random(5);
  for (let c = 0; c < 2000; c++) {
    const it = { id: 'a', w: 20 + rnd() * 100, h: 20 + rnd() * 100 };
    const o: PackOptions = { ...ROLL, height: c % 2 ? 100 : null, rotate: c % 3 > 0 };
    const why = explainUnplaced(it, o);
    assert.equal(why !== null, pack([it], o).unplaced.length > 0);
    if (why) assert.equal(pack([{ id: 'a', w: why.maxW, h: why.maxH }], o).unplaced.length, 0);
  }
});

await test('freeRects: casos de borde y 400 planchas al azar', () => {
  const empty = { width: 58, height: 100, placements: [] };
  assert.deepEqual(freeRects(empty, 0.5, 0.5, 3, 8), [{ x: 0.5, y: 0.5, w: 57, h: 99 }]);
  const one = (x: number, y: number, w: number, h: number): Sheet => ({
    ...empty,
    placements: [{ id: 'a', x, y, w, h, rotated: false }],
  });
  assert.deepEqual(freeRects(one(0.5, 0.5, 57, 99), 0.5, 0.5, 0, 8), []); // llena
  assert.deepEqual(freeRects({ width: 1, height: 100, placements: [] }, 0, 0.5, 0, 8), []); // todo margen
  assert.deepEqual(freeRects({ width: 1.0000001, height: 100, placements: [] }, 0, 0.5, 0, 8), []);
  assert.deepEqual(freeRects(one(0.5, 0.5, 57, 40), 0.5, 0.5, 3, 8), [{ x: 0.5, y: 41, w: 57, h: 58.5 }]);
  assert.equal(freeRects(one(-5, -5, 80, 120), 0.5, 0.5, 0, 8).length, 0); // pieza más grande que la plancha
  const rnd = random(31);
  for (let c = 0; c < 400; c++) {
    const gap = [0, 0.5, 0.3][c % 3];
    const margin = c % 2 ? 0.5 : 0;
    const res = pack(randomItems(rnd, 4, 6), { ...ROLL, height: 100, gap, margin });
    for (const s of res.sheets) {
      const free = freeRects(s, gap, margin, c % 4, 30);
      free.forEach((f, i) => {
        assert.ok(f.w > 0 && f.h > 0);
        assert.ok(f.x >= margin - TOL && f.y >= margin - TOL);
        assert.ok(f.x + f.w <= s.width - margin + TOL && f.y + f.h <= s.height - margin + TOL);
        for (const p of s.placements) assert.ok(apart(f, p, gap), 'espacio libre sobre una pieza');
        for (const g of free.slice(i + 1)) assert.ok(apart(f, g, 0), 'espacios libres pisados');
      });
    }
  }
});

await test('piezas fijas: no se mueven y el resto las rodea', () => {
  const rnd = random(8);
  for (let c = 0; c < 200; c++) {
    const items = randomItems(rnd, 4, 6);
    const o: PackOptions = { ...ROLL, height: c % 2 ? 100 : null, groupCopies: c % 3 === 0, keepOrder: c % 5 === 0 };
    const fixed: FixedPlacement[] = [
      { id: 'f1', x: 20, y: 30, w: 15, h: 10, rotated: false },
      { id: 'f2', x: 0.5, y: 60, w: 12, h: 20, rotated: true },
    ];
    if (o.height) fixed.push({ id: 'f3', x: 10, y: 10, w: 20, h: 20, rotated: false, sheet: 1 });
    const res = pack(items, o, fixed);
    checkResult(res, items, o);
    for (const { sheet = 0, ...f } of fixed) {
      assert.deepEqual(res.sheets[sheet].placements.find((p) => p.id === f.id), { ...f, fixed: true });
    }
    if (!o.height) {
      assert.ok(rollLowerBound(items, o, fixed) <= res.sheets[0].height + TOL);
      const tight = packWithin(items, o, res.sheets[0].height, 2000, fixed);
      if (!o.keepOrder) assert.ok(tight);
      if (tight) checkResult(tight, items, o);
    }
  }
  const low: FixedPlacement = { id: 'f', x: 1, y: 150, w: 5, h: 5, rotated: false };
  assert.equal(packWithin(times('a', 5, 5, 1), ROLL, 100, 50, [low]), null); // la fija ya pasa del largo
  assert.equal(pack([], ROLL, [low]).sheets[0].height, 155.5);
});

await test('groupCopies: en el rollo las copias quedan pegadas entre sí, y se informa el costo', () => {
  const rnd = random(21);
  let paid = 0;
  for (let c = 0; c < 200; c++) {
    const items = randomItems(rnd, 6, 9);
    const res = pack(items, { ...ROLL, groupCopies: true });
    const free = pack(items, ROLL);
    const extra = res.sheets[0].height - free.sheets[0].height;
    assert.ok(Math.abs(res.orderCost!.extraLength - Math.max(0, extra)) < TOL);
    if (extra > TOL) paid++;
    for (const id of new Set(items.map((i) => i.id))) {
      const mine = res.sheets[0].placements.filter((p) => p.id === id);
      const seen = [mine[0]];
      for (const p of seen) {
        for (const q of mine) if (!seen.includes(q) && !apart(p, q, ROLL.gap + 0.01)) seen.push(q);
      }
      assert.equal(seen.length, mine.length, 'copias separadas');
    }
  }
  assert.ok(paid > 0);
});

await test('keepOrder: las piezas se leen en el orden de la lista', () => {
  const rnd = random(22);
  for (let c = 0; c < 200; c++) {
    const items = randomItems(rnd, 6, 5);
    const res = pack(items, { ...ROLL, height: c % 2 ? 100 : null, keepOrder: true });
    const read = res.sheets.flatMap((s) =>
      [...s.placements].sort((a, b) => (Math.abs(a.y - b.y) > TOL ? a.y - b.y : a.x - b.x)).map((p) => p.id),
    );
    assert.deepEqual(read, items.map((i) => i.id));
    assert.ok(res.orderCost!.extraLength >= 0 && res.orderCost!.extraSheets >= 0);
  }
});

await test('mirrorPlacements: espeja, sigue siendo válido y dos veces vuelve al original', () => {
  const s = pack(HARD, ROLL).sheets[0];
  const m = mirrorPlacements(s.placements, s.width);
  checkSheet({ ...s, placements: m }, ROLL);
  assert.ok(m.every((p) => p.mirrored));
  mirrorPlacements(m, s.width).forEach((p, i) => assert.ok(Math.abs(p.x - s.placements[i].x) < TOL));
});

// ====================== relleno ======================
await test('suggestFill: aprovecha lo pagado sin pasarse, ordenado y dentro del tiempo', () => {
  const items = [...times('espalda', 28, 35, 3), ...times('pecho', 9, 9, 4)];
  const now = pack(items, ROLL);
  const found = suggestFill(items, now, ROLL, 100);
  assert.ok(found.length > 0);
  assert.ok(found.some((s) => s.add.length === 2), 'falta una combinación');
  const text = describeFill({ ...found[0], add: [{ id: 'pecho', count: 3 }] }, (id) => id);
  assert.equal(text, 'Entran 3 copias más de «pecho» sin pasar al metro siguiente');

  const rnd = random(12);
  for (let c = 0; c < 40; c++) {
    const order = randomItems(rnd, 4, 5);
    const o: PackOptions = { ...ROLL, height: c % 2 ? 100 : null };
    const res = pack(order, o, c % 4 === 0 ? [{ id: 'fija', x: 30, y: 20, w: 10, h: 6, rotated: false }] : []);
    const t0 = performance.now();
    const list = suggestFill(order, res, o, 100, 100);
    assert.ok(performance.now() - t0 < 400, 'se pasó del tiempo');
    list.forEach((s, i) => {
      if (i) assert.ok(s.area <= list[i - 1].area);
      const extra = s.add.flatMap(({ id, count }) => {
        const d = order.find((it) => it.id === id) ?? { id, w: 10, h: 6 };
        return times(id, d.w, d.h, count);
      });
      checkResult(s.result, [...order, ...extra], o);
      assert.ok(Math.abs(extra.reduce((a, e) => a + e.w * e.h, 0) - s.area) < TOL);
      if (o.height) assert.equal(s.result.sheets.length, res.sheets.length);
      else assert.ok(Math.ceil((s.result.sheets[0].height - TOL) / 100) <= Math.ceil((res.sheets[0].height - TOL) / 100));
      if (!s.moves) {
        res.sheets.forEach((sheet, k) =>
          assert.deepEqual(s.result.sheets[k].placements.slice(0, sheet.placements.length), sheet.placements),
        );
      }
    });
  }
  // plancha llena: nada que sugerir
  const full = times('a', 57, 99, 1);
  assert.deepEqual(suggestFill(full, pack(full, ROLL), ROLL, 100), []);
});

// ====================== costo ======================
await test('costByDesign: reparte por superficie y suma el total', () => {
  const [a, b] = costByDesign(10_000, [...times('grande', 30, 30, 1), ...times('chico', 10, 10, 1)], 100);
  assert.ok(Math.abs(a.unitCost - 9000) < TOL && Math.abs(b.unitCost - 1000) < TOL);
  assert.ok(Math.abs(b.salePrice! - 2000) < TOL);
  const rows = costByDesign(12_345.67, HARD);
  assert.ok(Math.abs(rows.reduce((s, r) => s + r.unitCost * r.copies, 0) - 12_345.67) < TOL);
  assert.equal(rows[0].salePrice, null);
  assert.deepEqual(costByDesign(100, []), []);
});

await test('parsePrice: criterio argentino', () => {
  const cases: Array<[string, number | null]> = [
    ['12.500', 12500], ['12500', 12500], ['12.500,50', 12500.5], ['12,5', 12.5], ['12.5', 12.5],
    ['1.234.567', 1234567], ['$ 12.500', 12500], ['$12.500.-', 12500], ['ARS 900', 900], ['0,75', 0.75],
    ['0.500', 0.5], ['12.50', 12.5], ['12,500', 12.5], ['12,500.50', 12500.5], ['1234.5', 1234.5],
    ['12.500,', 12500], ['', null], ['abc', null], ['1.2.3', null], ['12.50,5', null], ['-5', null], ['1,2,3', null],
  ];
  for (const [text, value] of cases) assert.equal(parsePrice(text), value, `parsePrice("${text}")`);
});

// ====================== resolución y PNG ======================
await test('dpiLevel: umbrales y medida máxima', () => {
  const at = (dpi: number): string => dpiLevel(dpi * 100, 254).level;
  assert.deepEqual([at(300), at(250), at(249), at(150), at(149)], ['bien', 'bien', 'justo', 'justo', 'mal']);
  assert.deepEqual(dpiLevel(3000, 25.4), { level: 'bien', dpi: 300, maxCm: 25.4 });
});

await test('crc32 por partes, DPI de un PNG y encodePng siguen andando', async () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
  assert.equal(crc32(bytes.subarray(4), crc32(bytes.subarray(0, 4))), 0xcbf43926);
  const blob = await encodePng(4, 6, 300, 4, (_y, h) => new Uint8ClampedArray(4 * h * 4).fill(200));
  const png = new Uint8Array(await blob.arrayBuffer());
  assert.ok(Math.abs(readPngDpi(png)! - 300) < 0.02);
  assert.ok(Math.abs(readPngDpi(setPngDpi(png, 150))! - 150) < 0.02);
});

// ====================== zip ======================
await test('zipStore: firmas, tamaños, CRC, directorio central y descompresión real', async () => {
  const big = new Uint8Array(9 * 1024 * 1024).map((_, i) => (i * 31) & 255); // más de un pedazo de lectura
  const files = [
    { name: 'diseño-metro1.png', data: new TextEncoder().encode('hola') },
    { name: 'diseño-metro1.png', data: big }, // nombre repetido
    { name: 'a/b.png', data: new Uint8Array(0) },
  ];
  const names = ['diseño-metro1.png', 'diseño-metro1 (2).png', 'a-b.png'];
  const seen: number[] = [];
  const blob = await zipStore(files.map((f) => ({ name: f.name, blob: new Blob([f.data]) })), (d) => seen.push(d));
  assert.equal(seen.at(-1), 1);
  const zip = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(zip.buffer);
  const u16 = (at: number): number => dv.getUint16(at, true);
  const u32 = (at: number): number => dv.getUint32(at, true);
  const end = zip.length - 22;
  assert.equal(u32(end), 0x06054b50);
  assert.deepEqual([u16(end + 8), u16(end + 10)], [3, 3]);
  let at = u32(end + 16);
  assert.equal(at + u32(end + 12), end);
  let expected = 0;
  files.forEach((f, i) => {
    assert.equal(u32(at), 0x02014b50);
    const local = u32(at + 42);
    assert.equal(local, expected);
    assert.equal(u32(local), 0x04034b50);
    // los dos encabezados dicen lo mismo
    assert.deepEqual(zip.slice(at + 6, at + 32), zip.slice(local + 4, local + 30));
    assert.equal(u16(local + 8), 0);
    assert.equal(u32(local + 14), crc32(f.data));
    assert.deepEqual([u32(local + 18), u32(local + 22)], [f.data.length, f.data.length]);
    const len = u16(local + 26);
    assert.equal(new TextDecoder().decode(zip.slice(local + 30, local + 30 + len)), names[i]);
    assert.ok(Buffer.from(zip.buffer, local + 30 + len, f.data.length).equals(f.data));
    expected = local + 30 + len + f.data.length;
    at += 46 + len;
  });
  assert.equal(at, end);

  const dir = mkdtempSync(join(tmpdir(), 'dtf-'));
  try {
    writeFileSync(join(dir, 'x.zip'), zip);
    assert.match(execFileSync('unzip', ['-t', join(dir, 'x.zip')], { encoding: 'utf8' }), /No errors detected/);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    console.log('    (sin `unzip` en este equipo: no se probó con un descompresor real)');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// ====================== pedidos guardados (parte pura) ======================
await test('pedidos: ida y vuelta, datos rotos, imágenes perdidas, copia y presets', () => {
  const blob = new Blob(['png']);
  const order = {
    id: 'p1', name: 'Remeras', client: 'Ana', updatedAt: 5, settings: { width: 58, auto: true },
    designs: [
      { id: 'a', name: 'Logo', blob, cm: { w: 9, h: 9 }, qty: 4 },
      { id: 'b', name: 'Espalda', blob, cm: { w: 28, h: 35 }, qty: 2 },
    ],
  };
  const { meta, blobs } = splitOrder(order);
  assert.ok(!JSON.stringify(meta).includes('blob'));
  const back = parseMeta(JSON.parse(JSON.stringify(meta)))!;
  const map = new Map(blobs.map((b) => [b.id, b.blob]));
  assert.deepEqual(joinOrder(back, map), { order, missing: [] });
  map.delete('b');
  assert.deepEqual(joinOrder(back, map).missing, ['Espalda']);
  assert.equal(parseMeta(null), null);
  assert.equal(parseMeta({ name: 'sin id' }), null);
  const broken = parseMeta({ id: 'x', settings: { a: 1, b: {} }, designs: [{ id: 'a', cm: { w: 0, h: 1 } }, 3] })!;
  assert.deepEqual([broken.settings, broken.designs, broken.name], [{ a: 1 }, [], 'Pedido sin nombre']);
  const copy = copyOrder(order, 'p2', 9);
  assert.deepEqual([copy.id, copy.name, copy.updatedAt, copy.designs.length], ['p2', 'Remeras (copia)', 9, 2]);
  assert.equal(order.id, 'p1');

  const p = { name: 'Zeta', width: 58, billCm: 100, marginMm: 5, gapMm: 5, price: 12500 };
  const list = putPreset(putPreset([p], { ...p, name: 'Alfa' }), { ...p, price: 13000 });
  assert.deepEqual(list.map((x) => [x.name, x.price]), [['Alfa', 12500], ['Zeta', 13000]]);
  assert.deepEqual(parsePresets(JSON.stringify(list)), list);
  assert.deepEqual([parsePresets(null), parsePresets('{'), parsePresets('[{"name":"x"}]')], [[], [], []]);
});

// ====================== worker ======================
await test('packWithinAsync: worker, caída al hilo principal y cancelación', async () => {
  const items = times('a', 10, 10, 20);
  const want = packWithin(items, ROLL, 100, 500);
  assert.ok(want);
  assert.deepEqual(await packWithinAsync(items, ROLL, 100, 500).promise, want); // node no tiene Worker
  let killed = 0;
  const fake = (onPost: (w: Worker, args: Parameters<typeof packWithin>) => void) => (): Worker => {
    const w = { terminate: () => killed++, postMessage: (a: never) => setTimeout(() => onPost(w, a), 0) } as unknown as Worker;
    return w;
  };
  const works = fake((w, a) => w.onmessage?.({ data: { ok: true, result: packWithin(...structuredClone(a)) } } as MessageEvent));
  assert.deepEqual(await packWithinAsync(items, ROLL, 100, 500, [], works).promise, want);
  assert.equal(killed, 1);
  const broken = fake((w) => w.onerror?.({} as ErrorEvent));
  assert.deepEqual(await packWithinAsync(items, ROLL, 100, 500, [], broken).promise, want);
  const silent = packWithinAsync(items, ROLL, 100, 500, [], fake(() => {}));
  silent.cancel();
  assert.equal(await silent.promise, null);
  assert.equal(silent.cancelled, true);
  const main = packWithinAsync(items, ROLL, 100, 500);
  main.cancel();
  assert.equal(await main.promise, null);
});

// ====================== modelo de la pantalla ======================
const setup = (over: Partial<Settings> = {}): Settings => ({ ...model.DEFAULTS, ...over });
const design = (id: string, wCm: number, hCm: number, qty: number, pad = 0): Design => {
  const full = { x: 0, y: 0, w: wCm * 100, h: hCm * 100 };
  return {
    id, name: id, blob: new Blob([id]), img: { id } as unknown as HTMLImageElement, url: `blob:${id}`, qty, cmPerPx: 0.01, full,
    trim: { x: pad, y: pad, w: full.w - 2 * pad, h: full.h - 2 * pad },
  };
};
const arrange = (designs: Design[], s: Settings): PackResult => pack(model.packItems(designs, s), model.packOptions(s));

await test('ajustes: lee los guardados por la versión anterior y descarta lo roto', () => {
  const old = { width: 60, auto: true, height: 100, bill: true, billCm: 50, split: true, price: 9000, gapMm: 3, marginMm: 0, rotate: false, trim: false, light: false, showFree: false, exact: true };
  assert.deepEqual(model.parseSettings(old), { ...model.DEFAULTS, ...old });
  assert.deepEqual(model.parseSettings({ width: 0, height: 'x', billCm: -1, gapMm: NaN, auto: 1, price: null }), model.DEFAULTS);
  assert.deepEqual([model.parseSettings(null), model.parseSettings('x')], [model.DEFAULTS, model.DEFAULTS]);
});

await test('exportación acordada: 58 × 100 cm son 6850 × 11811 px, o 6960 × 12000 con medida exacta', () => {
  const size = (s: Settings): number[] => [58, 100].map((cm) => model.sizePx(cm, model.exportPxPerCm(s)));
  assert.deepEqual(size(setup()), [6850, 11811]);
  assert.deepEqual(size(setup({ exact: true })), [6960, 12000]);
  assert.ok(Math.abs(model.exportDpi(setup({ exact: true })) - 304.8) < 1e-9);
});

await test('cobro: metro entero, largo, plancha y tramos separados', () => {
  const list = [design('a', 57, 50.5, 2)]; // 102 cm con márgenes
  const roll = setup({ price: 1000 });
  const res = arrange(list, roll);
  assert.equal(model.totalCost(roll, res), 2000);
  assert.equal(model.sheetLength(roll, res.sheets[0]), 200);
  assert.equal(model.summarize(roll, res)?.headline, '2 metros');
  assert.match(model.summarize(roll, res)!.tip, /Te pasás 2,5 cm/);
  assert.ok(Math.abs(model.totalCost({ ...roll, bill: false }, res)! - 1025) < 1e-6);
  for (const s of [{ ...roll, split: true }, { ...roll, auto: false }]) {
    const two = arrange(list, s);
    assert.equal(two.sheets.length, 2);
    assert.equal(model.totalCost(s, two), 2000);
  }
  assert.equal(model.totalCost(setup(), res), null);
});

await test('partes: cortes del rollo, planchas, piezas cruzadas y espejado', () => {
  const s = setup();
  const list = [design('a', 57, 40, 4)];
  const snap = model.takeSnapshot(list, s, arrange(list, s));
  assert.equal(model.partCount(s, snap.result), 2);
  assert.equal(model.crossingPieces(s, snap.result), 1);
  const jobs = model.partJobs(snap);
  assert.deepEqual(jobs.map((j) => [j.suffix, j.top, j.length, j.placements.length]), [['-metro1', 0, 100, 3], ['-metro2', 100, 100, 2]]);
  assert.equal(model.joinedJob(snap).length, 200);

  const split = setup({ split: true });
  const parts = model.takeSnapshot(list, split, arrange(list, split));
  assert.equal(model.crossingPieces(split, parts.result), 0);
  assert.deepEqual(model.partJobs(parts).map((j) => [j.suffix, j.top, j.placements.length]), [['-metro1', undefined, 2], ['-metro2', undefined, 2]]);
  const joined = model.joinedJob(parts).placements;
  assert.deepEqual(joined.map((p) => p.y).sort((a, b) => a - b), [0.5, 41, 100.5, 141]);

  const flipped = model.joinedJob({ ...parts, settings: { ...split, mirror: true } });
  assert.equal(flipped.suffix, '-espejado');
  flipped.placements.forEach((p, i) => assert.ok(Math.abs(p.x + p.w + joined[i].x - 58) < 1e-9));
});

await test('foto para exportar: quitar un diseño o tocar un ajuste después no cambia el archivo', () => {
  const s = setup();
  const list = [design('a', 10, 10, 2, 100), design('b', 20, 5, 1)];
  const res = arrange(list, s);
  const snap = model.takeSnapshot(list, s, res);
  const before = JSON.stringify([model.joinedJob(snap), [...snap.art], snap.settings]);
  list[0].trim.w = 1;
  list.splice(0, 2);
  s.mirror = true;
  s.trim = false;
  res.sheets[0].placements.length = 0;
  assert.equal(JSON.stringify([model.joinedJob(snap), [...snap.art], snap.settings]), before);
  assert.equal(snap.art.size, 2);
  assert.ok(model.joinedJob(snap).placements.every((p) => snap.art.has(p.id)));
  // si faltara una imagen, no se exporta en silencio
  const other = [design('a', 10, 10, 1)];
  assert.throws(() => model.takeSnapshot([], setup(), arrange(other, setup())), /Falta la imagen/);
});

await test('un acomodo ya logrado se conserva al recargar y al quitar copias', () => {
  const s = setup();
  const a = design('a', 10, 10, 3);
  // acomodo peor que el de `pack`, para reconocerlo
  const spread = (tops: number[]): PackResult => ({
    sheets: [{ width: 58, height: Math.max(...tops) + 10.5, placements: tops.map((y) => ({ id: 'a', x: 0.5, y, w: 10, h: 10, rotated: false })) }],
    unplaced: [],
  });
  const kept = model.parseKept(JSON.stringify({ options: model.optionsKey(s), result: spread([0.5, 20, 40]) }));
  assert.ok(kept);
  const items = model.packItems([a], s);
  const fresh = pack(items, ROLL);
  assert.equal(model.chooseLayout(s, items, fresh, kept), kept.result); // mismo pedido, mismo precio: no se mueve
  assert.equal(model.chooseLayout(setup({ gapMm: 6 }), items, fresh, kept), fresh); // otros ajustes
  assert.equal(model.chooseLayout(s, [...items, items[0]], fresh, kept), fresh); // una pieza que no estaba
  assert.equal(model.chooseLayout(s, items.slice(1), fresh, kept), fresh); // igual de caro: gana el nuevo

  // el nuevo se pasa al segundo metro y el guardado, sin una copia, no
  const costly = spread([0.5, 20, 95]);
  const less = model.chooseLayout(s, items.slice(1), { ...costly, sheets: [{ ...costly.sheets[0], placements: costly.sheets[0].placements.slice(1) }] }, kept);
  assert.equal(less.sheets[0].height, 30.5);
  assert.equal(less.sheets[0].placements.length, 2);

  const bad = (res: PackResult, options = model.optionsKey(s)): unknown => model.parseKept(JSON.stringify({ options, result: res }));
  assert.equal(bad(spread([0.5, 5])), null); // encimadas
  assert.equal(bad(spread([0])), null); // sobre el margen
  assert.equal(bad(spread([0.5]), 'x'), null);
  assert.deepEqual([model.parseKept(undefined), model.parseKept('{'), model.parseKept('{}')], [null, null, null]);
});

await test('sumar una sugerencia nunca pasa al metro siguiente', () => {
  const rnd = random(5);
  let tried = 0;
  for (let c = 0; c < 60; c++) {
    const s = setup({ split: c % 3 === 0 });
    const list = Array.from({ length: 1 + (c % 4) }, (_, i) => design(`d${i}`, 4 + Math.round(rnd() * 20), 4 + Math.round(rnd() * 20), 1 + Math.floor(rnd() * 6)));
    const res = arrange(list, s);
    const paid = (r: PackResult): number => r.sheets.reduce((n, x) => n + model.sheetLength(s, x), 0);
    for (const fill of suggestFill(model.packItems(list, s), res, model.packOptions(s), s.split ? 0 : s.billCm, 60).slice(0, 3)) {
      tried++;
      const more = list.map((d) => ({ ...d, qty: d.qty + (fill.add.find((x) => x.id === d.id)?.count ?? 0) }));
      const items = model.packItems(more, s);
      // ida y vuelta por el pedido guardado
      const kept = model.parseKept(model.toSaved(s, { options: model.optionsKey(s), result: fill.result }).layout);
      assert.ok(kept, 'el acomodo guardado es válido');
      const next = model.chooseLayout(s, items, pack(items, model.packOptions(s)), kept);
      assert.ok(paid(next) <= paid(res) + 1e-6);
      checkResult(next, items, model.packOptions(s));
    }
  }
  assert.ok(tried > 50);
});

await test('espejar: cada punto de cada pieza cae en su reflejo', () => {
  // un contexto mínimo que sigue la matriz y anota dónde cae cada imagen
  const corners = (p: { x: number; y: number; w: number; h: number; rotated: boolean }, mirrored: boolean): number[][] => {
    let m = [1, 0, 0, 1, 0, 0];
    const mul = (n: number[]): void => {
      m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    };
    let out: number[][] = [];
    const ctx = {
      save() {}, restore() {},
      translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]),
      scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
      rotate: (a: number) => mul([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
      drawImage: (...a: number[]) => {
        const [x, y, w, h] = a.slice(5);
        out = [[x, y], [x + w, y], [x, y + h]].map(([u, v]) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]]);
      },
    } as unknown as CanvasRenderingContext2D;
    drawPlacement(ctx, { id: 'a', ...p }, 10, new Map([['a', { img: {} as HTMLImageElement, box: { x: 0, y: 0, w: 1, h: 1 } }]]), mirrored);
    return out;
  };
  for (const rotated of [false, true]) {
    const p = { id: 'a', x: 3, y: 7, w: 20, h: 12, rotated };
    const normal = corners(p, false);
    const flipped = corners(mirrorPlacements([p], 58)[0], true);
    normal.forEach(([x, y], i) => {
      assert.ok(Math.abs(flipped[i][0] - (580 - x)) < 1e-6);
      assert.ok(Math.abs(flipped[i][1] - y) < 1e-6);
    });
  }
});

// ====================== tiempos ======================
{
  const items = Array.from({ length: 500 }, (_, i) => ({ id: `d${i % 25}`, w: 4 + (i % 25) * 0.7, h: 5 + (((i % 25) * 7) % 25) * 0.6 }));
  for (const height of [null, 100]) {
    const t = Array.from({ length: 7 }, () => {
      const t0 = performance.now();
      pack(items, { ...ROLL, height });
      return performance.now() - t0;
    }).sort((a, b) => a - b);
    console.log(`    pack, 500 piezas, ${height ? 'planchas de 1 m' : 'rollo'}: ${t[3].toFixed(1)} ms (mediana de 7)`);
  }
}
console.log(`\n${passed} pruebas pasaron`);
