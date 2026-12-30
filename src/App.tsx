import { CloudSyncBar } from './components/CloudSyncBar';
import { CHANGED, item, single } from './lib/sync/model';
import { queueLocal } from './lib/sync/queue';
import React, { useState, useEffect, useRef } from 'react';
import { monitorArchives } from './lib/archive/controller';
import { MARKET_ERROR, marketKv } from './lib/marketKv';
import { upgradeBlocked } from './lib/idb';
import { checkApiOrigin, PROD_URL } from './lib/apiHealth';
import { TabType, Asset, Signal, Position, AccountState, MarketContextState, JournalEntry, JournalOutcome, AutoCloseConfig } from './types';
import {
  isTradableSymbol,
  INITIAL_MARKET_CONTEXT,
  INITIAL_ACCOUNT
} from './data/mockData';
import { Header } from './components/Header';
import { LeftDock } from './components/LeftDock';
import { FlightTab } from './components/tabs/FlightTab';
import { CtxTab } from './components/tabs/CtxTab';
import { SigTab } from './components/tabs/SigTab';
import { RadarTab } from './components/tabs/RadarTab';
import { NewsTab } from './components/tabs/NewsTab';
import { ResearchTab } from './components/tabs/ResearchTab';
import DataFlowTab from './components/tabs/DataFlowTab';
import { getGroupId, getDeviceId, pushShared, lastPushedTs, markPushed } from './lib/groupSync';
import { entryGate } from './lib/signalEngine';
import { quoteLabel } from './lib/quoteGuard';
import { sendTestTelegram } from './lib/signalRelay';
import { retryPendingPositions, pushOpenedPositions, pushClosedPosition, pushUpdatedPosition, pushAccountState } from './lib/serverSync';
import { entryPnlNetUsd, livePnlUsd, livePnlNetUsd, feeRoundTripUsd, usdCutFloor, pipSizeOf } from './lib/account';
import { LogTab } from './components/tabs/LogTab';
import { JournalTab } from './components/tabs/JournalTab';
import { useFeePreset } from './components/FeePresetSettings';
import { HelpTab } from './components/tabs/HelpTab';
import { loadJournal, saveJournal, clearJournal, entryFromPosition, OUTCOME_META } from './lib/journal';
import { checkNewsFilter, totalScore } from './lib/scoring';
import { SignalFeedSettings } from './components/SignalFeedSettings';
import { ShadowPanel } from './components/ShadowPanel';
import { useMarketData } from './hooks/useMarketData';
import { SessionClocks } from './components/SessionClocks';
import { closedMessage, marketClosed, marketStatus } from './lib/sessions';
import { candleCountdown } from './lib/candleCountdown';
import { ChartPanel } from './components/ChartPanel';
import { DashboardStrip } from './components/DashboardStrip';
import { findLatestKaizenFor, linkKaizenOutcome, clearKaizen, loadKaizen } from './lib/kaizen';
import { resetAllLocalData, markResetTime, getResetMark } from './lib/reset';
import { loadStartBalance, saveStartBalance, realizedPnlNetUsd } from './lib/account';
import { loadPositions, savePositions, DEFAULT_AUTO_CLOSE, POSITIONS_KEY, positionMargin } from './lib/positions';
import { loadKnowledge } from './lib/knowledge';
import { gateSignal } from './lib/signalGate';
import type { BotSymbol } from './lib/botConfig';
import {
  loadPaperState,
  signalFinalScore,
  startPaperBotExecutor,
  type BotPaperState,
  type PaperExecutorHandle,
  type PaperTickFeed,
} from './lib/paperBot';

/** Mặc định tự động đóng cho lệnh mới — lưu localStorage */
const AUTO_DEFAULT_KEY = 'nexuspilot-autoclose-default-v1';
const DEFAULT_AUTO: AutoCloseConfig = DEFAULT_AUTO_CLOSE;

function loadDefaultAuto(): AutoCloseConfig {
  try {
    const raw = localStorage.getItem(AUTO_DEFAULT_KEY);
    if (!raw) return { ...DEFAULT_AUTO };
    const v = JSON.parse(raw);
    return {
      mode: v.mode === 'MANUAL' ? 'MANUAL' : 'AUTO',
      tp: v.tp !== false,
      sl: v.sl !== false,
      timeStopMin: typeof v.timeStopMin === 'number' ? v.timeStopMin : null,
      tpUsd: typeof v.tpUsd === 'number' && v.tpUsd > 0 ? v.tpUsd : null,
      slUsd: typeof v.slUsd === 'number' && v.slUsd > 0 ? v.slUsd : null,
    };
  } catch {
    return { ...DEFAULT_AUTO };
  }
}

// Gate the entire tree, including useMarketData initializers, sync and chart readers.
export const App: React.FC = () => {
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(upgradeBlocked);
  const [error, setError] = useState(marketKv.errors);
  useEffect(() => {
    let active = true;
    const status = () => { setBlocked(upgradeBlocked); setError(marketKv.errors()); };
    window.addEventListener('idb-upgrade', status);
    window.addEventListener(MARKET_ERROR, status);
    const stop = marketKv.listen();
    void marketKv.hydrate().then(() => {
      if (active) { status(); setReady(true); }
    });
    return () => {
      active = false;
      stop();
      window.removeEventListener('idb-upgrade', status);
      window.removeEventListener(MARKET_ERROR, status);
    };
  }, []);
  return <>
    {blocked && <div role="alert" className="bg-amber-950 p-2 text-amber-200">Đóng tab cũ để nâng cấp IndexedDB lên v6.</div>}
    {error && <div role="alert" className="bg-red-950 p-2 text-red-200">
      Lỗi lưu trữ {error}. Đang giữ dữ liệu trong RAM, tự thử lại sau 15 giây. Đừng tải lại trang.
      <button className="ml-2 underline" onClick={marketKv.retry}>Thử lại</button>
    </div>}
    {ready ? <Cockpit /> : <div role="status" className="p-4 text-sky-300">Đang nạp dữ liệu thị trường…</div>}
  </>;
};

const Cockpit: React.FC = () => {
  const [nowMs, setNowMs] = useState(Date.now);
  const marketOpen = !marketClosed(new Date(nowMs));
  const countdown = marketOpen ? candleCountdown(nowMs) : null;
  useEffect(() => {
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      setNowMs(now);
      timer = window.setTimeout(refresh, 1000 - now % 1000);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  useEffect(monitorArchives, []);
  const [activeTab, setActiveTab] = useState<TabType>('FLIGHT');
  const isChart = activeTab === 'CHART';
  const [account, setAccount] = useState<AccountState>(INITIAL_ACCOUNT);
  /** Vốn ảo do người dùng chọn — Balance/Equity tính thật từ sổ + lệnh đang mở */
  const [startBalance, setStartBalance] = useState<number>(() => loadStartBalance());
  const feePreset = useFeePreset();
  /** Sổ tín hiệu — persist localStorage, nguồn số liệu thật cho tab LOG */
  const [journal, setJournal] = useState<JournalEntry[]>(() => loadJournal());
  const [positions, setPositions] = useState<Position[]>(() => loadPositions());
  const legacyPositions = positions.filter((p) => !isTradableSymbol(p.symbol));
  /** Mirror ref để engine tự đóng đọc vị thế mới nhất trong effect giá */
  const positionsRef = useRef<Position[]>([]);
  useEffect(() => {
    positionsRef.current = positions;
  }, [positions]);
  /** Mirror ref cho journal — dùng khi đẩy account-state định kỳ (nấc 2) */
  const journalRef = useRef<JournalEntry[]>([]);
  useEffect(() => {
    journalRef.current = journal;
  }, [journal]);
  /** Persist vị thế đang mở — F5 không mất lệnh */
  useEffect(() => {
    savePositions(positions);
  }, [positions]);
  /** Chế độ đóng mặc định cho lệnh mở mới (TAY / AUTO) */
  const [defaultAuto, setDefaultAuto] = useState<AutoCloseConfig>(() => loadDefaultAuto());
  useEffect(() => {
    const refresh = (event: Event) => {
      const kinds: string[] = (event as CustomEvent).detail.kinds;
      if (kinds.includes('settings')) setDefaultAuto(loadDefaultAuto());
      if (!kinds.includes('paper')) return;
      setStartBalance(loadStartBalance());
      const loaded = loadJournal();
      // A close may still be waiting for React's localStorage effect.
      setJournal(prev => {
        const ids = new Set(loaded.map(e => e.id));
        const additions = prev.filter(e => !ids.has(e.id) && !loaded.some(other =>
          e.signalId && other.signalId === e.signalId && other.tier === e.tier && other.entryTs === e.entryTs));
        return [...loaded, ...additions];
      });
    };
    window.addEventListener(CHANGED, refresh);
    return () => window.removeEventListener(CHANGED, refresh);
  }, []);
  const handleDefaultAutoChange = (cfg: AutoCloseConfig) => {
    setDefaultAuto(cfg);
    try {
      localStorage.setItem(AUTO_DEFAULT_KEY, JSON.stringify(cfg));
      queueLocal(single('auto', cfg));
    } catch {
      /* bỏ qua */
    }
  };
  /** Balance/Equity THẬT của tài khoản vốn ảo — NET (đã trừ phí, Wave 1) */
  const realizedPnl = realizedPnlNetUsd(journal, feePreset);
  const floatingPnl = positions.reduce((a, p) => a + (p.pnl || 0), 0);
  const liveBalance = Number((startBalance + realizedPnl).toFixed(2));
  const liveEquity = Number((liveBalance + floatingPnl).toFixed(2));
  // Dữ liệu thị trường THẬT (hook tự poll + engine đánh giá tín hiệu)
  const { assets: received, signals: observed, snapshots: rawSnapshots, news, newsSource, lastUpdated, shadow, feedStatus, feedSamples } = useMarketData(liveEquity, account.riskPct);
  // Expire the visible signal even if every subsequent poll fails.
  const checkedAt = nowMs; // nowMs ticks every second above, so signals expire even if polling fails.
  const expired = received.filter(a => quoteLabel(a, checkedAt) === 'STALE').map(a => a.symbol).join(',');
  const { assets, signals, snapshots } = React.useMemo(() => {
    if (!expired) return { assets: received, signals: observed, snapshots: rawSnapshots };
    const stale = new Set(expired.split(','));
    const signals = { ...observed };
    const snapshots = { ...rawSnapshots };
    for (const symbol of stale) {
      delete signals[symbol];
      delete snapshots[symbol];
    }
    const assets = received.map(a => stale.has(a.symbol) ? { ...a, signalDir: 'FLAT' as const } : a);
    return { assets, signals, snapshots };
  }, [received, observed, rawSnapshots, expired]);

  // Wave 3 Bot Paper: một executor duy nhất trên sổ paper riêng (mrbit-bot-paper-v1), tách biệt sổ 1-Click
  const [paperState, setPaperState] = useState<BotPaperState>(() => loadPaperState());
  const [paperLeader, setPaperLeader] = useState(false);
  const paperFeedsRef = useRef<Partial<Record<BotSymbol, PaperTickFeed>>>({});
  const paperExecRef = useRef<PaperExecutorHandle | null>(null);
  const nextPaperFeeds: Partial<Record<BotSymbol, PaperTickFeed>> = {};
  const activeKnowledge = loadKnowledge();
  for (const sym of ['XAUUSD', 'XAGUSD'] as const) {
    const asset = assets.find((a) => a.symbol === sym);
    const sig = signals[sym] ?? null;
    const quote = feedSamples?.[sym]?.quote;
    const newsBlocked = checkNewsFilter(sym, news).blocked;
    const finalScore = signalFinalScore(sig);
    const knowledgeBlocked =
      sig && (sig.direction === 'BUY' || sig.direction === 'SELL')
        ? gateSignal(
            {
              symbol: sym,
              direction: sig.direction,
              verdict: sig.verdict,
              score: finalScore ?? undefined,
              session: snapshots[sym]?.session,
              newsHigh: newsBlocked,
            },
            activeKnowledge
          ).blocked
        : false;
    nextPaperFeeds[sym] = {
      quote,
      warmupReady: asset?.warmup === '20/20',
      newsBlocked,
      knowledgeBlocked,
      signal: sig,
    };
  }
  paperFeedsRef.current = nextPaperFeeds;
  useEffect(() => {
    const exec = startPaperBotExecutor({
      getFeeds: () => paperFeedsRef.current,
      onChange: (st, leader) => {
        setPaperState(st);
        setPaperLeader(leader);
      },
    });
    paperExecRef.current = exec;
    return () => {
      paperExecRef.current = null;
      exec.stop();
    };
  }, []);
  useEffect(() => {
    paperExecRef.current?.tick();
  }, [assets, signals, news, lastUpdated]);

  const [selectedAsset, setSelectedAsset] = useState<Asset>(assets[0]);
  const marketContext: MarketContextState = {
    ...INITIAL_MARKET_CONTEXT, candleRemainingSec: countdown?.remainingSec ?? 0,
  };
  const [isDockOpen, setIsDockOpen] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [isMinimized, setIsMinimized] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimer = useRef<number>();
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [apiOriginWarn, setApiOriginWarn] = useState<string | null>(null);
  const [resetMark, setResetMark] = useState<number | null>(() => getResetMark());
  const liveAccount: AccountState = { ...account, balance: liveBalance, equity: liveEquity };

  const handleStartBalanceChange = (v: number) => {
    if (!(v > 0) || v === startBalance) return;
    if (window.confirm(`Đổi vốn ảo thành $${v.toLocaleString('en-US')}?\nBalance sẽ tính lại = vốn mới + P&L đã thực hiện (${realizedPnl >= 0 ? '+' : ''}$${realizedPnl}).`)) {
      setStartBalance(v);
      saveStartBalance(v);
      showToast(`💰 Vốn ảo: $${v.toLocaleString('en-US')}`);
    }
  };

  const showToast = (msg: string) => {
    window.clearTimeout(toastTimer.current);
    setToastMessage(msg);
    toastTimer.current = window.setTimeout(() => setToastMessage(null), 3500);
  };

  // Lưu sổ xuống localStorage mỗi khi thay đổi
  useEffect(() => {
    saveJournal(journal);
  }, [journal]);

  useEffect(() => {
    const retry = () => { void retryPendingPositions(); };
    retry();
    const id = window.setInterval(retry, 60_000);
    window.addEventListener('online', retry);
    return () => { window.clearInterval(id); window.removeEventListener('online', retry); };
  }, []);

  // Đẩy trạng thái tài khoản lên server định kỳ 15' (nấc 2: agent-brief đọc).
  // Fire-and-forget; server chưa cấu hình → serverSync tự im lặng.
  // Đọc qua ref để luôn tươi (effect chạy 1 lần).
  useEffect(() => {
    const push = () => {
      const js = journalRef.current;
      const ps = positionsRef.current;
      const realized = realizedPnlNetUsd(js);
      const floating = Number(ps.reduce((a, p) => a + (p.pnl || 0), 0).toFixed(2));
      const bal = loadStartBalance();
      pushAccountState({
        startBalance: bal,
        realizedPnl: realized,
        equity: Number((bal + realized + floating).toFixed(2)),
        floatingPnl: floating,
        openCount: ps.length,
        usedMargin: Number(ps.reduce((a, p) => a + positionMargin(p), 0).toFixed(2)),
      });
    };
    const t = setTimeout(push, 10000); // đẩy 1 lần sau khi app ổn định
    const iv = setInterval(push, 15 * 60 * 1000);
    return () => { clearTimeout(t); clearInterval(iv); };
  }, []);

  // Toast khi lưới lọc chặn tick ảo (throttle 5 phút để không spam)
  useEffect(() => {
    let lastToast = 0;
    const onBad = (e: Event) => {
      const now = Date.now();
      if (now - lastToast < 5 * 60_000) return;
      lastToast = now;
      const d = (e as CustomEvent).detail || {};
      showToast(`🛡️ Chặn tick ảo ${d.sym}: ${d.old} → ${d.bad} (nhảy ${Number(d.jumpPct || 0).toFixed(1)}%) — giữ giá cũ`);
    };
    window.addEventListener('badtick', onBad);
    return () => window.removeEventListener('badtick', onBad);
  }, []);

  // Kiểm tra 1 lần khi mở app: /api/* có tồn tại trên URL hiện tại không.
  // Nếu user mở nhầm URL (bookmark cũ / deployment lạ), Vercel trả 404 HTML
  // cho mọi /api/* → thay vì lỗi "Unexpected token" cryptic, hiện banner rõ ràng.
  useEffect(() => {
    let alive = true;
    checkApiOrigin().then((r) => {
      if (alive && !r.ok) setApiOriginWarn(r.reason || 'Không kết nối được API.');
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // 1. Keyboard Shortcuts Listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if user is typing in an input
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement).tagName)) return;

      const key = e.key.toUpperCase();
      switch (key) {
        case 'F': setActiveTab('FLIGHT'); break;
        case 'X': setActiveTab('CTX'); break;
        case 'S': setActiveTab('SIG'); break;
        case 'D': setActiveTab('RADAR'); break;
        case 'R': setActiveTab('RESEARCH'); break;
        case 'N': setActiveTab('NEWS'); break;
        case 'C': setActiveTab('CHART'); break;
        case 'J': setActiveTab('JOURNAL'); break;
        case 'L': setActiveTab('LOG'); break;
        case 'W': setActiveTab('FLOW'); break;
        case 'H': setActiveTab('HELP'); break;
        case 'K': setIsDockOpen((prev) => !prev); break;
        case 'M': setIsMinimized((prev) => !prev); break;
        case 'ESCAPE': setActiveTab('FLIGHT'); break;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Update selectedAsset price in sync
  useEffect(() => {
    const found = assets.find((a) => a.symbol === selectedAsset.symbol);
    if (found && found !== selectedAsset) {
      setSelectedAsset(found);
    }
  }, [assets, selectedAsset.symbol]);

  // Update open positions floating PnL
  useEffect(() => {
    if (positions.length === 0) return;
    setPositions((prev) =>
      prev.map((p) => {
        const curAsset = assets.find((a) => a.symbol === p.symbol);
        if (!curAsset) return p;
        // GIÁ MOCK/OFFLINE KHÔNG ĐƯỢC TÍNH P&L (bug 10/10: giá mock XAUUSD 2652.40
        // làm P&L/Equity ảo +$462.96). Chỉ tính khi đã có quote live tươi (<15 phút),
        // nếu không thì đóng băng P&L cũ, không tính bằng giá mock.
        const fresh = quoteLabel(curAsset, Date.now()) === 'LIVE';
        if (!fresh) return p;
        // P&L thả nổi NET (gross − phí khứ hồi, Wave 1) để Equity khớp Balance NET.
        // Công thức gross dùng chung livePnlUsd (bug 14/10: inline cũ đánh giá thấp XAUUSD 100 lần)
        const pnl = livePnlNetUsd(p.symbol, p.type, p.entryPrice, curAsset.price, p.lot, feePreset);
        const pipSize = pipSizeOf(p.symbol);
        const diff = p.type === 'BUY' ? curAsset.price - p.entryPrice : p.entryPrice - curAsset.price;
        const pips = diff / pipSize;
        return {
          ...p,
          currentPrice: curAsset.price,
          pips: Number(pips.toFixed(1)),
          pnl
        };
      })
    );
  }, [assets, feePreset]);

  const blockClosedMarket = () => {
    const status = marketStatus();
    if (status.open) return false;
    showToast(closedMessage(status.nextOpen));
    return true;
  };

  // 1-Click Order Execution: 3-Tier Split
  const handleExecuteTrade = (sig: Signal, totalLot: number) => {
    if (blockClosedMarket()) return;
    if (!isTradableSymbol(sig.symbol)) {
      showToast(`#${sig.symbol} không còn nguồn giá để mở lệnh.`);
      return;
    }
    // Chặn mở lệnh từ tín hiệu FLAT — ép kiểu 'as' trước đây tạo vị thế type='FLAT'
    // khiến P&L tính sai chiều (rơi vào nhánh SELL) và journal ghi direction vô nghĩa.
    if (sig.direction !== 'BUY' && sig.direction !== 'SELL') {
      showToast(`⛔ Không mở lệnh: tín hiệu #${sig.symbol} đang FLAT (không có chiều).`);
      return;
    }
    const asset = assets.find((a) => a.symbol === sig.symbol);
    if (!asset || quoteLabel(asset, Date.now()) !== 'LIVE') {
      showToast('Chưa có giá đủ mới để kiểm tra RR và FOMO.');
      return;
    }
    const fill = asset.price;
    const gate = entryGate(sig, fill);
    if (!gate.valid) {
      showToast('SL hoặc TP1 đã sai phía so với giá hiện tại. Hãy chỉnh kế hoạch trước khi mở.');
      return;
    }
    const manual = gate.reasons.length > 0;
    if (manual && !window.confirm(`${gate.reasons.join(' · ')}. RR tại giá ${fill}: ${gate.rr.toFixed(2)}. Xác nhận mở MANUAL?`)) return;
    if (manual && (blockClosedMarket() || quoteLabel(asset, Date.now()) !== 'LIVE')) return;
    // Chia 3 tầng nhưng mỗi tầng tối thiểu 0.01; nếu totalLot < 0.03 thì dồn hết vào TP1
    let lot1: number, lot2: number, lot3: number;
    if (totalLot < 0.03) {
      lot1 = Number(totalLot.toFixed(2)); lot2 = 0; lot3 = 0;
    } else {
      lot1 = Math.max(0.01, Number((totalLot * 0.5).toFixed(2)));
      lot2 = Math.max(0.01, Number((totalLot * 0.3).toFixed(2)));
      lot3 = Number(Math.max(0, totalLot - lot1 - lot2).toFixed(2));
      if (lot3 < 0.01) { lot1 = Number((lot1 + lot3).toFixed(2)); lot3 = 0; }
    }

    const nowStr = new Date().toLocaleTimeString('vi-VN');
    const sigScore = totalScore(sig.scoreBreakdown);
    // Liên kết Kaizen: tìm bản ghi đánh giá gần nhất của tín hiệu này
    const kz = findLatestKaizenFor(sig.symbol, sig.direction as string);
    const snap = snapshots[sig.symbol];

    const mkPos = (
      tier: 'TP1' | 'TP2' | 'TP3',
      lot: number,
      tp: number,
      idx: number
    ): Position | null => {
      if (lot < 0.01) return null; // không tạo lệnh ma
      return {
      id: `POS-${Date.now()}-${idx}-${Math.random().toString(36).slice(2,7)}`,
      symbol: sig.symbol,
      type: sig.direction as 'BUY' | 'SELL',
      lot,
      entryPrice: fill,
      currentPrice: fill,
      sl: sig.stopLoss,
      tp,
      pnl: 0,
      pips: 0,
      tier,
      openTime: nowStr,
      // Liên kết ngược tới tín hiệu gốc để ghi sổ khi đóng lệnh
      signalId: sig.id,
      engine: sig.engine,
      engineName: sig.engineName,
      score: sigScore,
      quality: sig.quality,
      kaizenId: kz?.id,
      marketSnapshot: snap,
      openedAt: Date.now(),
      manualRiskOverride: manual || undefined,
      autoClose: { ...defaultAuto, mode: manual ? 'MANUAL' : defaultAuto.mode },
    };};

        const newPositions: Position[] = [
      mkPos('TP1', lot1, sig.tp1, 1),
      mkPos('TP2', lot2, sig.tp2, 2),
      mkPos('TP3', lot3, sig.tp3, 3)
    ].filter((x): x is Position => x !== null);

    // Chặn mở lệnh khi margin vượt vốn khả dụng (equity - margin đang dùng).
    // Trước đây app chỉ hiển thị margin mà không chặn → có thể mở vượt vốn.
    const usedMargin = positionsRef.current.reduce((a, p) => a + positionMargin(p), 0);
    const needMargin = newPositions.reduce((a, p) => a + positionMargin(p), 0);
    const freeMargin = liveEquity - usedMargin;
    if (needMargin > freeMargin) {
      showToast(`⛔ Vốn không đủ: cần $${needMargin.toFixed(2)} margin, khả dụng $${Math.max(0, freeMargin).toFixed(2)} (equity $${liveEquity.toFixed(2)}). Giảm lot hoặc đóng bớt lệnh.`);
      return;
    }

    setPositions((prev) => [...prev, ...newPositions]);
    // Dual-write lên kho server (nấc 2) — fire-and-forget, local vẫn là source khi server chưa cấu hình
    pushOpenedPositions(newPositions, getDeviceId());
    // Đẩy lên kho chia sẻ khi MỞ lệnh (nếu đang trong nhóm)
    try {
      if (getGroupId()) {
        pushShared(newPositions.map((pos) => ({
          signalId: pos.signalId, entryTs: pos.openedAt, tier: pos.tier,
          ts: pos.openedAt, type: 'position_open', symbol: pos.symbol, direction: pos.type,
          entry: pos.entryPrice, exit: null, lot: pos.lot,
          pnl: null, rMultiple: null, outcome: 'OPEN', note: `${pos.tier} TP:${pos.tp} SL:${pos.sl}`,
        }))).catch(() => { /* lặng lẽ */ });
      }
    } catch { /* noop */ }
    showToast(`⚡ 1-Click: Đã mở ${newPositions.length} vị thế ${sig.direction} #${sig.symbol} (TP1 50%, TP2 30%, TP3 20%)`);
  };

  /**
   * Đóng lệnh kèm đánh dấu kết quả → tự ghi vào sổ tín hiệu (Trade.2026-style).
   * Giá thoát: TP → giá TP của tầng; SL → giá SL; BE → giá vào; MANUAL/TIME → giá hiện tại.
   * closeMethod: 'tay' (người bấm) | 'auto' (bot tự đóng).
   */
  const handleCloseWithOutcome = (
    id: string,
    outcome: JournalOutcome,
    closeMethod: 'tay' | 'auto' = 'tay',
    closeNote?: string,
    livePrice?: number
  ) => {
    const pos = positionsRef.current.find((p) => p.id === id);
    if (!pos) return;
    const asset = assets.find((a) => a.symbol === pos.symbol);
    const digits = asset?.digits;
    if (closeMethod === 'tay' && (outcome === 'MANUAL' || outcome === 'TIME') &&
        (!asset || quoteLabel(asset, Date.now()) !== 'LIVE' || marketClosed())) {
      showToast('Chờ thị trường mở và giá LIVE mới để đóng theo thị giá.');
      return;
    }
    const px = livePrice ?? asset?.price ?? pos.currentPrice;
    // Ăn-non/cắt-lỗ-sớm: closeNote chứa 'ăn-non'/'cắt-lỗ-sớm' → dùng giá hiện tại, KHÔNG dùng pos.tp/pos.sl
    const isEarly = closeNote && (closeNote.includes('ăn-non') || closeNote.includes('cắt-lỗ-sớm'));
    const exitPrice =
      isEarly ? px
      : outcome === 'TP' ? pos.tp
      : outcome === 'SL' ? pos.sl
      : outcome === 'BE' ? pos.entryPrice
      : px;
    const entry = entryFromPosition(pos, outcome, exitPrice, digits, closeMethod, closeNote, feePreset);
    positionsRef.current = positionsRef.current.filter((p) => p.id !== id);
    setJournal((prev) => [...prev, entry]);
    queueLocal(item('paper', entry));
    // Dual-write đóng lệnh lên kho server (nấc 2)
    pushClosedPosition(id, outcome, exitPrice, closeNote);
    // Đẩy lên kho chia sẻ nếu đang trong nhóm (đa thiết bị)
    try {
      if (getGroupId()) {
        pushShared([{
          signalId: entry.signalId, entryTs: entry.entryTs, tier: entry.tier,
          ts: Date.parse(entry.closeTime), type: 'trade', symbol: entry.symbol, direction: entry.direction,
          entry: entry.entryPrice, exit: entry.exitPrice, lot: entry.lot,
          pnl: undefined, pnlUsd: entryPnlNetUsd(entry), rMultiple: entry.rMultiple, outcome: entry.outcome, note: entry.note,
        }]).catch(() => { /* lặng lẽ */ });
      }
    } catch { /* noop */ }
    // Liên kết kết quả vào nhật ký Kaizen để phân tích yếu tố
    if (pos.kaizenId) linkKaizenOutcome(pos.kaizenId, outcome, entry.rMultiple);
    setPositions((prev) => prev.filter((p) => p.id !== id));
    const rTxt = `${entry.rMultiple >= 0 ? '+' : ''}${entry.rMultiple}R`;
    const who = closeMethod === 'auto' ? '🤖 Bot tự đóng' : '📝 Đã ghi sổ';
    showToast(`${who}: #${pos.symbol} ${pos.tier} ${OUTCOME_META[outcome].label}${closeNote ? ` (${closeNote})` : ''} (${rTxt})`);
  };

  /** Cập nhật cấu hình tự đóng của một vị thế */
  const handleUpdateAuto = (id: string, patch: Partial<AutoCloseConfig>) => {
    const cur = positionsRef.current.find((p) => p.id === id);
    if (!cur || !isTradableSymbol(cur.symbol)) return;
    setPositions((prev) =>
      prev.map((p) =>
        p.id === id
          ? { ...p, autoClose: { ...(p.autoClose || defaultAuto), ...patch } }
          : p
      )
    );
    // Dual-write cấu hình auto-close lên server (nấc 2)
    pushUpdatedPosition(id, { autoClose: { ...(cur?.autoClose || {}), ...patch } });
  };

  // Engine BOT tự đóng lệnh: chạm TP/SL hoặc quá time-stop (chạy mỗi khi giá tick).
  // FIX F5 tự đóng lệnh: chỉ chạy khi giá là giá THẬT vừa poll (không phải giá mock
  // lúc mới tải trang, và không quá cũ khi mất mạng). Thà bỏ lỡ còn hơn đóng nhầm.
  useEffect(() => {
    const nowTs = Date.now();
    for (const p of positionsRef.current) {
      const ac = p.autoClose;
      if (!ac || ac.mode !== 'AUTO') continue;
      const cur = assets.find((a) => a.symbol === p.symbol);
      if (!cur || cur.price <= 0) continue;
      if (quoteLabel(cur, nowTs) !== 'LIVE' || marketClosed(new Date(nowTs))) continue;
      const px = cur.price;
      // Tính P&L TƯƠI tại đây (p.pnl từ setPositions bất đồng bộ → stale, không kịp cắt ở ngưỡng $).
      // KHÔNG mutate p.currentPrice/p.pnl trực tiếp (anti-pattern React) — giá live được
      // truyền tường minh vào handleCloseWithOutcome; hiển thị dùng state do floating updater set.
      // Dùng livePnlUsd dùng chung (bug 14/10: công thức inline cũ đánh giá thấp XAUUSD 100 lần
      // → cắt-lỗ-sớm -$2 không bao giờ kích hoạt, lệnh vàng lỗ thật -$15.66 mới đóng).
      const pnlLive = livePnlUsd(p.symbol, p.type, p.entryPrice, px, p.lot);
      const hitTp = p.type === 'BUY' ? px >= p.tp : px <= p.tp;
      const hitSl = p.type === 'BUY' ? px <= p.sl : px >= p.sl;
      // ĂN NON / CẮT LỖ SỚM: ngưỡng $ so với P&L GROSS (bài học A1 Trade.2026 —
      // so với net thì phí giết lệnh ngay tick đầu), nhưng ngưỡng hiệu dụng
      // không được nhỏ hơn sàn 2× chi phí khứ hồi (usdCutFloor). Lý do đóng
      // ghi đủ gross/phí/net để sổ đối chiếu được.
      const fee = feeRoundTripUsd(p.symbol, p.lot);
      const floor = usdCutFloor(p.symbol, p.lot);
      const tpUsdEff = ac.tpUsd != null && ac.tpUsd > 0 ? Math.max(ac.tpUsd, floor) : null;
      const slUsdEff = ac.slUsd != null && ac.slUsd > 0 ? Math.max(ac.slUsd, floor) : null;
      const netTxt = `gross ${pnlLive >= 0 ? '+' : '-'}$${Math.abs(pnlLive).toFixed(2)}, phí $${fee.toFixed(2)}, net ${pnlLive - fee >= 0 ? '+' : '-'}$${Math.abs(pnlLive - fee).toFixed(2)}`;
      if (tpUsdEff != null && pnlLive >= tpUsdEff) {
        handleCloseWithOutcome(p.id, 'TP', 'auto', `ăn-non +$${tpUsdEff} (${netTxt})`, px);
      } else if (slUsdEff != null && pnlLive <= -slUsdEff) {
        handleCloseWithOutcome(p.id, 'SL', 'auto', `cắt-lỗ-sớm -$${slUsdEff} (${netTxt})`, px);
      } else if (ac.tp && hitTp) {
        handleCloseWithOutcome(p.id, 'TP', 'auto', 'auto-TP', px);
      } else if (ac.sl && hitSl) {
        handleCloseWithOutcome(p.id, 'SL', 'auto', 'auto-SL', px);
      } else if (ac.timeStopMin && nowTs - (p.openedAt || nowTs) >= ac.timeStopMin * 60000) {
        const lbl = ac.timeStopMin >= 60 ? `${ac.timeStopMin / 60}h` : `${ac.timeStopMin}m`;
        handleCloseWithOutcome(p.id, 'TIME', 'auto', `time-stop ${lbl}`, px);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assets]);

  const handleClearJournal = () => {
    if (window.confirm('Xóa toàn bộ sổ tín hiệu trên máy này? Hành động không thể hoàn tác.')) {
      clearJournal();
      setJournal([]);
      showToast('Đã xóa toàn bộ sổ tín hiệu.');
    }
  };

  const handleResetAll = () => {
    if (window.confirm(
      'RESET GIAO DỊCH? Giữ nguyên 4 kho dữ liệu thị trường.\n\nXóa: sổ tín hiệu, nhật ký Kaizen, bản ghi Neural shadow, lệnh đang mở.\nTừ sau reset, mọi thống kê chỉ tính bản ghi thật mới.\n\nNên XUẤT BÁO CÁO HTML trước nếu cần lưu lại.\nHành động không thể hoàn tác.'
    )) {
      resetAllLocalData();
      markResetTime();
      setJournal([]);
      setPositions([]);
      setResetMark(Date.now());
      showToast('♻️ Đã reset — từ giờ chỉ tính bản ghi thật mới.');
    }
  };

  const handleMoveToBE = (id: string) => {
    setPositions((prev) =>
      prev.map((p) => (p.id === id ? { ...p, sl: p.entryPrice } : p))
    );
    // Dual-write dời SL lên server (nấc 2)
    const cur = positionsRef.current.find((p) => p.id === id);
    if (cur) pushUpdatedPosition(id, { sl: cur.entryPrice });
    showToast('Đã dời Stop Loss về hòa vốn (BE). Giao dịch an toàn!');
  };

  const handleCloseAllPositions = () => {
    if (positions.length === 0) {
      showToast('Hiện không có vị thế nào đang mở.');
      return;
    }
    for (const p of positionsRef.current) handleCloseWithOutcome(p.id, 'MANUAL');
    showToast('⚠️ Đã đóng toàn bộ các vị thế đang mở (Emergency Close All).');
  };

  const handleTestTelegram = async () => {
    if (testingTelegram) return;
    setTestingTelegram(true);
    setToastMessage(null);
    try {
      const result = await sendTestTelegram();
      showToast(result.sent
        ? `Đã gửi tin TEST Telegram (HTTP ${result.status}).`
        : `⚠️ TEST Telegram · ${result.error}`);
    } finally {
      setTestingTelegram(false);
    }
  };

  return (
    <div className={'min-h-screen bg-[#0b0f19] text-slate-100 flex flex-col font-sans' +
      (isChart ? ' [&>header]:overflow-x-auto [&>header]:whitespace-nowrap' : '')}>
      {apiOriginWarn && (
        <div className="mx-3 mt-3 rounded-lg border border-red-500/60 bg-red-950/60 px-4 py-3 text-sm text-red-200">
          <span className="font-bold">⚠️ SAI URL — API KHÔNG TỒN TẠI:</span> {apiOriginWarn}{' '}
          <a href={PROD_URL} className="underline font-bold text-red-100 hover:text-white">Mở đúng URL tại đây</a>
        </div>
      )}
      {/* Thanh đồng hồ phiên giao dịch realtime */}
      <SessionClocks />
      <CloudSyncBar />

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#17223b] border border-sky-500/60 text-slate-100 px-4 py-3 rounded-xl shadow-2xl flex items-center gap-3 font-mono text-xs animate-bounce">
          <span className="text-base">🚀</span>
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Header Bar */}
      <Header
        marketOpen={marketOpen}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        selectedAsset={selectedAsset}
        assets={assets}
        onSelectAsset={(a) => {
          setSelectedAsset(a);
          showToast(`Đã chuyển Cockpit sang #${a.symbol}`);
        }}
        isDockOpen={isDockOpen}
        toggleDock={() => setIsDockOpen(!isDockOpen)}
        soundEnabled={soundEnabled}
        setSoundEnabled={setSoundEnabled}
        isMinimized={isMinimized}
        toggleMinimize={() => setIsMinimized(!isMinimized)}
      />

      {(() => {
        const g = getGroupId();
        const fromUrl = new URLSearchParams(window.location.search).get('g');
        const key = `nexuspilot-backfill-${g}`;
        if (g && fromUrl && !localStorage.getItem(key)) {
          localStorage.setItem(key, '1');
          // Auto-backfill: đẩy toàn bộ lịch sử + vị thế đang mở
          setTimeout(async () => {
            try {
              const entries: any[] = [];
              const js = journal; const ps = positionsRef.current;
              for (const j of js) entries.push({
                ts: new Date(j.closeTime).getTime() || Date.now(), type: 'trade',
                signalId: j.signalId, entryTs: j.entryTs, tier: j.tier,
                symbol: j.symbol, direction: j.direction, entry: j.entryPrice, exit: j.exitPrice,
                lot: j.lot, pnlUsd: entryPnlNetUsd(j), rMultiple: j.rMultiple, outcome: j.outcome,
                note: `[auto] ${j.tier || ''} ${j.engineName || ''}`.trim(),
              });
              for (const pos of ps) entries.push({
                ts: pos.openedAt || Date.now(), type: 'position_open', symbol: pos.symbol,
                signalId: pos.signalId, entryTs: pos.openedAt, tier: pos.tier,
                direction: pos.type, entry: pos.entryPrice, exit: null, lot: pos.lot,
                note: `[auto] ${pos.tier} TP:${pos.tp} SL:${pos.sl}`,
              });
              if (entries.length > 0) await pushShared(entries);
            } catch { /* lặng lẽ */ }
          }, 3000);
        }
        return null;
      })()}
      {/* Banner thiết bị khách trong nhóm chia sẻ */}
      {(() => { const g = getGroupId(); const fromUrl = new URLSearchParams(window.location.search).get('g'); return g && fromUrl ? (
        <div className="mx-4 mt-2 px-4 py-2 rounded-xl bg-emerald-950/60 border border-emerald-800/60 text-emerald-200 text-xs flex items-center gap-2">
          <span>🔗</span>
          <span>Thiết bị này đang chia sẻ journal vào nhóm <strong className="font-mono">{g}</strong> — mọi giao dịch đóng sẽ tự lưu vào kho chung.</span>
        </div>
      ) : null; })()}

      {/* Dashboard tổng quan */}
      <DashboardStrip
        marketOpen={marketOpen}
        assets={assets}
        signals={signals}
        journal={journal}
        onGoRadar={() => setActiveTab('RADAR')}
        onGoLog={() => setActiveTab('LOG')}
      />

      {/* Main Body */}
      <div className={isChart
        ? 'flex-1 flex overflow-hidden max-md:flex-col-reverse max-md:[&>aside]:w-full max-md:[&>aside]:h-auto'
        : 'flex-1 flex overflow-hidden'}>
        {/* Left Dock (Key K) */}
        <LeftDock
          isOpen={isDockOpen}
          onClose={() => setIsDockOpen(false)}
          account={liveAccount}
          startBalance={startBalance}
          onStartBalanceChange={handleStartBalanceChange}
          countdown={countdown}
          selectedAsset={selectedAsset}
          onCloseAllPositions={handleCloseAllPositions}
          onTestTelegram={handleTestTelegram}
          testingTelegram={testingTelegram}
          onUpdateRiskPct={(pct) => setAccount((prev) => ({ ...prev, riskPct: pct }))}
        />

        {/* Content Area */}
        <main className={isChart ? 'min-w-0 flex-1 p-2 md:p-3 overflow-y-auto' : 'flex-1 p-4 md:p-6 overflow-y-auto'}>
          {!isMinimized && (
            <div className={isChart ? 'w-full min-w-0' : 'max-w-6xl mx-auto'}>
              {activeTab === 'FLIGHT' && (
                <FlightTab key={signals[selectedAsset.symbol]?.id ?? selectedAsset.symbol}
                  signal={signals[selectedAsset.symbol]}
                  asset={assets.find((a) => a.symbol === selectedAsset.symbol) ?? selectedAsset}
                  positions={positions.filter((p) => p.symbol === selectedAsset.symbol)}
                  onExecuteTrade={handleExecuteTrade}
                  onClosePosition={(id) => handleCloseWithOutcome(id, 'MANUAL')}
                  onMoveToBE={handleMoveToBE}
                  onCloseWithOutcome={handleCloseWithOutcome}
                  newsFilter={checkNewsFilter(selectedAsset.symbol, news)}
                  recentJournal={journal}
                  snapshot={snapshots[selectedAsset.symbol]}
                  dataTick={lastUpdated}
                />
              )}
              {activeTab === 'CTX' && <CtxTab marketContext={marketContext} asset={selectedAsset} />}
              {activeTab === 'SIG' && (
                <>
                  <SigTab
                    newsEvents={news}
                    selectedSymbol={selectedAsset.symbol}
                    asset={assets.find((a) => a.symbol === selectedAsset.symbol)}
                    snapshot={snapshots[selectedAsset.symbol]}
                    signal={signals[selectedAsset.symbol]}
                    account={liveAccount}
                  />
                  <SignalFeedSettings status={feedStatus} />
                  {shadow && <ShadowPanel {...shadow} signals={signals} />}
                </>
              )}
              {activeTab === 'RADAR' && (
                <RadarTab
                  assets={assets}
                  signals={signals}
                  snapshots={snapshots}
                  selectedAsset={selectedAsset}
                  onSelectAsset={(a) => {
                    setSelectedAsset(a);
                    setActiveTab('FLIGHT');
                    showToast(`Chuyển sang #${a.symbol}`);
                  }}
                />
              )}
              {activeTab === 'NEWS' && <NewsTab newsEvents={news} newsSource={newsSource} />}
              {activeTab === 'RESEARCH' && <ResearchTab signals={signals} />}
              {isChart && <ChartPanel countdown={countdown} assets={assets} journal={journal} initialSymbol={selectedAsset.symbol} news={news} />}
              {activeTab === 'JOURNAL' && legacyPositions.map((p) => (
                <div key={p.id} className="glass-panel p-3 flex items-center gap-3 text-xs flex-wrap">
                  <strong>{p.symbol} · {p.type} {p.lot} lot · {p.tier}</strong>
                  <span className="rounded bg-amber-950 px-2 py-1 text-amber-300">không còn nguồn giá — đóng tay</span>
                  <span>Giá đã lưu {p.currentPrice} · P&amp;L ${p.pnl.toFixed(2)}</span>
                  <button className="ml-auto px-3 py-1 rounded border border-slate-600"
                    onClick={() => handleCloseWithOutcome(p.id, 'MANUAL')}>Đóng tay</button>
                </div>
              ))}
              {activeTab === 'JOURNAL' && (
                <JournalTab
                  positions={positions.filter((p) => isTradableSymbol(p.symbol))}
                  journal={journal}
                  defaultAuto={defaultAuto}
                  onDefaultAutoChange={handleDefaultAutoChange}
                  onUpdateAuto={handleUpdateAuto}
                  onCloseWithOutcome={handleCloseWithOutcome}
                  onMoveToBE={handleMoveToBE}
                  onCloseAllPositions={handleCloseAllPositions}
                />
              )}
              {activeTab === 'FLOW' && <DataFlowTab />}
              {activeTab === 'LOG' && (
                <LogTab
                  journal={journal}
                  positions={positions}
                  onClearJournal={handleClearJournal}
                  onClearKaizen={() => { clearKaizen(); showToast('Đã xóa nhật ký Kaizen.'); }}
                  onResetAll={handleResetAll}
                  resetMark={resetMark}
                  paperState={paperState}
                  paperLeader={paperLeader}
                  paperFeeds={paperFeedsRef.current}
                  onPaperEmergencyStop={() => paperExecRef.current?.emergencyStop()}
                />
              )}
              {activeTab === 'HELP' && <HelpTab />}
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
