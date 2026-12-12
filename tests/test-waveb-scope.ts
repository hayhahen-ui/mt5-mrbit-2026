import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_ASSETS, isTradableSymbol } from '../src/data/mockData.ts';
import { HEATMAP_SYMBOLS } from '../src/lib/priceHistory.ts';
import { heatBias } from '../src/lib/forexJournal.ts';
import { currenciesForSymbol } from '../src/lib/symbolNews.ts';
import {
  entryPnlUsd, entryPnlNetUsd, feeRoundTripUsd, livePnlUsd, pipSizeOf, swapUsd, usdPerPipPerLot,
} from '../src/lib/account.ts';
import { loadPositions, positionMargin } from '../src/lib/positions.ts';
import { entryFromPosition } from '../src/lib/journal.ts';
import { evaluateSignal, PriceHistory } from '../src/lib/signalEngine.ts';
import { guardQuote, resetGuardStats } from '../src/lib/quoteGuard.ts';
import { fetchAllQuotes, fetchMetalQuotes, SOURCE_DEFS } from '../src/lib/marketData.ts';
import type { JournalEntry } from '../src/types.ts';
import * as server from '../api/_supa.js';
import positionsHandler from '../api-server/handlers/positions.js';

const scope = 'XAUUSD XAGUSD EURUSD GBPUSD USDJPY AUDUSD NZDUSD USDCAD USDCHF EURJPY GBPJPY EURGBP'.split(' ');
const silver = INITIAL_ASSETS.find((a) => a.symbol === 'XAGUSD')!;

test('12 mã giao dịch trùng khớp giữa cockpit, heatmap và API', () => {
  const expected = [...scope].sort();
  for (const list of [INITIAL_ASSETS.map((a) => a.symbol), HEATMAP_SYMBOLS, [...server.TRADABLE_SYMBOLS]]) {
    assert.deepEqual([...list].sort(), expected);
  }
  for (const s of ['BTCUSD', 'ETHUSD', 'US30']) assert.equal(isTradableSymbol(s), false);
});

test('Bạc dùng 3 chữ số, spread kim loại và lịch tin USD', () => {
  assert.equal(silver.category, 'Metals');
  assert.equal(silver.digits, 3);
  assert.equal(silver.spread, 2.1);
  assert.deepEqual(currenciesForSymbol(silver.symbol), ['USD']);
});

test('Snapshot cũ thiếu XAGUSD và EURGBP vẫn đọc được', () => {
  const snapshot = { at: 1, heat: { XAUUSD: { 5: 1 } }, prices: {}, sentiment: {}, newsTop: [], newsHigh: 0 };
  assert.equal(heatBias(snapshot, 'XAGUSD'), 0);
  assert.equal(heatBias(snapshot, 'EURGBP'), 0);
});

test('XAG tick 0.001 và pip 0.01 tại 1 lot', () => {
  assert.equal(pipSizeOf('XAGUSD'), 0.01);
  assert.equal(usdPerPipPerLot('XAGUSD'), 50);
  assert.equal(server.pipSizeOf('XAGUSD'), 0.01);
  assert.equal(server.usdPerPipPerLot('XAGUSD'), 50);
  assert.equal(livePnlUsd('XAGUSD', 'BUY', 42.980, 42.981, 1), 5);
  assert.equal(livePnlUsd('XAGUSD', 'BUY', 42.980, 42.990, 1), 50);
});

test('XAG 0.01 lot: gross BUY/SELL, journal NET và mirror server', () => {
  for (const direction of ['BUY', 'SELL'] as const) {
    const entry = { symbol: 'XAGUSD', direction, lot: 0.01, entryPrice: 42.98, exitPrice: 42.99 } as JournalEntry;
    const gross = direction === 'BUY' ? 0.50 : -0.50;
    assert.equal(livePnlUsd(entry.symbol, direction, 42.98, 42.99, 0.01), gross);
    assert.equal(entryPnlUsd(entry), gross);
    assert.equal(entryPnlNetUsd(entry, 'standard'), gross - 1.05);
    assert.equal(server.pnlUsd(entry), entryPnlNetUsd(entry, 'standard'));
  }
});

test('XAG fee, swap ước lượng và margin khớp client/server', () => {
  for (const preset of ['standard', 'raw'] as const) {
    assert.equal(feeRoundTripUsd('XAGUSD', 1, preset), 105);
    assert.equal(feeRoundTripUsd('XAGUSD', 0.01, preset), 1.05);
    for (const dir of ['BUY', 'SELL'] as const) assert.equal(swapUsd('XAGUSD', dir, 1, 2, preset), 0);
  }
  const pos = { symbol: 'XAGUSD', lot: 0.01, entryPrice: 42.98 };
  assert.equal(server.feeRoundTripUsd(pos.symbol, pos.lot), 1.05);
  assert.equal(positionMargin(pos), 21.49);
  assert.equal(server.marginOf(pos), 21.49);
});

test('Pip, fee, margin và P&L lịch sử của ba mã đã gỡ', () => {
  for (const symbol of ['BTCUSD', 'ETHUSD', 'US30']) {
    const pos = { symbol, lot: 0.1, entryPrice: 1000 };
    assert.equal(pipSizeOf(symbol), 0.1);
    assert.equal(usdPerPipPerLot(symbol), 0.1);
    assert.equal(feeRoundTripUsd(symbol, pos.lot, 'raw'), 0);
    assert.equal(server.feeRoundTripUsd(symbol, pos.lot), 0);
    assert.equal(positionMargin(pos), 1);
    assert.equal(server.marginOf(pos), 1);
    assert.equal(livePnlUsd(symbol, 'BUY', 1000, 1050, 0.1), 5);
    assert.equal(server.pnlUsd({ ...pos, direction: 'BUY', exitPrice: 1050 }), 5);
  }
});

test('Nạp lại vị thế: hạ AUTO, giữ giá đóng băng, đóng tay ghi sổ', (t) => {
  const row = { id: 'legacy', symbol: 'BTCUSD', type: 'BUY', lot: 1, entryPrice: 1000,
    currentPrice: 1005.123, sl: 980, tp: 1040, tier: 'SINGLE', autoClose: { mode: 'AUTO' } };
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const rows = [row, { ...row, id: 'missing', symbol: 'OLD', currentPrice: null },
    { ...row, id: 'active', symbol: 'XAGUSD' }];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => key.includes('positions') ? JSON.stringify(rows) : null,
  } });
  const [legacy, missing, active] = loadPositions();
  assert.equal(legacy.autoClose.mode, 'MANUAL');
  assert.equal(legacy.currentPrice, 1005.123);
  assert.equal(legacy.pnl, 5.12);
  assert.equal(missing.currentPrice, missing.entryPrice);
  assert.equal(missing.autoClose.mode, 'MANUAL');
  assert.equal(active.autoClose.mode, 'AUTO');
  const entry = entryFromPosition(legacy, 'MANUAL', legacy.currentPrice, undefined);
  assert.equal(entry.exitPrice, legacy.currentPrice);
  assert.equal(entry.outcome, 'MANUAL');
  assert.equal(entry.closeMethod, 'tay');
});

test('Guard bạc từ chối bước nhảy trên 2%', () => {
  resetGuardStats();
  assert.equal(guardQuote('XAGUSD', 42.4, 42).accept, true);
  assert.equal(guardQuote('XAGUSD', 43, 42).accept, false);
  resetGuardStats();
});

test('Engine XAG dùng 50 USD/pip/lot và spread 2.1 nằm trong ngưỡng', () => {
  const history = new PriceHistory();
  history.seed('XAGUSD', Array.from({ length: 25 }, (_, i) => 42 + i / 100));
  const { signal, rawFeatures } = evaluateSignal({ asset: silver, price: 42.25, change24h: 0,
    dataSource: 'LIVE', sourceName: 'fixture', news: [], equity: 10000, riskPct: 1 }, history, false);
  assert.ok(signal);
  assert.equal(rawFeatures.spreadOk, true);
  assert.equal(signal.suggestedLot, Math.max(0.01, Number((100 / (signal.pipsSL * 50)).toFixed(2))));
  assert.ok(Math.abs(signal.pipsSL - Math.abs(signal.entryPrice - signal.stopLoss) / 0.01) < 0.11);
});

test('Feed báo đúng 12 mã, XAG giữ 3 số lẻ và lỗi XAG không làm mất XAU', async (t) => {
  let silverFails = false;
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    if (url.endsWith('/price/XAG')) return Response.json({ price: 42.9874 }, { status: silverFails ? 503 : 200 });
    if (url.endsWith('/price/XAU')) return Response.json({ price: 2650.126 });
    assert.ok(url.includes('open.er-api.com/'));
    return Response.json({ rates: { EUR: .9, GBP: .8, JPY: 150, CHF: .91, CAD: 1.4, NZD: 1.6, AUD: 1.5 } });
  });
  const quotes = await fetchAllQuotes();
  assert.deepEqual(Object.keys(quotes).sort(), [...scope].sort());
  assert.equal(quotes.XAGUSD.price, 42.987);
  assert.equal(quotes.XAGUSD.source, 'LIVE');
  assert.equal(quotes.XAUUSD.price, 2650.13);
  assert.equal(calls.length, 3);
  assert.deepEqual(SOURCE_DEFS.map((s) => s.id).sort(), ['erapi', 'gold', 'silver']);
  silverFails = true;
  assert.deepEqual(Object.keys(await fetchMetalQuotes()), ['XAUUSD']);
});

test('POST ngoài phạm vi trả HTTP 400 cho browser và agent, trước khi ghi kho', async (t) => {
  for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'NAIVE_AGENT_KEY']) {
    const previous = process.env[name];
    process.env[name] = 'fixture';
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected storage call'); });
  for (const created_by of ['browser', 'agent']) {
    for (const symbol of ['BTCUSD', 'ETHUSD', 'US30', 'OTHER']) {
      const req = { method: 'POST', headers: { authorization: 'Bearer fixture' },
        body: { symbol, type: 'BUY', lot: 0.01, entryPrice: 100, sl: 90, tp: 110, created_by } };
      const res = { code: 0, setHeader() {}, status(code: number) { this.code = code; return this; },
        json(body: { error: string }) { return body; } };
      const body = await positionsHandler(req, res);
      assert.equal(res.code, 400);
      assert.ok(body.error.includes(symbol));
    }
  }
  assert.equal(fetch.mock.callCount(), 0);
});
