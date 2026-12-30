/**
 * quoteGuard.ts — Lưới lọc "tick ảo" (bad-tick guard).
 * Vấn đề thật (10/10/2026): Gold-API thoáng trả giá stale 2652.4 thay vì 4195.6
 * (rớt 37% trong 1 poll) → P&L/Equity ảo +$462.96, suýt khiến bot auto-chốt TP nhầm.
 * Nguyên tắc: mọi quote đều qua đây trước khi vào giá/heatmap/engine.
 * - Nhảy quá ngưỡng theo loại tài sản → TỪ CHỐI, giữ giá cũ, không ghi history.
 * - 3 poll liên tiếp đồng thuận mức giá mới (±0.5%) → chấp nhận (gap thật, vd mở cửa cuối tuần).
 * - Không bao giờ tự "sửa" giá — chỉ chấp nhận hoặc từ chối.
 */

/** Ngưỡng nhảy tối đa cho 1 poll (60s) — biến động thật trong 60s không bao giờ vượt */
const MAX_JUMP: Record<string, number> = {
  Forex: 0.02,   // 2%
  Metals: 0.02,  // 2%
};
/** Số poll liên tiếp đồng thuận để chấp nhận gap thật */
const CONFIRM_NEEDED = 3;
/** Dung sai đồng thuận giữa các poll */
const CONFIRM_TOL = 0.005;

export const METAL_TTL_MS = 60_000;
export const FOREX_TTL_MS = 15 * 60_000;

export function quoteTtlMs(symbol: string): number {
  return categoryOf(symbol) === 'Metals' ? METAL_TTL_MS : FOREX_TTL_MS;
}

export function freshSourceTime(symbol: string, at: number | undefined, now: number): boolean {
  const ttl = quoteTtlMs(symbol);
  return at !== undefined && Number.isSafeInteger(at) && at > 0 && at <= now && now - at < ttl;
}

export function quoteLabel(asset: { symbol: string; updatedAt?: number; dataSource?: string }, now: number) {
  if (asset.dataSource !== 'LIVE') return asset.dataSource ?? 'OFFLINE';
  return freshSourceTime(asset.symbol, asset.updatedAt, now) ? 'LIVE' : 'STALE';
}

export interface ExpirableQuoteLike {
  symbol: string;
  updatedAt?: number;
  dataSource?: string;
  source?: string;
}

export interface QuoteExpiryTimerOptions {
  now?: () => number;
  setTimer?: (cb: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

export function quoteExpiresAt(item: ExpirableQuoteLike | null | undefined, now: number): number | null {
  if (!item || typeof item.symbol !== 'string') return null;
  const src = item.dataSource ?? item.source;
  if (src !== 'LIVE') return null;
  if (!freshSourceTime(item.symbol, item.updatedAt, now)) return null;
  return (item.updatedAt as number) + quoteTtlMs(item.symbol);
}

/**
 * Đặt timer tự động hết hạn báo giá/tín hiệu LIVE đúng mốc TTL kể cả khi không có quote hay sự kiện mới.
 * Tự động nối tiếp nhiều mốc hết hạn khác nhau và trả về hàm cleanup hủy timer an toàn, idempotent.
 */
export function scheduleQuoteExpiryTimer(
  quotes: Iterable<ExpirableQuoteLike | null | undefined> | ExpirableQuoteLike | null | undefined,
  onExpire: (expiredAtMs: number) => void,
  opts: QuoteExpiryTimerOptions = {}
): () => void {
  const getNow = opts.now ?? (() => Date.now());
  const setTimer = opts.setTimer ?? ((cb: () => void, ms: number) => globalThis.setTimeout(cb, ms));
  const clearTimer = opts.clearTimer ?? ((id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id));

  const list: Array<ExpirableQuoteLike | null | undefined> =
    quotes == null
      ? []
      : typeof (quotes as Iterable<ExpirableQuoteLike | null | undefined>)[Symbol.iterator] === 'function'
        ? Array.from(quotes as Iterable<ExpirableQuoteLike | null | undefined>)
        : [quotes as ExpirableQuoteLike];

  const initialNow = getNow();
  const deadlines = [
    ...new Set(
      list
        .map((q) => quoteExpiresAt(q, initialNow))
        .filter((at): at is number => at !== null && at > initialNow)
    ),
  ].sort((a, b) => a - b);

  if (deadlines.length === 0) {
    return () => {};
  }

  let disposed = false;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let idx = 0;

  const armNext = (minDelayMs = 0) => {
    if (disposed || idx >= deadlines.length) return;
    const target = deadlines[idx];
    const delay = Math.max(minDelayMs, Math.ceil(target - getNow()));
    timerId = setTimer(() => {
      timerId = undefined;
      if (disposed) return;
      const currentNow = getNow();
      if (currentNow < target) {
        armNext(1);
        return;
      }
      while (idx < deadlines.length && deadlines[idx] <= currentNow) {
        idx += 1;
      }
      onExpire(currentNow);
      if (!disposed && idx < deadlines.length) {
        armNext(0);
      }
    }, delay);
  };

  armNext(0);

  return () => {
    if (disposed) return;
    disposed = true;
    if (timerId !== undefined) {
      clearTimer(timerId);
      timerId = undefined;
    }
  };
}

function categoryOf(symbol: string): string {
  if (symbol === 'XAUUSD' || symbol === 'XAGUSD') return 'Metals';
  return 'Forex';
}

interface Pending { price: number; count: number }
const pending = new Map<string, Pending>();

export interface RejectedTick { sym: string; old: number; bad: number; at: number; jumpPct: number }
const rejectedLog: RejectedTick[] = [];
let rejectedCount = 0;

export interface GuardResult {
  accept: boolean;
  /** Giá để dùng tiếp: giá mới nếu chấp nhận, giá cũ nếu từ chối */
  price: number;
  reason?: string;
}

export function guardQuote(symbol: string, newPrice: number, oldPrice: number): GuardResult {
  if (!(oldPrice > 0) || !(newPrice > 0) || !Number.isFinite(newPrice)) {
    return { accept: true, price: newPrice };
  }
  const maxJump = MAX_JUMP[categoryOf(symbol)] ?? 0.02;
  const jump = Math.abs(newPrice - oldPrice) / oldPrice;
  if (jump <= maxJump) {
    pending.delete(symbol);
    return { accept: true, price: newPrice };
  }
  // Vượt ngưỡng → cần xác nhận
  const p = pending.get(symbol);
  if (p && Math.abs(newPrice - p.price) / p.price < CONFIRM_TOL) {
    p.count += 1;
    if (p.count >= CONFIRM_NEEDED) {
      pending.delete(symbol);
      return { accept: true, price: newPrice, reason: `gap thật (${CONFIRM_NEEDED} poll xác nhận)` };
    }
    return { accept: false, price: oldPrice, reason: `chờ xác nhận gap (${p.count}/${CONFIRM_NEEDED})` };
  }
  pending.set(symbol, { price: newPrice, count: 1 });
  rejectedCount += 1;
  rejectedLog.push({ sym: symbol, old: oldPrice, bad: newPrice, at: Date.now(), jumpPct: jump * 100 });
  if (rejectedLog.length > 20) rejectedLog.shift();
  try {
    window.dispatchEvent(new CustomEvent('badtick', {
      detail: { sym: symbol, old: oldPrice, bad: newPrice, jumpPct: jump * 100 },
    }));
  } catch { /* noop */ }
  return { accept: false, price: oldPrice, reason: `nhảy ${ (jump * 100).toFixed(1)}% > ngưỡng ${(maxJump * 100).toFixed(0)}%` };
}

/** Thống kê cho panel chẩn đoán */
export function guardStats(): { rejected: number; log: RejectedTick[] } {
  return { rejected: rejectedCount, log: [...rejectedLog].reverse() };
}

/** Reset bộ đếm (khi user reset toàn bộ) */
export function resetGuardStats(): void {
  rejectedCount = 0;
  rejectedLog.length = 0;
  pending.clear();
}
