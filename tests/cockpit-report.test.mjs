import assert from 'node:assert';
import { mapSymbol, createCockpitReportHandler } from '../api-server/handlers/cockpit-report.js';

// Payload MR2 tối thiểu hợp lệ theo validSignal, thiếu scoreComponents => fail-closed
const now = Math.floor(Date.now() / 900000) * 900000 + 60000;
const p = {
  schemaVersion: 2, barTime: Math.floor(now / 900000) * 900000, newsHigh: false,
  symbol: 'XAUUSD', timeframe: 'M15', basis: 'tick-poll', cadenceSec: 20,
  marketClosed: false, generatedAt: now, expiresAt: now + 60000,
  feeBasis: 'EXNESS_RT_USD_OZ', feeUsdPerOz: 0.41,
  signalId: 'sig-XAUUSD-' + Math.floor(now / 900000) * 900000, revision: now,
  status: 'BLOCKED', direction: 'BUY', engine: 'TREND', quoteSource: 'Gold-API',
  quoteAt: now, price: 4100, baseScore: 60, macroAdj: 0, finalScore: 60,
  ema20: 4090, roc10: 0.1, atrProxy: 5, entry: 4100, sl: 4092.5, tp1: 4112.5,
  tp2: 4115, tp3: 4122.5, rrPlanned: 12.5 / 7.5, rrLive: 12.5 / 7.5,
  rrNet: (12.5 - 0.41) / (7.5 + 0.41), fomo: false, blockedReasons: ['SCORE_LOW'],
};
assert.strictEqual(mapSymbol(p, now), null, 'thiếu scoreComponents phải fail-closed');
assert.strictEqual(mapSymbol({ ...p, fomo: 'false' }, now), null, 'fomo không boolean phải fail-closed');
assert.strictEqual(mapSymbol(p, now + 900000), null, 'sang nến M15 mới phải fail-closed');

// Handler: tắt cờ => 404, sai profile => 406
const mkRes = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; },
  status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } });
const h = createCockpitReportHandler({ ready: () => true, read: async () => [] }, {}, () => now);
let res = mkRes();
await h({ method: 'GET', headers: {} }, res);
assert.strictEqual(res.code, 404);
const h2 = createCockpitReportHandler({ ready: () => true, read: async () => [] },
  { COCKPIT_SHADOW_ENABLED: 'true' }, () => now);
res = mkRes();
await h2({ method: 'GET', headers: {} }, res);
assert.strictEqual(res.code, 406);
res = mkRes();
await h2({ method: 'GET', headers: { 'x-cockpit-client': 'shadow-1' } }, res);
assert.strictEqual(res.code, 503, 'thiếu dữ liệu mã phải 503');
console.log('cockpit-report: 6/6 PASS');
