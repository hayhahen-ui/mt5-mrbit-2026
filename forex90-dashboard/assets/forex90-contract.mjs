/** Presentation validation. Signal generation and eligibility remain on the server. */
export const MAX_SNAPSHOT_AGE_MS = 45_000;
export const MAX_QUOTE_AGE_MS = 120_000;
const clock = (x) => Number.isSafeInteger(x) && x > 0;
const label = (x) => typeof x === 'string' && x.length > 0 && x.length <= 160;
const symbol = (x) => typeof x === 'string' && /^[A-Z]{6}$/.test(x);
const reasons = (x) => Array.isArray(x) && x.length <= 100 && x.every(label);
const within = (x, n, f) => Array.isArray(x) && x.length <= n && x.every(f);
export function validateSnapshot(s, now, previous = null) {
  if (!s || s.version !== 1 || !['live','fixture'].includes(s.mode) ||
      !label(s.instanceId) || !Number.isSafeInteger(s.sequence) || s.sequence < 1 ||
      !clock(s.generatedAt) || s.status !== 'blocked' ||
      !reasons(s.reasons) ||
      !within(s.quotes, 12, (q) => q && symbol(q.symbol) && Number.isFinite(q.price) && q.price > 0 &&
        label(q.provider) && clock(q.sourceAt) && clock(q.receivedAt) && q.sourceAt <= q.receivedAt && q.receivedAt <= s.generatedAt) ||
      !Array.isArray(s.signals) || s.signals.length !== 0 ||
      !within(s.trace, 100, (t) => t && symbol(t.symbol) && reasons(t.reasons)) ||
      new Set(s.quotes.map(q => q.symbol)).size !== s.quotes.length) throw new Error('Dữ liệu server sai định dạng.');
  if (s.generatedAt > now + 5_000 || now - s.generatedAt > MAX_SNAPSHOT_AGE_MS) {
    throw new Error('Kết quả server hết hạn hoặc đồng hồ hệ thống lệch.');
  }
  if (previous && ((s.instanceId === previous.instanceId && s.sequence < previous.sequence) ||
      s.generatedAt < previous.generatedAt)) throw new Error('Server trả về kết quả cũ hơn lần trước.');
  return s;
}

// Hide expired rows without masking the reason returned by a still-running server.
export const currentQuotes = (s, now) => s.quotes.filter(q =>
  q.sourceAt <= now + 5_000 && now - q.sourceAt < MAX_QUOTE_AGE_MS);
