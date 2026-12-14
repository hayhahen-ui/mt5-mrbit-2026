import type { NewsCalendarStatus, NewsEvent } from '../types';
import { readApiJson, apiUrl } from './apiHealth';
import { INITIAL_NEWS } from '../data/mockData';

/** Lịch ForexFactory: cache sự kiện, không cache quyết định chặn theo thời gian. */
const FF_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const FF_PROXY_URL = apiUrl('/api/ff-calendar');
const WINDOW_MIN = 30; // Giữ nguyên luật đang thực thi: ±30 phút.
const REFRESH_MS = 15 * 60_000;
const RETRY_MS = 60_000;
export const MAX_NEWS_HEALTH_AGE_MS = 2 * REFRESH_MS;

async function fetchJsonWithTimeout(url: string, ms: number): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const json = await readApiJson(res, 'Lịch tin');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // X-FF-Source may not be exposed by the cross-origin proxy. Coverage
    // must also be verified from the payload, independently of this hint.
    const source = res.headers.get('X-FF-Source');
    if (url === FF_PROXY_URL && source !== null && source !== 'upstream-live') {
      const age = /^github-cache age=(\d+)h$/.exec(source);
      if (!age || Number(age[1]) >= 7 * 24) throw new Error('Nguồn cache lịch tuần không hợp lệ');
    }
    return json;
  } finally {
    clearTimeout(t);
  }
}

const COUNTRY_CCY: Record<string, string> = {
  USD: 'USD', EUR: 'EUR', GBP: 'GBP', JPY: 'JPY',
  AUD: 'AUD', CAD: 'CAD', CHF: 'CHF', NZD: 'NZD',
};

let cachedReal: NewsEvent[] | null = null;
let lastAttemptAt: number | null = null;
let pending: Promise<void> | null = null;
let newsSourceName = 'Chưa xác minh';

export function getNewsSourceName(): string {
  return newsHealth.status === 'live' && getNewsHealth().status === 'stale'
    ? 'ForexFactory (bản lưu quá hạn)'
    : newsSourceName;
}

/** Sức khỏe nguồn lịch tin — phục vụ panel kiểm chứng */
export interface NewsSourceHealth {
  id: string;
  name: string;
  endpoint: string;
  serves: string;
  interval: string;
  lastOk: boolean | null;
  status: NewsCalendarStatus;
  /** Lúc kiểm tra được phản hồi gần nhất, không phải lúc nguồn gốc xuất bản lịch. */
  lastSuccessAt: number | null;
  lastAt: number;
  latencyMs: number | null;
  error: string | null;
  note: string;
}

const newsHealth: NewsSourceHealth = {
  id: 'forexfactory',
  name: 'ForexFactory',
  endpoint: 'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  serves: 'Lịch kinh tế tuần (tin HIGH/MED/LOW)',
  interval: '15 phút',
  lastOk: null,
  status: 'unknown',
  lastSuccessAt: null,
  lastAt: 0,
  latencyMs: null,
  error: null,
  note: 'Chưa xác minh nguồn lịch kinh tế',
};

// FF publishes a Sunday–Saturday schedule. Compare New York calendar
// dates (not elapsed 168-hour intervals) across DST and year boundaries.
const ffDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric',
});
function ffWeek(at: number): number {
  const parts = ffDate.formatToParts(at);
  const val = (key: string) => Number(parts.find(p => p.type === key)?.value);
  const date = new Date(Date.UTC(val('year'), val('month') - 1, val('day')));
  return date.setUTCDate(date.getUTCDate() - date.getUTCDay());
}

export function coversCalendarWeek(events: NewsEvent[], now: number): boolean {
  if (!Number.isFinite(now) || Math.abs(now) > 8.64e15) return false;
  const week = ffWeek(now);
  return events.some(e => typeof e.eventAt === 'number' && Number.isFinite(e.eventAt) &&
    Math.abs(e.eventAt) <= 8.64e15 && ffWeek(e.eventAt) === week);
}

export function getNewsHealth(now = Date.now()): NewsSourceHealth {
  if (newsHealth.status === 'live' && newsHealth.lastSuccessAt !== null &&
      (!Number.isFinite(now) || Math.abs(now) > 8.64e15 || now < newsHealth.lastSuccessAt ||
       now - newsHealth.lastSuccessAt >= MAX_NEWS_HEALTH_AGE_MS || ffWeek(now) !== ffWeek(newsHealth.lastSuccessAt))) {
    return { ...newsHealth, status: 'stale', lastOk: false,
      note: 'Chưa xác minh lại lịch kinh tế đúng hạn; đang hiển thị bản lưu' };
  }
  return { ...newsHealth };
}

/** Không đánh dấu bản trong UI là mới chỉ vì một panel khác vừa thử nguồn thành công. */
export function isCalendarSnapshotVerified(events: NewsEvent[], now = Date.now()): boolean {
  const health = getNewsHealth(now);
  return health.status === 'live' && health.lastSuccessAt !== null && coversCalendarWeek(events, now) &&
    events.every(e => e.calendarSource === 'live' && Number.isFinite(e.eventAt) &&
      e.calendarReadAt === health.lastSuccessAt);
}

/** Epoch thật thắng cờ inWindow. Cờ legacy chỉ dùng cho dữ liệu chưa gắn nguồn. */
export function isNewsInWindow(event: NewsEvent, now = Date.now(), minutes = WINDOW_MIN): boolean {
  if (event.calendarSource === 'fallback') return false;
  if (event.eventAt !== undefined) {
    return Number.isFinite(event.eventAt) && Math.abs(now - event.eventAt) <= minutes * 60_000;
  }
  return event.calendarSource === undefined && event.inWindow === true;
}

type FeedRow = { country?: unknown; impact?: unknown; date?: unknown; title?: unknown;
  forecast?: unknown; previous?: unknown; actual?: unknown };

function parseFF(raw: unknown): NewsEvent[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('Lịch kinh tế không có dữ liệu hợp lệ');
  const out: NewsEvent[] = [];
  raw.forEach((row: unknown, i) => {
    if (!row || typeof row !== 'object') return;
    const e = row as FeedRow;
    const ccy = COUNTRY_CCY[String(e.country || '').toUpperCase()];
    const impact = String(e.impact || '').toLowerCase();
    if (!ccy || impact === 'holiday') return;
    // Không đoán múi giờ cho ngày chỉ có giờ địa phương hoặc tin "Tentative".
    const eventAt = typeof e.date === 'string' && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(e.date)
      ? Date.parse(e.date) : NaN;
    if (!Number.isFinite(eventAt)) {
      if (impact === 'high') throw new Error('Có tin HIGH nhưng giờ sự kiện chưa xác minh được');
      return;
    }
    out.push({
      id: `ff-${i}`,
      eventAt,
      time: new Date(eventAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }),
      currency: ccy,
      impact: impact === 'high' ? 'HIGH' : impact === 'medium' ? 'MED' : 'LOW',
      title: String(e.title || '—'),
      forecast: String(e.forecast || '-'),
      previous: String(e.previous || '-'),
      actual: typeof e.actual === 'string' ? e.actual : undefined,
      inWindow: false,
    });
  });
  if (!out.length) throw new Error('Lịch kinh tế không có sự kiện có giờ hợp lệ');
  return out;
}

function snapshot(now = Date.now()): NewsEvent[] {
  const status = getNewsHealth(now).status;
  const rank = { HIGH: 0, MED: 1, LOW: 2 };
  if (!cachedReal) {
    // Mẫu chỉ để minh họa giao diện; không bịa giờ sự kiện/không tạo cờ chặn.
    return INITIAL_NEWS.map(n => ({ ...n, calendarSource: 'fallback', inWindow: false }));
  }
  const calendarSource: NewsEvent['calendarSource'] = status === 'live' ? 'live' : 'stale';
  return cachedReal
    .map(n => ({ ...n, calendarSource, calendarReadAt: newsHealth.lastSuccessAt ?? undefined,
      inWindow: isNewsInWindow(n, now) }))
    .sort((a, b) => Number(b.inWindow) - Number(a.inWindow) ||
      rank[a.impact] - rank[b.impact] || (a.eventAt ?? 0) - (b.eventAt ?? 0));
}

async function refreshCalendar(): Promise<void> {
  const startedAt = Date.now();
  // Proxy dùng cache lịch tuần và chống CORS. Upstream trực tiếp là dự phòng.
  const candidates = [
    { url: FF_PROXY_URL, label: 'ForexFactory (qua proxy nội bộ)' },
    { url: FF_URL, label: 'ForexFactory (trực tiếp)' },
  ];
  const errors: string[] = [];
  for (const { url, label } of candidates) {
    try {
      const parsed = parseFF(await fetchJsonWithTimeout(url, 15_000));
      const finishedAt = Date.now();
      if (!coversCalendarWeek(parsed, finishedAt)) throw new Error('Lịch không có sự kiện thuộc tuần hiện tại');
      cachedReal = parsed;
      newsSourceName = label;
      newsHealth.status = 'live';
      newsHealth.lastOk = true;
      newsHealth.lastAt = finishedAt;
      newsHealth.lastSuccessAt = finishedAt;
      newsHealth.latencyMs = finishedAt - startedAt;
      newsHealth.error = null;
      newsHealth.note = `${label}; đã đọc được lịch, không xác nhận thời điểm nguồn gốc cập nhật`;
      return;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : 'Không kết nối được');
    }
  }
  newsHealth.status = cachedReal ? 'stale' : 'fallback';
  newsSourceName = cachedReal ? 'ForexFactory (bản lưu; chưa xác minh lại)' : 'Lịch mẫu (chưa xác minh)';
  newsHealth.lastOk = false;
  newsHealth.lastAt = Date.now();
  newsHealth.latencyMs = null;
  newsHealth.error = errors.join(' · ');
  newsHealth.note = cachedReal
    ? 'Không làm mới được lịch; giữ bản lưu để hiển thị và cảnh báo các giờ đã biết'
    : 'Không lấy được lịch thật; dữ liệu minh họa không dùng để chặn tín hiệu';
}

export async function fetchEconomicCalendar(force = false): Promise<NewsEvent[]> {
  const now = Date.now();
  const lastSuccess = newsHealth.lastSuccessAt;
  if (!pending && !force) {
    if (getNewsHealth(now).status === 'live' && lastSuccess !== null && now >= lastSuccess &&
        now - lastSuccess < REFRESH_MS) return snapshot(now);
    if (lastAttemptAt !== null && now >= lastAttemptAt && now - lastAttemptAt < RETRY_MS) {
      return snapshot(now);
    }
  }
  if (!pending) {
    lastAttemptAt = now;
    pending = refreshCalendar().finally(() => { pending = null; });
  }
  await pending;
  return snapshot();
}

export async function testNewsSource(): Promise<boolean> {
  await fetchEconomicCalendar(true);
  return getNewsHealth().status === 'live';
}

/** Tin HIGH gần một mã trong ±minutes phút — dùng cho market snapshot. */
export function newsNearSymbol(
  symbol: string,
  news: NewsEvent[],
  symbolCurrencies: (sym: string) => string[],
  minutes = 60,
  now = Date.now(),
): string[] {
  const ccys = symbolCurrencies(symbol);
  return news
    .filter(n => n.impact === 'HIGH' && ccys.includes(n.currency) && isNewsInWindow(n, now, minutes))
    .map(n => `${n.currency} ${n.title} (${n.time})`);
}
