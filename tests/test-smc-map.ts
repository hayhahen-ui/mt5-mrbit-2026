import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateM15, latestTrade, pocProxy, structure, type Bar15,
  M15, MIN_M15, SWING_N, MAX_OB_PER_SIDE, FVG_MIN_PIPS, EQ_MIN_BARS, EQ_MAX_PIPS, POC_BINS,
} from '../src/lib/smcMap.ts';

const t = Date.UTC(2026, 11, 15, 3);
const bar = (i: number, l: number, h: number, o = (l + h) / 2, c = o): Bar15 =>
  ({ t: t + i * M15, o, h, l, c, incomplete: false });
const flip = (b: Bar15): Bar15 => ({ ...b, l: 300 - b.h, h: 300 - b.l, o: 300 - b.o, c: 300 - b.c });
const m5 = (i: number) => ({ t: t + i * 300_000, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i });
const highs = (...values: number[]) => values.map((h, i) => bar(i, 90, h));
const scan = (bars: Bar15[]) => structure(bars, 'XAUUSD');

test('Khóa các ngưỡng M15, swing, OB, FVG, EQ và POC', () => {
  assert.deepEqual([M15, MIN_M15, SWING_N, MAX_OB_PER_SIDE, FVG_MIN_PIPS, EQ_MIN_BARS, EQ_MAX_PIPS, POC_BINS],
    [900_000, 32, 2, 3, 2, 5, 2, 24]);
});

test('Chỉ phát M15 đã đóng, theo thứ tự thời gian, không đếm trùng hoặc điền khoảng trống', () => {
  const data = [2, 0, 1, 1, 6, 8, 8, 9].map(m5);
  assert.deepEqual(aggregateM15(data, t + M15 - 1), []);
  assert.deepEqual(aggregateM15(data, t + 3 * M15), [
    bar(0, 99, 104, 100, 103), { ...bar(2, 105, 110, 106, 109), incomplete: true },
  ]);
  const batch = Array.from({ length: 288 }, (_, i) => m5(i));
  const result = aggregateM15(batch, t + 96 * M15);
  assert.equal(result.filter(b => !b.incomplete).length, 96);
});

test('Swing strict, phải đủ hai bên, loại đỉnh bằng nhau và dữ liệu đứt quãng', () => {
  const a = highs(99, 101, 104, 103, 100);
  assert.deepEqual(scan(a).pivots, [{ i: 2, high: true }]);
  assert.deepEqual(scan(a.map(flip)).pivots, [{ i: 2, high: false }]);
  assert.deepEqual(scan(a.slice(0, 4)).pivots, []);
  assert.deepEqual(scan(highs(99, 101, 104, 104, 100)).pivots, []);
  a[0].incomplete = true;
  assert.deepEqual(scan(a).pivots, []);
});

const impulse = [
  bar(0, 98, 102), bar(1, 98, 103), bar(2, 98, 106), bar(3, 98, 104, 103, 100),
  bar(4, 99, 103, 102, 100), bar(5, 100, 107, 101, 106), bar(6, 104, 108, 105, 107),
];
const obs = (a: Bar15[]) => scan(a).zones.filter(z => z.kind === 'OB');

test('OB cần close phá swing, lấy toàn bộ nến ngược cuối, chạm đầu tiên và hết hạn khi xuyên', () => {
  assert.deepEqual(obs(impulse.slice(0, 6)), []);
  const [ob] = obs(impulse);
  assert.deepEqual([ob.from, ob.formed, ob.bull, ob.lo, ob.hi, ob.mitigatedAt], [4, 6, true, 99, 103, null]);
  const touch = [...impulse, bar(7, 103, 109), bar(8, 98, 105, 100, 99)];
  assert.equal(obs(touch)[0].mitigatedAt, 7);
  const bear = obs(touch.map(flip))[0];
  assert.deepEqual([bear.bull, bear.lo, bear.hi, bear.mitigatedAt], [false, 197, 201, 7]);
  const broken = [...touch, bar(9, 97, 104, 103, 98)];
  assert.deepEqual(obs(broken), []);
  assert.deepEqual(obs(broken.map(flip)), []);
});

test('Giữ ba OB mới nhất mỗi phía', () => {
  const series = Array.from({ length: 4 }, (_, n) => impulse.map((b, i) =>
    bar(n * 7 + i, b.l + n * 10, b.h + n * 10, b.o + n * 10, b.c + n * 10))).flat();
  for (const a of [series, series.map(flip)]) assert.deepEqual(obs(a).map(z => z.from), [11, 18, 25]);
});

test('FVG hai chiều đúng 2 pip theo mã, chạm một phần vẫn chưa lấp đầy', () => {
  for (const [symbol, size] of [['XAUUSD', 0.2], ['XAGUSD', 0.02], ['USDJPY', 0.02], ['EURUSD', 0.0002]] as const) {
    const a = [bar(0, 99, 100), bar(1, 99, 102), bar(2, 100 + size, 102)];
    const gaps = (data: Bar15[]) => structure(data, symbol).zones.filter(z => z.kind === 'FVG');
    assert.equal(gaps([a[0], a[1], bar(2, 100 + size * 0.9, 102)]).length, 0);
    a.push(bar(3, 100 + size / 2, 103));
    assert.equal(gaps(a)[0].mitigatedAt, null);
    a.push(bar(4, 100, 103));
    assert.equal(gaps(a)[0].mitigatedAt, 4);
    assert.deepEqual(gaps(a.map(flip)).map(z => [z.bull, z.mitigatedAt]), [[false, 4]]);
  }
});

test('Không nối FVG hoặc OB qua nến thiếu hay lỗ hổng thời gian', () => {
  const a = [bar(0, 90, 91), bar(1, 91, 92), bar(3, 93, 94)];
  assert.deepEqual(scan(a).zones, []);
  a[2] = bar(2, 93, 94);
  a[1].incomplete = true;
  assert.deepEqual(scan(a).zones, []);
  assert.deepEqual(obs(impulse.filter((_, i) => i !== 5)), []);
});

test('EQH/EQL chấp nhận đúng 5 nến và 2 pip, loại cặp quá gần, quá xa giá hoặc bị vượt', () => {
  const a = highs(98, 99, 100, 98, 97, 98, 99, 100.2, 98, 97);
  assert.deepEqual(scan(a).levels, [{ kind: 'EQH', from: 2, to: 7, price: 100.1 }]);
  assert.equal(scan(a.map(flip)).levels[0].kind, 'EQL');
  assert.deepEqual(scan(highs(98, 99, 100, 98, 97, 98, 100, 98, 97)).levels, []);
  a[7].h = 100.21;
  assert.deepEqual(scan(a).levels, []);
  const swept = highs(98, 99, 100, 98, 97, 103, 97, 98, 100, 99, 98);
  assert.deepEqual(scan(swept).levels, []);
  assert.deepEqual(scan(swept.map(flip)).levels, []);
});

test('POC chia đều biên độ qua các bin, bỏ nến thiếu và không tạo POC khi phẳng', () => {
  const bars = [bar(0, 100, 124), bar(1, 100, 112), bar(2, 119, 120), bar(3, 119.1, 119.9)];
  assert.equal(pocProxy([...bars, { ...bar(4, 1, 400), incomplete: true }]), 119.5);
  assert.equal(pocProxy([bar(0, 10, 10)]), null);
  assert.equal(pocProxy([]), null);
});

test('POC không phân bổ sang bin bên cạnh khi giá forex chạm đúng biên', () => {
  const a = bar(1, 1.1019, 1.102), b = bar(2, 1.10001, 1.10008);
  const poc = pocProxy([bar(0, 1.1, 1.1024), a, b, { ...a, t: t + 3 * M15 }, { ...b, t: t + 4 * M15 }]);
  assert.ok(poc !== null && Math.abs(poc - 1.10195) < 1e-12);
});

test('Marker chọn lệnh đóng gần nhất đúng mã, cả hai mốc phải ở trong cửa sổ', () => {
  const iso = (i: number) => new Date(t + i * M15).toISOString();
  const entry = (symbol: string, a: number, b: number) => ({
    symbol, openTime: iso(a), closeTime: iso(b), entryPrice: 100, stopLoss: 98, takeProfit: 104,
  });
  const chosen = entry('EURUSD', 0, 5);
  const rows = [entry('BTCUSD', 1, 9), entry('US30', 1, 9), entry('EURUSD', -1, 8),
    entry('EURUSD', 3, 11), chosen, entry('EURUSD', 1, 3), entry('EURUSD', 9, 7)];
  assert.equal(latestTrade(rows, 'EURUSD', t, t + 10 * M15), chosen);
  assert.equal(latestTrade(rows, 'USDJPY', t, t + 10 * M15), undefined);
});
