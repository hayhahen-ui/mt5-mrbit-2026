/**
 * paperBot.ts — Wave 3 Bot Paper: tự mở/đóng khi tín hiệu ACTIVE trên sổ paper riêng.
 * - Tách tuyệt đối khỏi sổ 1-Click (nexuspilot-positions-v1 / nexuspilot-journal-v1 / /api/positions).
 * - Một kho JSON nguyên tử duy nhất (mrbit-bot-paper-v1) + hàm chuyển trạng thái thuần O(1).
 * - Một executor duy nhất qua Web Locks (fallback lease 12s khi môi trường thiếu navigator.locks).
 * - STOP thắng tuyệt đối: chặn mở mới tức thì + đặt pendingStopFlatten chốt ngay ở báo giá LIVE tươi đầu tiên.
 */
import type { EngineId, Quote, Signal } from '../types';
import { feeRoundTripUsd, livePnlUsd, swapUsd, usdCutFloor } from './account';
import {
  BOT_CFG_EVENT,
  BOT_KEY,
  BOT_STOP_KEY,
  BOT_SYMBOLS,
  botConfigHash,
  canonicalSignalId,
  failPaperStorage,
  isBotStopped,
  loadBotConfig,
  m15BarTime,
  paperStorageFailed,
  stopBot,
  type BotConfig,
  type BotSymbol,
  type KvStore,
} from './botConfig';
import { calcRMultiple } from './journal';
import { currentSession, entryGate } from './signalEngine';
import { freshSourceTime, METAL_TTL_MS } from './quoteGuard';
import { marketClosed } from './sessions';

export const BOT_PAPER_KEY = 'mrbit-bot-paper-v1';
export const BOT_LEASE_KEY = 'mrbit-bot-lease-v1';
export const BOT_PAPER_EVENT = 'mrbit-bot-paper-changed';
export const BOT_LOCK_NAME = 'mrbit-paper-bot-executor-v1';
export const MAX_SEEN_SIGNALS = 512;
export const MAX_BOT_LEDGER = 2000;
export const QUOTE_TTL_MS = METAL_TTL_MS;
export const LEASE_TTL_MS = 12_000;
export const LEASE_RENEW_MS = 5_000;

export type BotCloseReason = 'HARD_TP' | 'HARD_SL' | 'SOFT_TP' | 'SOFT_SL' | 'BOT_STOP' | 'MANUAL';

export interface BotPaperPosition {
  id: string;
  signalId: string;
  symbol: BotSymbol;
  direction: 'BUY' | 'SELL';
  lot: number;
  entryPrice: number;
  planEntryPrice: number;
  sl: number;
  tp: number;
  openedAt: number;
  barTime: number;
  configVersion: number;
  configHash: string;
  softTpUsd: number;
  softSlUsd: number;
  riskUsd1R: number;
  session?: string;
  quoteAt?: number;
  atrAtEntry?: number;
  feeUsdRt: number;
  scoreSnapshot: {
    baseScore: number;
    macroAdj: number;
    finalScore: number;
    engine: EngineId;
    factors?: Record<string, number>;
  };
  rrSnapshot: {
    rrPlannedNet: number;
    rrLiveNet: number;
    feePriceDist: number;
  };
}

export interface BotPaperTrade extends BotPaperPosition {
  closedAt: number;
  exitPrice: number;
  outcome: 'TP' | 'SL' | 'MANUAL';
  closeReason: BotCloseReason;
  nights: number;
  swapUsd: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  grossR: number;
  netR: number;
}

export interface BotPaperState {
  v: 1;
  open: BotPaperPosition[];
  closed: BotPaperTrade[];
  seenIds: string[];
  lastClosedAt: Partial<Record<BotSymbol, number>>;
  pendingStopFlatten: boolean;
}

export interface PaperTickFeed {
  quote?: Pick<Quote, 'symbol' | 'price' | 'source' | 'updatedAt'>;
  warmupReady?: boolean;
  newsBlocked?: boolean;
  knowledgeBlocked?: boolean;
  signal?: Pick<
    Signal,
    'symbol' | 'direction' | 'engine' | 'entryPrice' | 'stopLoss' | 'tp1' | 'atrAtEntry' | 'baseScore' | 'macroAdj' | 'isHeadsUp'
  > & Partial<Pick<Signal, 'scoreBreakdown'>> | null;
}

const defaultStore = (): KvStore | null => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};

export const emptyPaperState = (): BotPaperState => ({
  v: 1, open: [], closed: [], seenIds: [], lastClosedAt: {}, pendingStopFlatten: false,
});

export function inMetalBand(symbol: BotSymbol, n: number): boolean {
  return Number.isFinite(n) && (symbol === 'XAUUSD' ? n >= 500 && n <= 20_000 : n >= 5 && n <= 300);
}

export function freshPaperQuote(q: PaperTickFeed['quote'], symbol: BotSymbol, now: number, since = 0):
  q is NonNullable<PaperTickFeed['quote']> {
  return !!q && q.symbol === symbol && q.source === 'LIVE' && inMetalBand(symbol, q.price) &&
    freshSourceTime(symbol, q.updatedAt, now) && q.updatedAt >= since;
}

function validPaperConfig(cfg: BotConfig) {
  return cfg.mode === 'PAPER' && Number.isFinite(cfg.minScore) && Number.isFinite(cfg.minRr) &&
    Number.isFinite(cfg.lot) && cfg.lot >= 0.01 && cfg.lot <= 0.1 && Number(cfg.lot.toFixed(2)) === cfg.lot &&
    [cfg.softSlUsd, cfg.softTpUsd, cfg.cooldownMin].every(n => Number.isFinite(n) && n >= 0);
}

/** Điểm chuẩn hóa 0..100 (fail-closed: thiếu baseScore trả null, tuyệt đối không dùng totalScore thô 0..45). */
export function signalFinalScore(sig: Pick<Signal, 'baseScore' | 'macroAdj'> | null | undefined): number | null {
  if (!sig || typeof sig.baseScore !== 'number' || !Number.isFinite(sig.baseScore)) return null;
  if (sig.baseScore < 0 || sig.baseScore > 100) return null;
  const adj = sig.macroAdj ?? 0;
  if (!Number.isFinite(adj) || adj < -12 || adj > 8) return null;
  return Math.max(0, Math.min(100, Math.round(sig.baseScore + adj)));
}

export function sanitizePaperState(raw: unknown): BotPaperState {
  if (!raw || typeof raw !== 'object') return emptyPaperState();
  const r = raw as Partial<BotPaperState>;
  const openSeen = new Set<string>();
  const openSym = new Set<string>();
  const open: BotPaperPosition[] = [];
  if (Array.isArray(r.open)) {
    for (const p of r.open) {
      if (!p || typeof p.signalId !== 'string' || (p.symbol !== 'XAUUSD' && p.symbol !== 'XAGUSD')) continue;
      if ((p.direction !== 'BUY' && p.direction !== 'SELL') || !inMetalBand(p.symbol, p.entryPrice)) continue;
      if (!(p.lot >= 0.01 && p.lot <= 0.1) || openSeen.has(p.signalId) || openSym.has(p.symbol)) continue;
      openSeen.add(p.signalId);
      openSym.add(p.symbol);
      open.push(p);
    }
  }
  const closedSeen = new Set<string>();
  const closed: BotPaperTrade[] = [];
  if (Array.isArray(r.closed)) {
    for (const t of r.closed) {
      if (!t || typeof t.signalId !== 'string' || closedSeen.has(t.signalId) || openSeen.has(t.signalId)) continue;
      closedSeen.add(t.signalId);
      closed.push(t);
    }
  }
  const rawSeen = Array.isArray(r.seenIds) ? r.seenIds.filter((s): s is string => typeof s === 'string') : [];
  const mergedSeen = [...new Set([...rawSeen, ...closed.map((t) => t.signalId), ...open.map((p) => p.signalId)])];
  const lastClosedAt: Partial<Record<BotSymbol, number>> = {};
  if (r.lastClosedAt && typeof r.lastClosedAt === 'object') {
    for (const s of BOT_SYMBOLS) {
      const ts = Number((r.lastClosedAt as Record<string, unknown>)[s]);
      if (Number.isFinite(ts) && ts > 0) lastClosedAt[s] = ts;
    }
  }
  return {
    v: 1,
    open,
    closed,
    seenIds: mergedSeen.slice(-MAX_SEEN_SIGNALS),
    lastClosedAt,
    pendingStopFlatten: r.pendingStopFlatten === true && open.length > 0,
  };
}

function buildClosedTrade(
  pos: BotPaperPosition,
  exitPrice: number,
  outcome: BotPaperTrade['outcome'],
  closeReason: BotCloseReason,
  now: number
): BotPaperTrade {
  const digits = pos.symbol === 'XAUUSD' ? 2 : 3;
  const exit = Number(exitPrice.toFixed(digits));
  const nights = Math.max(0, Math.trunc((now - pos.openedAt) / 86_400_000));
  const swap = swapUsd(pos.symbol, pos.direction, pos.lot, nights, 'standard');
  const grossPnlUsd = livePnlUsd(pos.symbol, pos.direction, pos.entryPrice, exit, pos.lot);
  const netPnlUsd = Number((grossPnlUsd - pos.feeUsdRt + swap).toFixed(2));
  const grossR = calcRMultiple(pos.direction, pos.entryPrice, pos.sl, exit);
  const denomNet = pos.riskUsd1R + pos.feeUsdRt;
  const netR = denomNet > 0 ? Number((netPnlUsd / denomNet).toFixed(2)) : 0;
  return {
    ...pos,
    closedAt: now,
    exitPrice: exit,
    outcome,
    closeReason,
    nights,
    swapUsd: swap,
    grossPnlUsd,
    netPnlUsd,
    grossR,
    netR,
  };
}

/**
 * Máy trạng thái thuần O(1) của Wave 3 Bot Paper.
 * Trả về chính tham chiếu `state` khi không có đột biến để triệt tiêu cấp phát & JSON I/O thừa.
 */
export function stepPaperBot(
  state: BotPaperState,
  cfg: BotConfig,
  stopped: boolean,
  marketOpen: boolean,
  feeds: Partial<Record<BotSymbol, PaperTickFeed>>,
  now: number,
  seenLookup?: Set<string>
): BotPaperState {
  let { open, closed, seenIds, lastClosedAt, pendingStopFlatten } = state;
  let mutated = false;

  if (stopped && open.length && !pendingStopFlatten) {
    pendingStopFlatten = true;
    mutated = true;
  }
  // A restart or re-arm cannot cancel a queued emergency exit.
  const flatten = pendingStopFlatten;

  // Bước 1: Tự đóng / xả STOP vị thế đang mở (chỉ trên báo giá LIVE tươi < 60s, không dùng giá OFFLINE/cũ)
  if (open.length > 0) {
    const keep: BotPaperPosition[] = [];
    const closedNow: BotPaperTrade[] = [];
    const nextLast = { ...lastClosedAt };
    for (const pos of open) {
      const q = feeds[pos.symbol]?.quote;
      if (!marketOpen || !freshPaperQuote(q, pos.symbol, now, pos.openedAt)) {
        keep.push(pos);
        continue;
      }
      const px = q.price;
      const gross = livePnlUsd(pos.symbol, pos.direction, pos.entryPrice, px, pos.lot);
      const floor = usdCutFloor(pos.symbol, pos.lot, 'standard');
      const tpEff = pos.softTpUsd > 0 ? Math.max(pos.softTpUsd, floor) : null;
      const slEff = pos.softSlUsd > 0 ? Math.max(pos.softSlUsd, floor) : null;
      const hitSl = pos.direction === 'BUY' ? px <= pos.sl : px >= pos.sl;
      const hitTp = pos.direction === 'BUY' ? px >= pos.tp : px <= pos.tp;

      let decision: { outcome: BotPaperTrade['outcome']; reason: BotCloseReason; exit: number } | null = null;
      if (flatten) {
        decision = { outcome: 'MANUAL', reason: 'BOT_STOP', exit: px };
      } else if (hitSl) {
        decision = { outcome: 'SL', reason: 'HARD_SL', exit: px }; // Khớp bi quan tại px khi nhảy gap qua SL
      } else if (slEff !== null && gross <= -slEff) {
        decision = { outcome: 'SL', reason: 'SOFT_SL', exit: px };
      } else if (hitTp) {
        decision = { outcome: 'TP', reason: 'HARD_TP', exit: pos.tp }; // Limit TP không tặng gap dương ảo
      } else if (tpEff !== null && gross >= tpEff) {
        decision = { outcome: 'TP', reason: 'SOFT_TP', exit: px };
      }

      if (!decision) {
        keep.push(pos);
        continue;
      }
      closedNow.push(buildClosedTrade(pos, decision.exit, decision.outcome, decision.reason, now));
      nextLast[pos.symbol] = now;
    }
    if (closedNow.length > 0) {
      open = keep;
      closed = [...closed, ...closedNow];
      lastClosedAt = nextLast;
      if (open.length === 0) pendingStopFlatten = false;
      mutated = true;
    }
  } else if (pendingStopFlatten) {
    pendingStopFlatten = false;
    mutated = true;
  }

  // Bước 2: Chốt chặn cứng STOP / Tắt bot / Thị trường đóng / Kho đầy loss-safe
  if (stopped || flatten || cfg.enabled !== true || !validPaperConfig(cfg) || !marketOpen ||
      open.length + closed.length >= MAX_BOT_LEDGER) {
    return mutated ? { v: 1, open, closed, seenIds, lastClosedAt, pendingStopFlatten } : state;
  }

  // Bước 3: Kiểm 10 cổng tín hiệu ACTIVE để mở paper mới
  const barTime = m15BarTime(now);
  for (const sym of BOT_SYMBOLS) {
    if (!cfg.symbols.includes(sym)) continue;
    if (open.some((p) => p.symbol === sym)) continue;
    if (now - (lastClosedAt[sym] ?? -Infinity) < cfg.cooldownMin * 60_000) continue;
    if (open.length + closed.length >= MAX_BOT_LEDGER) break;

    const feed = feeds[sym];
    const q = feed?.quote;
    const sig = feed?.signal;
    if (!feed?.warmupReady || !sig || !freshPaperQuote(q, sym, now, barTime)) continue;

    const signalId = canonicalSignalId(sym, barTime);
    const alreadySeen = seenLookup
      ? seenLookup.has(signalId)
      : seenIds.includes(signalId) ||
        open.some((p) => p.signalId === signalId) ||
        closed.some((t) => t.signalId === signalId);
    if (alreadySeen) continue;

    if (sig.symbol !== sym || (sig.direction !== 'BUY' && sig.direction !== 'SELL')) continue;
    if (!inMetalBand(sym, sig.entryPrice) || !inMetalBand(sym, sig.stopLoss) || !inMetalBand(sym, sig.tp1)) continue;
    if (!sig.atrAtEntry || !Number.isFinite(sig.atrAtEntry) || sig.atrAtEntry <= 0) continue;

    const finalScore = signalFinalScore(sig);
    if (finalScore === null || finalScore < Math.max(65, cfg.minScore)) continue;
    if (feed.newsBlocked || sig.isHeadsUp || feed.knowledgeBlocked) continue;

    const gate = entryGate(sig, q.price, Math.max(1.6, cfg.minRr));
    if (!gate.valid || gate.fomo || gate.reasons.length > 0) continue;

    const riskUsd1R = Math.abs(livePnlUsd(sym, sig.direction, q.price, sig.stopLoss, cfg.lot));
    if (!Number.isFinite(riskUsd1R) || riskUsd1R <= 0) continue;
    const feeUsdRt = feeRoundTripUsd(sym, cfg.lot, 'standard');

    const pos: BotPaperPosition = {
      id: `BPOS-${signalId}`,
      signalId,
      symbol: sym,
      direction: sig.direction,
      lot: cfg.lot,
      entryPrice: q.price,
      planEntryPrice: sig.entryPrice,
      sl: sig.stopLoss,
      tp: sig.tp1,
      openedAt: now,
      session: currentSession(new Date(now)),
      quoteAt: q.updatedAt,
      atrAtEntry: sig.atrAtEntry,
      barTime,
      configVersion: cfg.version,
      configHash: botConfigHash(cfg),
      softTpUsd: cfg.softTpUsd,
      softSlUsd: cfg.softSlUsd,
      riskUsd1R,
      feeUsdRt,
      scoreSnapshot: {
        baseScore: sig.baseScore!,
        macroAdj: sig.macroAdj ?? 0,
        finalScore,
        engine: sig.engine,
        factors: Object.fromEntries((sig.scoreBreakdown ?? []).map(f => [f.id, f.points])),
      },
      rrSnapshot: {
        rrPlannedNet: Number(gate.rrTp1.toFixed(4)),
        rrLiveNet: Number(gate.rr.toFixed(4)),
        feePriceDist: gate.cost,
      },
    };
    open = [...open, pos];
    seenIds = [...seenIds, signalId].slice(-MAX_SEEN_SIGNALS);
    seenLookup?.add(signalId);
    mutated = true;
  }

  return mutated ? { v: 1, open, closed, seenIds, lastClosedAt, pendingStopFlatten } : state;
}

export function requestPaperStopFlatten(state: BotPaperState): BotPaperState {
  if (state.open.length === 0 || state.pendingStopFlatten) return state;
  return { ...state, pendingStopFlatten: true };
}

/** Đóng tay 1 vị thế paper (chỉ chấp nhận khi báo giá LIVE tươi hợp lệ). */
export function closePaperPositionManual(
  state: BotPaperState,
  signalId: string,
  quote: Pick<Quote, 'symbol' | 'price' | 'source' | 'updatedAt'> | undefined,
  now = Date.now()
): BotPaperState {
  const pos = state.open.find((p) => p.signalId === signalId);
  if (!pos || marketClosed(new Date(now)) || !freshPaperQuote(quote, pos.symbol, now, pos.openedAt)) return state;
  const closedTrade = buildClosedTrade(pos, quote.price, 'MANUAL', 'MANUAL', now);
  const open = state.open.filter((p) => p.signalId !== signalId);
  return {
    ...state,
    open,
    closed: [...state.closed, closedTrade],
    lastClosedAt: { ...state.lastClosedAt, [pos.symbol]: now },
    pendingStopFlatten: open.length > 0 ? state.pendingStopFlatten : false,
  };
}

/** Xóa lịch sử đã đóng (sau khi user xác nhận), GIỮ NGUYÊN vị thế đang mở và seenIds chống bắn lại nến hiện hành. */
export function clearClosedPaperTrades(state: BotPaperState): BotPaperState {
  if (state.closed.length === 0) return state;
  return { ...state, closed: [] };
}

function readLedger(store: KvStore | null): BotPaperState | null {
  if (!store) return null;
  try {
    const encoded = store.getItem(BOT_PAPER_KEY);
    if (encoded === null) return emptyPaperState();
    const raw = JSON.parse(encoded);
    if (raw?.v !== 1 || !Array.isArray(raw.open) || !Array.isArray(raw.closed) || !Array.isArray(raw.seenIds)) return null;
    const state = sanitizePaperState(raw);
    if (state.open.length !== raw.open.length || state.closed.length !== raw.closed.length) return null;
    if (raw.seenIds.some((id: unknown) => typeof id !== 'string')) return null;
    for (const p of [...state.open, ...state.closed]) {
      if (!BOT_SYMBOLS.includes(p.symbol) || !['BUY', 'SELL'].includes(p.direction) ||
          !Number.isSafeInteger(p.openedAt) || p.signalId !== canonicalSignalId(p.symbol, m15BarTime(p.openedAt)) ||
          ![p.entryPrice, p.sl, p.tp, p.riskUsd1R].every(n => Number.isFinite(n) && n > 0) ||
          ![p.feeUsdRt, p.softSlUsd, p.softTpUsd, p.scoreSnapshot?.finalScore, p.rrSnapshot?.rrLiveNet]
            .every(Number.isFinite) || !Number.isFinite(p.lot) || p.lot < 0.01 || p.lot > 0.1) return null;
    }
    if (state.closed.some(t => !Number.isSafeInteger(t.closedAt) || t.closedAt < t.openedAt ||
        ![t.netPnlUsd, t.grossPnlUsd, t.netR, t.exitPrice].every(Number.isFinite))) return null;
    return state;
  } catch { return null; }
}

/**
 * Gia cố tombstone STOP bền qua reload khi storage lỗi đọc/ghi:
 * (a) Storage đầy 100% byte-quota: thu hồi BOT_LEASE_KEY + xóa BOT_KEY cũ (~50–260+ bytes)
 *     để nhường chỗ ghi BOT_STOP_KEY='1' (18 bytes), tuyệt đối không xóa/ghi đè BOT_PAPER_KEY (loss-safe).
 * (b) Cả hai lần setItem (ghi chính + ghi tombstone) đều lỗi: xóa BOT_KEY cũ đảm bảo sau reload
 *     loadBotConfig() về defaultBotConfig() (enabled:false), không bao giờ giữ enabled:true cũ.
 * (c) Lỗi đọc ở loadPaperState (getItem throw hoặc JSON/schema hỏng): chốt tombstone ngay khi đọc.
 */
export function persistPaperStopTombstone(
  store: KvStore | null,
  event: string,
  emit = !store || !paperStorageFailed(store)
): void {
  let nextVersion = 1;
  if (store) {
    try {
      const raw = JSON.parse(store.getItem(BOT_KEY) || 'null');
      const v = Number(raw?.version);
      if (Number.isFinite(v) && v >= 1) nextVersion = Math.min(1e9, Math.trunc(v) + 1);
    } catch { /* ignore unreadable/corrupt config */ }

    const stopOnDisk = (): boolean => {
      try { return store.getItem(BOT_STOP_KEY) === '1'; } catch { return false; }
    };

    try { store.setItem(BOT_STOP_KEY, '1'); } catch { /* quota / write error */ }
    try { store.removeItem(BOT_LEASE_KEY); } catch { /* noop */ }
    try { store.removeItem(BOT_KEY); } catch { /* noop */ }
    if (!stopOnDisk()) {
      try { store.setItem(BOT_STOP_KEY, '1'); } catch { /* all setItem blocked; BOT_KEY already removed */ }
    }
  }

  if (emit) {
    failPaperStorage(store, event);
  }

  if (store) {
    let stopSaved = false;
    try { stopSaved = store.getItem(BOT_STOP_KEY) === '1'; } catch { stopSaved = false; }
    if (!stopSaved) {
      try { store.removeItem(BOT_LEASE_KEY); } catch { /* noop */ }
      try { store.removeItem(BOT_KEY); } catch { /* noop */ }
      try { store.setItem(BOT_STOP_KEY, '1'); } catch { /* noop */ }
      try { stopSaved = store.getItem(BOT_STOP_KEY) === '1'; } catch { stopSaved = false; }
    }
    if (stopSaved) {
      try {
        store.setItem(BOT_KEY, JSON.stringify({ enabled: false, mode: 'PAPER', version: nextVersion }));
      } catch {
        try { store.removeItem(BOT_KEY); } catch { /* noop */ }
      }
    } else {
      try { store.removeItem(BOT_KEY); } catch { /* noop */ }
    }
  }
}

export function loadPaperState(store: KvStore | null = defaultStore()): BotPaperState {
  const saved = readLedger(store);
  if (!saved) {
    if (store) persistPaperStopTombstone(store, 'LEDGER_READ_FAILED', !paperStorageFailed(store));
    return emptyPaperState();
  }
  return saved;
}

export function savePaperState(next: BotPaperState, store: KvStore | null = defaultStore()): BotPaperState {
  try {
    if (!store) throw new Error();
    store.setItem(BOT_PAPER_KEY, JSON.stringify(next));
  } catch {
    persistPaperStopTombstone(store, 'LEDGER_WRITE_FAILED', true);
    return readLedger(store) ?? emptyPaperState();
  }
  try { globalThis.dispatchEvent?.(new Event(BOT_PAPER_EVENT)); } catch { /* Node */ }
  return next;
}

/** Khóa lease dự phòng khi trình duyệt/WebView không hỗ trợ navigator.locks. */
export function tryAcquirePaperLease(tabId: string, now: number, store: KvStore | null): boolean {
  if (!store) return false;
  try {
    const cur = JSON.parse(store.getItem(BOT_LEASE_KEY) || 'null');
    if (cur && typeof cur.tabId === 'string' && cur.tabId !== tabId && Number(cur.expiresAt) > now) {
      return false;
    }
    store.setItem(BOT_LEASE_KEY, JSON.stringify({ tabId, expiresAt: now + LEASE_TTL_MS }));
    const verify = JSON.parse(store.getItem(BOT_LEASE_KEY) || 'null');
    return verify?.tabId === tabId;
  } catch { return false; }
}

export function releasePaperLease(tabId: string, store: KvStore | null): void {
  if (!store) return;
  try {
    const cur = JSON.parse(store.getItem(BOT_LEASE_KEY) || 'null');
    if (cur?.tabId === tabId) store.removeItem(BOT_LEASE_KEY);
  } catch { /* noop */ }
}

export function paperTradesCsv(trades: BotPaperTrade[]): string {
  const header = [
    'signalId', 'symbol', 'direction', 'lot', 'entryPrice', 'exitPrice', 'sl', 'tp',
    'outcome', 'closeReason', 'grossPnlUsd', 'feeUsdRt', 'swapUsd', 'netPnlUsd',
    'grossR', 'netR', 'finalScore', 'rrPlannedNet', 'rrLiveNet', 'configVersion',
    'configHash', 'openedAtIso', 'closedAtIso',
    'mode', 'timeframe', 'session', 'engine', 'atrAtEntry', 'quoteAgeMs', 'riskUsd1R',
    'baseScore', 'macroAdj', 'trendPoints', 'momentumPoints', 'sessionPoints',
  ].join(',');
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = trades.map((t) => [
    esc(t.signalId), t.symbol, t.direction, t.lot, t.entryPrice, t.exitPrice, t.sl, t.tp,
    t.outcome, t.closeReason, t.grossPnlUsd, t.feeUsdRt, t.swapUsd, t.netPnlUsd,
    t.grossR, t.netR, t.scoreSnapshot.finalScore, t.rrSnapshot.rrPlannedNet, t.rrSnapshot.rrLiveNet,
    t.configVersion, esc(t.configHash), new Date(t.openedAt).toISOString(), new Date(t.closedAt).toISOString(),
    'PAPER', 'M15', esc(t.session), esc(t.scoreSnapshot.engine), t.atrAtEntry,
    t.quoteAt === undefined ? '' : t.openedAt - t.quoteAt, t.riskUsd1R,
    t.scoreSnapshot.baseScore, t.scoreSnapshot.macroAdj, t.scoreSnapshot.factors?.xu_huong,
    t.scoreSnapshot.factors?.dong_luong, t.scoreSnapshot.factors?.phien,
  ].join(','));
  return [header, ...rows].join('\n');
}

export interface PaperExecutorHandle {
  tick: () => void;
  emergencyStop: () => BotConfig;
  isLeader: () => boolean;
  stop: () => void;
}

/**
 * Khởi tạo Single Executor cho tab hiện tại.
 * Đóng tab tự động nhả khóa và dừng ngay, không bao giờ bắn bù tín hiệu cũ.
 */
export function startPaperBotExecutor(opts: {
  getFeeds: () => Partial<Record<BotSymbol, PaperTickFeed>>;
  onChange?: (state: BotPaperState, leader: boolean) => void;
  store?: KvStore | null;
  clock?: () => number;
  useWebLocks?: boolean;
  tabId?: string;
}): PaperExecutorHandle {
  const store = opts.store === undefined ? defaultStore() : opts.store;
  const clock = opts.clock ?? Date.now;
  const tabId = opts.tabId ?? `tab-${clock()}-${Math.random().toString(36).slice(2, 8)}`;
  const canWebLock = opts.useWebLocks !== false && typeof navigator !== 'undefined' && !!navigator.locks?.request;

  let disposed = false;
  let leader = false;
  let releaseWebLock: (() => void) | undefined;
  let cachedState = emptyPaperState();
  let ledgerReady = false;
  let seenSet = new Set<string>([
    ...cachedState.seenIds,
    ...cachedState.open.map((p) => p.signalId),
    ...cachedState.closed.map((t) => t.signalId),
  ]);

  const reloadFromStore = () => {
    const saved = readLedger(store);
    ledgerReady = !!saved;
    if (!saved) {
      persistPaperStopTombstone(store, 'LEDGER_READ_FAILED', !store || !paperStorageFailed(store));
      return;
    }
    cachedState = saved;
    seenSet = new Set<string>([
      ...cachedState.seenIds,
      ...cachedState.open.map((p) => p.signalId),
      ...cachedState.closed.map((t) => t.signalId),
    ]);
  };

  const notify = () => opts.onChange?.(cachedState, leader);

  const tick = () => {
    if (disposed) return;
    const now = clock();
    if (!canWebLock) {
      const had = leader;
      leader = tryAcquirePaperLease(tabId, now, store);
      if (leader && !had) reloadFromStore();
      if (had !== leader) notify();
    }
    if (!leader || !ledgerReady) return;

    const stopped = isBotStopped(store);
    if (stopped && cachedState.open.length > 0 && !cachedState.pendingStopFlatten) {
      reloadFromStore();
      if (!ledgerReady) return;
    }
    const cfg = loadBotConfig(store);
    const openMkt = !marketClosed(new Date(now));
    const next = stepPaperBot(cachedState, cfg, stopped, openMkt, opts.getFeeds(), now, seenSet);
    if (next !== cachedState) {
      // Kiểm tra lại chốt STOP ngay trước khi commit mở lệnh mới (triệt tiêu race giữa 2 tab)
      const opening = next.open.filter(p => !cachedState.open.includes(p));
      const current = loadBotConfig(store);
      if (opening.length && (isBotStopped(store) || !current.enabled || current.version !== cfg.version)) {
        reloadFromStore();
        notify();
        return;
      }
      const closed = next.closed.slice(cachedState.closed.length);
      if (savePaperState(next, store) !== next) {
        ledgerReady = false;
        notify();
        return;
      }
      cachedState = next;
      for (const p of opening) {
        console.info({ mode: 'PAPER', event: 'OPEN', signalId: p.signalId, symbol: p.symbol,
          direction: p.direction, lot: p.lot, configVersion: p.configVersion, quoteAt: p.quoteAt });
      }
      for (const t of closed) {
        console.info({ mode: 'PAPER', event: 'CLOSE', signalId: t.signalId, symbol: t.symbol,
          reason: t.closeReason, netR: t.netR, netPnlUsd: t.netPnlUsd, closedAt: t.closedAt });
      }
      notify();
    }
  };

  const emergencyStop = (): BotConfig => {
    const cfg = stopBot(store, clock());
    let stopSaved = false;
    try { stopSaved = !!store && store.getItem(BOT_STOP_KEY) === '1'; } catch { stopSaved = false; }
    if (!stopSaved) {
      persistPaperStopTombstone(store, 'STOP_WRITE_FAILED', !store || !paperStorageFailed(store));
    }
    reloadFromStore();
    if (!ledgerReady) return { ...cfg, enabled: false };
    const flagged = requestPaperStopFlatten(cachedState);
    if (flagged !== cachedState) {
      cachedState = savePaperState(flagged, store);
    }
    if (leader || (!canWebLock && tryAcquirePaperLease(tabId, clock(), store))) {
      leader = true;
      tick();
    } else {
      notify();
    }
    return { ...cfg, enabled: false };
  };

  if (canWebLock) {
    void navigator.locks.request(BOT_LOCK_NAME, async () => {
      if (disposed) return;
      leader = true;
      reloadFromStore();
      notify();
      tick();
      await new Promise<void>((resolve) => { releaseWebLock = resolve; });
    }).catch(() => { leader = false; notify(); });
  } else {
    leader = tryAcquirePaperLease(tabId, clock(), store);
    reloadFromStore();
    notify();
  }

  const onStorage = (e: StorageEvent) => {
    if (!e.key || e.key === BOT_PAPER_KEY || e.key === BOT_STOP_KEY || e.key === 'mrbit-bot-config-v1') {
      reloadFromStore();
      if (leader) tick();
      else notify();
    }
  };
  const onLocalEvent = () => {
    reloadFromStore();
    if (leader) tick();
    else notify();
  };

  try {
    globalThis.addEventListener?.('storage', onStorage as EventListener);
    globalThis.addEventListener?.(BOT_CFG_EVENT, onLocalEvent);
    globalThis.addEventListener?.(BOT_PAPER_EVENT, onLocalEvent);
  } catch { /* Node */ }

  const timer = setInterval(tick, LEASE_RENEW_MS);

  return {
    tick,
    emergencyStop,
    isLeader: () => leader,
    stop() {
      if (disposed) return;
      disposed = true;
      leader = false;
      clearInterval(timer);
      releaseWebLock?.();
      if (!canWebLock) releasePaperLease(tabId, store);
      try {
        globalThis.removeEventListener?.('storage', onStorage as EventListener);
        globalThis.removeEventListener?.(BOT_CFG_EVENT, onLocalEvent);
        globalThis.removeEventListener?.(BOT_PAPER_EVENT, onLocalEvent);
      } catch { /* Node */ }
    },
  };
}
