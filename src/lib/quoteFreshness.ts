import type { DataSource } from '../types';

export const MAX_LIVE_QUOTE_AGE_MS = 15 * 60_000;
export const TD_BAR_MS = 5 * 60_000;

type QuoteClock = { receivedAt?: number; price: number; sourceAt?: number; source?: DataSource; dataSource?: DataSource };

export type QuoteFreshness = 'fresh' | 'stale' | 'unknown' | 'daily' | 'offline';

// Never infer event time from a request, cached receipt, or legacy updatedAt.
export function quoteSourceAge(q: { sourceAt?: number } | undefined, now = Date.now()): number | undefined {
  const at = q?.sourceAt;
  return typeof at === 'number' && Number.isFinite(at) && at > 0 && Number.isFinite(now) && at <= now ? now - at : undefined;
}

export function liveQuoteStatus(q: QuoteClock | undefined, now = Date.now(), maxAgeMs = MAX_LIVE_QUOTE_AGE_MS): QuoteFreshness {
  if (!q || !Number.isFinite(q.price) || q.price <= 0) return 'offline';
  const source = q.source ?? q.dataSource;
  if (source === 'DAILY') return 'daily';
  if (source !== 'LIVE') return 'offline';
  if (!validReceiptOrder(q, now)) return 'unknown';
  const age = quoteSourceAge(q, now);
  return age === undefined ? 'unknown' : age < maxAgeMs ? 'fresh' : 'stale';
}

export function isFreshLiveQuote<T extends QuoteClock>(q: T | undefined, now = Date.now(), maxAgeMs = MAX_LIVE_QUOTE_AGE_MS): q is T & { sourceAt: number } {
  return liveQuoteStatus(q, now, maxAgeMs) === 'fresh';
}

export function isNewFreshLiveQuote<T extends QuoteClock>(
  q: T | undefined, previousSourceAt: number | undefined, now = Date.now(),
): q is T & { sourceAt: number } {
  return isFreshLiveQuote(q, now) && (previousSourceAt === undefined || q.sourceAt > previousSourceAt);
}

export const QUOTE_STATUS_LABEL: Record<QuoteFreshness, string> = {
  fresh: 'Giá LIVE đủ mới',
  stale: 'Giá LIVE đã cũ',
  unknown: 'Không xác minh được giờ nguồn',
  daily: 'Tỷ giá ngày — chỉ tham khảo',
  offline: 'Chưa có giá LIVE',
};

/** Timestamp comes from the upstream bar. For an in-progress bar the opening
 * time is a conservative lower bound; its nominal close is not observable yet.
 * A bar fetched before close never becomes a confirmed closed observation later.
 */
export function tdCandleSourceTime(openAt: number, requestedAt: number): number | undefined {
  if (!Number.isFinite(openAt) || openAt <= 0 || !Number.isFinite(requestedAt) || openAt > requestedAt) return undefined;
  return openAt + TD_BAR_MS <= requestedAt ? openAt + TD_BAR_MS : openAt;
}

/** Preserve the last upstream watermark per symbol and provider. An out-of-order
 * response (or loss of timestamp after a known one) must not replace it.
 */
export function quoteIsOutOfOrder(next: { sourceAt?: number; receivedAt?: number },
  prior: { sourceAt?: number; receivedAt?: number } | undefined): boolean {
  if (!prior || prior.sourceAt === undefined) return false;
  if (next.sourceAt === undefined || next.sourceAt < prior.sourceAt) return true;
  return next.sourceAt === prior.sourceAt && next.receivedAt !== undefined
    && prior.receivedAt !== undefined && next.receivedAt < prior.receivedAt;
}

/** Receipt is optional on legacy records, but cannot precede the source
 * observation or be in the future when provided. */
export function validReceiptOrder(q: { sourceAt?: number; receivedAt?: number }, now: number): boolean {
  return q.receivedAt === undefined || (Number.isFinite(q.receivedAt) && q.receivedAt > 0 &&
    q.receivedAt <= now && (q.sourceAt === undefined || q.sourceAt <= q.receivedAt));
}
