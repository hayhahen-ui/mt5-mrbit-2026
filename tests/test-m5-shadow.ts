import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { db, request, SHADOW_STORE, transaction } from '../src/lib/idb.ts';
import { createM5Shadow, deriveEURGBP, M5, MIN_TICKS, persistM5, wilder14 } from '../src/lib/m5Shadow.ts';
import type { Comparison, ShadowRow } from '../src/lib/m5Shadow.ts';
import { getTdCache, mergeTdCandles } from '../src/lib/tdStore.ts';
import { tdCandles, TD_LIST, type TdCandle } from '../src/lib/twelvedata.ts';
import { recordPricePoints, seedPoints } from '../src/lib/priceHistory.ts';
import { PriceHistory, rsi } from '../src/lib/signalEngine.ts';
import type { Quote } from '../src/types.ts';

const end = Date.UTC(2026, 11, 10, 13);
const compare = (): Comparison => ({
  histLenLive: 96, histSpanSecLive: 28500, minSinceTdSeed: 0, dirLive: 'SELL',
  scoreLive: 68, baseLive: 68, macroCoverage: 0, macroScore: null,
});
const bars = (n = 60, to = end, fn = (i: number) => 100 + i) =>
  Array.from({ length: n }, (_, i) => {
    const c = fn(i);
    return { t: to - (n - i) * M5, o: c, h: c + 0.1, l: c - 0.1, c };
  });
const cache = (candles: Record<string, TdCandle[]>, at = end) => () => ({
  at, candles, utcAsOf: Object.fromEntries(Object.keys(candles).map(s => [s, at])),
});
const echo = async (rows: ShadowRow[]) => rows;
const quote = (updatedAt: number, price = 160, symbol = 'XAUUSD'): Quote =>
  ({ symbol, price, updatedAt, change24h: 0, source: 'LIVE', sourceName: 'Gold-API' });
async function sample(sym = 'XAUUSD', to = end, data = bars(60, to), context = compare) {
  const rows = await createM5Shadow(echo, () => to).observe({}, 1, cache({ [sym]: data }, to), context);
  return rows.find(s => s.symbol === sym)!.row!;
}
const stored = (): Promise<ShadowRow[]> => transaction([SHADOW_STORE], 'readonly',
  tx => request(tx.objectStore(SHADOW_STORE).getAll()));
const reset = () => transaction([SHADOW_STORE], 'readwrite', tx => request(tx.objectStore(SHADOW_STORE).clear()));

test('v2 → v3 giữ nguyên kho khác và khóa log theo thời gian + mã', async () => {
  const old = indexedDB.open('nexuspilot-v1', 2);
  old.onupgradeneeded = () => {
    for (const name of ['kaizen', 'neural', 'neuralArchive']) {
      old.result.createObjectStore(name, { keyPath: 'id' }).put({ id: 'safe' });
    }
  };
  (await request(old)).close();
  const upgraded = await db();
  assert.equal(upgraded.version, 4);
  assert.deepEqual(upgraded.transaction(SHADOW_STORE).objectStore(SHADOW_STORE).keyPath, ['candleT', 'symbol']);
  for (const name of ['kaizen', 'neural', 'neuralArchive'])
    assert.deepEqual(await request(upgraded.transaction(name).objectStore(name).get('safe')), { id: 'safe' });
});

test('TD yêu cầu UTC qua hai biên DST Sydney, heatmap dùng đúng t, cache thay được nến tạm', async t => {
  const keys = new Map([['nexuspilot-twelvedata-v1', 'test-key']]);
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => keys.get(k) ?? null, setItem: (k: string, v: string) => keys.set(k, v),
  } });
  t.after(() => { if (old) Object.defineProperty(globalThis, 'localStorage', old); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  const dates = ['2026-04-04 15:55:00', '2026-04-04 16:00:00', '2026-10-03 15:55:00', '2026-10-03 16:00:00'];
  t.mock.method(globalThis, 'fetch', async (_: string, req: RequestInit) => {
    const { params } = JSON.parse(String(req.body));
    assert.equal(params.timezone, 'UTC');
    assert.equal(params.interval, '5min');
    return Response.json({ values: dates.map(datetime => ({ datetime, open: 1, high: 2, low: 1, close: 1 })) });
  });
  const data = await tdCandles('EURUSD');
  const times = [Date.UTC(2026,3,4,16), Date.UTC(2026,9,3,16)].flatMap(t => [t - M5, t]);
  assert.deepEqual(data.map(c => c.t), times);
  t.mock.method(Date, 'now', () => times[3] + M5);
  recordPricePoints('EURUSD', data.map(c => ({ t: c.t, p: c.c })));
  assert.deepEqual(seedPoints('EURUSD').map(p => p.t), times.slice(-2));
  keys.set('nexuspilot-td-candles-v1', JSON.stringify({ candles: { EURUSD: bars() } }));
  mergeTdCandles('EURUSD', data, 288, times[3]);
  assert.equal(getTdCache()!.candles.EURUSD.length, 4);
  mergeTdCandles('EURUSD', [{ ...data[3], c: 2 }]);
  assert.equal(getTdCache()!.candles.EURUSD[3].c, 2);
  const before = [...keys];
  t.mock.method(globalThis.localStorage, 'setItem', () => { throw new DOMException('full', 'QuotaExceededError'); });
  mergeTdCandles('EURUSD', data);
  assert.deepEqual([...keys], before);
});

test('t+300000, 60 nến, không lấy nến đang chạy, không tính lại theo phút', async () => {
  let now = end - 1, reads = 0, scores = 0;
  const app = createM5Shadow(echo, () => now);
  const read = () => { reads++; return cache({ XAUUSD: bars(61, end + M5) })(); };
  const inspect = async () => (await app.observe({}, 1, read, () => {
    scores++; return compare();
  })).find(s => s.symbol === 'XAUUSD')!;
  const early = await inspect();
  assert.equal(early.warmup, 59);
  assert.equal(early.row, undefined);
  now++;
  assert.equal((await inspect()).row!.lastClose, 159);
  now += 60_000;
  await inspect();
  assert.equal(reads, 2);
  assert.equal(scores, 1);
  now = end + M5;
  const stale = await inspect();
  assert.equal(stale.stale, true);
  assert.equal(stale.row, undefined); // nến tạm trong cache không tự chốt
});

test('Không ghép qua lỗ hổng, không đọc cache cũ thiếu mốc UTC, đủ 12 mã', async () => {
  const data = bars(70).filter((_, i) => i !== 55);
  const app = createM5Shadow(echo, () => end);
  const list = await app.observe({}, 1, cache({ EURUSD: data }), compare);
  assert.equal(list.length, 12);
  assert.equal(list.find(s => s.symbol === 'EURUSD')!.warmup, 14);
  assert.ok(list.every(s => !s.row));
  const legacy = await app.observe({}, 2, () => ({ at: end, candles: { EURUSD: bars() } }), compare);
  assert.ok(legacy.every(s => s.missing && !s.row));
});

test('EURGBP chỉ ghép cùng timestamp, H/L xấp xỉ, không thêm mã TD', async () => {
  const eur = bars(), gbp = bars(60, end, () => 2);
  assert.equal(deriveEURGBP(eur, bars(60, end + 1)).length, 0);
  assert.equal(TD_LIST.length, 10);
  assert.ok(!TD_LIST.includes('EURGBP'));
  const list = await createM5Shadow(echo, () => end).observe({}, 1, cache({ EURUSD: eur, GBPUSD: gbp }), compare);
  const cross = list.find(s => s.symbol === 'EURGBP')!.row!;
  assert.equal(cross.hlApprox, true);
  assert.equal(cross.lastClose, 159 / 2);
  assert.equal(cross.src, 'EURUSD/GBPUSD');
});

test('XAG chỉ đếm mẫu Gold-API tươi khác timestamp, nến ít mẫu = missing, XAU không tick-agg', async () => {
  let now = end;
  const app = createM5Shadow(echo, () => now);
  async function tick(q?: Quote) {
    const list = await app.observe(q ? { XAGUSD: q, XAUUSD: quote(now) } : {}, 0, () => null, compare);
    assert.ok(list.find(s => s.symbol === 'XAUUSD')!.missing);
    return list.find(s => s.symbol === 'XAGUSD')!;
  }
  for (let i = 0; i < MIN_TICKS - 1; i++) {
    now = end + i * 20_000;
    const q = quote(now, 40, 'XAGUSD');
    await tick(q); await tick(q);
  }
  await tick({ ...quote(now + 1, 40, 'XAGUSD'), source: 'OFFLINE' });
  now = end + M5;
  const sparse = await tick();
  assert.equal(sparse.n, MIN_TICKS - 1);
  assert.ok(sparse.missing && !sparse.row);
  for (let k = 1; k <= 60; k++) {
    for (let i = 0; i < MIN_TICKS; i++) {
      now = end + k * M5 + i * 20_000;
      await tick(quote(now, 40 + k / 100 + i / 1000, 'XAGUSD'));
    }
  }
  now = end + 61 * M5;
  const row = (await tick()).row!;
  assert.equal(row.n, MIN_TICKS);
  assert.equal(row.warmup, 60);
  assert.equal(row.hlApprox, true);
  assert.equal(row.feeUsd, 105);
  assert.equal(row.clv, 1);
});

test('Wilder cập nhật đệ quy, Cutler loại biến động đầu', () => {
  const data = [...Array.from({ length: 15 }, (_, i) => 100 + i), 101];
  assert.equal(rsi(data, 14), 50);
  assert.ok(Math.abs(wilder14(data) - 100 * 13 / 26) < 1e-10);
  data.push(102);
  assert.equal(rsi(data, 14), 50);
  assert.ok(Math.abs(wilder14(data) - 100 * 183 / 352) < 1e-10);
});

test('Cùng ROC, phiên và macro → cùng điểm dù RSI/CLV khác, làm tròn từng factor live', async () => {
  const a = await sample();
  const data = bars();
  data[57].c -= 3; data[57].l -= 3; data[59].h += 1;
  const b = await sample('XAUUSD', end, data);
  assert.equal(a.roc10, b.roc10);
  assert.notEqual(a.rsiC14, b.rsiC14);
  assert.notEqual(a.clv, b.clv);
  assert.equal(a.scoreShadow, b.scoreShadow);
  const c = await sample('EURUSD', end, bars(60, end, i => i === 59 ? 100.21 : 100));
  assert.equal(c.baseShadow, Math.round((13 + 12 + 5) / 45 * 100));
  assert.equal(c.verdictShadow, 'TRUNG_BINH');
});

test('Macro dùng hướng shadow, coverage ≥70%, điểm live giữ nguyên', async () => {
  const data = bars(60, end, i => 100 + i / 100);
  for (const [macroCoverage, macroScore, expected] of [[69, 60, 0], [70, 60, 5], [70, -60, -8]]) {
    const row = await sample('EURUSD', end, data, () => ({ ...compare(), macroCoverage, macroScore }));
    assert.equal(row.dirShadow, 'BUY');
    assert.equal(row.macroAdj, expected);
    assert.equal(row.scoreShadow, row.baseShadow + expected);
    assert.equal(row.scoreLive, 68);
  }
});

test('Cost/R XAU, JPY dùng giá thật, không bịa RR khi ATR bằng 0', async () => {
  const gold = await sample();
  assert.equal(gold.feeUsd, 41);
  assert.ok(Math.abs(gold.riskUsd1R - 150 * gold.atrAbs) < 1e-9);
  assert.equal(gold.costR, 41 / gold.riskUsd1R);
  assert.equal(gold.netRR, (5 / 3 - gold.costR!) / (1 + gold.costR!));
  const jpy = await sample('USDJPY', end, bars(60, end, i => 141 + i));
  assert.equal(jpy.feeUsd, 6);
  assert.equal(jpy.riskUsd1R, 1.5 * jpy.atrAbs / 0.01 * 5);
  const flat = await sample('EURUSD', end, bars(60, end, () => 1.12345));
  assert.equal(flat.dirShadow, 'FLAT');
  assert.equal(flat.costR, null);
  assert.equal(flat.netRR, null);
});

test('IDB dedup cả hai tab, giữ mới nhất theo candleT kể cả ghi ngược', async () => {
  await reset();
  const row = await sample();
  const next = await sample('XAUUSD', end + M5);
  const fx = await sample('EURUSD');
  await Promise.all([persistM5([row, next], {}, end, 3), persistM5([fx, { ...row, baseLive: 999 }], {}, end, 3)]);
  assert.equal((await stored()).length, 3);
  await persistM5([await sample('GBPUSD', end - M5)], {}, end, 3);
  assert.deepEqual((await stored()).map(r => [r.symbol, r.closedAt]), [['EURUSD', end], ['XAUUSD', end], ['XAUUSD', end + M5]]);
  assert.equal((await stored())[1].baseLive, 68);
});

test('Pending cũ chờ TD sau reload, không dùng tick, chấm đúng nến và giữ mốc đã chốt', async () => {
  await reset();
  const { markSrc, markCandleT, ...old } = await sample('EURUSD');
  await transaction([SHADOW_STORE], 'readwrite', async tx => {
    const store = tx.objectStore(SHADOW_STORE);
    await request(store.add(old));
    await request(store.add({ ...old, symbol: 'XAUUSD', markR15: 7, markedAt15: end, due: end + 6 * M5 }));
    await request(store.add({ ...old, symbol: 'GBPUSD', missed15: true, due: end + 6 * M5 }));
  });
  let now = end + 3 * M5;
  const app = createM5Shadow(persistM5, () => now);
  await app.observe({ EURUSD: quote(now, 1, 'EURUSD') }, 0, () => null, compare);
  const [waiting] = await stored();
  assert.ok(!waiting.missed15 && waiting.markR15 === null && waiting.due === now);
  now = end + 9 * M5;
  const data = bars(9, now, i => 160 + i);
  await app.observe({}, 1, cache({ EURUSD: data, XAUUSD: data, GBPUSD: data }, now), compare);
  const [fx, gbp, gold] = await stored();
  assert.equal(fx.markR15, 3 / (1.5 * old.atrAbs));
  assert.equal(fx.markR30, 6 / (1.5 * old.atrAbs));
  assert.deepEqual([fx.markSrc, fx.markCandleT, fx.due], ['candle', end + 5 * M5, undefined]);
  assert.deepEqual([fx.markedAt, fx.markedAt15, fx.markedAt30], [now, now, now]);
  assert.ok(gbp.missed15 && gbp.markR15 === null && gbp.markR30 === fx.markR30);
  assert.deepEqual([gold.markR15, gold.markedAt15, gold.markR30], [7, end, fx.markR30]);
});

test('Backfill đủ lô, không nhìn trước, không gán live/macro quá khứ, dedup khi đọc lại', async () => {
  await reset();
  let now = end + 6 * M5;
  const data = bars(66, now);
  const read = cache({ EURUSD: data, GBPUSD: bars(66, now, () => 2) }, now);
  const app = createM5Shadow(persistM5, () => now);
  const live = () => ({ ...compare(), macroCoverage: 100, macroScore: 80 });
  const view = await app.observe({}, 1, read, live);
  const all = await stored();
  assert.equal(all.length, 3 * 7);
  const fx = all.filter(r => r.symbol === 'EURUSD');
  assert.deepEqual(fx.map(r => r.warmup), [60, 61, 62, 63, 64, 65, 66]);
  const first = fx[0], expected = await sample('EURUSD');
  assert.deepEqual([first.lastClose, first.ema20, first.rsiW14, first.atrAbs],
    [159, expected.ema20, expected.rsiW14, expected.atrAbs]);
  assert.deepEqual([first.observedAt, first.freshSec, first.dirLive, first.scoreLive, first.baseLive,
    first.histLenLive, first.histSpanSecLive, first.minSinceTdSeed, first.macroScore, first.macroCoverage, first.macroAdj],
    [now, 1800, null, null, null, 0, null, null, null, 0, 0]);
  assert.equal(first.markR30, 6 / (1.5 * first.atrAbs));
  const cross = all.find(r => r.symbol === 'EURGBP')!;
  assert.equal(cross.markR15, 1.5 / (1.5 * cross.atrAbs));
  const flat = all.find(r => r.symbol === 'GBPUSD')!;
  assert.ok(flat.missed15 && flat.missed30 && flat.due === undefined);
  assert.deepEqual(view.find(s => s.symbol === 'EURUSD')?.row, fx[6]);
  assert.equal(fx[6].macroAdj, Math.round(80 / 12));
  now += 1000;
  await createM5Shadow(persistM5, () => now).observe({}, 2, read, compare);
  assert.deepEqual(await stored(), all);
});

test('Lô dài giới hạn 288 nến mới nhất mỗi mã, kể cả nến trên panel', async () => {
  await reset();
  await createM5Shadow(persistM5, () => end).observe({}, 1, cache({ USDJPY: bars(350) }), compare);
  const all = await stored();
  assert.equal(all.length, 288);
  assert.deepEqual([all[0].candleT, all[287].closedAt, all[287].warmup], [end - 288 * M5, end, 288]);
});

test('Backfill cả đoạn trước lỗ hổng, không ghép qua khoảng trống hoặc đưa bản cũ lên panel', async () => {
  await reset();
  const data = bars(121).filter((_, i) => i !== 60);
  const app = createM5Shadow(persistM5, () => end + M5);
  const view = await app.observe({}, 1, cache({ EURUSD: data }), compare);
  assert.deepEqual((await stored()).map(r => [r.closedAt, r.warmup, r.scoreLive]),
    [[end - 61 * M5, 60, null], [end, 60, null]]);
  const fx = view.find(s => s.symbol === 'EURUSD')!;
  assert.ok(fx.stale && !fx.row);
});

test('Lỗi IDB không thay đổi store khác, cùng sự kiện có thể thử lại', async () => {
  const log = await stored();
  let tries = 0;
  const failed = createM5Shadow(async rows => {
    if (!tries++) throw new DOMException('quota', 'QuotaExceededError');
    return rows;
  }, () => end);
  const retry = () => failed.observe({}, 1, cache({ EURUSD: bars() }), compare);
  await assert.rejects(retry(), { name: 'QuotaExceededError' });
  assert.ok((await retry()).find(s => s.symbol === 'EURUSD')?.row);
  await assert.rejects(transaction([SHADOW_STORE], 'readwrite', async tx => {
    await request(tx.objectStore(SHADOW_STORE).clear());
    throw new Error('abort');
  }), /abort/);
  assert.deepEqual(await stored(), log);
  assert.deepEqual(await transaction(['neural'], 'readonly', tx => request(tx.objectStore('neural').get('safe'))), { id: 'safe' });
});

test('Span live theo timestamp thật sau seed, bỏ giá trùng và trim đúng 120', t => {
  const h = new PriceHistory();
  const data = bars(120);
  h.seed('EURUSD', data.map(b => b.c), data.map(b => b.t));
  h.push('EURUSD', data[119].c);
  assert.equal(h.spanSec('EURUSD'), 119 * M5 / 1000);
  t.mock.method(Date, 'now', () => end + 20000);
  h.push('EURUSD', 500);
  assert.equal(h.spanSec('EURUSD'), 119 * M5 / 1000 + 20);
});

test('SELL dùng nến chứa đích chỉ khi thiếu nến chính và nến thay thế đã đóng', async () => {
  await reset();
  const row = await sample('XAUUSD', end, bars(60, end, i => 200 - i));
  assert.equal(row.dirShadow, 'SELL');
  await persistM5([row], {}, end, 100);
  const target = end + 3 * M5;
  let now = target + M5 - 1;
  const app = createM5Shadow(persistM5, () => now);
  const gold = bars(1, target + M5, () => 140);
  await app.observe({ XAUUSD: quote(now) }, 1, cache({ XAUUSD: gold }, now), compare);
  assert.equal((await stored())[0].markR15, null);
  now++;
  await app.observe({}, 2, cache({ XAUUSD: gold }, now), compare);
  const [done] = await stored();
  assert.equal(done.markR15, 1 / (1.5 * row.atrAbs));
  assert.deepEqual([done.markCandleT, done.markedAt15, done.due], [target, now, end + 6 * M5]);
});

test('Không chia cho 0 khi riêng ATR hoặc riskUsd1R bằng 0', async () => {
  await reset();
  const fx = await sample('EURUSD');
  await persistM5([{ ...fx, atrAbs: 0 }, { ...fx, symbol: 'USDJPY', riskUsd1R: 0 }],
    { EURUSD: new Map([[end + 2 * M5, 160]]) }, end + 6 * M5, 100);
  for (const r of await stored()) assert.ok(r.missed15 && r.missed30 && r.markR15 === null && !r.due);
});

test('Thiếu +15 vẫn chấm +30, chỉ missed khi quá 24 giờ sau đích', async () => {
  await reset();
  const target = end + 3 * M5;
  await persistM5([await sample('EURUSD')], {}, end, 100);
  const until = target + 86_400_000;
  await persistM5([], { EURUSD: new Map([[end + 5 * M5, 160]]) }, until, 100);
  const [waiting] = await stored();
  assert.ok(!waiting.missed15 && waiting.due === target && waiting.markR30 !== null);
  await persistM5([], {}, until + 1, 100);
  const [expired] = await stored();
  assert.ok(expired.missed15 && !expired.missed30 && expired.due === undefined);
  assert.equal(expired.markR30, waiting.markR30);
});

test('XAG giữ 288 nến đóng, nạp lại sau reload và dùng giá bạc để chấm', async t => {
  await reset();
  assert.equal(MIN_TICKS, 4);
  const key = 'nexuspilot-xag-bars-v1';
  const data = new Map([[key, JSON.stringify(bars(288, end, () => 40).map(b => ({ ...b, n: 4 })))]]);
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v),
  } });
  t.after(() => { if (prev) Object.defineProperty(globalThis, 'localStorage', prev); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  let now = end;
  const app = createM5Shadow(echo, () => now);
  const initial = data.get(key);
  for (let i = 0; i < 4; i++) {
    now = end + i * 20_000;
    await app.observe({ XAGUSD: quote(now, 41 + i, 'XAGUSD') }, 0, () => null, compare);
  }
  assert.equal(data.get(key), initial);
  now = end + M5;
  await app.observe({}, 0, () => null, compare);
  const saved = JSON.parse(data.get(key)!);
  assert.equal(saved.length, 288);
  assert.deepEqual(saved[287], { t: end, o: 41, h: 44, l: 41, c: 44, n: 4 });
  const pending = { ...await sample('XAUUSD', end - 2 * M5), symbol: 'XAGUSD', lastClose: 43 };
  await persistM5([pending], {}, end - 2 * M5, 1000);
  const view = await createM5Shadow(persistM5, () => now).observe({}, 0, () => null, compare);
  const latest = view.find(s => s.symbol === 'XAGUSD')!.row!;
  assert.ok(latest.hlApprox && latest.n === 4 && latest.warmup === 288);
  const marked = (await stored()).find(r => r.closedAt === pending.closedAt)!;
  assert.equal(marked.markR15, 1 / (1.5 * pending.atrAbs));
  assert.equal(marked.markCandleT, end);
});

test('Bỏ lỡ trọn một nến XAG không tái sử dụng số tick hoặc điểm của nến trước', async () => {
  let now = end;
  const app = createM5Shadow(echo, () => now);
  for (let i = 0; i < MIN_TICKS; i++) {
    now = end + i * 20_000;
    await app.observe({ XAGUSD: quote(now, 40, 'XAGUSD') }, 0, () => null, compare);
  }
  now = end + 2 * M5;
  const gap = (await app.observe({}, 0, () => null, compare)).find(s => s.symbol === 'XAGUSD')!;
  assert.ok(gap.stale && gap.missing && !gap.row);
  assert.equal(gap.n, 0);
});
