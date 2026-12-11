# BRIEF GPT CODE — Wave D kiểm chứng độc lập mark_R +15/+30m

Chào GPT, Muse gửi brief Wave D. Relay: ML AI soi (3 điểm chặn, đã gộp)
→ GPT code, chỉ trả unified diff .patch + SHA-256 file đích + số test
chạy thật, KHÔNG push/merge → Muse kiểm chứng clone sạch → user merge.
Phần chữ các wave trước bạn báo số test bịa — chỉ báo số chạy thật.
Trả lời tiếng Việt.

Repo `hayhahen-ui/mt5-mrbit-2026`, base main `e2520a0`, baseline 137/137
(11 file: benchmark-p3 9, engine-rr 5, journal-dedup 3, kaizen-phaseA 26,
p1-kaizen 15, pnl-net 27, pnl-xauusd 10, rotation 10, server-sync 4,
signal-gate 16, waveb-scope 12). 2 cây src/ + web/src/ sửa y hệt.

## Spec chốt (số đã chốt: ngưỡng 65, trần 5000, cooldown 4h, settled 0–30m)

### Nguyên tắc mốc giá
KHÔNG có nến 1m cho XAU/XAG (Gold-API chỉ spot). Mốc = quote mẫu gần
nhất trong ±2 phút quanh mốc +15m/+30m, đo bằng timestamp giá thật.
Không mẫu trong cửa sổ → `missed`, không lấy giá xa mốc. Chỉ chấm khi
dataSource LIVE + giá tươi qua quoteGuard, không mock/OFFLINE.

### File mới web/src/lib/verifyStore.ts (+ bản src/)
- VerifyRecord {signalId, setupKey, symbol, direction, entry, sl, tp1,
  ts, score, blockedNews, markR15, markR30, settledR, flags}.
- recordVerify(signal): chỉ XAUUSD/XAGUSD, score ≥ 65; dedup 2 lớp:
  signalId + setupKey = symbol|direction|engine|entry|sl với cooldown
  4h (F5 đúc id mới cho cùng setup — chống trùng như signalRelay
  DEDUPE_MS). Tín hiệu bị chặn tin vẫn ghi, cờ blockedNews.
- Kho localStorage key `nexuspilot-verify-v1`, trần 5000 bản; xoay chỉ
  bản đã chấm xong 3 mốc (cũ nhất trước), giữ tuyệt đối bản đang chờ;
  hết chỗ mà còn chờ → dừng ghi + cờ banner. Không tự xóa bản chờ.
- Buffer mẫu (ts, price) cho XAU/XAG từ quote LIVE; verifyOnQuote(quotes)
  cập nhật buffer + chấm mốc đủ tuổi khi cửa sổ ±2m đóng + settled:
  trong 0–30m mẫu chạm SL/TP1 trước → settledR = (mức chạm − entry)/1R
  theo hướng; hết 30m chưa chạm → null + cờ unsettled_30m. 1R = |entry−sl|.
  markR = (giá mốc − entry)/1R theo hướng.
- Heartbeat counters: đang chờ / đã chấm / missed / missed_nền (tab ẩn
  lúc mốc — document.hidden) tách riêng.
- Hàm thuần tách được để test không cần mạng/localStorage thật (inject
  storage + clock).

### Gắn hook web/src/hooks/useMarketData.ts (+ src/)
- recordVerify(signal) cạnh maybeRelaySignal (~dòng 251).
- verifyOnQuote(quotes) cạnh recordPrices (~dòng 182).
- Không đụng signalEngine/signalGate/journal/RADAR/api-server.

### Hiển thị web/src/components/tabs/LogTab.tsx (+ src/)
- Bảng verify: mã, hướng, score, entry, mark_R_15, mark_R_30, settled_R,
  cờ missed/blocked; heartbeat counters; tổng hợp win rate markR30 > 0
  theo mã + score band (65–79, ≥80); nút export CSV.
- Ghi rõ giới hạn: mốc quote mẫu ±2m, tab nền ~60s/frozen → missed,
  settled blind spot giữa 2 poll 20s, kho local mất khi mất trình duyệt
  (CSV là bản lưu ngoài).

### Test test-verify-mark.ts (mới)
- mark_R đúng dấu/công thức BUY/SELL; mốc ngoài cửa sổ → missed;
  dedup signalId + setupKey cooldown 4h; settled SL trước/TP1 trước/
  unsettled_30m; trần xoay không xóa bản chờ; score <65 không ghi;
  forex không ghi.
- Baseline 137 giữ xanh; build cd web && npm install && npm run build.
- Diff context ≥1 dòng, count đúng.

## Code hiện tại (base e2520a0)

### web/src/hooks/useMarketData.ts
```
import { useState, useEffect, useRef, useCallback } from 'react';
import { Asset, Signal, NewsEvent, MarketSnapshot, DataSource } from '../types';
import { INITIAL_ASSETS } from '../data/mockData';
import { fetchAllQuotes, fetchMetalQuotes, fetchForexQuotes } from '../lib/marketData';
import { Quote } from '../types';
import { getTdKey, tdCandles, TD_LIST, TD_QUOTE_LIST, tdHasQuota, sleep, TD_GAP_MS, recordTdError, clearTdError } from '../lib/twelvedata';
import { mergeTdCandles } from '../lib/tdStore';
import { getGhPat, ghAutoSync, ghSyncNow, ghSyncStatus } from '../lib/ghSync';
import { migrateKaizenToIdb } from '../lib/kaizen';
import { migrateNeuralToIdb } from '../lib/neural/repository';
import { recordPricePoints } from '../lib/priceHistory';
import { fetchEconomicCalendar, getNewsSourceName } from '../lib/news';
import { PriceHistory, evaluateSignal } from '../lib/signalEngine';
import { getEngineToggles } from '../lib/engines';
import { guardQuote } from '../lib/quoteGuard';
import { observeCandidate } from '../lib/neural/observer';
import { recordPrices, seedCloses, HEATMAP_SYMBOLS } from '../lib/priceHistory';
import { maybeForexSnapshot } from '../lib/forexJournal';
import { totalScore } from '../lib/scoring';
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
  /** Giá forex mới nhất từ TwelveData { sym: { price, at } } */
  const tdRef = useRef<Record<string, { price: number; at: number }>>({});
  /** Ghi đè quote forex bằng giá TwelveData nếu còn tươi (<45'). */
  const tdOverride = (quotes: Record<string, Quote>): Record<string, Quote> => {
    const now = Date.now();
    for (const sym of TD_QUOTE_LIST) {
      const q = tdRef.current[sym];
      if (q && now - q.at < 45 * 60_000) {
        quotes[sym] = {
          symbol: sym, price: q.price, change24h: 0,
          source: 'LIVE' as const, sourceName: 'TwelveData', updatedAt: now,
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
        const candles = await tdCandles(sym, 96);
        if (candles.length >= 5) {
          mergeTdCandles(sym, candles);
          recordPricePoints(sym, candles.map((c) => ({ t: c.t, p: c.c })));
          const closes = candles.map((c) => c.c);
          historyRef.current.seed(sym, closes);
          const last = candles[candles.length - 1];
          tdRef.current[sym] = { price: last.c, at: Date.now() };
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
  const equityRef = useRef(equity);
  const riskRef = useRef(riskPct);
  equityRef.current = equity;
  riskRef.current = riskPct;

  const applyQuotes = useCallback(
    (quotes: Record<string, { price: number; change24h: number; source: DataSource; sourceName: string }>, news: NewsEvent[]) => {
      const history = historyRef.current;
      const today = new Date().toISOString().slice(0, 10);

      // LƯỚI LỌC TICK ẢO: mọi quote qua guardQuote trước khi vào giá/heatmap/engine.
      // Tick nhảy quá ngưỡng (vd Gold-API trả giá stale) bị từ chối, giữ giá cũ.
      const clean: typeof quotes = {};
      for (const [sym, q] of Object.entries(quotes)) {
        if (!q || q.source === 'OFFLINE' || !Number.isFinite(q.price) || q.price <= 0) continue;
        const g = guardQuote(sym, q.price, lastPriceRef.current[sym] || 0);
        if (g.accept) clean[sym] = q;
      }

      if (Object.keys(clean).length === 0) return;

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
            updatedAt = Date.now();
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
        const signals: Record<string, Signal> = {};
        const snapshots: Record<string, MarketSnapshot> = {};
        const macroScores = getMacroScoresSync();
        const nextAssets = assets.map((a) => {
          // Lịch sử warmup chưa xác nhận giá hiện tại.
          if (a.dataSource === 'OFFLINE') return { ...a, signalDir: 'FLAT' as const, quality: 'Q2' as const };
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
          if (signal) {
            signals[a.symbol] = signal;
            maybeRelaySignal(signal);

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
          const closes = seedCloses(sym, 120);
          if (closes.length >= 5) historyRef.current.seed(sym, closes);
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
    void tickAll();
    const metalsTimer = window.setInterval(tickMetals, METALS_POLL_MS);
    const forexTimer = window.setInterval(tickForex, FOREX_POLL_MS);
    document.addEventListener('visibilitychange', refreshNow);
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
      document.removeEventListener('visibilitychange', refreshNow);
      window.removeEventListener('focus', refreshNow);
    };
  }, [applyQuotes]);

  return state;
}
```

### web/src/lib/signalRelay.ts
```
/**
 * signalRelay.ts — Cầu nối Cockpit NexusPilot -> Bot Telegram (@Nexuspilot90_bot).
 *
 * Khi useMarketData sinh một tín hiệu MỚI đạt chuẩn, module này POST tín hiệu
 * về endpoint /api/signal-relay của bot (bot-tele-2026.vercel.app). Phía bot
 * sẽ lọc lại theo ngưỡng, chống trùng và phát lên Telegram.
 *
 * Cấu hình qua biến môi trường của frontend (Vite):
 * - VITE_SIGNAL_KEY: khóa chia sẻ với bot (bot đặt SIGNAL_KEY cùng giá trị).
 *   Chưa đặt khóa -> relay tự tắt, không gửi gì.
 * - VITE_SIGNAL_MIN_SCORE: ngưỡng điểm % tối thiểu (mặc định 80).
 * - VITE_SIGNAL_RELAY_URL: đổi endpoint nếu cần (mặc định bot production).
 *
 * Chống trùng phía client: cùng symbol + direction + engine chỉ gửi lại sau
 * 30 phút (lưu localStorage). Phía bot cũng chống trùng độc lập.
 */
import type { Signal } from '../types';
import { totalScore } from './scoring';

const RELAY_URL =
  (import.meta as any).env?.VITE_SIGNAL_RELAY_URL ||
  'https://bot-tele-2026.vercel.app/api/signal-relay';
const RELAY_KEY: string = (import.meta as any).env?.VITE_SIGNAL_KEY || '';
const MIN_SCORE_PCT: number = Number(
  (import.meta as any).env?.VITE_SIGNAL_MIN_SCORE || 80
);
const DEDUPE_MS = 30 * 60 * 1000;
const LS_KEY = 'nexus_signal_relay_sent_v1';

function scorePct(signal: Signal): number {
  const factors = signal.scoreBreakdown || [];
  const max = factors.reduce((acc, f) => acc + (f.maxPoints || 0), 0);
  if (max <= 0) return 0;
  return Math.round((totalScore(factors) / max) * 100);
}

function alreadySent(key: string): boolean {
  try {
    const raw = localStorage.getItem(LS_KEY);
    const map: Record<string, number> = raw ? JSON.parse(raw) : {};
    const last = map[key] || 0;
    if (Date.now() - last < DEDUPE_MS) return true;
    map[key] = Date.now();
    // don dep: chi giu toi da 100 khoa gan nhat
    const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, 100);
    localStorage.setItem(LS_KEY, JSON.stringify(Object.fromEntries(entries)));
    return false;
  } catch {
    return false;
  }
}

/**
 * Gọi sau khi một tín hiệu mới được sinh. Fire-and-forget: mọi lỗi đều nuốt
 * im lặng để không ảnh hưởng luồng tính tín hiệu của cockpit.
 */
export function maybeRelaySignal(signal: Signal): void {
  try {
    if (!RELAY_KEY) return; // chua cau hinh khoa -> tat relay
    if (!signal || signal.direction === 'FLAT') return;
    const pct = scorePct(signal);
    if (pct < MIN_SCORE_PCT) return;
    const dedupeKey = `${signal.symbol}|${signal.direction}|${signal.engine}`;
    if (alreadySent(dedupeKey)) return;

    const payload = {
      symbol: signal.symbol,
      direction: signal.direction,
      timeframe: signal.timeframe,
      engine: signal.engine,
      engine_name: signal.engineName,
      entry_price: signal.entryPrice,
      stop_loss: signal.stopLoss,
      tp1: signal.tp1,
      tp2: signal.tp2,
      tp3: signal.tp3,
      score: pct,
      quality: signal.quality,
      suggested_lot: signal.suggestedLot,
      rationale: signal.rationale,
      source: 'cockpit-relay',
    };

    void fetch(RELAY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signal-Key': RELAY_KEY,
      },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* relay khong bao gio duoc lam hong cockpit */
  }
}
```
