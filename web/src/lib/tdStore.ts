/**
 * tdStore.ts — Kho nến TwelveData (localStorage, một phần của masterdata).
 * 10 mã, tối đa 288 nến M5/mã, làm mới mỗi 30 phút.
 */
import { TdCandle } from './twelvedata';

const KEY = 'nexuspilot-td-candles-v1';

export interface TdCache {
  at: number;
  candles: Record<string, TdCandle[]>;
  // Chỉ đánh dấu từng mã sau lần fetch UTC đầu tiên. Không tin timestamp Exchange cũ.
  utcAsOf?: Record<string, number>;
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

export function setTdCache(candles: Record<string, TdCandle[]>, utcAsOf: Record<string, number> = {}) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), candles, utcAsOf }));
  } catch { /* noop */ }
}

/** Merge thêm nến mới vào cache (dedupe theo timestamp). */
export function mergeTdCandles(symbol: string, fresh: TdCandle[], keep = 288, requestedAt = Date.now()): TdCandle[] {
  const cache = getTdCache();
  const utcAsOf = cache?.utcAsOf || {};
  const previous = utcAsOf[symbol] ?? 0;
  if (previous > requestedAt) return cache?.candles[symbol] || [];
  // Nến đang chạy ở lần đọc trước không tự trở thành nến đã chốt khi đồng hồ chạy qua biên.
  const merged = new Map<number, TdCandle>();
  for (const c of cache?.candles[symbol] || []) {
    if (c.t + 300_000 <= previous) merged.set(c.t, c);
  }
  for (const c of fresh) merged.set(c.t, c);
  const out = [...merged.values()].sort((a, b) => a.t - b.t).slice(-keep);
  setTdCache({ ...cache?.candles, [symbol]: out }, { ...utcAsOf, [symbol]: requestedAt });
  return out;
}

export function tdCacheSize(): number {
  try { return (localStorage.getItem(KEY) || '').length * 2; } catch { return 0; }
}
