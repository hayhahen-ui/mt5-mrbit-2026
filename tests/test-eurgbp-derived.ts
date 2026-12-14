import assert from 'node:assert/strict';
import test from 'node:test';
import type { Quote } from '../src/types.ts';
import type { TdCandle } from '../src/lib/twelvedata.ts';
import { crossBars, pickEurgbpQuote, type TdCache } from '../src/lib/tdStore.ts';
import { fetchForexQuotes } from '../src/lib/marketData.ts';
import { createM5Shadow, deriveEURGBP, M5 } from '../src/lib/m5Shadow.ts';

const start = Date.UTC(2026, 11, 10, 12);
const now = start + 60_000;
const er: Quote = { symbol: 'EURGBP', price: 0.85714, source: 'DAILY', sourceName: 'ER-API', change24h: 0, updatedAt: start };
const bar = (t: number, c: number): TdCandle => ({ t, o: c, h: c, l: c, c });
const cache = (eur: TdCandle[], gbp: TdCandle[]): TdCache => ({
  at: now, candles: { EURUSD: eur, GBPUSD: gbp }, utcAsOf: { EURUSD: now, GBPUSD: now },
});
const pair = (t: number, eur = 1.11349, gbp = 1.2897) => cache([bar(t, eur)], [bar(t, gbp)]);

test('crossBars ghép theo t, giữ đủ độ chính xác và H/L xấp xỉ cho shadow', () => {
  const eur = [{ t: start, o: 1.1, h: 1.12, l: 1.09, c: 1.11349 }, bar(start - M5, 1.08)];
  const gbp = [bar(start - 2 * M5, 1.26), { t: start, o: 1.27, h: 1.29, l: 1.25, c: 1.2897 }];
  const expected = [{ t: start, o: 1.1 / 1.27, h: 1.12 / 1.25, l: 1.09 / 1.29, c: 1.11349 / 1.2897 }];
  assert.deepEqual(crossBars(eur, gbp), expected);
  assert.deepEqual(deriveEURGBP(eur, gbp), expected);
});

test('Chọn t chung lớn nhất kể cả khi nến lệch thứ tự, làm tròn 5 chữ số và giữ giờ nguồn', () => {
  const data = cache([bar(start, 1.1), bar(start - M5, 1.11349), bar(start - 2 * M5, 1.09)],
    [bar(start - 2 * M5, 1.28), bar(start - M5, 1.2897)]);
  const before = structuredClone(data);
  assert.deepEqual(pickEurgbpQuote(er, data, now), {
    symbol: 'EURGBP', price: 0.86337, change24h: 0, source: 'LIVE',
    sourceName: 'TwelveData EURUSD/GBPUSD', updatedAt: start, sourceAt: start, receivedAt: undefined,
  });
  assert.deepEqual(data, before);
});

test('Lệch t dù chỉ 1 ms, không có nến chung thì giữ nguyên ER-API', () => {
  const data = cache([bar(start, 1.1)], [bar(start + 1, 1.25)]);
  assert.deepEqual(crossBars(data.candles.EURUSD, data.candles.GBPUSD), []);
  assert.equal(pickEurgbpQuote(er, data, now), er);
});

test('Tính tuổi từ t + M5, nhận đúng 35 phút, quá 1 ms hoặc t ở tương lai thì giữ ER-API', () => {
  const cutoff = start + M5 + 35 * 60_000;
  const data = pair(start);
  assert.equal(pickEurgbpQuote(er, data, cutoff).source, 'LIVE');
  assert.equal(pickEurgbpQuote(er, data, cutoff + 1), er);
  assert.equal(pickEurgbpQuote(er, data, start - 1), er);
});

test('Cache rỗng hoặc thiếu một trong hai mã thì giữ nguyên ER-API', () => {
  const { EURUSD, GBPUSD } = pair(start).candles;
  for (const data of [null, cache([], []), { at: now, candles: {} },
    { at: now, candles: { EURUSD } }, { at: now, candles: { GBPUSD } }]) {
    assert.equal(pickEurgbpQuote(er, data, now), er);
  }
});

test('Close lỗi ở t chung mới nhất không được lùi về nến cũ, kể cả khi tỷ số trông hợp lệ', () => {
  for (const [a, b] of [[NaN, 1], [1, NaN], [Infinity, 1], [1, Infinity], [0, 1], [1, 0],
    [-1, 1], [1, -1], [-1, -1], [1, Number.MIN_VALUE], [0.000001, 1]]) {
    const data = cache([bar(start - M5, 1.1), bar(start, a)], [bar(start - M5, 1.25), bar(start, b)]);
    assert.equal(pickEurgbpQuote(er, data, now), er);
  }
});

test('LIVE nhận nến đang chạy, shadow chỉ thấy 60 nến đã đóng', async () => {
  const series = (c: number) => Array.from({ length: 60 }, (_, i) => bar(start - (60 - i) * M5, c));
  const data = cache([...series(1.1), bar(start, 1.11349)], [...series(1.25), bar(start, 1.2897)]);
  assert.equal(pickEurgbpQuote(er, data, now).price, 0.86337);
  const shadow = createM5Shadow(async rows => rows, () => now);
  const view = await shadow.observe({}, 1, () => data, () => ({
    dirLive: null, scoreLive: null, baseLive: null, histLenLive: 0, histSpanSecLive: null,
    minSinceTdSeed: null, macroScore: null, macroCoverage: 0,
  }));
  const status = view.find(s => s.symbol === 'EURGBP')!;
  assert.equal(status.warmup, 60);
  assert.equal(status.closedAt, start);
  assert.equal(status.row?.lastClose, 1.1 / 1.25);
});

test('fetchForexQuotes chỉ thay EURGBP, giữ 9 mã khác và không gọi thêm TwelveData', async t => {
  t.mock.method(Date, 'now', () => now);
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  let cached: string | null = null;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => key === 'nexuspilot-td-candles-v1' ? cached : null,
  } });
  const url = 'https://open.er-api.com/v6/latest/USD';
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    calls.push(input);
    return Response.json({ time_last_update_unix: start / 1000, rates: { EUR: 0.91, GBP: 0.78, JPY: 158, AUD: 1.5, NZD: 1.6, CAD: 1.4, CHF: 0.88 } });
  });
  const daily = await fetchForexQuotes();
  assert.equal(daily.length, 10);
  assert.deepEqual(daily[9], { ...er, sourceAt: start, receivedAt: now });
  cached = JSON.stringify(pair(start));
  const live = await fetchForexQuotes();
  assert.deepEqual(live.slice(0, 9), daily.slice(0, 9));
  assert.deepEqual(live[9], pickEurgbpQuote(er, pair(start), now));
  cached = JSON.stringify(pair(start - 8 * M5));
  assert.deepEqual(await fetchForexQuotes(), daily);
  assert.deepEqual(calls, [url, url, url]);
});
