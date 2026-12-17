import test from 'node:test';
import assert from 'node:assert/strict';
import { buildObservation, createPublisher, feedConfig, setFeedConfig } from '../src/lib/signalFeed.ts';
import { validSignal } from '../api-server/handlers/signals.js';

const start = Date.parse('2026-12-17T04:00:00Z');
const config = { writeKey: 'w'.repeat(32), costs: { XAUUSD: 0.2, XAGUSD: null } };
const sample = (at = start, changes = {}) => ({
  quote: { symbol: 'XAUUSD', price: 2000, updatedAt: at, sourceName: 'Gold-API', source: 'LIVE' },
  signal: {
    id: 'sig-XAUUSD-123', symbol: 'XAUUSD', engine: 'TREND', direction: 'BUY',
    baseScore: 60, macroAdj: 5, entryPrice: 2000, stopLoss: 1997, tp1: 2005,
    tp2: 2006, tp3: 2009, atrAtEntry: 2, suggestedLot: 12, ...changes,
  },
  raw: { ema20: 1999, roc10: 0.4, historyReady: true },
});
function harness() {
  let now = start;
  const rows = [];
  const pump = createPublisher(async row => { rows.push(row); }, () => now, () => config);
  return { rows, pump, advance(ms) { now += ms; } };
}

test('Reference quote, fixed plan, macro score and configured Exness cost only', () => {
  const a = sample();
  a.quote.price += 0.5;
  const p = buildObservation('XAUUSD', a, 0.2, start);
  assert.equal(p.basis, 'tick-poll');
  assert.equal(p.cadenceSec, 20);
  assert.equal(p.quoteAt, start);
  assert.equal(p.finalScore, 65);
  assert.equal(p.rrPlanned, 5/3);
  assert.equal(p.rrLive, 4.5/3.5);
  assert.equal(p.rrNet, 4.3/3.7);
  assert.equal(p.status, 'BLOCKED');
  assert.deepEqual(p.blockedReasons, ['RR_LOW']);
  assert.ok(!('suggestedLot' in p));
  assert.ok(validSignal({ ...p, revision: start }));
});

test('SELL silver uses its own levels, unknown fee is null, explicit zero is valid', () => {
  const a = sample(start, { id: 'sig-XAGUSD-90', symbol: 'XAGUSD', direction: 'SELL',
    entryPrice: 40, stopLoss: 43, tp1: 35, tp2: 34, tp3: 31 });
  Object.assign(a.quote, { price: 40, symbol: 'XAGUSD' });
  const p = buildObservation('XAGUSD', a, null, start);
  assert.equal(p.rrNet, null);
  assert.equal(p.status, 'ACTIVE');
  assert.equal(buildObservation('XAGUSD', a, 0, start).rrNet, 5/3);
  assert.ok(validSignal({ ...p, revision: start }));
});

test('Threshold, HIGH, FOMO and invalid live RR all remain visible', () => {
  const a = sample(start, { isHeadsUp: true, macroAdj: 4 });
  a.quote.price = 2006;
  const p = buildObservation('XAUUSD', a, 0.1, start);
  assert.deepEqual(p.blockedReasons, ['SCORE_LOW','NEWS_HIGH','FOMO','INVALID_PLAN']);
  assert.equal(p.rrLive, null);
  assert.equal(p.rrNet, null);
  assert.ok(validSignal({ ...p, revision: start }));
});

test('Never keep stale, wrong symbol, warmup, missing or non-live quotes active', () => {
  for (const diff of [{ updatedAt: start - 60000 }, { updatedAt: NaN }, { updatedAt: start + 1 },
    { source: 'DAILY' }, { source: 'SIM' }, { symbol: 'EURUSD' }, { sourceName: 'TwelveData' }]) {
    const a = sample();
    Object.assign(a.quote, diff);
    assert.equal(buildObservation('XAUUSD', a, null, start).status, 'NO_DATA');
  }
  const a = sample();
  a.raw.historyReady = false;
  assert.equal(buildObservation('XAUUSD', a, null, start).status, 'NO_DATA');
  assert.equal(buildObservation('XAUUSD', undefined, null, start).entry, null);
});

test('Closed weekend / FLAT invalidate the old plan even when the engine gave levels', () => {
  for (const [at, state] of [[start, 'FLAT'], [start+2*86400000, 'CLOSED']]) {
    const p = buildObservation('XAUUSD', sample(at, { direction: 'FLAT' }), null, at);
    assert.equal(p.status, state);
    assert.equal(p.marketClosed, state === 'CLOSED');
    assert.equal(p.tp1, null);
    assert.ok(validSignal({ ...p, revision: at }));
  }
});

test('Material immediately, price-only via 20s heartbeat, two metals only, independent expiry', async () => {
  const h = harness();
  const a = sample();
  await h.pump({ XAUUSD: a, EURUSD: a });
  assert.deepEqual(h.rows.map(x => x.symbol), ['XAUUSD', 'XAGUSD']);
  assert.equal(h.rows[1].status, 'NO_DATA');
  h.advance(1000);
  a.quote.price += 0.01;
  await h.pump();
  assert.equal(h.rows.length, 2);
  h.advance(19000);
  await h.pump();
  assert.equal(h.rows.length, 4);
  assert.equal(h.rows[2].price, 2000.01);
  assert.equal(h.rows[2].expiresAt, start + 60000);
  a.signal.macroAdj++;
  await h.pump();
  assert.equal(h.rows.length, 5);
  assert.ok(h.rows[4].revision > h.rows[2].revision);
  h.advance(40000);
  await h.pump();
  assert.equal(h.rows[5].status, 'NO_DATA');
});

test('Lost ACK retries same body, newer FLAT supersedes it, repeated FLAT IDs collapse', async () => {
  const sent = [];
  let now = start;
  const pump = createPublisher(async row => {
    if (row.symbol === 'XAUUSD') {
      sent.push(row);
      if (sent.length <= 2) throw new Error('timeout');
    }
  }, () => now, () => config);
  await pump({ XAUUSD: sample() });
  now++;
  await pump();
  assert.deepEqual(sent[0], sent[1]);
  await pump({ XAUUSD: sample(start, { direction: 'FLAT' }) });
  await pump({ XAUUSD: sample(start, { direction: 'FLAT', id: 'sig-XAUUSD-321' }) });
  assert.equal(sent.length, 3);
  assert.equal(sent[2].status, 'FLAT');
});

test('Serialize in-flight writes per symbol, never lose a clear during a delayed ACK', async () => {
  let release;
  const wait = new Promise<void>(r => { release = r; });
  const sent = [];
  const pump = createPublisher(async p => {
    if (p.symbol === 'XAUUSD') { sent.push(p); await wait; }
  }, () => start, () => config);
  const a = pump({ XAUUSD: sample() });
  await pump({});
  assert.equal(sent.length, 1);
  release();
  await a;
  assert.deepEqual(sent.map(x => x.status), ['ACTIVE', 'NO_DATA']);
});

test('No configured write key, no network. Errors never echo key or raw response', async () => {
  let cfg = null;
  let calls = 0;
  const messages = [];
  const pump = createPublisher(async () => { calls++; throw new Error(config.writeKey); },
    () => start, () => cfg, s => messages.push(s));
  await pump({ XAUUSD: sample() });
  assert.equal(calls, 0);
  cfg = config;
  await pump();
  assert.equal(calls, 2);
  assert.ok(!JSON.stringify(messages).includes(config.writeKey));
});

test('Only manual local configuration enables publishing and can be cleared', t => {
  const values = new Map();
  for (const [k, v] of Object.entries({
    window: new EventTarget(), localStorage: { setItem: (k,v) => values.set(k,v),
      getItem: k => values.get(k), removeItem: k => values.delete(k) },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true });
    t.after(() => prior ? Object.defineProperty(globalThis, k, prior) : Reflect.deleteProperty(globalThis, k));
  }
  assert.equal(feedConfig(), null);
  assert.throws(() => setFeedConfig({ ...config, writeKey: 'short' }));
  setFeedConfig(config);
  assert.deepEqual(feedConfig(), config);
  setFeedConfig(null);
  assert.equal(values.size, 0);
});
