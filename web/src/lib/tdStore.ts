/**
 * tdStore.ts — Kho nến TwelveData (localStorage, một phần của masterdata).
 * 10 mã, tối đa 288 nến M5/mã, làm mới mỗi 30 phút.
 */
import { TdCandle } from './twelvedata';
import type { Quote } from '../types';
import { TD_BAR_MS, tdCandleSourceTime } from './quoteFreshness';

const KEY = 'nexuspilot-td-candles-v1';

export interface TdCache {
  at: number;
  candles: Record<string, TdCandle[]>;
  // Chỉ đánh dấu từng mã sau lần fetch UTC đầu tiên. Không tin timestamp Exchange cũ.
  utcAsOf?: Record<string, number>;
  receivedAt?: Record<string, number>;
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
  if (!latest || latest.t > now || now - (latest.t + TD_BAR_MS) > 35 * 60_000) return erQuote;
  const eurRequestAt = cache?.utcAsOf?.EURUSD;
  const gbpRequestAt = cache?.utcAsOf?.GBPUSD;
  if (typeof eurRequestAt !== 'number' || typeof gbpRequestAt !== 'number'
      || eurRequestAt > now || gbpRequestAt > now) return erQuote;
  const sourceAt = tdCandleSourceTime(latest.t, Math.min(eurRequestAt, gbpRequestAt));
  if (sourceAt === undefined) return erQuote;
  const eurReceivedAt = cache?.receivedAt?.EURUSD;
  const gbpReceivedAt = cache?.receivedAt?.GBPUSD;
  const receivedAt = typeof eurReceivedAt === 'number' && typeof gbpReceivedAt === 'number'
    ? Math.max(eurReceivedAt, gbpReceivedAt) : undefined;
  const price = Number(latest.c.toFixed(5));
  if (!Number.isFinite(price) || price <= 0) return erQuote;
  return { symbol: 'EURGBP', price, change24h: 0, source: 'LIVE',
    sourceName: 'TwelveData EURUSD/GBPUSD', updatedAt: sourceAt, sourceAt, receivedAt };
}

export function getTdCache(): TdCache | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    if (!d || typeof d !== 'object' || !d.candles) return null;
    return d as TdCache;
  } catch { return null; }
}

export function setTdCache(candles: Record<string, TdCandle[]>, utcAsOf: Record<string, number> = {}, receivedAt?: Record<string, number>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), candles, utcAsOf, receivedAt }));
  } catch { /* noop */ }
}

/** Merge thêm nến mới vào cache (dedupe theo timestamp). */
export function mergeTdCandles(symbol: string, fresh: TdCandle[], keep = 288, requestedAt = Date.now(), receivedAt = Date.now()): TdCandle[] {
  const cache = getTdCache();
  const utcAsOf = cache?.utcAsOf || {};
  const previous = utcAsOf[symbol] ?? 0;
  if (previous > requestedAt) return cache?.candles[symbol] || [];
  // Nến đang chạy ở lần đọc trước không tự trở thành nến đã chốt khi đồng hồ chạy qua biên.
  const merged = new Map<number, TdCandle>();
  for (const c of cache?.candles[symbol] || []) {
    if (c.t + TD_BAR_MS <= previous) merged.set(c.t, c);
  }
  for (const c of fresh) merged.set(c.t, c);
  const out = [...merged.values()].sort((a, b) => a.t - b.t).slice(-keep);
  setTdCache({ ...cache?.candles, [symbol]: out }, { ...utcAsOf, [symbol]: requestedAt },
    { ...cache?.receivedAt, [symbol]: receivedAt });
  return out;
}

export function tdCacheSize(): number {
  try { return (localStorage.getItem(KEY) || '').length * 2; } catch { return 0; }
}
