import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import {
  FOREX_TTL_MS,
  METAL_TTL_MS,
  freshSourceTime,
  quoteExpiresAt,
  quoteLabel,
  quoteTtlMs,
  scheduleQuoteExpiryTimer,
} from '../src/lib/quoteGuard.ts';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { INITIAL_ASSETS } from '../src/data/mockData.ts';
import { ENGINE_IDS, type EngineId } from '../src/lib/engines.ts';

// Cho phép import trực tiếp .tsx (SigTab.tsx) trong test Node mà không đụng ts-resolve-loader.mjs
register(
  'data:text/javascript,' +
    encodeURIComponent(`
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(${JSON.stringify(import.meta.url)});
const ts = require('typescript');
export async function resolve(specifier, context, nextResolve) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
    for (const cand of [specifier + '.ts', specifier + '.tsx', specifier]) {
      try {
        const url = new URL(cand, context.parentURL);
        if (existsSync(url)) return { url: url.href, shortCircuit: true };
      } catch {}
    }
  }
  return nextResolve(specifier, context);
}
export async function load(url, context, nextLoad) {
  if (url.endsWith('.tsx') || url.endsWith('.ts')) {
    const source = readFileSync(new URL(url), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
      },
    });
    return { format: 'module', source: outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
}
`)
);

const { SigTab, evaluateSigGates } = await import('../src/components/tabs/SigTab.tsx');
const webGuard = await import('../web/src/lib/quoteGuard.ts');
const webSigTab = await import('../web/src/components/tabs/SigTab.tsx');

// Thứ Tư 15:00 UTC — phiên London+New York đang mở
const BASE_NOW = Date.parse('2026-12-16T15:00:00Z');
const ALL_ON: Record<EngineId, boolean> = Object.fromEntries(
  ENGINE_IDS.map((id) => [id, true])
) as Record<EngineId, boolean>;

test('LIVE metal and forex quotes self-expire via scheduleQuoteExpiryTimer with zero new quotes or events', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: BASE_NOW });

  const xag = { symbol: 'XAGUSD', dataSource: 'LIVE', updatedAt: BASE_NOW };
  const eur = { symbol: 'EURUSD', dataSource: 'LIVE', updatedAt: BASE_NOW };
  const fired: number[] = [];

  const cleanup = scheduleQuoteExpiryTimer([xag, eur], (at) => {
    fired.push(at);
  });
  t.after(cleanup);

  // 59.999s: bạc vẫn LIVE, timer chưa bắn
  t.mock.timers.tick(METAL_TTL_MS - 1);
  assert.equal(fired.length, 0);
  assert.equal(quoteLabel(xag, Date.now()), 'LIVE');
  assert.equal(quoteLabel(eur, Date.now()), 'LIVE');

  // Đúng 60.000s: timer tự bắn cho XAGUSD dù không có quote/sự kiện mới
  t.mock.timers.tick(1);
  assert.deepEqual(fired, [BASE_NOW + METAL_TTL_MS]);
  assert.equal(quoteLabel(xag, Date.now()), 'STALE');
  assert.equal(quoteLabel(eur, Date.now()), 'LIVE');

  // 14m59.999s kể từ gốc: EURUSD vẫn LIVE
  t.mock.timers.tick(FOREX_TTL_MS - METAL_TTL_MS - 1);
  assert.equal(fired.length, 1);
  assert.equal(quoteLabel(eur, Date.now()), 'LIVE');

  // Đúng 15m00.000s: timer nối tiếp tự bắn cho EURUSD
  t.mock.timers.tick(1);
  assert.deepEqual(fired, [BASE_NOW + METAL_TTL_MS, BASE_NOW + FOREX_TTL_MS]);
  assert.equal(quoteLabel(eur, Date.now()), 'STALE');
});

test('scheduleQuoteExpiryTimer deduplicates identical deadlines, guards early timer wakeup, and cleans up idempotently', () => {
  let clock = BASE_NOW;
  let nextId = 1;
  const scheduled = new Map<number, { cb: () => void; delay: number }>();
  const cleared: number[] = [];

  const opts = {
    now: () => clock,
    setTimer: (cb: () => void, delayMs: number) => {
      const id = nextId++;
      scheduled.set(id, { cb, delay: delayMs });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (id: ReturnType<typeof setTimeout>) => {
      const num = id as unknown as number;
      cleared.push(num);
      scheduled.delete(num);
    },
  };

  // Không đặt timer cho DAILY, OFFLINE, STALE sẵn hoặc timestamp lỗi/tương lai
  const noopCleanup = scheduleQuoteExpiryTimer(
    [
      null,
      undefined,
      { symbol: 'XAUUSD', dataSource: 'OFFLINE', updatedAt: clock },
      { symbol: 'EURUSD', dataSource: 'DAILY', updatedAt: clock },
      { symbol: 'XAUUSD', dataSource: 'LIVE', updatedAt: clock - METAL_TTL_MS },
      { symbol: 'XAGUSD', dataSource: 'LIVE', updatedAt: clock + 1 },
      { symbol: 'XAGUSD', dataSource: 'LIVE', updatedAt: Number.NaN },
    ],
    () => {
      assert.fail('Non-LIVE or invalid quotes must never fire expiry');
    },
    opts
  );
  assert.equal(scheduled.size, 0);
  noopCleanup();
  assert.equal(cleared.length, 0);

  // Hai mã kim loại cùng updatedAt => gộp 1 mốc +60s; mã thứ 3 lệch +15s => nối tiếp mốc +75s
  const events: number[] = [];
  clock = BASE_NOW + 20_000;
  const cleanup = scheduleQuoteExpiryTimer(
    [
      { symbol: 'XAUUSD', source: 'LIVE', updatedAt: BASE_NOW },
      { symbol: 'XAGUSD', dataSource: 'LIVE', updatedAt: BASE_NOW },
      { symbol: 'XAUUSD', dataSource: 'LIVE', updatedAt: BASE_NOW + 15_000 },
    ],
    (at) => events.push(at),
    opts
  );
  const popNextTimer = () => {
    assert.equal(scheduled.size, 1);
    const [id, entry] = [...scheduled.entries()][0];
    scheduled.delete(id);
    return { id, ...entry };
  };

  const first = popNextTimer();
  assert.equal(first.delay, 40_000);

  // Giả lập OS timer đánh thức sớm 3ms trước hạn (clock = BASE_NOW + 59_997)
  clock = BASE_NOW + METAL_TTL_MS - 3;
  first.cb();
  assert.equal(events.length, 0, 'Không được bắn onExpire sớm khi quote vẫn còn LIVE');
  const retry = popNextTimer();
  assert.equal(retry.delay, 3);

  // Đúng mốc 60_000ms: bắn 1 lần cho cả 2 quote cùng hạn, rồi tự đặt timer +15_000ms cho quote kế
  clock = BASE_NOW + METAL_TTL_MS;
  retry.cb();
  assert.deepEqual(events, [BASE_NOW + METAL_TTL_MS]);
  assert.equal(scheduled.size, 1);
  const [chainedId, chained] = [...scheduled.entries()][0];
  assert.equal(chained.delay, 15_000);

  // Gọi cleanup trước mốc thứ 2: hủy timer đang chờ và idempotent khi gọi lặp lại
  cleanup();
  cleanup();
  assert.equal(scheduled.size, 0);
  assert.deepEqual(cleared, [chainedId]);

  // Dù callback cũ bị gọi trễ sau cleanup cũng tuyệt đối không bắn thêm
  clock = BASE_NOW + 80_000;
  chained.cb();
  assert.deepEqual(events, [BASE_NOW + METAL_TTL_MS]);
});

test('SigTab unifies LIVE->STALE expiry gate with quoteLabel and auto-blocks stale signals on timer', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: BASE_NOW });

  const baseXau = INITIAL_ASSETS.find((a) => a.symbol === 'XAUUSD')!;
  const liveAsset = {
    ...baseXau,
    price: 2650,
    spread: 2.0,
    dataSource: 'LIVE' as const,
    sourceName: 'Gold-API',
    updatedAt: BASE_NOW,
    warmup: '20/20',
  };
  const liveSignal = {
    id: 'sig-XAUUSD-live',
    symbol: 'XAUUSD',
    timeframe: 'M15',
    direction: 'BUY' as const,
    engine: 'TREND' as const,
    engineName: 'Trend',
    entryPrice: 2650,
    stopLoss: 2620,
    tp1: 2705,
    tp2: 2710,
    tp3: 2740,
    atrAtEntry: 20,
    quality: 'Q4' as const,
    pipsSL: 300,
    pipsTP1: 550,
    pipsTP2: 600,
    pipsTP3: 900,
    suggestedLot: 0.01,
    rationale: 'fixture',
    isHeadsUp: false,
    timestamp: '15:00:00',
    scoreBreakdown: [],
  };
  const liveSnapshot = {
    symbol: 'XAUUSD',
    price: 2650,
    ema20: 2645,
    rsi14: 56,
    atr14: 20,
    atrPct: 0.75,
    roc10: 0.4,
    spread: 2.0,
    warmup: '20/20',
    dataSource: 'LIVE' as const,
    sourceName: 'Gold-API',
    session: 'London+New York',
    newsBlocked: false,
    newsReason: '',
    newsNear: [],
  };

  // Mô phỏng vòng đời SigTab tự re-render nhờ scheduleQuoteExpiryTimer khi không có quote/sự kiện mới
  let renderHtml = '';
  const renderNow = () => {
    renderHtml = renderToStaticMarkup(
      React.createElement(SigTab, {
        newsEvents: [],
        selectedSymbol: 'XAUUSD',
        asset: liveAsset,
        snapshot: liveSnapshot,
        signal: liveSignal,
      })
    );
  };
  renderNow();
  const stopTimer = scheduleQuoteExpiryTimer([liveAsset], () => {
    renderNow();
  });
  t.after(stopTimer);

  // Trước khi hết hạn (t = 0 và t = 59.999s): cổng Độ tươi dữ liệu PASS (LIVE), SẴN SÀNG, có cổng RR TP1
  assert.match(renderHtml, /SẴN SÀNG — không có cổng nào chặn tín hiệu/);
  assert.match(renderHtml, /nguồn LIVE/);
  assert.match(renderHtml, /RR TP1/);

  t.mock.timers.tick(METAL_TTL_MS - 1);
  const gatesAt59s = evaluateSigGates({
    newsEvents: [],
    selectedSymbol: 'XAUUSD',
    asset: liveAsset,
    snapshot: liveSnapshot,
    signal: liveSignal,
    toggles: ALL_ON,
    nowMs: Date.now(),
  });
  const dataAt59s = gatesAt59s.find((g: { id: string }) => g.id === 'data')!;
  assert.equal(dataAt59s.pass, true);
  assert.equal(dataAt59s.blocking, true);
  assert.ok(gatesAt59s.some((g: { id: string }) => g.id === 'rr-fomo'));

  // Đúng 60.000s (không có quote mới): timer tự kích hoạt re-render -> STALE chặn tín hiệu & ẩn kế hoạch RR cũ
  t.mock.timers.tick(1);
  assert.match(renderHtml, /BỊ CHẶN — Độ tươi dữ liệu/);
  assert.match(renderHtml, /nguồn STALE \(quá hạn TTL 60s\)/);
  assert.doesNotMatch(renderHtml, /RR TP1/);

  const gatesAt60s = evaluateSigGates({
    newsEvents: [],
    selectedSymbol: 'XAUUSD',
    asset: liveAsset,
    snapshot: liveSnapshot,
    signal: liveSignal,
    toggles: ALL_ON,
    nowMs: Date.now(),
  });
  const dataAt60s = gatesAt60s.find((g: { id: string }) => g.id === 'data')!;
  assert.equal(dataAt60s.pass, false);
  assert.equal(dataAt60s.blocking, true);
  assert.equal(gatesAt60s.some((g: { id: string }) => g.id === 'rr-fomo'), false);

  // Đồng nhất giữa src/ và web/src/ cho cả quoteGuard lẫn SigTab
  assert.equal(quoteTtlMs('XAGUSD'), webGuard.quoteTtlMs('XAGUSD'));
  assert.equal(quoteExpiresAt(liveAsset, BASE_NOW), webGuard.quoteExpiresAt(liveAsset, BASE_NOW));
  assert.equal(freshSourceTime('XAUUSD', BASE_NOW, Date.now()), false);
  assert.deepEqual(
    gatesAt60s,
    webSigTab.evaluateSigGates({
      newsEvents: [],
      selectedSymbol: 'XAUUSD',
      asset: liveAsset,
      snapshot: liveSnapshot,
      signal: liveSignal,
      toggles: ALL_ON,
      nowMs: Date.now(),
    })
  );

  // Forex DAILY giữ nguyên tham khảo (pass: null, không báo STALE giả), còn OFFLINE thì chặn
  const baseEur = INITIAL_ASSETS.find((a) => a.symbol === 'EURUSD')!;
  const dailyGates = evaluateSigGates({
    newsEvents: [],
    selectedSymbol: 'EURUSD',
    asset: { ...baseEur, spread: 1.2, dataSource: 'DAILY', updatedAt: BASE_NOW - 3_600_000 },
    toggles: ALL_ON,
    nowMs: Date.now(),
  });
  const dailyData = dailyGates.find((g: { id: string }) => g.id === 'data')!;
  assert.equal(dailyData.pass, null);
  assert.equal(dailyData.blocking, false);
  assert.match(dailyData.detail, /nguồn DAILY/);

  const offlineGates = evaluateSigGates({
    newsEvents: [],
    selectedSymbol: 'EURUSD',
    asset: { ...baseEur, spread: 1.2, dataSource: 'OFFLINE', updatedAt: 0 },
    toggles: ALL_ON,
    nowMs: Date.now(),
  });
  const offlineData = offlineGates.find((g: { id: string }) => g.id === 'data')!;
  assert.equal(offlineData.pass, false);
  assert.equal(offlineData.blocking, true);
});

test('SigTab useEffect registers LIVE expiry timer on mount and cleans it up on unmount', (t) => {
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    value: new EventTarget(),
    configurable: true,
  });
  t.after(() => {
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  t.mock.method(Date, 'now', () => BASE_NOW);
  let nextHandle = 100;
  const activeTimers = new Map<number, { cb: () => void; ms: number }>();
  t.mock.method(globalThis, 'setTimeout', ((cb: () => void, ms?: number) => {
    const id = nextHandle++;
    activeTimers.set(id, { cb, ms: Number(ms ?? 0) });
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout);
  t.mock.method(globalThis, 'clearTimeout', ((id?: ReturnType<typeof setTimeout>) => {
    if (id !== undefined) activeTimers.delete(id as unknown as number);
  }) as typeof clearTimeout);

  const pendingEffects: Array<() => void | (() => void)> = [];
  t.mock.method(React, 'useEffect', (effect: () => void | (() => void)) => {
    pendingEffects.push(effect);
  });

  const baseXag = INITIAL_ASSETS.find((a) => a.symbol === 'XAGUSD')!;
  renderToStaticMarkup(
    React.createElement(SigTab, {
      newsEvents: [],
      selectedSymbol: 'XAGUSD',
      asset: {
        ...baseXag,
        price: 42.5,
        spread: 2.1,
        dataSource: 'LIVE',
        sourceName: 'Gold-API',
        updatedAt: BASE_NOW,
        warmup: '20/20',
      },
    })
  );
  const cleanups = pendingEffects.map((fn) => fn());

  assert.equal(activeTimers.size, 1, 'SigTab phải đặt đúng 1 timer hết hạn khi mount asset LIVE');
  assert.equal([...activeTimers.values()][0].ms, METAL_TTL_MS);
  for (const fn of cleanups) {
    if (typeof fn === 'function') fn();
  }
  assert.equal(activeTimers.size, 0, 'Unmount SigTab phải hủy sạch timer hết hạn');
});

