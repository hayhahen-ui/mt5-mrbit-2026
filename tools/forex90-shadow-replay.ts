/**
 * Offline comparison harness. Reads chronological, normalized JSONL from stdin.
 * No provider calls, accounts, database, order actions, or notifications.
 */
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { INITIAL_ASSETS } from '../src/data/mockData';
import { evaluateSignal, PriceHistory } from '../src/lib/signalEngine';
import { assessSignalSafety, type CalendarStatus } from '../src/lib/signalSafety';
import { validGateCondition, type KnowledgeEntry, type RuleCondition } from '../src/lib/knowledge';
import { isFreshLiveQuote } from '../src/lib/quoteFreshness';
import { coversCalendarWeek, MAX_NEWS_HEALTH_AGE_MS } from '../src/lib/news';
import { marketClosed } from '../src/lib/sessions';
import type { Asset, NewsEvent, Signal } from '../src/types';

const assets = new Map(INITIAL_ASSETS.map(asset => [asset.symbol, asset]));
const statuses = new Set<CalendarStatus>(['unknown', 'live', 'stale', 'fallback']);
const currencies = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF']);
const epoch = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1_000_000_000_000 && n <= 8_640_000_000_000_000;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

type Source = 'LIVE' | 'DAILY' | 'OFFLINE';
type Row = {
  at: number; symbol: string; sourceAt: number | null; receivedAt: number;
  price: number; source: Source; spread: number; calendarStatus: CalendarStatus; calendarReadAt: number | null; news: NewsEvent[]; knowledge: KnowledgeEntry[] | null;
};

const isCondition = (c: unknown): c is RuleCondition =>
  plain(c) && (!Array.isArray(c.value) || c.value.length <= 100) && validGateCondition(c as unknown as RuleCondition);
const isKnowledge = (k: unknown): k is KnowledgeEntry =>
  plain(k) && typeof k.id === 'string' && k.id.length > 0 && typeof k.rule === 'string' &&
  k.rule.length > 0 && k.rule.length <= 500 &&
  Array.isArray(k.conditions) && k.conditions.length <= 50 && k.conditions.every(isCondition) &&
  (k.confidence === 'cao' || k.confidence === 'trung-binh' || k.confidence === 'thap') &&
  (k.effect === 'block' || k.effect === 'warn' || k.effect === 'research') &&
  (k.label === 'FACT' || k.label === 'TINH_TOAN' || k.label === 'SUY_LUAN' || k.label === 'CHUA_XAC_MINH') &&
  typeof k.sampleSize === 'number' && Number.isSafeInteger(k.sampleSize) && k.sampleSize >= 0 &&
  typeof k.source === 'string' && k.source.length > 0 && epoch(k.createdAt) && epoch(k.updatedAt) &&
  k.createdAt <= k.updatedAt && typeof k.active === 'boolean';

function parse(v: unknown): Row {
  if (!plain(v) || !epoch(v.at) || typeof v.symbol !== 'string' || !assets.has(v.symbol) ||
    (v.source !== 'LIVE' && v.source !== 'DAILY' && v.source !== 'OFFLINE') || !positive(v.price) ||
    (v.sourceAt !== null && !epoch(v.sourceAt)) || !epoch(v.receivedAt) || v.receivedAt > v.at ||
    typeof v.spread !== 'number' || !Number.isFinite(v.spread) || v.spread < 0)
    throw new Error('Quote không hợp lệ: cần mã hỗ trợ và giờ nguồn/giờ nhận/giờ đánh giá rõ ràng.');
  let status = v.calendarStatus === undefined ? 'unknown' : v.calendarStatus;
  if (typeof status !== 'string' || !statuses.has(status as CalendarStatus)) throw new Error('calendarStatus không hợp lệ.');
  const fields = v.news === undefined ? [] : v.news;
  if (!Array.isArray(fields) || fields.length > 300) throw new Error('Lịch tin không hợp lệ (trần 300 sự kiện mỗi dòng).');
  const calendarReadAt = v.calendarReadAt ?? null;
  if (calendarReadAt !== null && !epoch(calendarReadAt)) throw new Error('Giờ đọc lịch không hợp lệ.');
  if (status === 'live') {
    if (calendarReadAt === null || calendarReadAt > v.at || fields.length === 0) status = 'unknown';
    else if (v.at - calendarReadAt >= MAX_NEWS_HEALTH_AGE_MS) status = 'stale';
  }
  const news: NewsEvent[] = fields.map((item, i) => {
    if (!plain(item) || !epoch(item.eventAt) || typeof item.currency !== 'string' || !currencies.has(item.currency)
      || (item.impact !== 'HIGH' && item.impact !== 'MED' && item.impact !== 'LOW')) throw new Error('Thiếu giờ epoch, currency hoặc mức độ tin.');
    return {
      id: String(i), time: new Date(item.eventAt).toISOString(), eventAt: item.eventAt, calendarReadAt: calendarReadAt ?? undefined,
      calendarSource: status === 'live' ? 'live' : status === 'stale' ? 'stale' : 'fallback',
      impact: item.impact, currency: item.currency as NewsEvent['currency'], title: 'Sự kiện từ dữ liệu replay',
      forecast: '-', previous: '-', inWindow: false,
    };
  });
  if (status === 'live' && !coversCalendarWeek(news, v.at)) {
    status = 'stale';
    for (const item of news) item.calendarSource = 'stale';
  }
  const knowledge = v.knowledge === undefined || v.knowledge === null ? null : v.knowledge;
  if (knowledge !== null && (!Array.isArray(knowledge) || knowledge.length > 500 ||
    !knowledge.every(isKnowledge) || knowledge.some(k => k.updatedAt > (v.at as number)) ||
    new Set(knowledge.map(k => k.id)).size !== knowledge.length))
    throw new Error('Snapshot luật không hợp lệ, trùng ID hoặc dùng dữ liệu tương lai.');
  return {
    at: v.at, symbol: v.symbol, price: v.price, sourceAt: v.sourceAt,
    receivedAt: v.receivedAt, source: v.source, spread: v.spread, calendarStatus: status as CalendarStatus, calendarReadAt, news, knowledge,
  };
}

export function createForex90Replay() {
  const history = new PriceHistory();
  const lastSource = new Map<string, number>();
  const prior = new Map<string, Signal>();
  let lastAt = 0;
  return (input: unknown) => {
    const row = parse(input);
    if (row.at < lastAt) throw new Error('Các dòng phải theo thứ tự giờ đánh giá tăng dần.');
    lastAt = row.at;
    const { at, symbol, sourceAt, receivedAt, price, source, spread, calendarStatus, calendarReadAt, news, knowledge } = row;
    const origin = { at, symbol, sourceAt, receivedAt, source, calendarStatus, calendarReadAt, knowledgeReady: knowledge !== null };
    const marketOpen = !marketClosed(new Date(at));
    const previousSourceAt = lastSource.get(symbol);
    const id = sourceAt === null ? null : `${symbol}:${sourceAt}`;
    const emit = (status: string, reasons: string[] = [], signal?: Signal, rr?: number, warnings: string[] = []) => ({
      mode: 'shadow-replay', id, ...origin, status, reasons, warnings, warmup: history.warmup(symbol),
      signalId: signal?.id ?? null, direction: signal?.direction ?? null, verdict: signal?.verdict ?? null, rr: rr ?? null,
    });
    if (sourceAt !== null && previousSourceAt !== undefined && sourceAt <= previousSourceAt)
      return emit('skipped', [sourceAt === previousSourceAt ? 'Trùng giờ nguồn' : 'Giờ nguồn lùi']);
    const asset: Asset = {
      ...assets.get(symbol)!, price, spread, dataSource: source, sourceName: 'fixture-normalized',
      sourceAt: sourceAt ?? undefined, receivedAt, updatedAt: sourceAt ?? undefined,
    };
    if ((sourceAt !== null && sourceAt > receivedAt) || !isFreshLiveQuote(asset, at))
      return emit('blocked-feed', ['Thiếu giá LIVE đủ mới và đúng trình tự'], undefined);
    // isFreshLiveQuote only accepts a finite source timestamp.
    lastSource.set(symbol, asset.sourceAt);
    history.push(symbol, price, asset.sourceAt);
    const { signal, snapshot } = evaluateSignal({
      previousSignal: prior.get(symbol), asset, price, change24h: 0, dataSource: source, sourceName: 'fixture-normalized',
      news, equity: 1, riskPct: 1,
    }, history, false, at);
    if (!signal) {
      prior.delete(symbol);
      return emit('warming');
    }
    prior.set(symbol, signal);
    const gate = assessSignalSafety({ signal, asset, news, calendarStatus, snapshot, knowledge: knowledge ?? [], knowledgeReady: knowledge !== null, marketOpen, now: at });
    return emit(gate.allowed ? 'eligible-local-rules' : 'blocked', gate.reasons, signal, gate.entry.rr, gate.warnings);
  };
}

async function main() {
  const ingest = createForex90Replay();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const text of lines) {
    lineNumber++;
    if (!text.trim()) continue;
    if (text.length > 256_000) throw new Error(`Dòng ${lineNumber} quá lớn.`);
    try {
      process.stdout.write(JSON.stringify(ingest(JSON.parse(text))) + '\n');
    } catch (error) {
      throw new Error(`Dòng ${lineNumber}: ${error instanceof SyntaxError ? 'JSON không hợp lệ.' : (error as Error).message}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
