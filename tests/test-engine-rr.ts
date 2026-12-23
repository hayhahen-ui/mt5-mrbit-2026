import test from 'node:test';
import assert from 'node:assert/strict';
import { usdPerPipPerLot } from '../src/lib/account.ts';
import { INITIAL_ASSETS } from '../src/data/mockData.ts';
import { entryGate, evaluateSignal, PriceHistory, stdevPct } from '../src/lib/signalEngine.ts';
import type { Signal } from '../src/types.ts';
import handler from '../api-server/handlers/positions.js';

const asset = INITIAL_ASSETS.find(a => a.symbol === 'XAUUSD')!;
const evaluate = (prices: number[], previousSignal?: Signal) => {
  const history = new PriceHistory();
  history.seed(asset.symbol, prices);
  return evaluateSignal({ asset, price: prices.at(-1)!, equity: 10000, riskPct: 1, news: [],
    sourceName: 'fixture', change24h: 0, dataSource: 'LIVE', previousSignal }, history, false).signal!;
};

for (const side of [1, -1]) {
  test(`TP1 2,5 ATR, SL 1,5 ATR, TP2/3 2R/3R và RR net sau phí Standard (chiều ${side})`, () => {
    // Bước 3 $/mẫu cho ATR ≈ 17,30 $/oz (>= 26 × 0,41 = 10,66 $/oz) → đạt RR net >= 1,6
    const closes = Array.from({ length: 30 }, (_, i) => 2500 + side * 3 * i);
    const s = evaluate(closes);
    const atr = closes.at(-1)! * stdevPct(closes, 20) / 100;
    assert.equal(s.direction, side === 1 ? 'BUY' : 'SELL');
    for (const [price, multiple] of [[s.stopLoss, -1.5], [s.tp1, 2.5], [s.tp2, 3], [s.tp3, 4.5]]) {
      assert.equal(price, Number((s.entryPrice + side * multiple * atr).toFixed(asset.digits)));
    }
    assert.ok(s.rrTp1! >= 1.6);
    assert.equal(s.fomo, false);
    const next = evaluate([...closes, s.entryPrice + side * atr * 0.6], s);
    assert.equal(next.id, s.id);
    assert.equal(next.entryPrice, s.entryPrice);
    assert.equal(next.fomo, true);
    assert.equal(next.rrTp1, s.rrTp1);
    assert.ok(entryGate(next, closes.at(-1)! + side * atr * 0.6).rr < next.rrTp1!);

    // Sóng mỏng ATR ≈ 5,77 $/oz (< 10,66 $/oz): RR gross >= 1,6 nhưng RR net bị chặn bởi spread $0,41/oz
    const thin = evaluate(Array.from({ length: 30 }, (_, i) => 2500 + side * i));
    const thinGate = entryGate(thin, thin.entryPrice);
    assert.ok(thinGate.rrGross >= 1.6);
    assert.ok(thinGate.rr < 1.6);
    assert.ok(thinGate.reasons.some(r => r.includes('RR net')));
  });
}

function lotFixture(symbol: string, price: number) {
  const selected = INITIAL_ASSETS.find(a => a.symbol === symbol)!;
  const history = new PriceHistory();
  history.seed(symbol, Array.from({ length: 30 }, (_, i) => price * (1 - (29 - i) / 1e6)));
  return evaluateSignal({ asset: selected, price, equity: 10_000, riskPct: 1, news: [],
    sourceName: 'fixture', change24h: 0, dataSource: 'LIVE' }, history, false).signal!;
}

test('XAUUSD 20 pip và 100 USD rủi ro → lot bằng 1/10 công thức cũ', () => {
  const s = lotFixture('XAUUSD', 4000);
  assert.equal(s.pipsSL, 20);
  const oldLot = 100 / (s.pipsSL * 1);
  assert.equal(s.suggestedLot, oldLot / 10);
});

test('USDJPY lấy giá đánh giá 158 thay vì giá seed, 1 pip xấp xỉ 6,33 USD', () => {
  const s = lotFixture('USDJPY', 158);
  const value = usdPerPipPerLot('USDJPY', 158);
  assert.equal(value.toFixed(2), '6.33');
  assert.equal(s.suggestedLot, Number((100 / (s.pipsSL * (1000 / 158))).toFixed(2)));
});

for (const [symbol, price, oldValue] of [['XAGUSD', 40, 50], ['EURUSD', 1.1, 10]] as const) {
  test(`${symbol} giữ lot theo giá trị pip cũ`, () => {
    const s = lotFixture(symbol, price);
    assert.equal(s.suggestedLot, Number((100 / (s.pipsSL * oldValue)).toFixed(2)));
  });
}

test('FOMO chỉ bật khi chạy thuận hướng quá nửa ATR', () => {
  for (const direction of ['BUY', 'SELL'] as const) {
    const sign = direction === 'BUY' ? 1 : -1;
    const sig = { symbol: 'XAUUSD', direction, entryPrice: 100, stopLoss: 100 - sign * 3, tp1: 100 + sign * 5, atrAtEntry: 2 };
    for (const move of [-2, 0.99, 1]) assert.equal(entryGate(sig, 100 + sign * move).fomo, false);
    assert.equal(entryGate(sig, 100 + sign * 1.01).fomo, true);
  }
});

test('RR net sau phí Standard (EURUSD spread 1,2 pip = 0,00012): đúng biên 1,60 qua, 1,595 bị chặn', () => {
  // risk = 0.00188 (+0.00012 = 0.00200), reward = 0.00332 (-0.00012 = 0.00320) => RR net = 1.60
  const plan = { symbol: 'EURUSD', direction: 'BUY' as const, entryPrice: 1.1, stopLoss: 1.09812, tp1: 1.10332, atrAtEntry: 0.002 };
  assert.deepEqual(entryGate(plan, 1.1).reasons, []);
  assert.ok(entryGate({ ...plan, tp1: 1.10331 }, 1.1).reasons.length);
  assert.ok(entryGate(plan, 1.1001).reasons.length);
});

test('HTTP POST: agent RR net 1,59 bị chặn dù xin override, đúng 1,60 net qua; browser xác nhận MANUAL được mirror', async (t) => {
  for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'NAIVE_AGENT_KEY']) {
    const old = process.env[k];
    process.env[k] = 'fixture';
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.includes('/account_state')) return Response.json([{ equity: 1e6, used_margin: 0, updated_at: new Date().toISOString() }]);
    return Response.json(init.method === 'POST' ? JSON.parse(String(init.body)) : []);
  });
  async function open(tp: number, created_by: string, override = false) {
    // XAUUSD Standard cost = 0.41: entry=100, sl=98.41 => risk+cost = 1.59+0.41 = 2.00; tp=103.61 => reward-cost = 3.20 => RR net = 1.60
    const req = { method: 'POST', headers: { authorization: 'Bearer fixture' },
      body: { id: 'POS-1-aabbcc', created_by, symbol: 'XAUUSD', type: 'BUY', lot: 0.01, signalScore: 85,
        entryPrice: 100, sl: 98.41, tp, manualRiskOverride: override, autoClose: { mode: 'MANUAL' } } };
    const res = { code: 0, setHeader() {}, status(n: number) { this.code = n; return this; }, json(x: unknown) { return x; } };
    const body = await handler(req, res);
    return { code: res.code, body };
  }
  assert.equal((await open(103.59, 'agent', true)).code, 400);
  assert.equal((await open(103.61, 'agent')).code, 200);
  assert.equal((await open(103.59, 'browser')).code, 400);
  const allowed = await open(103.59, 'browser', true);
  assert.equal(allowed.code, 200);
  assert.equal(allowed.body.position.id, 'POS-1-aabbcc');
});
