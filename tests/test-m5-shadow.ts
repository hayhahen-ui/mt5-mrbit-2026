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

test('Mark sau reload theo giờ đóng, bỏ tick sớm, không nội suy FX hoặc ghi đè mark', async () => {
  await reset();
  const row = await sample();
  await persistM5([row, await sample('EURUSD')], {}, end, 100);
  let now = end + 3 * M5;
  const app = createM5Shadow(persistM5, () => now);
  await app.observe({ XAUUSD: quote(now - 1), EURUSD: quote(now, 1, 'EURUSD') }, 0, () => null, compare);
  const [fx, early] = await stored();
  assert.ok(fx.missed15 && fx.markR15 === null);
  assert.equal(early.markR15, null);
  now += 20_000;
  await app.observe({ XAUUSD: quote(now) }, 0, () => null, compare);
  const marked = (await stored())[1];
  assert.equal(marked.markR15, 1 / (1.5 * row.atrAbs));
  assert.equal(marked.markedAt, now);
  now = end + 6 * M5 + 60_001;
  await persistM5([row], { XAUUSD: quote(now) }, now, 100);
  const final = (await stored())[1];
  assert.equal(final.markR15, marked.markR15);
  assert.ok(final.missed30 && final.markR30 === null && final.due === undefined);
  assert.ok((await stored())[0].missed30);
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

test('SELL +15/+30 dùng đúng mốc provider, từ chối nguồn giả hoặc tick tương lai', async () => {
  await reset();
  const row = await sample('XAUUSD', end, bars(60, end, i => 200 - i));
  assert.equal(row.dirShadow, 'SELL');
  await persistM5([row], {}, end, 100);
  const target = end + 3 * M5;
  for (const q of [quote(target + 1), { ...quote(target), sourceName: 'TwelveData' }, { ...quote(target), source: 'OFFLINE' as const }])
    await persistM5([], { XAUUSD: q }, target, 100);
  assert.equal((await stored())[0].markR15, null);
  await persistM5([], { XAUUSD: quote(target, 140) }, target + 10_000, 100);
  const later = end + 6 * M5 + 20_000;
  await persistM5([], { XAUUSD: quote(later, 142) }, later, 100);
  const [done] = await stored();
  assert.equal(done.markR15, 1 / (1.5 * row.atrAbs));
  assert.equal(done.markR30, -1 / (1.5 * row.atrAbs));
  assert.deepEqual([done.markedAt15, done.markedAt30], [target, later]);
  assert.ok(!done.missed15 && !done.missed30 && done.due === undefined);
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
