/**
 * tdStore.ts — Kho nến TwelveData (RAM + IndexedDB).
 * 10 mã, tối đa 288 nến M5/mã, làm mới mỗi 30 phút.
 */
import { TdCandle } from './twelvedata';
import type { Quote } from '../types';
import { marketKv } from './marketKv';

export interface TdCache {
  at: number;
  candles: Record<string, TdCandle[]>;
  // Chỉ đánh dấu từng mã sau lần fetch UTC đầu tiên. Không tin timestamp Exchange cũ.
  utcAsOf?: Record<string, number>;
}

// Ghép đúng thời điểm mở nến. H/L xấp xỉ vì cực trị hai cặp có thể khác thời điểm.
export function crossBars(eur: TdCandle[], gbp: TdCandle[]): TdCandle[] {
  const byTime = new Map(gbp.filter(b => Number.isFinite(b?.t)).map(b => [b.t, b]));
  return eur.flatMap(a => {
    const b = byTime.get(a?.t);
    if (!b) return [];
    // Giữ mốc có close lỗi để picker không lùi sang một giá cũ rồi gắn LIVE.
    const c = Number.isFinite(a.c) && a.c > 0 && Number.isFinite(b.c) && b.c > 0 ? a.c / b.c : NaN;
    return [{ t: a.t, o: a.o / b.o, c, h: a.h / b.l, l: a.l / b.h }];
  });
}

export function pickEurgbpQuote(erQuote: Quote, cache: TdCache | null, now: number): Quote {
  const eur = cache?.candles?.EURUSD, gbp = cache?.candles?.GBPUSD;
  if (!Array.isArray(eur) || !Array.isArray(gbp) || !Number.isFinite(now)) return erQuote;

  // Quote nhận cả nến đang hình thành. Shadow lọc nến chưa đóng trước khi ghép.
  let latest: TdCandle | undefined;
  for (const bar of crossBars(eur, gbp)) {
    if (!latest || bar.t > latest.t) latest = bar;
  }
  if (!latest || latest.t > now || now - (latest.t + 300_000) > 35 * 60_000) return erQuote;
  const price = Number(latest.c.toFixed(5));
  if (!Number.isFinite(price) || price <= 0) return erQuote;
  return { symbol: 'EURGBP', price, change24h: 0, source: 'LIVE',
    sourceName: 'TwelveData EURUSD/GBPUSD',
    updatedAt: Math.min(latest.t + 300_000, cache!.utcAsOf?.EURUSD ?? cache!.at,
      cache!.utcAsOf?.GBPUSD ?? cache!.at, now) };
}

export function getTdCache(): TdCache | null {
  return marketKv.td.get();
}

export function setTdCache(candles: Record<string, TdCandle[]>, utcAsOf: Record<string, number> = {}) {
  const value = { at: Date.now(), candles, utcAsOf };
  marketKv.td.change(() => value);
}

/** Merge thêm nến mới vào cache (dedupe theo timestamp). */
export function mergeTdCandles(symbol: string, fresh: TdCandle[], keep = 288, requestedAt = Date.now()): TdCandle[] {
  const at = Date.now();
  return marketKv.td.change(cache => mergedCache(cache, symbol, fresh, keep, requestedAt, at))!.candles[symbol] ?? [];
}

function mergedCache(cache: TdCache | null, symbol: string, fresh: TdCandle[], keep: number, requestedAt: number, at: number) {
  const utcAsOf = cache?.utcAsOf || {};
  const previous = utcAsOf[symbol] ?? 0;
  if (cache && previous > requestedAt) return cache;
  // Nến đang chạy ở lần đọc trước không tự trở thành nến đã chốt khi đồng hồ chạy qua biên.
  const merged = new Map<number, TdCandle>();
  for (const c of cache?.candles[symbol] || []) {
    if (c.t + 300_000 <= previous) merged.set(c.t, c);
  }
  for (const c of fresh) merged.set(c.t, c);
  const out = [...merged.values()].sort((a, b) => a.t - b.t).slice(-keep);
  return { at, candles: { ...cache?.candles, [symbol]: out }, utcAsOf: { ...utcAsOf, [symbol]: requestedAt } };
}

export function tdCacheSize(): number {
  return marketKv.td.size;
}
