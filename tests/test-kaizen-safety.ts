import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultBotConfig, sanitizeBotConfig, armBot, stopBot, isBotStopped, loadBotConfig, failPaperStorage, BOT_KEY, BOT_STOP_KEY, paperStorageFailed } from '../src/lib/botConfig.ts';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyPaperState, stepPaperBot, closePaperPositionManual, paperTradesCsv,
  startPaperBotExecutor, loadPaperState, savePaperState, BOT_PAPER_KEY, BOT_LEASE_KEY } from '../src/lib/paperBot.ts';
import * as guard from '../src/lib/quoteGuard.ts';
import { createPublisher } from '../src/lib/signalFeed.ts';

const now = Date.parse('2026-12-23T01:01:00Z');
const cfg = { ...defaultBotConfig(), enabled: true };
const quote = { symbol: 'XAGUSD', source: 'LIVE', sourceName: 'Gold-API', updatedAt: now, price: 40 };
const signal = { symbol: 'XAGUSD', direction: 'BUY', engine: 'TREND', entryPrice: 40, atrAtEntry: 1,
  stopLoss: 38.5, tp1: 42.5, tp2: 43, tp3: 44.5, baseScore: 65, macroAdj: 0 };
const feed = { quote, signal, warmupReady: true, raw: { ema20: 39, roc10: 1, historyReady: true } };
const feeds = { XAGUSD: feed };
const open = (settings = cfg, sample = feed) =>
  stepPaperBot(emptyPaperState(), settings, false, true, { XAGUSD: sample }, now);

test('PAPER only, exact score boundary and repriced RR, no fill on invalid lot', () => {
  assert.deepEqual([cfg.mode, cfg.minScore, cfg.minRr, cfg.lot, cfg.softTpUsd, cfg.softSlUsd],
    ['PAPER', 65, 1.6, 0.01, 5, 2]);
  assert.equal(open().open.length, 1);
  for (const mode of ['LIVE', 'DEMO', undefined]) {
    assert.equal(open({ ...cfg, mode }).open.length, 0);
    assert.equal(sanitizeBotConfig({ ...cfg, mode }).enabled, false);
  }
  for (const lot of [0.001, 0.015, 0.11, Infinity, NaN]) assert.equal(open({ ...cfg, lot }).open.length, 0);
  for (const baseScore of [64, 101, NaN]) {
    assert.equal(open(cfg, { ...feed, signal: { ...signal, baseScore } }).open.length, 0);
  }
  assert.equal(open(cfg, { ...feed, quote: { ...quote, price: 40.1 } }).open.length, 0);
});

test('TTL and source time drive labels at the boundary, daily stays indicative', () => {
  for (const [symbol, ttl] of [['XAGUSD', 60000], ['USDJPY', 900000]] as const) {
    const label = (age: number) => guard.quoteLabel({ symbol, updatedAt: now - age, dataSource: 'LIVE' }, now);
    assert.equal(label(ttl - 1), 'LIVE');
    for (const age of [ttl, -1, NaN]) assert.equal(label(age), 'STALE');
    assert.equal(guard.quoteLabel({ symbol, dataSource: 'DAILY' }, now), 'DAILY');
  }
});

test('Reject future, stale and cross-symbol quotes for paper entries and exits', () => {
  const s = open();
  for (const updatedAt of [now + 1, now - 60000, NaN]) {
    assert.equal(open(cfg, { ...feed, quote: { ...quote, updatedAt } }).open.length, 0);
  }
  for (const change of [{ updatedAt: now - 1 }, { symbol: 'XAUUSD' }, { updatedAt: now + 1 }]) {
    assert.equal(closePaperPositionManual(s, s.open[0].signalId, { ...quote, ...change }, now), s);
  }
});

test('STOP survives disconnect, closed market and re-arm until fresh quote', () => {
  const pending = stepPaperBot(open(), cfg, true, true, {}, now + 1);
  assert.ok(pending.pendingStopFlatten);
  const closed = stepPaperBot(pending, cfg, false, false, feeds, now + 2);
  assert.equal(closed.closed.length, 0);
  const later = now + 900000;
  const reconnect = { XAGUSD: { ...feed, quote: { ...quote, updatedAt: later } } };
  const done = stepPaperBot(closed, cfg, false, true, reconnect, later);
  assert.equal(done.closed[0].closeReason, 'BOT_STOP');
  assert.equal(done.open.length, 0);
});

test('XAG BUY and SELL paper soft fills are gross, CSV records net and source time', () => {
  for (const side of [1, -1]) {
    const entry = side === 1 ? signal : { ...signal, direction: 'SELL', stopLoss: 41.5, tp1: 37.5 };
    const s = open(cfg, { ...feed, signal: entry });
    assert.equal(s.open[0].riskUsd1R, 75);
    for (const delta of [0.10, -0.042]) {
      const q = { ...quote, price: 40 + side * delta, updatedAt: now + 20000 };
      const tick = { XAGUSD: { ...feed, quote: q } };
      const done = stepPaperBot(s, cfg, false, true, tick, q.updatedAt);
      assert.equal(done.closed[0].grossPnlUsd, delta > 0 ? 5 : -2.10);
      assert.equal(done.closed[0].netPnlUsd, delta > 0 ? 3.95 : -3.15);
      assert.equal(stepPaperBot(done, cfg, false, true, tick, q.updatedAt).open.length, 0);
      assert.match(paperTradesCsv(done.closed), /PAPER,M15,"Sydney\+Tokyo"/);
    }
  }
});

test('PAPER CSV roundtrip with BOM, duplicate exports and daily/weekly risk summaries', t => {
  const temp = mkdtempSync(join(tmpdir(), 'mrbit-report-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const path = join(temp, 'paper.csv');
  const q = { ...quote, updatedAt: now + 20000, price: 40.1 };
  const done = stepPaperBot(open(), cfg, false, true, { XAGUSD: { ...feed, quote: q } }, q.updatedAt);
  const csv = '\ufeff' + paperTradesCsv(done.closed);
  const run = (period: string) => JSON.parse(execFileSync('python3',
    ['tools/ml/paper-report.py', '--period', period, path, path], { encoding: 'utf8', stdio: 'pipe' }));
  writeFileSync(path, csv);
  for (const period of ['day', 'week']) {
    const result = run(period);
    assert.equal(result.unique, 1);
    assert.equal(result.duplicates, 1);
    assert.equal(result.groups[0].net_usd, 3.95);
    assert.equal(result.groups[1].regime, 'ATR>=10bp');
    assert.equal(result.groups[1].hit_pct, 100);
  }
  for (const bad of ['PAPER,M15', '3.95', 'Z,2026']) {
    writeFileSync(path, csv.replace(bad, bad === 'Z,2026' ? ',2026' : 'invalid'));
    assert.throws(() => run('day'));
  }
});

test('HTTP 202, timeout, bad ACK then duplicate 200 reuse the same XAG revision', async t => {
  const sent = [];
  const statuses = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const row = JSON.parse(init.body);
    sent.push(row);
    const ack = { ok: true, signalId: row.signalId, revision: row.revision, result: 'duplicate' };
    if (sent.length === 1) return Response.json(ack, { status: 202 });
    if (sent.length === 2) throw new Error('timeout');
    if (sent.length === 3) return Response.json({ ...ack, revision: 1 });
    return Response.json(ack);
  });
  const pump = createPublisher(undefined, () => now,
    () => ({ writeKey: 'fixture', costs: { XAUUSD: null, XAGUSD: null } }),
    status => { if (status.XAGUSD) statuses.push(status.XAGUSD); });
  for (let i = 0; i < 5; i++) await pump(feeds, 'XAGUSD');
  assert.match(statuses[0], /202/);
  assert.match(statuses[3], /^ACK tín hiệu/);
  assert.equal(sent.length, 4);
  assert.ok(sent.every(row => row.signalId === sent[0].signalId && row.revision === sent[0].revision));
});

test('Corrupted or unwritable ledger cannot become an empty trading book', t => {
  t.mock.method(console, 'error', () => {});
  for (const badJson of [true, false]) {
    const values = new Map();
    if (badJson) values.set(BOT_PAPER_KEY, '{');
    const store = {
      getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k),
      setItem(k, v) { if (!badJson && k === BOT_PAPER_KEY) throw new Error('quota'); values.set(k, v); },
    };
    armBot(1, store);
    const executor = startPaperBotExecutor({ store, clock: () => now, getFeeds: () => feeds,
      useWebLocks: false, onChange: s => assert.equal(s.open.length, 0) });
    try {
      executor.tick();
      assert.equal(values.get(BOT_PAPER_KEY), badJson ? '{' : undefined);
    } finally { executor.stop(); }
  }
});

test('A failed STOP write still disarms the current executor', t => {
  t.mock.method(console, 'error', () => {});
  const values = new Map();
  const store = {
    getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k),
    setItem(k, v) { values.set(k, v); },
  };
  assert.equal(armBot(1, store).enabled, true);
  store.setItem = () => { throw new Error('quota'); };
  stopBot(store);
  assert.ok(isBotStopped(store));
  assert.equal(loadBotConfig(store).enabled, false);
  assert.equal(armBot(2, store).enabled, false);
});

test('STOP tombstone survives reload after storage failure', t => {
  t.mock.method(console, 'error', () => {});
  const values = new Map();
  const mk = () => ({ getItem: k => values.get(k) ?? null, removeItem: k => values.delete(k), setItem: (k, v) => values.set(k, v) });
  const s1 = mk();
  assert.equal(armBot(1, s1).enabled, true);
  failPaperStorage(s1, 'quota');
  const reloaded = mk();
  assert.ok(isBotStopped(reloaded));
  assert.equal(loadBotConfig(reloaded).enabled, false);
});

test('STOP/disabled survives reload when storage is 100% byte-quota full (including minimal BOT_KEY)', t => {
  t.mock.method(console, 'error', () => {});
  for (const minimalCfg of [false, true]) {
    const backing = new Map<string, string>();
    const byteSize = (m: Map<string, string>) => {
      let total = 0;
      for (const [k, v] of m) total += k.length + v.length;
      return total;
    };
    let maxBytes = Infinity;
    const mkQuotaStore = () => ({
      getItem: (k: string) => backing.get(k) ?? null,
      removeItem: (k: string) => { backing.delete(k); },
      setItem: (k: string, v: string) => {
        const next = new Map(backing);
        next.set(k, String(v));
        if (byteSize(next) > maxBytes) throw new Error('QuotaExceededError');
        backing.set(k, String(v));
      },
    });

    const s1 = mkQuotaStore();
    if (minimalCfg) {
      s1.setItem(BOT_KEY, '{"enabled":true,"mode":"PAPER"}');
    } else {
      assert.equal(armBot(1, s1).enabled, true);
      s1.setItem(BOT_LEASE_KEY, JSON.stringify({ tabId: 'tab-1', expiresAt: now + 12_000 }));
    }
    const existingBook = JSON.stringify(emptyPaperState());
    s1.setItem(BOT_PAPER_KEY, existingBook);
    s1.setItem('filler', 'x'.repeat(256));
    // Khóa trần đúng 100% dung lượng hiện tại (0 byte trống)
    maxBytes = byteSize(backing);

    const candidate = open();
    assert.equal(candidate.open.length, 1);
    const afterFail = savePaperState(candidate, s1);
    assert.equal(afterFail.open.length, 0);
    // Sổ cũ giữ nguyên tuyệt đối (loss-safe), không bị xóa hay ghi đè
    assert.equal(backing.get(BOT_PAPER_KEY), existingBook);
    assert.ok(byteSize(backing) <= maxBytes);

    // Mô phỏng reload trang: KvStore mới hoàn toàn (ngoài WeakSet storageStops)
    const reloaded = mkQuotaStore();
    assert.equal(isBotStopped(reloaded), true);
    assert.equal(loadBotConfig(reloaded).enabled, false);
    assert.equal(armBot(1, reloaded).enabled, false);

    const exec = startPaperBotExecutor({
      store: reloaded, clock: () => now, getFeeds: () => feeds, useWebLocks: false,
    });
    try {
      exec.tick();
      assert.equal(loadPaperState(reloaded).open.length, 0);
    } finally {
      exec.stop();
    }
  }
});

test('Bot stays STOP/disabled after reload when both primary and tombstone setItem fail', t => {
  t.mock.method(console, 'error', () => {});
  for (const failLimit of [2, Infinity]) {
    const backing = new Map<string, string>();
    let failRemaining = 0;
    const mkStore = () => ({
      getItem: (k: string) => backing.get(k) ?? null,
      removeItem: (k: string) => { backing.delete(k); },
      setItem: (k: string, v: string) => {
        if (failRemaining > 0) {
          failRemaining--;
          throw new Error('QuotaExceededError');
        }
        backing.set(k, String(v));
      },
    });

    const s1 = mkStore();
    assert.equal(armBot(1, s1).enabled, true);
    assert.equal(loadBotConfig(s1).enabled, true);

    // Cả lần setItem chính (BOT_PAPER_KEY) lẫn lần setItem tombstone (BOT_STOP_KEY) đều throw
    failRemaining = failLimit;
    savePaperState(open(), s1);
    assert.equal(isBotStopped(s1), true);
    assert.equal(loadBotConfig(s1).enabled, false);

    // Sau reload (instance KvStore mới, mở khóa write hoặc giữ nguyên backing):
    failRemaining = 0;
    const reloaded = mkStore();
    assert.equal(loadBotConfig(reloaded).enabled, false);
    if (failLimit === 2) {
      assert.equal(isBotStopped(reloaded), true);
      assert.equal(reloaded.getItem(BOT_STOP_KEY), '1');
    } else {
      // Mọi setItem đều lỗi => BOT_KEY cũ đã bị removeItem xóa nên reload về disabled
      assert.equal(reloaded.getItem(BOT_KEY), null);
    }

    const exec = startPaperBotExecutor({
      store: reloaded, clock: () => now, getFeeds: () => feeds, useWebLocks: false,
    });
    try {
      exec.tick();
      assert.equal(loadPaperState(reloaded).open.length, 0);
    } finally {
      exec.stop();
    }
  }
});

test('Read failure or corrupt ledger in loadPaperState persists STOP/disabled across reload', t => {
  t.mock.method(console, 'error', () => {});
  for (const mode of ['corrupt-json', 'invalid-schema', 'throw-read'] as const) {
    const backing = new Map<string, string>();
    let throwPaperRead = false;
    const mkStore = () => ({
      getItem: (k: string) => {
        if (throwPaperRead && k === BOT_PAPER_KEY) throw new Error('SecurityError');
        return backing.get(k) ?? null;
      },
      removeItem: (k: string) => { backing.delete(k); },
      setItem: (k: string, v: string) => { backing.set(k, String(v)); },
    });

    const s1 = mkStore();
    assert.equal(armBot(1, s1).enabled, true);
    if (mode === 'corrupt-json') backing.set(BOT_PAPER_KEY, '{corrupt');
    else if (mode === 'invalid-schema') backing.set(BOT_PAPER_KEY, '{"v":1,"open":[{"bad":true}],"closed":[],"seenIds":[]}');
    else throwPaperRead = true;

    const loaded = loadPaperState(s1);
    assert.deepEqual(loaded, emptyPaperState());
    assert.equal(paperStorageFailed(s1), true);
    assert.equal(isBotStopped(s1), true);
    assert.equal(loadBotConfig(s1).enabled, false);
    if (mode === 'corrupt-json') assert.equal(backing.get(BOT_PAPER_KEY), '{corrupt');

    // Mô phỏng reload (kể cả khi lỗi I/O đọc tạm thời hết hẳn sau reload):
    throwPaperRead = false;
    const reloaded = mkStore();
    assert.equal(isBotStopped(reloaded), true);
    assert.equal(loadBotConfig(reloaded).enabled, false);
  }
});

