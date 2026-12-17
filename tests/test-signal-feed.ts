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
  a.raw.ema20 = 41;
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
  assert.equal(h.rows.length, 4, 'score changes cannot amend the frozen plan');
  a.signal.isHeadsUp = true;
  await h.pump();
  assert.equal(h.rows[4].finalScore, 65);
  assert.deepEqual(h.rows[4].blockedReasons, ['NEWS_HIGH']);
  assert.equal(h.rows.length, 5);
  assert.ok(h.rows[4].revision > h.rows[2].revision);
  h.advance(40000);
  await h.pump();
  assert.equal(h.rows[5].status, 'NO_DATA');
});

test('Lost ACK retries same body, same-bar FLAT cannot replace the frozen direction', async () => {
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
  assert.equal(sent[2].status, 'ACTIVE');
  assert.equal(sent[2].direction, 'BUY');
  assert.deepEqual(sent[2], sent[0]);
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

const silver = (at = start) => {
  const a = sample(at, { symbol: 'XAGUSD', direction: 'SELL', baseScore: 80,
    entryPrice: 40, stopLoss: 43, tp1: 35, tp2: 34, tp3: 31 });
  Object.assign(a.quote, { symbol: 'XAGUSD', price: 40 });
  a.raw.ema20 = 41;
  return a;
};

test('Two instruments share UTC boundaries but never a plan, including after mutation', async () => {
  const h = harness();
  const a = sample(), b = silver();
  await h.pump({ XAUUSD: a, XAGUSD: b });
  Object.assign(a.signal, { direction:'SELL', baseScore:90, engine:'SMC', entryPrice:3000,
    stopLoss:3003, tp1:2995, tp2:2994, tp3:2991, atrAtEntry:9 });
  a.raw.ema20++;
  a.quote.price = 2001.25;
  b.signal.direction = 'BUY';
  b.quote.price = 40.5;
  h.advance(20000);
  await h.pump();
  for (const [i, symbol] of ['XAUUSD','XAGUSD'].entries()) {
    const old = h.rows[i], p = h.rows[i+2];
    assert.equal(p.barTime, start);
    assert.equal(p.signalId, 'sig-'+symbol+'-'+start);
    for (const k of ['engine','baseScore','macroAdj','finalScore','ema20','atrProxy',
      'entry','sl','tp1','tp2','tp3','direction','rrPlanned']) assert.equal(p[k], old[k], k);
    assert.notEqual(p.rrLive, old.rrLive);
    assert.ok(validSignal(p));
  }
  assert.deepEqual(h.rows[2].blockedReasons, ['FOMO','RR_LOW']);
  assert.equal(h.rows[3].status, 'ACTIVE');
  assert.equal(h.rows[3].rrLive, 5.5/2.5);
});

test('First directional plan may be BLOCKED, later score cannot promote it', async () => {
  const h = harness();
  await h.pump({});
  await h.pump({XAUUSD:sample(start,{direction:'FLAT'})});
  await h.pump({XAUUSD:sample(start,{baseScore:59})});
  h.advance(20000);
  await h.pump({XAUUSD:sample(start+20000,{baseScore:90})});
  const rows = h.rows.filter(r=>r.symbol==='XAUUSD');
  assert.deepEqual(rows.map(r=>r.status), ['NO_DATA','FLAT','BLOCKED','BLOCKED']);
  assert.equal(rows.at(-1).finalScore, 64);
  assert.deepEqual(rows.at(-1).blockedReasons, ['SCORE_LOW']);
});

test('A new bar rejects the last tick from the old bar, then admits a new plan', async () => {
  const h = harness();
  h.advance(899999);
  await h.pump({XAUUSD:sample(start+899999)});
  h.advance(1);
  await h.pump();
  await h.pump({XAUUSD:sample(start+900000,{baseScore:80, entryPrice:2000.1})});
  const [a,b,c] = h.rows.filter(p=>p.symbol==='XAUUSD');
  assert.equal(a.barTime,start);
  assert.equal(b.status,'NO_DATA');
  assert.equal(c.signalId, 'sig-XAUUSD-'+(start+900000));
  assert.equal(c.finalScore,85);
  assert.equal(c.entry,2000.1);
  assert.ok(validSignal(c));
});

test('Reload and a missing quote do not reset frozen levels, score or original cost', async () => {
  const map = new Map(), rows = [];
  const storage = {getItem:k=>map.get(k),setItem:(k,v)=>map.set(k,v)};
  let at = start;
  const publisher = fee => createPublisher(async p=>rows.push(p),()=>at,
    ()=>({...config,costs:{...config.costs,XAUUSD:fee}}),undefined,storage);
  const one = publisher(0.2);
  await one({XAUUSD:sample(), XAGUSD:silver()});
  at += 1000;
  await one({});
  at += 1000;
  await publisher(9)({XAUUSD:sample(at,{baseScore:88,entryPrice:2000.5}), XAGUSD:silver(at)});
  assert.equal(rows[2].status,'NO_DATA');
  assert.equal(rows[4].entry,2000);
  assert.equal(rows[4].finalScore,65);
  assert.equal(rows[4].feeUsdPerOz,0.2);
  assert.equal(rows[5].entry,40);
  assert.ok(!JSON.stringify([...map]).includes(config.writeKey));
});

test('News and RR can block and release a frozen plan immediately', async () => {
  const h=harness();
  const a=sample();
  await h.pump({XAUUSD:a});
  for (const [price, news] of [[2000,true],[2000.6,false],[2000,false]]) {
    a.signal.isHeadsUp=news;
    a.quote.price=price;
    h.advance(1000);
    await h.pump();
  }
  const rows=h.rows.filter(r=>r.symbol==='XAUUSD');
  assert.deepEqual(rows.map(r=>r.status),['ACTIVE','BLOCKED','BLOCKED','ACTIVE']);
  assert.equal(rows[1].newsHigh,true);
  assert.deepEqual(rows[2].blockedReasons,['RR_LOW']);
  assert.ok(rows.every(validSignal));
});

test('Bad metal scale never locks the bar', async () => {
  const h=harness();
  const a=sample(), b=silver();
  a.quote.price=40;
  b.signal.tp3=4000;
  await h.pump({XAUUSD:a,XAGUSD:b});
  assert.ok(h.rows.every(r=>r.status==='NO_DATA'));
  await h.pump({XAUUSD:sample(),XAGUSD:silver()});
  assert.ok(h.rows.slice(2).every(r=>r.status==='ACTIVE'));
});
