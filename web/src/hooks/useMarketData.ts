import { useState, useEffect, useRef, useCallback } from 'react';
import { Asset, Signal, NewsEvent, MarketSnapshot, DataSource } from '../types';
import { INITIAL_ASSETS } from '../data/mockData';
import { fetchAllQuotes, fetchMetalQuotes, fetchForexQuotes } from '../lib/marketData';
import { Quote } from '../types';
import { getTdKey, tdCandles, TD_LIST, TD_QUOTE_LIST, tdHasQuota, sleep, TD_GAP_MS, recordTdError, clearTdError } from '../lib/twelvedata';
import { createM5Shadow, liveScore, type ShadowStatus } from '../lib/m5Shadow';
import { getTdCache, mergeTdCandles } from '../lib/tdStore';
import { getGhPat, ghAutoSync, ghSyncNow, ghSyncStatus } from '../lib/ghSync';
import { migrateKaizenToIdb } from '../lib/kaizen';
import { migrateNeuralToIdb } from '../lib/neural/repository';
import { recordPricePoints } from '../lib/priceHistory';
import { fetchEconomicCalendar, getNewsSourceName, isCalendarSnapshotVerified } from '../lib/news';
import { PriceHistory, evaluateSignal } from '../lib/signalEngine';
import { getEngineToggles } from '../lib/engines';
import { acceptProviderQuote } from '../lib/quoteGuard';
import { observeCandidate } from '../lib/neural/observer';
import { recordPrices, seedPoints, HEATMAP_SYMBOLS } from '../lib/priceHistory';
import { maybeForexSnapshot } from '../lib/forexJournal';
import { totalScore } from '../lib/scoring';
import { freshVerifyQuote, noteVerifyVisibility, recordVerify, verifyOnQuote } from '../lib/verifyStore';
import { maybeRelaySignal } from '../lib/signalRelay';
import { assessSignalSafety } from '../lib/signalSafety';
import { getSignalKnowledge, isSignalKnowledgeReady, refreshSignalKnowledge } from '../lib/signalKnowledge';
import { marketClosed } from '../lib/sessions';
import { isFreshLiveQuote, isNewFreshLiveQuote, quoteIsOutOfOrder, tdCandleSourceTime } from '../lib/quoteFreshness';
import { fetchFredSnapshotOnline, snapshotToSeries } from '../lib/research/fredStore';
import { fetchAllFred } from '../lib/research/fred';
import { computeMacroOnly } from '../lib/research/directionScore';
import { getCachedOutlook, findSentiment } from '../lib/sentiment';
import { getGoldFlow } from '../lib/research/useDirectionScores';
import { fetchGoldFlows } from '../lib/research/goldFlows';

let requestedPersistence = false;

export interface MarketDataState {
  assets: Asset[];
  signals: Record<string, Signal>;
  snapshots: Record<string, MarketSnapshot>;
  news: NewsEvent[];
  newsSource: string;
  lastUpdated: number;
  loading: boolean;
  shadow?: { rows: ShadowStatus[]; error: boolean };
}

/** Cache điểm vĩ mô (tính 1 lần, dùng cho mọi lần evaluate) */
let macroCache: Record<string, { score: number | null; coveragePct: number }> | null = null;
let macroCacheAt = 0;
const MACRO_TTL = 30 * 60 * 1000; // 30 phút

function getMacroScoresSync(): Record<string, { score: number | null; coveragePct: number }> {
  // Trigger refresh nền nếu hết hạn (không block)
  if (!macroCache || Date.now() - macroCacheAt >= MACRO_TTL) {
    getMacroScoresAsync().catch(() => { /* lặng lẽ */ });
  }
  return macroCache || {};
}

async function getMacroScoresAsync(): Promise<Record<string, { score: number | null; coveragePct: number }>> {
  if (macroCache && Date.now() - macroCacheAt < MACRO_TTL) return macroCache;
  try {
    // FRED: kho online → API
    let fred = null;
    const online = await fetchFredSnapshotOnline();
    if (online && online.ageH < 36) fred = snapshotToSeries(online.snap);
    else fred = await fetchAllFred();
    const hasData = Object.values(fred).some((s: any) => !s.error && s.latest);
    if (!hasData) return macroCache || {};
    const outlook = getCachedOutlook();
    const goldFlowManual = getGoldFlow();
    const flows = await fetchGoldFlows().catch(() => null);
    const wgcOnline = flows?.wgc?.flowTons ?? null;
    const gldSignal = flows?.gld?.signal ?? null;
    const out: Record<string, { score: number | null; coveragePct: number }> = {};
    for (const sym of ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD']) {
      const sent = findSentiment(outlook, sym);
      out[sym] = computeMacroOnly({
        symbol: sym, fred,
        priceDirection: 'FLAT', priceScore: 50,
        sentimentLongPct: sent ? sent.longPct : null,
        goldFlowTons: sym === 'XAUUSD' ? (wgcOnline !== null ? wgcOnline : goldFlowManual) : null,
        gldSignal: sym === 'XAUUSD' ? gldSignal : null,
      });
    }
    macroCache = out; macroCacheAt = Date.now();
    return out;
  } catch { return macroCache || {}; }
}
const METALS_POLL_MS = 20_000;
const FOREX_POLL_MS = 600000;
const NEWS_POLL_MS = 900000;
/** Poll kim loại mỗi 20 giây, tỷ giá forex mỗi 10 phút. */
export function useMarketData(equity: number, riskPct: number): MarketDataState {
  const [state, setState] = useState<MarketDataState>({
    assets: INITIAL_ASSETS.map((a) => ({ ...a, dataSource: 'OFFLINE' as DataSource, sourceName: 'Đang kết nối…', warmup: '0/20' })),
    signals: {},
    snapshots: {},
    news: [],
    newsSource: '…',
    lastUpdated: 0,
    loading: true,
  });

  const newsRef = useRef<NewsEvent[]>([]);
  const historyRef = useRef(new PriceHistory());
  // Keep quote source time distinct from the browser's actual response receipt.
  const tdRef = useRef<Record<string, { price: number; sourceAt: number; receivedAt: number }>>({});
  const providerWatermarks = useRef<Record<string, Quote>>({});
  const sourceWatermarks = useRef<Record<string, number>>({});
  const relayWatermarks = useRef<Record<string, number>>({});
  // Preserve the original plan across temporary feed gaps (do not reset FOMO).
  const plansRef = useRef<Record<string, Signal>>({});
  useEffect(() => { void refreshSignalKnowledge(); }, []);
  const [shadow] = useState(() => createM5Shadow());
  const [shadowView, setShadowView] = useState({ rows: [] as ShadowStatus[], error: false });
  const [shadowBatch, setShadowBatch] = useState<Record<string, Quote> | null>(null);
  const tdRevision = useRef(0);

  // Sau commit React, không ghi IDB trong updater live. Không gọi getMacroScoresSync (có fetch).
  useEffect(() => {
    if (!shadowBatch) return;
    let active = true;
    shadow.observe(shadowBatch, tdRevision.current, getTdCache, (symbol, now) => {
      const signal = state.signals[symbol];
      const baseLive = signal?.baseScore ?? null;
      const seed = tdRef.current[symbol]?.receivedAt;
      const macro = macroCache?.[symbol];
      return {
        dirLive: signal?.direction ?? null, baseLive,
        scoreLive: liveScore(signal),
        histLenLive: historyRef.current.get(symbol).length,
        histSpanSecLive: historyRef.current.spanSec(symbol),
        minSinceTdSeed: seed ? (now - seed) / 60_000 : null,
        macroScore: macro?.score ?? null, macroCoverage: macro?.coveragePct ?? 0,
      };
    }).then(rows => {
      if (active) setShadowView(prev => prev.rows === rows && !prev.error ? prev : { rows, error: false });
    }).catch(() => {
      if (active) setShadowView(prev => ({ ...prev, error: true }));
    });
    return () => { active = false; };
  }, [shadow, shadowBatch, state.signals]);

  /** Prefer a recently observed TwelveData quote over the daily reference.
   * The 45' selection window is not trading eligibility; consumers gate by source age.
   */
  const tdOverride = (quotes: Record<string, Quote>): Record<string, Quote> => {
    const now = Date.now();
    for (const sym of TD_QUOTE_LIST) {
      const q = tdRef.current[sym];
      if (q && now - q.receivedAt < 45 * 60_000) {
        quotes[sym] = {
          symbol: sym, price: q.price, change24h: 0,
          source: 'LIVE' as const, sourceName: 'TwelveData', updatedAt: q.sourceAt,
          sourceAt: q.sourceAt, receivedAt: q.receivedAt,
        };
      }
    }
    return quotes;
  };
  /** Chống 2 vòng TwelveData chạy chồng nhau (nguyên nhân spike vượt 8 credit/phút). */
  const tdRunningRef = useRef(false);
  /** 1 chu kỳ TwelveData: nến 5m → kho masterdata → seed engine → heatmap → quotes. */
  const runTdCycle = useCallback(async (): Promise<boolean> => {
    if (tdRunningRef.current) return false;
    if (!getTdKey() || !tdHasQuota(TD_LIST.length)) return false;
    tdRunningRef.current = true;
    let ok = false;
    try {
    for (let i = 0; i < TD_LIST.length; i++) {
      const sym = TD_LIST[i];
      try {
        const requestedAt = Date.now();
        const candles = await tdCandles(sym, 96);
        const receivedAt = Date.now();
        if (candles.length >= 5) {
          const last = candles[candles.length - 1];
          const sourceAt = tdCandleSourceTime(last.t, requestedAt);
          if (sourceAt === undefined || !Number.isFinite(last.c) || last.c <= 0) {
            throw new Error('Nến không có giá hoặc giờ nguồn hợp lệ.');
          }
          const prior = tdRef.current[sym];
          if (sourceAt > receivedAt || quoteIsOutOfOrder({ sourceAt, receivedAt }, prior)) {
            throw new Error('Nến đến sai thứ tự thời gian nguồn.');
          }
          // A re-read of the same upstream observation cannot re-seed history.
          if (prior?.sourceAt === sourceAt) {
            clearTdError(sym);
          } else {
            mergeTdCandles(sym, candles, 288, requestedAt, receivedAt);
            tdRevision.current++;
            recordPricePoints(sym, candles.map((c) => ({ t: c.t, p: c.c })));
            const closes = candles.map((c) => c.c);
            historyRef.current.seed(sym, closes, candles.map(c => c.t));
            tdRef.current[sym] = { price: last.c, sourceAt, receivedAt };
            clearTdError(sym);
            ok = true;
          }
        }
      } catch (e) {
        recordTdError(sym, e instanceof Error ? e.message : 'lỗi không rõ');
      }
      if (i < TD_LIST.length - 1) await sleep(TD_GAP_MS); // tôn trọng 8 credit/phút
    }
    } finally {
      tdRunningRef.current = false;
    }
    try { window.dispatchEvent(new CustomEvent('td-updated')); } catch { /* noop */ }
    return ok;
  }, []);
  const dayOpenRef = useRef<Record<string, { day: string; open: number }>>({});
  /** Giá hợp lệ cuối cùng theo mã — mốc để phát hiện tick ảo */
  const lastPriceRef = useRef<Record<string, number>>({});
  const equityRef = useRef(equity);
  const riskRef = useRef(riskPct);
  equityRef.current = equity;
  riskRef.current = riskPct;

  const applyQuotes = useCallback(
    (quotes: Record<string, Quote>, news: NewsEvent[]) => {
      const history = historyRef.current;
      const assessedAt = Date.now();
      void refreshSignalKnowledge();
      const today = new Date(assessedAt).toISOString().slice(0, 10);

      // LƯỚI LỌC TICK ẢO: mọi quote qua guardQuote trước khi vào giá/heatmap/engine.
      // Tick nhảy quá ngưỡng (vd Gold-API trả giá stale) bị từ chối, giữ giá cũ.
      const clean: typeof quotes = {};
      const newSources = new Set<string>();
      for (const [sym, q] of Object.entries(quotes)) {
        if (!q || q.symbol !== sym ||
            !acceptProviderQuote(q, providerWatermarks.current, lastPriceRef.current[sym] || 0, assessedAt)) continue;
        clean[sym] = q;
        if (isNewFreshLiveQuote(q, sourceWatermarks.current[sym], assessedAt)) {
          sourceWatermarks.current[sym] = q.sourceAt;
          newSources.add(sym);
          // Commit history once per accepted source, never inside a React updater.
          lastPriceRef.current[sym] = q.price;
          history.push(sym, q.price, q.sourceAt);
        }
      }

      // Also close expired windows when the poll failed or every tick was rejected.
      verifyOnQuote(clean);
      setShadowBatch(clean);
      if (Object.keys(clean).length === 0) return;

      // Nhật ký dữ liệu forex: ghi lịch sử giá (heatmap) + snapshot 15 phút
      try {
        const realPrices: Record<string, number> = {};
        for (const [sym, q] of Object.entries(clean)) {
          if (newSources.has(sym)) {
            realPrices[sym] = q.price;
          }
        }
        if (Object.keys(realPrices).length) {
          recordPrices(realPrices);
          const highNews = news.filter((e) => e.impact === 'HIGH');
          const newsHigh = highNews.length;
          const newsTop = highNews.slice(0, 12).map((e) => `${e.currency} ${e.title}`);
          maybeForexSnapshot(realPrices, newsHigh, newsTop, ghSyncStatus());
        }
      } catch { /* không để journal làm hỏng luồng giá */ }

      setState((prev) => {
        const assets = prev.assets.map((a) => {
          const q = clean[a.symbol];
          let price = a.price;
          let change24h = a.change24h;
          let source: DataSource = a.dataSource || 'OFFLINE';
          let sourceName = a.sourceName || '—';
          let { sourceAt, receivedAt } = a;

          if (q) {
            price = q.price;
            source = q.source;
            sourceName = q.sourceName;
            sourceAt = q.sourceAt;
            receivedAt = q.receivedAt;
            // % 24h: ưu tiên nguồn có sẵn, nếu không thì tính từ giá mở đầu ngày đã thấy
            if (q.change24h !== 0) {
              change24h = q.change24h;
            } else {
              const rec = dayOpenRef.current[a.symbol];
              if (!rec || rec.day !== today) dayOpenRef.current[a.symbol] = { day: today, open: price };
              const open = dayOpenRef.current[a.symbol].open;
              change24h = open > 0 ? Number((((price - open) / open) * 100).toFixed(2)) : 0;
            }

          }

          return { ...a, price, change24h, dataSource: source, sourceName, updatedAt: sourceAt,
            sourceAt, receivedAt, warmup: history.warmup(a.symbol) };
        });

        // Engine đánh giá lại toàn bộ (lấy điểm vĩ mô 1 lần cho tất cả mã)
        const signals: Record<string, Signal> = {};
        const snapshots: Record<string, MarketSnapshot> = {};
        const macroScores = getMacroScoresSync();
        const nextAssets = assets.map((a) => {
          // Lịch sử warmup chưa xác nhận giá hiện tại.
          if (!isFreshLiveQuote(a, assessedAt)) return { ...a, signalDir: 'FLAT' as const, quality: 'Q2' as const };
          const macro = macroScores[a.symbol];
          const { signal, snapshot, rawFeatures } = evaluateSignal(
            {
              asset: a,
              previousSignal: plansRef.current[a.symbol],
              price: a.price,
              change24h: a.change24h,
              dataSource: a.dataSource || 'OFFLINE',
              sourceName: a.sourceName || '—',
              news,
              equity: equityRef.current,
              riskPct: riskRef.current,
              engines: getEngineToggles(),
              macroScore: macro?.score ?? null,
              macroCoverage: macro?.coveragePct ?? 0,
            },
            history
          );
          snapshots[a.symbol] = snapshot;
          if (signal) {
            signals[a.symbol] = signal;
            plansRef.current[a.symbol] = signal;
            // A replayed quote, another symbol's tick, or a repeated React updater
            // cannot trigger a new relay attempt for this source observation.
            if (newSources.has(a.symbol) && isNewFreshLiveQuote(a, relayWatermarks.current[a.symbol], assessedAt)) {
              relayWatermarks.current[a.symbol] = a.sourceAt;
              maybeRelaySignal(signal, assessSignalSafety({
                signal, asset: a, news, calendarStatus: isCalendarSnapshotVerified(news, assessedAt) ? 'live' : 'stale',
                snapshot, knowledge: getSignalKnowledge(), knowledgeReady: isSignalKnowledgeReady(),
                marketOpen: !marketClosed(), now: assessedAt,
              }).allowed);
            }
            if (freshVerifyQuote(clean[a.symbol], Date.now())) recordVerify(signal);

            // Neural shadow: quan sát ứng viên, không can thiệp quyết định (skill §5)
            if (signal.direction !== 'FLAT') {
              try {
                observeCandidate({
                  symbol: a.symbol,
                  direction: signal.direction,
                  engine: signal.engine,
                  engineName: signal.engineName,
                  ruleScore: totalScore(signal.scoreBreakdown),
                  ruleComponents: (signal.scoreBreakdown || []).map((f) => ({
                    id: f.id, label: f.label, points: f.points, maxPoints: f.maxPoints, passed: f.passed,
                  })),
                  eligibility: snapshot.newsNear.length > 0 && signal.isHeadsUp ? 'blocked_news' : 'eligible',
                  blockReason: signal.isHeadsUp ? 'news_window' : undefined,
                  plan: {
                    entry: signal.entryPrice, stop: signal.stopLoss,
                    tp1: signal.tp1, tp2: signal.tp2, tp3: signal.tp3,
                    suggestedLot: signal.suggestedLot,
                  },
                  rawFeatures,
                  provenance: {
                    source: a.sourceName || '—',
                    asOf: new Date().toISOString(),
                    availableAt: new Date(a.receivedAt ?? assessedAt).toISOString(),
                    warmup: snapshot.warmup,
                  },
                  dataOrigin: 'live_observed',
                });
              } catch { /* observer không bao giờ chặn luồng tín hiệu */ }
            }

            return {
              ...a,
              trendH1: (signal.direction === 'FLAT' ? 'FLAT' : signal.direction === 'BUY' ? 'BULL' : 'BEAR') as Asset['trendH1'],
              signalDir: signal.direction,
              quality: signal.quality,
            };
          }
          delete plansRef.current[a.symbol];
          return { ...a, signalDir: 'FLAT' as const, quality: 'Q2' as const };
        });

        return { ...prev, assets: nextAssets, signals, snapshots, lastUpdated: Date.now(), loading: false };
      });
    },
    []
  );

  // Seed lịch sử + nạp tin tức lần đầu
  useEffect(() => {
    let cancelled = false;
    if (!requestedPersistence && navigator.storage?.persist) {
      requestedPersistence = true;
      navigator.storage.persist().catch(() => { /* Quyền lưu bền tùy trình duyệt. */ });
    }
    (async () => {
      // Di trú nhật ký nặng sang IndexedDB (1 lần, không mất dữ liệu)
      migrateKaizenToIdb().catch(() => { /* noop */ });
      migrateNeuralToIdb().catch(() => { /* noop */ });
      await runTdCycle();
      if (cancelled) return;
      // Seed warmup engine từ kho giá localStorage — chỉ lấp mã chưa có nến TwelveData
      try {
        for (const sym of HEATMAP_SYMBOLS) {
          if (historyRef.current.get(sym).length >= 20) continue;
          const points = seedPoints(sym, 120);
          if (points.length >= 5) historyRef.current.seed(sym, points.map(p => p.p), points.map(p => p.t));
        }
      } catch { /* bỏ qua */ }
      const tdQuotes = tdOverride({});
      applyQuotes(tdQuotes, newsRef.current);
    })();
    return () => { cancelled = true; };
  }, [applyQuotes]);

  useEffect(() => {
    let cancelled = false;
    let metalsBusy = false;
    let forexBusy = false;
    const tickMetals = async () => {
      if (metalsBusy) return;
      metalsBusy = true;
      try {
        const quotes = await fetchMetalQuotes();
        if (!cancelled) applyQuotes(quotes, newsRef.current);
      } finally { metalsBusy = false; }
    };
    const tickForex = async () => {
      if (forexBusy) return;
      forexBusy = true;
      try {
        const rows = await fetchForexQuotes();
        const quotes = Object.fromEntries(rows.map((q) => [q.symbol, q]));
        if (!cancelled) applyQuotes(tdOverride(quotes), newsRef.current);
      } finally { forexBusy = false; }
    };
    const tickNews = async () => {
      const news = await fetchEconomicCalendar();
      if (cancelled) return;
      newsRef.current = news;
      setState((prev) => ({ ...prev, news, newsSource: getNewsSourceName() }));
    };
    const tickAll = async () => {
      if (metalsBusy || forexBusy) return;
      metalsBusy = forexBusy = true;
      try {
        const [quotes] = await Promise.all([fetchAllQuotes(), tickNews()]);
        if (!cancelled) {
          applyQuotes(tdOverride(quotes), newsRef.current);
          setState((prev) => ({ ...prev, loading: false }));
        }
      } finally {
        metalsBusy = forexBusy = false;
      }
    };
    const refreshNow = () => {
      if (document.visibilityState === 'hidden') return;
      void tickAll();
    };
    const visibilityChanged = () => {
      noteVerifyVisibility(document.hidden);
      refreshNow();
    };
    noteVerifyVisibility(document.hidden);
    void tickAll();
    const metalsTimer = window.setInterval(tickMetals, METALS_POLL_MS);
    const forexTimer = window.setInterval(tickForex, FOREX_POLL_MS);
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('focus', refreshNow);
    const tdManual = async () => {
      const ok = await runTdCycle();
      if (!cancelled && ok) applyQuotes(tdOverride({}), newsRef.current);
    };
    window.addEventListener('td-refresh-now', tdManual);
    // TwelveData: làm mới nến 5m mỗi 30 phút (~530 credit/ngày cho 11 mã, trong hạn 800)
    // GitHub auto-sync masterdata mỗi 15 phút (chỉ khi user bật + có PAT)
    const ghId = window.setInterval(async () => {
      try {
        if (ghAutoSync() && getGhPat()) await ghSyncNow();
      } catch { /* lỗi mạng thì bỏ qua, lần sau thử lại */ }
    }, 15 * 60_000);
    const tdId = window.setInterval(tdManual, 30 * 60_000);
    const newsId = window.setInterval(tickNews, NEWS_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(metalsTimer);
      window.clearInterval(forexTimer);
      window.clearInterval(newsId);
      window.clearInterval(tdId);
      window.clearInterval(ghId);
      window.removeEventListener('td-refresh-now', tdManual);
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('focus', refreshNow);
    };
  }, [applyQuotes]);

  return { ...state, shadow: shadowView };
}
