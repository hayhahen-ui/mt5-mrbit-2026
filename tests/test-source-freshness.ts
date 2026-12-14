import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchGoldQuote, fetchForexQuotes } from '../src/lib/marketData.ts';
import { pickEurgbpQuote, type TdCache } from '../src/lib/tdStore.ts';
import { isFreshLiveQuote, isNewFreshLiveQuote, liveQuoteStatus, MAX_LIVE_QUOTE_AGE_MS, quoteIsOutOfOrder, quoteSourceAge, tdCandleSourceTime, TD_BAR_MS } from '../src/lib/quoteFreshness.ts';
import type { Quote } from '../src/types.ts';

const now = Date.UTC(2026, 11, 14, 7);
const live = { price: 1.12, source: 'LIVE' as const, sourceAt: now - 60_000, receivedAt: now };

test('chỉ quote LIVE hữu hạn và có giờ nguồn trong ngưỡng mới đủ điều kiện tự động', () => {
  assert.equal(isFreshLiveQuote(live, now), true);
  assert.equal(isFreshLiveQuote({ price: live.price, dataSource: 'LIVE', sourceAt: now }, now), true);
  const boundary = now - MAX_LIVE_QUOTE_AGE_MS;
  assert.equal(isFreshLiveQuote({ ...live, sourceAt: boundary + 1 }, now), true);
  for (const sourceAt of [boundary, boundary - 1, NaN, 0, Infinity, -1, undefined, now + 1]) {
    assert.equal(isFreshLiveQuote({ ...live, sourceAt }, now), false);
  }
  for (const price of [0, -10, NaN, Infinity]) assert.equal(isFreshLiveQuote({ ...live, price }, now), false);
  for (const source of ['DAILY', 'SIM', 'OFFLINE'] as const) assert.equal(isFreshLiveQuote({ ...live, source }, now), false);
});

test('không lấy dấu giờ tải/poll hoặc updatedAt cũ làm giờ nguồn', () => {
  const cached = { price: 158, dataSource: 'LIVE' as const, sourceAt: now - 40 * 60_000,
    updatedAt: now, receivedAt: now };
  assert.equal(liveQuoteStatus(cached, now), 'stale');
  assert.equal(quoteSourceAge(cached, now), 40 * 60_000);
  assert.equal(liveQuoteStatus({ ...cached, sourceAt: undefined }, now), 'unknown');
  assert.equal(liveQuoteStatus({ ...cached, dataSource: 'DAILY' }, now), 'daily');
});

test('giờ TwelveData: nến đã đóng = giờ đóng; đang hình thành không được đóng dấu tương lai hay tự thành mới do poll', () => {
  const openAt = now - TD_BAR_MS;
  assert.equal(tdCandleSourceTime(openAt, now - 1), openAt);
  assert.equal(tdCandleSourceTime(openAt, now), now);
  assert.equal(tdCandleSourceTime(openAt, now + 120_000), now);
  assert.equal(tdCandleSourceTime(now + 1, now), undefined);
});

test('không nhận lại quote cùng nguồn đến sai thứ tự, hoặc mất giờ nguồn sau khi đã biết', () => {
  assert.equal(quoteIsOutOfOrder({ ...live, sourceAt: live.sourceAt - 10 }, live), true);
  assert.equal(quoteIsOutOfOrder({ sourceAt: live.sourceAt, receivedAt: now - 10 }, live), true);
  assert.equal(quoteIsOutOfOrder({ receivedAt: now + 10 }, live), true);
  assert.equal(quoteIsOutOfOrder({ ...live, receivedAt: now + 10 }, live), false);
});

test('chỉ mốc nguồn tiến lên mới đủ điều kiện xét phát tín hiệu tự động', () => {
  assert.equal(isNewFreshLiveQuote(live, undefined, now), true);
  assert.equal(isNewFreshLiveQuote(live, live.sourceAt - 1, now), true);
  assert.equal(isNewFreshLiveQuote({ ...live, receivedAt: now + 1000 }, live.sourceAt, now + 1000), false);
  assert.equal(isNewFreshLiveQuote(live, live.sourceAt + 1, now), false);
  assert.equal(isNewFreshLiveQuote({ ...live, source: 'DAILY' }, undefined, now), false);
});

test('EURGBP lấy thời điểm quan sát thận trọng nhất của hai nguồn và không làm tươi quote khi đọc lại cache', () => {
  const open = now - TD_BAR_MS; const bar = (c: number) => ({ t: open, o: c, h: c, l: c, c });
  const daily: Quote = { symbol: 'EURGBP', price: 0.85, change24h: 0, source: 'DAILY', sourceName: 'ER-API', updatedAt: now };
  const cache: TdCache = { at: now, candles: { EURUSD: [bar(1.1)], GBPUSD: [bar(1.3)] },
    utcAsOf: { EURUSD: now - 1, GBPUSD: now }, receivedAt: { EURUSD: now, GBPUSD: now + 50 } };
  const first = pickEurgbpQuote(daily, cache, now + 1_000);
  assert.equal(first.sourceAt, open);
  assert.equal(first.updatedAt, open);
  assert.equal(first.receivedAt, now + 50);
  assert.deepEqual(pickEurgbpQuote(daily, cache, now + 5 * 60_000), first);
  assert.equal(pickEurgbpQuote(daily, { ...cache, utcAsOf: undefined }, now), daily);
});

test('Gold-API giữ giờ cập nhật nguồn; ER-API dùng time_last_update_unix chứ không dùng giờ phản hồi', async (t) => {
  const sourceAt = now - 2 * 60_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (input: string) => input.includes('gold-api')
    ? Response.json({ price: 2590, updatedAt: new Date(sourceAt).toISOString() })
    : Response.json({ time_last_update_unix: sourceAt / 1000,
      rates: { EUR: .91, GBP: .78, JPY: 158, AUD: 1.5, NZD: 1.6, CAD: 1.4, CHF: .88 } }));
  const gold = await fetchGoldQuote();
  assert.equal(gold?.sourceAt, sourceAt);
  assert.equal(gold?.receivedAt, now);
  const eur = (await fetchForexQuotes())[0];
  assert.equal(eur.sourceAt, sourceAt);
  assert.equal(eur.receivedAt, now);
  assert.equal(isFreshLiveQuote(eur, now), false);
});

test('source timestamp cannot fall after receipt, even when assessment is later', () => {
  assert.equal(isFreshLiveQuote({ ...live, receivedAt: live.sourceAt - 1 }, now), false);
  assert.equal(isFreshLiveQuote({ ...live, receivedAt: now + 1 }, now), false);
  assert.equal(isFreshLiveQuote({ ...live, receivedAt: live.sourceAt }, now), true);
});

test('one rejected gap replayed 20 times is one observation; only independent ticks confirm', async () => {
  const { acceptProviderQuote, resetGuardStats } = await import('../src/lib/quoteGuard');
  const { PriceHistory } = await import('../src/lib/signalEngine');
  resetGuardStats();
  const seen: Record<string, Quote> = {};
  const history = new PriceHistory();
  const sample = (sourceAt: number, price: number, receivedAt = now): Quote => ({
    symbol: 'XAUUSD', price, source: 'LIVE', sourceName: 'Gold-API', sourceAt,
    updatedAt: sourceAt, receivedAt, change24h: 0,
  });
  const use = (q: Quote) => {
    if (!acceptProviderQuote(q, seen, 2000, now)) return false;
    if (isFreshLiveQuote(q, now)) history.push(q.symbol, q.price, q.sourceAt);
    return true;
  };
  const t = now - 60_000;
  assert.equal(use(sample(t, 2000)), true);
  for (let i = 1; i <= 20; i++) assert.equal(use(sample(t, 2000 + i)), false);
  assert.equal(history.warmup('XAUUSD'), '1/20');
  for (let i = 0; i < 20; i++) assert.equal(use(sample(t + 1, 2200 + i / 10)), false);
  assert.equal(use(sample(t + 9, 2200, t + 2)), false);
  assert.equal(use(sample(t + 2, 2200)), false);
  assert.equal(use(sample(t + 3, 2200)), true);
  assert.equal(history.warmup('XAUUSD'), '2/20');
  resetGuardStats();
});
