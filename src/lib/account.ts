import { single } from './sync/model';
import { queueLocal } from './sync/queue';
/**
 * account.ts — Tài khoản VỐN ẢO (paper trading).
 * - Người dùng chọn vốn ban đầu (preset 1K/10K/50K/100K hoặc nhập tay).
 * - Balance = vốn ban đầu + P&L đã thực hiện (tính từ sổ).
 * - Equity = Balance + P&L thả nổi của lệnh đang mở.
 */
import type { JournalEntry } from '../types';

const KEY = 'nexuspilot-account-v1';

export const CAPITAL_PRESETS = [1000, 10000, 50000, 100000];
export const DEFAULT_CAPITAL = 100000;

export const XAG_OZ_PER_LOT = 5000;
const XAG_SPREAD_USD_PER_OZ = 0.021;

const FOREX = new Set(['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'NZDUSD', 'USDCAD', 'USDCHF', 'EURJPY', 'GBPJPY', 'EURGBP']);

export function isForexSymbol(symbol: string): boolean {
  return FOREX.has(symbol);
}

/** $/pip cho 1 lot — khớp công thức floating pnl trong App */
export function usdPerPipPerLot(symbol: string, price?: number): number {
  if (symbol.includes('JPY')) return price && price > 0 ? 1000 / price : 6.3; // ~1000/158
  if (isForexSymbol(symbol)) return 10;
  if (symbol === 'XAGUSD') return 50; // 0.01 USD/oz × 5.000 oz
  if (symbol === 'XAUUSD') return 10; // vàng: 1 pip (0.1 $/oz) × 100 oz = $10/lot
  return 0.1; // crypto/US30: 1 pip (0.1 giá) = $0.10/lot
}

/** XAUUSD đặc biệt: 1 lot = 100 oz → $/pip = $10 (pip 0.1 = $1/oz × 100) */
export function pipSizeOf(symbol: string): number {
  if (symbol === 'XAGUSD' || symbol.includes('JPY')) return 0.01;
  return isForexSymbol(symbol) ? 0.0001 : 0.1;
}

/** P&L $ của một bản ghi sổ — tính lại từ giá để khớp công thức floating */
export function entryPnlUsd(e: JournalEntry): number {
  return livePnlUsd(e.symbol, e.direction, e.entryPrice, e.exitPrice, e.lot);
}

/**
 * P&L $ THẢ NỔI — single source of truth cho floating updater + vòng auto-close.
 * BẮT BUỘC dùng hàm này thay vì công thức inline (bug 14/10: công thức inline dùng
 * $0.1/pip cho XAUUSD → đánh giá thấp 100 lần → cắt-lỗ-sớm -$2 không bao giờ kích hoạt).
 */
export function livePnlUsd(
  symbol: string, type: 'BUY' | 'SELL', entryPrice: number, livePrice: number, lot: number
): number {
  const diff = type === 'BUY' ? livePrice - entryPrice : entryPrice - livePrice;
  if (symbol === 'XAUUSD') return Number((diff * 100 * lot).toFixed(2));
  if (symbol === 'XAGUSD') return Number((diff * XAG_OZ_PER_LOT * lot).toFixed(2));
  const pips = diff / pipSizeOf(symbol);
  return Number((pips * lot * usdPerPipPerLot(symbol, livePrice)).toFixed(2));
}

/* ─────────────────────────────────────────────────────────────────────────
 * MÔ HÌNH PHÍ (Wave 1 kaizen 11/12/2026 — bài học A1 từ Trade.2026).
 * Trước đây mọi P&L đều GROSS (thuần giá): sổ lãi/lỗ bị thổi phồng đúng
 * bằng chi phí round-trip mỗi lệnh. Từ nay: ngưỡng cắt $ so với GROSS
 * (phí không được giết lệnh ngay tick đầu), còn sổ/Balance ghi NET.
 *
 * Hằng số mặc định theo số đo công khai tài khoản Vantage (trung bình
 * 10/11–09/12/2026): XAUUSD chi phí/lot Standard STP $40.97 (spread
 * ≈ $0.41/oz, không commission), Raw ECN $21.69 (spread ≈ $0.16/oz +
 * commission $6/lot khứ hồi). Swap XAUUSD long ≈ −$12/lot/đêm (ước lượng
 * một nguồn — CHƯA đối chiếu Specification trong terminal của user).
 * Swap short chưa có số thật → để 0, ghi rõ là chưa đo, không bịa.
 * User kiểm tra Specification xong thì sửa hằng số tại đây (một chỗ duy nhất).
 * ───────────────────────────────────────────────────────────────────────── */
export type FeePreset = 'standard' | 'raw';

export interface FeeModel {
  /** Spread XAUUSD, USD/oz (1 lot = 100 oz) */
  xauSpreadUsdPerOz: number;
  /** Spread bạc ước lượng, USD/oz. Commission và swap XAG tạm tính bằng 0. */
  xagSpreadUsdPerOz: number;
  /** Spread forex, pip */
  forexSpreadPips: number;
  /** Commission khứ hồi, USD/lot */
  commissionPerLotRt: number;
  /** Swap XAUUSD long, USD/lot/đêm (âm = trả) */
  xauSwapLongPerLotNight: number;
  /** Swap XAUUSD short, USD/lot/đêm — 0 = chưa đo, không phải miễn phí */
  xauSwapShortPerLotNight: number;
}

export const FEE_MODELS: Record<FeePreset, FeeModel> = {
  standard: {
    xauSpreadUsdPerOz: 0.41,
    xagSpreadUsdPerOz: XAG_SPREAD_USD_PER_OZ,
    forexSpreadPips: 1.2,
    commissionPerLotRt: 0,
    xauSwapLongPerLotNight: -12,
    xauSwapShortPerLotNight: 0,
  },
  raw: {
    xauSpreadUsdPerOz: 0.16,
    xagSpreadUsdPerOz: XAG_SPREAD_USD_PER_OZ,
    forexSpreadPips: 0.1,
    commissionPerLotRt: 6,
    xauSwapLongPerLotNight: -12,
    xauSwapShortPerLotNight: 0,
  },
};

const FEE_PRESET_KEY = 'nexuspilot-fee-preset-v1';

export function loadFeePreset(): FeePreset {
  try {
    return localStorage.getItem(FEE_PRESET_KEY) === 'raw' ? 'raw' : 'standard';
  } catch {
    return 'standard';
  }
}

export function saveFeePreset(p: FeePreset): void {
  try {
    localStorage.setItem(FEE_PRESET_KEY, p);
    queueLocal(single('fees', p));
  } catch {
    /* bỏ qua */
  }
}

/**
 * Chi phí khứ hồi (spread + commission) của một lệnh, USD.
 * Lịch sử crypto/US30 giữ phí khứ hồi bằng 0.
 */
export function feeRoundTripUsd(symbol: string, lot: number, preset: FeePreset = loadFeePreset(), price?: number): number {
  const m = FEE_MODELS[preset];
  let spread = 0;
  if (symbol === 'XAUUSD') spread = m.xauSpreadUsdPerOz * 100 * lot;
  else if (symbol === 'XAGUSD') spread = m.xagSpreadUsdPerOz * XAG_OZ_PER_LOT * lot;
  else if (isForexSymbol(symbol)) spread = m.forexSpreadPips * lot * usdPerPipPerLot(symbol, price);
  const commission = isForexSymbol(symbol) || symbol === 'XAUUSD' ? m.commissionPerLotRt * lot : 0;
  return Number((spread + commission).toFixed(2));
}

/**
 * Chi phí khứ hồi quy đổi ra đơn vị khoảng giá của mã (độc lập lot, fail-closed: mã lạ trả NaN).
 * Dùng trực tiếp cho cổng RR net theo FEE_MODELS.standard (spread + commission quy đổi).
 */
export function feePriceDistance(symbol: string, preset: FeePreset = 'standard', price?: number): number {
  const m = FEE_MODELS[preset];
  if (!m) return Number.NaN;
  if (symbol === 'XAUUSD') return m.xauSpreadUsdPerOz + m.commissionPerLotRt / 100;
  if (symbol === 'XAGUSD') return m.xagSpreadUsdPerOz;
  if (isForexSymbol(symbol)) {
    const pip = pipSizeOf(symbol);
    const commPips = m.commissionPerLotRt > 0 ? m.commissionPerLotRt / usdPerPipPerLot(symbol, price) : 0;
    return (m.forexSpreadPips + commPips) * pip;
  }
  return Number.NaN;
}

/** Swap qua đêm, USD (âm = trả). Chỉ XAUUSD có hằng số; mã khác 0 (chưa đo). */
export function swapUsd(
  symbol: string, direction: 'BUY' | 'SELL', lot: number, nights: number,
  preset: FeePreset = loadFeePreset()
): number {
  if (symbol !== 'XAUUSD' || nights <= 0) return 0;
  const m = FEE_MODELS[preset];
  const perNight = direction === 'BUY' ? m.xauSwapLongPerLotNight : m.xauSwapShortPerLotNight;
  return Number((perNight * lot * nights).toFixed(2));
}

/** Số đêm giữ lệnh từ 2 mốc ISO (làm tròn xuống theo ngày lịch). */
export function nightsHeld(openIso?: string, closeIso?: string): number {
  if (!openIso || !closeIso) return 0;
  const ms = Date.parse(closeIso) - Date.parse(openIso);
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.floor(ms / 86_400_000);
}

/** P&L NET thả nổi = gross − phí khứ hồi (chưa tính swap đêm nay). */
export function livePnlNetUsd(
  symbol: string, type: 'BUY' | 'SELL', entryPrice: number, livePrice: number, lot: number,
  preset: FeePreset = loadFeePreset()
): number {
  return Number((livePnlUsd(symbol, type, entryPrice, livePrice, lot) - feeRoundTripUsd(symbol, lot, preset)).toFixed(2));
}

/** P&L NET của một bản ghi sổ = gross − phí khứ hồi + swap các đêm đã giữ. */
export function entryPnlNetUsd(e: JournalEntry, preset?: FeePreset): number {
  const snap = e.feeSnapshot;
  if (snap && Number.isFinite(snap.feeUsd) && Number.isFinite(snap.swapUsd) && Number.isFinite(snap.nights)) {
    return Number((entryPnlUsd(e) - snap.feeUsd + snap.swapUsd).toFixed(2));
  }
  // Bản cũ hoặc snapshot hỏng dùng trọn công thức cũ, không ghi bổ sung vào sổ.
  preset ??= loadFeePreset();
  const nights = nightsHeld(e.openTime, e.closeTime);
  return Number((
    entryPnlUsd(e)
    - feeRoundTripUsd(e.symbol, e.lot, preset)
    + swapUsd(e.symbol, e.direction, e.lot, nights, preset)
  ).toFixed(2));
}

/** Tổng P&L NET đã thực hiện từ sổ — dùng cho Balance. */
export function realizedPnlNetUsd(entries: JournalEntry[], preset: FeePreset = loadFeePreset()): number {
  return Number(entries.reduce((a, e) => a + entryPnlNetUsd(e, preset), 0).toFixed(2));
}

/**
 * Sàn an toàn cho ngưỡng cắt $ (ăn-non/cắt-lỗ-sớm): ngưỡng hiệu dụng
 * không được nhỏ hơn 2× chi phí khứ hồi. Ngưỡng nhỏ hơn chi phí thì lệnh
 * chết vì phí chứ không phải vì giá (bẫy ENA của Trade.2026: 1 tick
 * $30.30 > ngưỡng $5/$2). Lot 0.02 XAU Standard: sàn $1.64 < $2 → không
 * đổi hành vi hiện tại; lot 0.10: sàn $8.20 → chặn ngưỡng $5/$2 vô nghĩa.
 */
export function usdCutFloor(symbol: string, lot: number, preset: FeePreset = loadFeePreset()): number {
  return Number((2 * feeRoundTripUsd(symbol, lot, preset)).toFixed(2));
}

/** Tổng P&L đã thực hiện từ sổ */
export function realizedPnlUsd(entries: JournalEntry[]): number {
  return Number(entries.reduce((a, e) => a + entryPnlUsd(e), 0).toFixed(2));
}

/**
 * Ngưỡng gắn cờ outlier lot: gấp 10 lần lot trung vị.
 * Audit 16/10/2026: 1 lệnh GBPUSD lot 7.58 (trung vị ~0.02) đóng góp +$500.28,
 * một mình đảo dấu tổng $ của REPORT trong khi R không hề bị ảnh hưởng.
 */
export const LOT_OUTLIER_MULT = 10;

function medianLot(entries: JournalEntry[]): number {
  const lots = entries.map((e) => e.lot).filter((l) => l > 0).sort((a, b) => a - b);
  if (!lots.length) return 0;
  const m = Math.floor(lots.length / 2);
  return lots.length % 2 ? lots[m] : (lots[m - 1] + lots[m]) / 2;
}

/** Các bản ghi có lot bất thường (gấp >10 lần trung vị) — làm méo tổng $ */
export function lotOutliers(entries: JournalEntry[]): JournalEntry[] {
  const med = medianLot(entries);
  if (med <= 0) return [];
  return entries.filter((e) => e.lot > LOT_OUTLIER_MULT * med);
}

/**
 * Tổng P&L đã thực hiện, LOẠI outlier lot — phục vụ REPORT cho khỏi méo số.
 * realizedPnlUsd giữ nguyên (tổng thô, vẫn dùng cho Balance); hàm này chỉ dùng ở REPORT.
 */
export function realizedPnlUsdClean(entries: JournalEntry[]): {
  total: number;
  excludedCount: number;
  excludedUsd: number;
} {
  const outIds = new Set(lotOutliers(entries).map((e) => e.id));
  const kept = entries.filter((e) => !outIds.has(e.id));
  const dropped = entries.filter((e) => outIds.has(e.id));
  return {
    total: Number(kept.reduce((a, e) => a + entryPnlUsd(e), 0).toFixed(2)),
    excludedCount: dropped.length,
    excludedUsd: Number(dropped.reduce((a, e) => a + entryPnlUsd(e), 0).toFixed(2)),
  };
}

/** Như realizedPnlUsdClean nhưng NET (đã trừ phí) — dùng ở REPORT. */
export function realizedPnlNetUsdClean(entries: JournalEntry[], preset: FeePreset = loadFeePreset()): {
  total: number;
  excludedCount: number;
  excludedUsd: number;
} {
  const outIds = new Set(lotOutliers(entries).map((e) => e.id));
  const kept = entries.filter((e) => !outIds.has(e.id));
  const dropped = entries.filter((e) => outIds.has(e.id));
  return {
    total: Number(kept.reduce((a, e) => a + entryPnlNetUsd(e, preset), 0).toFixed(2)),
    excludedCount: dropped.length,
    excludedUsd: Number(dropped.reduce((a, e) => a + entryPnlNetUsd(e, preset), 0).toFixed(2)),
  };
}

export function loadStartBalance(): number {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_CAPITAL;
    const v = Number(JSON.parse(raw)?.startBalance);
    return v > 0 && v <= 100_000_000 ? v : DEFAULT_CAPITAL;
  } catch {
    return DEFAULT_CAPITAL;
  }
}

export function saveStartBalance(v: number): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ startBalance: v }));
    queueLocal(single('capital', { startBalance: v }));
  } catch {
    /* bỏ qua */
  }
}

export function fmtUsd(v: number): string {
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
