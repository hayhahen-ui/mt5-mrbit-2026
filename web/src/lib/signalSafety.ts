import type { Asset, MarketSnapshot, NewsEvent, Signal } from '../types';
import { checkNewsFilter, maxScore, totalScore } from './scoring';
import { entryGate } from './signalEngine';
import { isFreshLiveQuote } from './quoteFreshness';
import { gateSignal } from './signalGate';
import { validGateRule, type KnowledgeEntry } from './knowledge';
import { newsNearSymbol } from './news';
import { currenciesForSymbol } from './symbolNews';

export type CalendarStatus = 'unknown' | 'live' | 'stale' | 'fallback';

export function assessSignalSafety(input: {
  signal: Signal; asset: Asset; news: NewsEvent[]; calendarStatus: CalendarStatus;
  snapshot?: MarketSnapshot; knowledge: KnowledgeEntry[]; knowledgeReady: boolean; marketOpen: boolean; now?: number;
}) {
  const { signal, asset, snapshot, marketOpen, calendarStatus } = input;
  const now = input.now ?? Date.now();
  const reasons: string[] = [];
  if (!input.knowledgeReady || !input.knowledge.every(validGateRule)) reasons.push('Chưa xác minh bộ luật kiểm duyệt từ server');
  if (!marketOpen) reasons.push('Thị trường đóng cửa');
  if (asset.symbol !== signal.symbol || !isFreshLiveQuote(asset, now)) reasons.push('Thiếu giá LIVE đủ mới từ nguồn');
  if (!Number.isFinite(asset.spread) || asset.spread < 0 || asset.spread > 2.5) reasons.push('Spread không đạt ngưỡng 2,5 pips');
  if (calendarStatus !== 'live' || input.news.some(event => event.calendarSource !== 'live')) reasons.push('Chưa có lịch tin thật đủ mới');
  const news = checkNewsFilter(signal.symbol, input.news, now);
  if (news.blocked) reasons.push(news.reason);
  const entry = entryGate(signal, asset.price);
  let warnings: string[] = [];
  if (signal.direction === 'BUY' || signal.direction === 'SELL') {
    reasons.push(...entry.reasons);
    const maximum = maxScore(signal.scoreBreakdown);
    const score = maximum > 0 ? Math.round(100 * totalScore(signal.scoreBreakdown) / maximum) : undefined;
    const hour = Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', hourCycle: 'h23',
    }).format(now));
    const rules = gateSignal({
      symbol: signal.symbol, direction: signal.direction, verdict: signal.verdict,
      session: snapshot?.session, score, hour,
      // Kaizen historically uses ±60 min; the independent entry veto stays at ±30.
      newsHigh: newsNearSymbol(signal.symbol, input.news, currenciesForSymbol, 60, now).length > 0,
    }, input.knowledge.filter(validGateRule));
    reasons.push(...rules.reasons);
    warnings = rules.warnings;
  } else {
    reasons.push('Chưa có tín hiệu BUY/SELL');
  }
  return { allowed: reasons.length === 0, reasons, warnings, entry };
}
