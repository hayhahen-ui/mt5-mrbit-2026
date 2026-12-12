import { JournalEntry, JournalOutcome, JournalStats, Position } from '../types';
import { feeRoundTripUsd, loadFeePreset, nightsHeld, pipSizeOf, swapUsd, type FeePreset } from './account';

const STORAGE_KEY = 'nexuspilot-journal-v1';

/** Đọc sổ tín hiệu từ localStorage */
export function loadJournal(): JournalEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const seen = new Set<string>();
    return arr.filter((entry: JournalEntry) => {
      if (!entry.signalId) return true;
      const key = JSON.stringify([entry.signalId, entry.tier, entry.entryTs]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } catch {
    return [];
  }
}

/** Lưu sổ tín hiệu xuống localStorage */
export function saveJournal(entries: JournalEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* bộ nhớ đầy hoặc bị chặn — bỏ qua im lặng */
  }
}

/** Xóa toàn bộ sổ (có xác nhận ở tầng UI) */
export function clearJournal(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* noop */
  }
}

/**
 * Tính số R của một lệnh đã đóng.
 * risk = |entry − SL| ; reward = (exit − entry) có dấu theo chiều lệnh.
 */
export function calcRMultiple(
  direction: 'BUY' | 'SELL',
  entryPrice: number,
  stopLoss: number,
  exitPrice: number
): number {
  const risk = Math.abs(entryPrice - stopLoss);
  if (risk <= 0) return 0;
  const signed = direction === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
  return Number((signed / risk).toFixed(2));
}

/**
 * Tạo bản ghi sổ từ một position vừa đóng với kết quả do user đánh dấu.
 * exitPrice: giá thoát thực tế (TP/SL/BE/giá hiện tại khi đóng tay).
 */
export function entryFromPosition(
  pos: Position,
  outcome: JournalOutcome,
  exitPrice: number,
  digits: number | undefined,
  closeMethod: 'tay' | 'auto' = 'tay',
  closeNote?: string,
  preset: FeePreset = loadFeePreset()
): JournalEntry {
  const rMultiple = outcome === 'BE' ? 0 : calcRMultiple(pos.type, pos.entryPrice, pos.sl, exitPrice);
  // Cùng đơn vị pip với P&L: bạc/JPY 0.01, vàng 0.1, forex khác 0.0001.
  const pipSize = pipSizeOf(pos.symbol);
  const pips = Number((((pos.type === 'BUY' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice)) / pipSize).toFixed(1));
  const closeTime = new Date().toISOString();
  const openTime = Number.isFinite(pos.openedAt) ? new Date(pos.openedAt).toISOString() : closeTime;
  const nights = nightsHeld(openTime, closeTime);
  return {
    id: `J-${Date.now()}-${pos.tier}-${Math.random().toString(36).slice(2, 7)}`,
    signalId: pos.signalId,
    entryTs: pos.openedAt,
    symbol: pos.symbol,
    direction: pos.type,
    engine: pos.engine || 'SMC',
    engineName: pos.engineName || '—',
    tier: pos.tier,
    lot: pos.lot,
    entryPrice: pos.entryPrice,
    stopLoss: pos.sl,
    takeProfit: pos.tp,
    score: pos.score ?? 0,
    quality: pos.quality ?? 'Q3',
    openTime,
    closeTime,
    feeSnapshot: {
      preset,
      // Giữ quy ước phí JPY của sổ (6,3 USD/pip/lot), không truyền giá như M5 shadow.
      feeUsd: feeRoundTripUsd(pos.symbol, pos.lot, preset),
      swapUsd: swapUsd(pos.symbol, pos.type, pos.lot, nights, preset),
      nights,
      capturedAt: closeTime,
    },
    outcome,
    exitPrice: digits === undefined ? exitPrice : Number(exitPrice.toFixed(digits)),
    rMultiple,
    pips,
    marketSnapshot: pos.marketSnapshot,
    kaizenId: pos.kaizenId,
    closeMethod,
    closeNote,
  };
}

/**
 * Tính lại pips của một bản ghi từ giá vào/ra với pipSizeOf đúng.
 * Tự chữa các bản ghi cũ: trước đây hardcode 0.0001 cho mọi mã không phải JPY
 * → cột pips đã lưu của XAU/BTC/ETH/US30 sai hàng nghìn lần (audit 16/10/2026:
 * tổng PIPS hiển thị -16.5 triệu). Bản ghi mới đã đúng từ entryFromPosition.
 */
export function pipsOf(e: JournalEntry): number {
  if (e.entryPrice > 0 && e.exitPrice > 0) {
    const diff = e.direction === 'BUY' ? e.exitPrice - e.entryPrice : e.entryPrice - e.exitPrice;
    return Number((diff / pipSizeOf(e.symbol)).toFixed(1));
  }
  return e.pips ?? 0; // thiếu giá: giữ giá trị đã lưu
}

/** Thống kê tổng hợp từ sổ — thay thế số liệu cứng ở tab LOG */
export function calcJournalStats(entries: JournalEntry[]): JournalStats {
  const total = entries.length;
  const wins = entries.filter((e) => e.outcome === 'TP').length;
  const losses = entries.filter((e) => e.outcome === 'SL').length;
  const breakEvens = entries.filter((e) => e.outcome === 'BE').length;
  const timeStops = entries.filter((e) => e.outcome === 'TIME').length;
  const manualCloses = entries.filter((e) => e.outcome === 'MANUAL').length;
  // Win rate chỉ tính trên lệnh đã phân định thắng/thua (TP/SL).
  // Trước đây chia cho tổng gồm cả TIME/MANUAL → 19.5% gây hiểu lầm (audit 16/10/2026).
  const decided = wins + losses;
  const winRate = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 0;
  const totalR = Number(entries.reduce((a, e) => a + e.rMultiple, 0).toFixed(2));
  const avgR = total > 0 ? Number((totalR / total).toFixed(2)) : 0;
  const grossWin = entries.filter((e) => e.rMultiple > 0).reduce((a, e) => a + e.rMultiple, 0);
  const grossLoss = Math.abs(entries.filter((e) => e.rMultiple < 0).reduce((a, e) => a + e.rMultiple, 0));
  const profitFactor = grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 99.99 : 0;
  const totalPips = Number(entries.reduce((a, e) => a + pipsOf(e), 0).toFixed(1));
  return { total, wins, losses, breakEvens, timeStops, manualCloses, winRate, totalR, avgR, profitFactor, totalPips };
}

/** Đường cong equity (R tích lũy) cho biểu đồ */
export function equityCurve(entries: JournalEntry[]): { x: number; y: number }[] {
  const sorted = [...entries].sort((a, b) => a.closeTime.localeCompare(b.closeTime));
  let acc = 0;
  return sorted.map((e, i) => {
    acc = Number((acc + e.rMultiple).toFixed(2));
    return { x: i + 1, y: acc };
  });
}

export const OUTCOME_META: Record<JournalOutcome, { label: string; color: string }> = {
  TP: { label: 'Chạm TP', color: 'text-emerald-400' },
  SL: { label: 'Dính SL', color: 'text-rose-400' },
  BE: { label: 'Hòa vốn', color: 'text-sky-400' },
  MANUAL: { label: 'Đóng tay', color: 'text-slate-400' },
  TIME: { label: 'Time-stop', color: 'text-amber-400' },
};
