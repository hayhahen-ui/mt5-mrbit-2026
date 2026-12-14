import { Quote } from '../types';
import { getTdCache, pickEurgbpQuote } from './tdStore';

/**
 * Tầng dữ liệu thị trường THẬT — toàn bộ nguồn free, không cần API key.
 * - Vàng và bạc: Gold-API realtime. Forex: tỷ giá ngày từ Open ER-API.
 * Mọi fetch đều có timeout + fallback, không bao giờ làm sập app.
 */

const TIMEOUT_MS = 12000;

async function fetchJson(url: string): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const now = () => Date.now();

/* ---------- Theo dõi sức khỏe nguồn (phục vụ kiểm chứng) ---------- */

export interface SourceHealth {
  id: string;
  name: string;
  endpoint: string;
  serves: string;
  interval: string;
  lastOk: boolean | null; // null = chưa thử lần nào
  lastAt: number;
  latencyMs: number | null;
  error: string | null;
}

const healthMap = new Map<string, SourceHealth>();

function initSource(id: string, name: string, endpoint: string, serves: string, interval: string) {
  if (!healthMap.has(id)) {
    healthMap.set(id, { id, name, endpoint, serves, interval, lastOk: null, lastAt: 0, latencyMs: null, error: null });
  }
}

function markHealth(id: string, ok: boolean, latencyMs: number | null, error: string | null = null) {
  const h = healthMap.get(id);
  if (!h) return;
  h.lastOk = ok;
  h.lastAt = now();
  h.latencyMs = latencyMs;
  h.error = error;
}

export function getSourcesHealth(): SourceHealth[] {
  return [...healthMap.values()];
}

export const SOURCE_DEFS = [
  { id: 'gold', name: 'Gold-API', endpoint: 'https://api.gold-api.com/price/XAU', serves: 'XAUUSD realtime', interval: '20 giây' },
  { id: 'silver', name: 'Gold-API (XAG)', endpoint: 'https://api.gold-api.com/price/XAG', serves: 'XAGUSD realtime', interval: '20 giây' },
  { id: 'erapi', name: 'ER-API', endpoint: 'https://open.er-api.com/v6/latest/USD', serves: '10 cặp forex (tỷ giá ngày)', interval: '10 phút' },
] as const;

SOURCE_DEFS.forEach((d) => initSource(d.id, d.name, d.endpoint, d.serves, d.interval));

async function fetchMetalQuote(id: 'gold' | 'silver', metal: 'XAU' | 'XAG', digits: number): Promise<Quote | null> {
  const t0 = now();
  try {
    const d = await fetchJson(`https://api.gold-api.com/price/${metal}`);
    if (!Number.isFinite(d?.price) || d.price <= 0) throw new Error('bad payload');
    markHealth(id, true, now() - t0);
    return {
      symbol: metal + 'USD', price: Number(d.price.toFixed(digits)), change24h: 0,
      // Preserve provider time. A missing timestamp cannot serve as a verification sample.
      source: 'LIVE', sourceName: 'Gold-API',
      updatedAt: typeof d.updatedAt === 'string' ? Date.parse(d.updatedAt) : NaN,
      sourceAt: typeof d.updatedAt === 'string' && Number.isFinite(Date.parse(d.updatedAt)) ? Date.parse(d.updatedAt) : undefined,
      receivedAt: now(),
    };
  } catch (e) {
    markHealth(id, false, null, e instanceof Error ? e.message : 'fetch failed');
    return null;
  }
}

export const fetchGoldQuote = () => fetchMetalQuote('gold', 'XAU', 2);
export const fetchSilverQuote = () => fetchMetalQuote('silver', 'XAG', 3);

export async function fetchMetalQuotes(): Promise<Record<string, Quote>> {
  const quotes = await Promise.all([fetchGoldQuote(), fetchSilverQuote()]);
  const result: Record<string, Quote> = {};
  for (const q of quotes) if (q) result[q.symbol] = q;
  return result;
}

/** EURGBP ưu tiên hai nến cùng mốc trong cache TD, dự phòng bằng tỷ giá ngày ER-API. */
export async function fetchForexQuotes(): Promise<Quote[]> {
  const t0 = now();
  try {
    const d = await fetchJson('https://open.er-api.com/v6/latest/USD');
    const r = d?.rates;
    if (!r) throw new Error('bad payload');
    markHealth('erapi', true, now() - t0);
    const sourceAt = typeof d.time_last_update_unix === 'number' && Number.isFinite(d.time_last_update_unix)
      ? d.time_last_update_unix * 1000 : undefined;
    const receivedAt = now();
    const q = (symbol: string, price: number): Quote => ({
      symbol,
      price,
      change24h: 0,
      source: 'DAILY',
      sourceName: 'ER-API',
      updatedAt: sourceAt ?? NaN,
      sourceAt,
      receivedAt,
    });
    const jpy = (s: string) => s.endsWith('JPY');
    return [
      q('EURUSD', 1 / r.EUR),
      q('GBPUSD', 1 / r.GBP),
      q('USDJPY', r.JPY),
      q('AUDUSD', 1 / r.AUD),
      q('NZDUSD', 1 / r.NZD),
      q('USDCAD', r.CAD),
      q('USDCHF', r.CHF),
      q('EURJPY', r.JPY / r.EUR),
      q('GBPJPY', r.JPY / r.GBP),
      pickEurgbpQuote(q('EURGBP', r.GBP / r.EUR), getTdCache(), now()),
    ].map((x) => ({ ...x, price: Number(x.price.toFixed(jpy(x.symbol) ? 3 : 5)) }));
  } catch (e) {
    markHealth('erapi', false, null, e instanceof Error ? e.message : 'fetch failed');
    return [];
  }
}

/** Gom giá của 12 mã trong lần mở cockpit. */
export async function fetchAllQuotes(): Promise<Record<string, Quote>> {
  const [quotes, forex] = await Promise.all([fetchMetalQuotes(), fetchForexQuotes()]);
  for (const q of forex) quotes[q.symbol] = q;
  return quotes;
}

/** Kiểm tra lại một nguồn theo yêu cầu người dùng (nút "Kiểm tra") */
export async function testSource(id: string): Promise<boolean> {
  if (id === 'gold') return (await fetchGoldQuote()) !== null;
  if (id === 'silver') return (await fetchSilverQuote()) !== null;
  if (id === 'erapi') return (await fetchForexQuotes()).length > 0;
  return false;
}
