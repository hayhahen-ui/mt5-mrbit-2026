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
import { fetchEconomicCalendar, getNewsSourceName } from '../lib/news';
import { PriceHistory, evaluateSignal } from '../lib/signalEngine';
import { getEngineToggles } from '../lib/engines';
import { freshSourceTime, guardQuote, quoteLabel } from '../lib/quoteGuard';
import { observeCandidate } from '../lib/neural/observer';
import { recordPrices, seedPoints, HEATMAP_SYMBOLS } from '../lib/priceHistory';
import { maybeForexSnapshot } from '../lib/forexJournal';
import { totalScore } from '../lib/scoring';
import { freshVerifyQuote, noteVerifyVisibility, recordVerify, verifyOnQuote } from '../lib/verifyStore';
import { startFeed, type Samples, type FeedStatus } from '../lib/signalFeed';
import { maybeRelaySignal } from '../lib/signalRelay';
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
  feedSamples?: Samples;
  feedStatus: FeedStatus;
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
    feedStatus: {},
  });

  const [feedStatus, setFeedStatus] = useState<FeedStatus>({});
  const samples = useRef<Samples>({});
  const publisher = useRef<ReturnType<typeof startFeed> | null>(null);
  useEffect(() => {
    const feed = startFeed(() => samples.current, setFeedStatus);
    publisher.current = feed;
    return () => { publisher.current = null; feed.stop(); };
  }, []);
  // Observe the committed engine result. Never POST from inside a React state updater.
  useEffect(() => {
    samples.current = state.feedSamples ?? {};
    publisher.current?.update();
  }, [state.feedSamples]);

  const newsRef = useRef<NewsEvent[]>([]);
  const historyRef = useRef(new PriceHistory());
  /** Giá forex mới nhất từ TwelveData { sym: { price, at } } */
  const tdRef = useRef<Record<string, { price: number; at: number }>>({});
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
      const seed = tdRef.current[symbol]?.at;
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

  /** Giữ giờ nguồn khi đọc lại cache, không làm mới tuổi nến. */
  const tdOverride = (quotes: Record<string, Quote>): Record<string, Quote> => {
    const now = Date.now();
    for (const sym of TD_QUOTE_LIST) {
      const q = tdRef.current[sym];
      if (q && freshSourceTime(sym, q.at, now)) {
        quotes[sym] = {
          symbol: sym, price: q.price, change24h: 0,
          source: 'LIVE' as const, sourceName: 'TwelveData', updatedAt: q.at,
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
        const batch = (await tdCandles(sym)).filter(c =>
          Number.isSafeInteger(c.t) && c.t > 0 && c.t <= requestedAt && Number.isFinite(c.c) && c.c > 0);
        if (batch.length >= 5) {
          mergeTdCandles(sym, batch, 288, requestedAt);
          tdRevision.current++;
          // Cache đủ 288 M5 cho CHART, giữ nguyên 96 mẫu cho heatmap và engine.
          const candles = batch.slice(-96);
          recordPricePoints(sym, candles.map((c) => ({ t: c.t, p: c.c })));
          const closes = candles.map((c) => c.c);
          historyRef.current.seed(sym, closes, candles.map(c => c.t));
          const last = candles[candles.length - 1];
          tdRef.current[sym] = { price: last.c, at: Math.min(last.t + 300_000, requestedAt) };
          clearTdError(sym);
          ok = true;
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
  const metalTimeRef = useRef<Record<string, number>>({});
  const equityRef = useRef(equity);
  const riskRef = useRef(riskPct);
  equityRef.current = equity;
  riskRef.current = riskPct;

  const applyQuotes = useCallback(
    (quotes: Record<string, Quote>, news: NewsEvent[], metalsPoll = false) => {
      const history = historyRef.current;
      const today = new Date().toISOString().slice(0, 10);

      // LƯỚI LỌC TICK ẢO: mọi quote qua guardQuote trước khi vào giá/heatmap/engine.
      // Tick nhảy quá ngưỡng (vd Gold-API trả giá stale) bị từ chối, giữ giá cũ.
      const clean: typeof quotes = {};
      for (const [sym, q] of Object.entries(quotes)) {
        if (!q || q.symbol !== sym || q.source === 'OFFLINE' || !Number.isFinite(q.price) || q.price <= 0) continue;
        if (q.source === 'LIVE' && !freshSourceTime(sym, q.updatedAt, Date.now())) continue;
        // Repeated ticks cannot count as separate confirmations of a gap.
        if (sym === 'XAUUSD' || sym === 'XAGUSD') {
          if (q.source !== 'LIVE' || q.updatedAt <= (metalTimeRef.current[sym] ?? 0)) continue;
          metalTimeRef.current[sym] = q.updatedAt;
        }
        const g = guardQuote(sym, q.price, lastPriceRef.current[sym] || 0);
        if (g.accept) clean[sym] = q;
      }

      // Also close expired windows when the poll failed or every tick was rejected.
      verifyOnQuote(clean);
      setShadowBatch(clean);
      if (Object.keys(clean).length === 0) {
        if (metalsPoll) setState(prev => ({ ...prev, feedSamples: {} }));
        return;
      }

      // Nhật ký dữ liệu forex: ghi lịch sử giá (heatmap) + snapshot 15 phút
      try {
        const realPrices: Record<string, number> = {};
        for (const [sym, q] of Object.entries(clean)) {
          if (q && q.source !== 'OFFLINE' && Number.isFinite(q.price) && q.price > 0) {
            realPrices[sym] = q.price;
          }
        }
        recordPrices(realPrices);
        const highNews = (news || []).filter((e) => e.impact === 'HIGH');
        const newsHigh = highNews.length;
        const newsTop = highNews.slice(0, 12).map((e) => `${e.currency} ${e.title}`);
        maybeForexSnapshot(realPrices, newsHigh, newsTop, ghSyncStatus());
      } catch { /* không để journal làm hỏng luồng giá */ }

      setState((prev) => {
        const assets = prev.assets.map((a) => {
          const q = clean[a.symbol];
          let price = a.price;
          let change24h = a.change24h;
          let source: DataSource = a.dataSource || 'OFFLINE';
          let sourceName = a.sourceName || '—';
          // updatedAt chỉ cập nhật khi có quote thật — làm tín hiệu "giá tươi",
          // để engine tự đóng lệnh không chạy trên giá mock lúc mới tải trang (fix F5 tự đóng lệnh)
          let updatedAt = a.updatedAt || 0;

          if (q) {
            price = q.price;
            source = q.source;
            sourceName = q.sourceName;
            updatedAt = q.updatedAt;
            // % 24h: ưu tiên nguồn có sẵn, nếu không thì tính từ giá mở đầu ngày đã thấy
            if (q.change24h !== 0) {
              change24h = q.change24h;
            } else {
              const rec = dayOpenRef.current[a.symbol];
              if (!rec || rec.day !== today) dayOpenRef.current[a.symbol] = { day: today, open: price };
              const open = dayOpenRef.current[a.symbol].open;
              change24h = open > 0 ? Number((((price - open) / open) * 100).toFixed(2)) : 0;
            }
            // Chỉ quote live vượt lưới lọc mới được làm mốc cho guard —
            // giá mock/OFFLINE không bao giờ thành baseline.
            if (price > 0) lastPriceRef.current[a.symbol] = price;
            history.push(a.symbol, price);
          }

          return { ...a, price, change24h, dataSource: source, sourceName, updatedAt, warmup: history.warmup(a.symbol) };
        });

        // Engine đánh giá lại toàn bộ (lấy điểm vĩ mô 1 lần cho tất cả mã)
        const feedSamples: Samples = metalsPoll ? {} : { ...prev.feedSamples };
        const signals: Record<string, Signal> = {};
        const snapshots: Record<string, MarketSnapshot> = {};
        const macroScores = getMacroScoresSync();
        const nextAssets = assets.map((a) => {
          // Lịch sử warmup chưa xác nhận giá hiện tại.
          if (a.dataSource === 'OFFLINE' || quoteLabel(a, Date.now()) === 'STALE') {
            return { ...a, signalDir: 'FLAT' as const, quality: 'Q2' as const };
          }
          const macro = macroScores[a.symbol];
          const { signal, snapshot, rawFeatures } = evaluateSignal(
            {
              asset: a,
              previousSignal: prev.signals[a.symbol],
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
          if (a.symbol === 'XAUUSD' || a.symbol === 'XAGUSD') {
            const quote = clean[a.symbol] ?? feedSamples[a.symbol]?.quote;
            if (quote) feedSamples[a.symbol] = { quote, signal, raw: rawFeatures };
          }
          if (signal) {
            signals[a.symbol] = signal;
            if (clean[a.symbol]?.source === 'LIVE') maybeRelaySignal(signal);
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
                    availableAt: new Date(a.updatedAt || Date.now()).toISOString(),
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
          return { ...a, signalDir: 'FLAT' as const, quality: 'Q2' as const };
        });

        return { ...prev, assets: nextAssets, signals, snapshots, feedSamples, lastUpdated: Date.now(), loading: false };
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
      // Seed warmup engine từ kho giá đã nạp — chỉ lấp mã chưa có nến TwelveData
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
        if (!cancelled) applyQuotes(quotes, newsRef.current, true);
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
          applyQuotes(tdOverride(quotes), newsRef.current, true);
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

  return { ...state, feedStatus, shadow: shadowView };
}
