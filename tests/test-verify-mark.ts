import test from 'node:test';
import assert from 'node:assert/strict';
import { createVerifyStore, VERIFY_KEY, verifyCsv, verifyStats } from '../src/lib/verifyStore.ts';
import { fetchGoldQuote } from '../src/lib/marketData.ts';
import type { Quote } from '../src/types.ts';

const MIN = 60_000;
const start = Date.UTC(2026, 0, 1);
function signal(points = 65, direction: 'BUY' | 'SELL' = 'BUY') {
  return { id: 's1', symbol: 'XAUUSD', engine: 'TREND' as const, direction, entryPrice: 100,
    stopLoss: direction === 'BUY' ? 98 : 102, tp1: direction === 'BUY' ? 104 : 96, isHeadsUp: false,
    scoreBreakdown: [{ id: 'f', label: 'f', points, maxPoints: 100, passed: true, detail: '' }] };
}
function quote(ts: number, price: number, symbol = 'XAUUSD'): Quote {
  return { symbol, price, updatedAt: ts, source: 'LIVE', sourceName: 'fixture', change24h: 0 };
}
function fixture(limit = 5000) {
  let now = start;
  const memory = new Map<string, string>();
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); } };
  const open = () => createVerifyStore(storage, () => now, limit);
  const store = open();
  const at = (min: number) => { now = start + Math.round(min * MIN); return now; };
  const poll = (min: number, price?: number, sourceMinute = min, symbol = 'XAUUSD') => {
    at(min);
    store.verifyOnQuote(price === undefined ? {} : { [symbol]: quote(start + sourceMinute * MIN, price, symbol) });
  };
  return { store, open, storage, at, poll, row: () => store.snapshot().records[0] };
}

for (const direction of ['BUY', 'SELL'] as const) {
  test(`${direction}: two signed marks use closest source timestamp and fixed initial risk`, () => {
    const f = fixture();
    f.store.recordVerify(signal(65, direction));
    f.poll(14, 102);
    f.poll(16, 99, 15.25);
    f.poll(17, 103);
    assert.equal(f.row().markR15, null); // The inclusive window is still open.
    f.poll(17.01);
    f.poll(30.5, 102, 30);
    f.poll(32.01);
    assert.equal(f.row().markR15, direction === 'BUY' ? -0.5 : 0.5);
    assert.equal(f.row().markR30, direction === 'BUY' ? 1 : -1);
  });
}

test('inclusive two-minute boundary and earlier sample on an equal-distance tie', () => {
  const f = fixture();
  f.store.recordVerify(signal());
  f.poll(13, 99);
  f.poll(17, 103);
  f.poll(32, 102);
  f.poll(32.01);
  assert.equal(f.row().markR15, -0.5);
  assert.equal(f.row().markR30, 1);
});

test('out-of-window prices stay missed; missed background is counted only at its target', () => {
  const f = fixture();
  f.store.recordVerify(signal());
  f.poll(12.99, 99);
  f.poll(17.01, 102);
  f.at(180);
  f.store.verifyOnQuote({}, ts => ts === start + 30 * MIN);
  const r = f.row();
  assert.equal(r.markR15, null);
  assert.equal(r.markR30, null);
  assert.deepEqual(r.flags.sort(), ['missed_15m', 'missed_background_30m', 'unsettled_30m']);
  const stats = verifyStats([r]);
  assert.deepEqual([stats.pending, stats.graded, stats.missedMarks, stats.missedBackground], [0, 1, 1, 1]);
});

test('reject stale, simulated, daily, offline, missing/future timestamps and crossed symbols', () => {
  const f = fixture();
  f.store.recordVerify(signal());
  const ts = f.at(15);
  const q = quote(ts, 106);
  for (const source of ['SIM', 'OFFLINE', 'DAILY'] as const) f.store.verifyOnQuote({ XAUUSD: { ...q, source } });
  for (const updatedAt of [NaN, ts + 1, ts - 2 * MIN - 1]) f.store.verifyOnQuote({ XAUUSD: { ...q, updatedAt } });
  f.store.verifyOnQuote({ XAUUSD: { ...q, symbol: 'XAGUSD' }, XAGUSD: quote(ts, 98, 'XAGUSD') });
  f.poll(33);
  assert.equal(f.row().markR15, null);
  assert.equal(f.row().settledR, null);
});

test('score threshold, normalized score, news flag, metals only and valid risk', () => {
  const f = fixture();
  for (const s of [signal(64), { ...signal(), symbol: 'EURUSD' }, { ...signal(), direction: 'FLAT' as const },
    { ...signal(), stopLoss: 100 }, { ...signal(), scoreBreakdown: [] }]) assert.equal(f.store.recordVerify(s), false);
  assert.equal(f.store.recordVerify({ ...signal(), isHeadsUp: true }), true);
  const silver = { ...signal(36), id: 'silver', symbol: 'XAGUSD' };
  silver.scoreBreakdown[0].maxPoints = 45;
  f.store.recordVerify(silver);
  assert.deepEqual(f.store.snapshot().records.map(r => [r.symbol, r.score, r.blockedNews]),
    [['XAUUSD', 65, true], ['XAGUSD', 80, false]]);
});

test('dedup persisted signal ID and setup key across reload; allow new ID at four hours', () => {
  const f = fixture();
  f.store.recordVerify(signal());
  const reload = f.open();
  f.at(240 - 1 / MIN);
  assert.equal(reload.recordVerify({ ...signal(), id: 'reload' }), false);
  f.at(240);
  assert.equal(reload.recordVerify({ ...signal(), stopLoss: 97 }), false);
  assert.equal(reload.recordVerify({ ...signal(), id: 'reload' }), true);
  assert.equal(f.store.snapshot().records.length, 2);
});

for (const side of ['BUY', 'SELL'] as const) {
  for (const first of ['SL', 'TP1'] as const) {
    test(`${side}: first observed ${first} uses barrier price including overshoot`, () => {
      const f = fixture();
      const s = signal(80, side);
      f.store.recordVerify(s);
      const sign = side === 'BUY' ? 1 : -1;
      const stop = s.stopLoss - sign, take = s.tp1 + sign;
      f.poll(1, first === 'SL' ? stop : take);
      f.poll(2, first === 'SL' ? take : stop);
      f.poll(35);
      assert.equal(f.row().settledR, first === 'SL' ? -1 : 2);
      assert.equal(f.row().settledAt, start + MIN);
    });
  }
}

test('settlement includes zero and 30 minutes but excludes observations outside', () => {
  for (const [minute, result] of [[0, 2], [30, 2], [30.01, null]] as const) {
    const f = fixture();
    f.poll(-0.1, 97);
    if (minute === 0) f.poll(0, 106); // hook receives the quote before recording the signal
    f.at(0);
    f.store.recordVerify(signal());
    f.poll(minute, 106);
    f.poll(33);
    assert.equal(f.row().settledR, result);
    assert.equal(f.row().flags.includes('unsettled_30m'), result === null);
  }
});

test('samples survive reload and a long freeze; ordered source time wins over arrival order', () => {
  const f = fixture();
  f.store.recordVerify(signal());
  f.poll(12, 97);
  f.poll(12.5, 106, 11);
  f.poll(15, 101);
  f.at(180);
  f.open().verifyOnQuote({});
  assert.equal(f.row().settledR, 2);
  assert.equal(f.row().markR15, 0.5);
  assert.equal(f.row().markR30, null);
});

test('5000 pending rows survive overflow; rotate oldest completed row and preserve all pending', () => {
  const f = fixture();
  f.store.recordVerify(signal());
  const db = JSON.parse(f.storage.getItem(VERIFY_KEY)!);
  db.records = Array.from({ length: 5000 }, (_, i) => ({ ...db.records[0], signalId: 'id-' + i, setupKey: 'key-' + i, ts: start + i }));
  f.storage.setItem(VERIFY_KEY, JSON.stringify(db));
  assert.equal(f.store.snapshot().full, true);
  assert.equal(f.store.recordVerify(signal(80)), false);
  assert.equal(f.store.snapshot().records.length, 5000);
  for (const i of [4, 15]) Object.assign(db.records[i], { markR15: 0, markR30: 0, flags: ['unsettled_30m'] });
  f.storage.setItem(VERIFY_KEY, JSON.stringify(db));
  assert.equal(f.store.recordVerify(signal(80)), true);
  const { records, full } = f.store.snapshot();
  assert.equal(full, false);
  assert.deepEqual(records.map(r => r.signalId), [...db.records.filter((r: {signalId: string}) => r.signalId !== 'id-4')
    .map((r: {signalId: string}) => r.signalId), 's1']);
});

test('30m win rates exclude missing, include zero, group by metal and score; CSV retains all rows', () => {
  const f = fixture();
  f.store.recordVerify(signal());
  const r = f.row();
  const rows = [{ ...r, markR30: 2 }, { ...r, markR30: 0 }, { ...r, markR30: null },
    { ...r, score: 80, symbol: 'XAGUSD' as const, markR30: -1 }];
  assert.deepEqual(verifyStats(rows).groups.map(g => [g.wins, g.total]), [[1, 2], [0, 0], [0, 0], [0, 1]]);
  const csv = verifyCsv(rows).split('\r\n');
  assert.equal(csv.length, 5);
  assert.ok(csv[0].includes('markR15,markR30,settledR'));
  assert.ok(csv[2].includes('"0"'));
});

test('metal adapter preserves provider time and never gives an undated price the fetch time', async t => {
  const iso = '2026-01-01T00:00:00Z';
  let data: { price: number; updatedAt?: string } = { price: 100, updatedAt: iso };
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => data }));
  assert.equal((await fetchGoldQuote())?.updatedAt, Date.parse(iso));
  data = { price: 100 };
  assert.ok(Number.isNaN((await fetchGoldQuote())?.updatedAt));
});
