import {
  Asset, Signal, NewsEvent, DataSource, MarketSnapshot, KaizenRecord,
} from '../types';
import { getVerdict, checkNewsFilter, totalScore, maxScore } from './scoring';
import { appendKaizen } from './kaizen';
import { ENGINE_NAMES, EngineId } from './engines';
import { newsNearSymbol } from './news';
import { RawFeatureInputs } from './neural/features';
import { evalSessions, marketClosed } from './sessions';
import { feePriceDistance, pipSizeOf, usdPerPipPerLot } from './account';
import { currenciesForSymbol } from './symbolNews';

/**
 * Signal Engine chạy trên DỮ LIỆU THẬT:
 * - Lịch sử giá: seed từ nến TwelveData/lịch sử đã lưu + tích lũy báo giá
 * - Chỉ báo: EMA20, ROC, RSI14, độ biến động (stdev %)
 * - Phiên giao dịch + bộ lọc tin tức: tính bằng GIỜ THẬT
 * - Mọi lần đánh giá đều ghi nhật ký Kaizen (localStorage)
 */

export const WARMUP_MIN = 20;
const MAX_HISTORY = 120;
export const MIN_RR = 1.6;

/** Cổng RR net sau phí Standard (spread) + FOMO; xuất kèm rrGross/rrPlannedGross cho wire MR2. */
export function entryGate(
  signal: Pick<Signal, 'symbol' | 'direction' | 'entryPrice' | 'stopLoss' | 'tp1' | 'atrAtEntry'>,
  price: number,
  minRr = MIN_RR
) {
  const side = signal.direction === 'BUY' ? 1 : signal.direction === 'SELL' ? -1 : 0;
  const cost = feePriceDistance(signal.symbol, 'standard', price);
  const risk = side * (price - signal.stopLoss);
  const reward = side * (signal.tp1 - price);
  const plannedRisk = side * (signal.entryPrice - signal.stopLoss);
  const plannedReward = side * (signal.tp1 - signal.entryPrice);
  const planValid =
    side !== 0 &&
    Number.isFinite(cost) &&
    cost >= 0 &&
    Number.isFinite(plannedRisk) &&
    plannedRisk > 0 &&
    Number.isFinite(plannedReward) &&
    plannedReward > 0;
  const valid = planValid && Number.isFinite(risk) && risk > 0 && Number.isFinite(reward) && reward > 0;
  const rrGross = valid ? reward / risk : 0;
  const rrPlannedGross = planValid ? plannedReward / plannedRisk : 0;
  const rr = valid ? (reward - cost) / (risk + cost) : 0;
  const rrTp1 = planValid ? (plannedReward - cost) / (plannedRisk + cost) : 0;
  const eps = 4 * Number.EPSILON * Math.max(Math.abs(price), Math.abs(signal.tp1), Math.abs(signal.stopLoss));
  const lowRR =
    !valid ||
    plannedReward - cost + eps < minRr * (plannedRisk + cost) ||
    reward - cost + eps < minRr * (risk + cost);
  const fomo =
    side !== 0 &&
    !!signal.atrAtEntry &&
    side * (price - signal.entryPrice) > signal.atrAtEntry * 0.5 + eps;
  const reasons: string[] = [];
  if (lowRR) reasons.push(`RR net TP1 < ${String(minRr).replace('.', ',')}`);
  if (fomo) reasons.push('FOMO > 0,5×ATR');
  return { rr, rrTp1, rrGross, rrPlannedGross, cost, fomo, reasons, valid };
}



/* ---------- chỉ báo ---------- */

export function ema(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

export function roc(values: number[], n: number): number {
  if (values.length <= n) return 0;
  const a = values[values.length - 1 - n];
  const b = values[values.length - 1];
  return a > 0 ? ((b - a) / a) * 100 : 0;
}

export function stdevPct(values: number[], n: number): number {
  const s = values.slice(-n);
  if (s.length < 2) return 0;
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const v = s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length;
  return mean > 0 ? (Math.sqrt(v) / mean) * 100 : 0;
}

export function rsi(values: number[], period = 14): number {
  if (values.length < period + 1) return 50;
  let g = 0, l = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) g += d; else l -= d;
  }
  if (l === 0) return 100;
  const rs = g / l;
  return 100 - 100 / (1 + rs);
}

const CLOSED_SESSION = 'Thị trường đóng cửa';

/** Phiên đang mở theo múi giờ chuẩn của sàn (đồng bộ với thanh đồng hồ) */
export function currentSession(at = new Date()): string {
  if (marketClosed(at)) return CLOSED_SESSION;
  const open = evalSessions(at)
    .filter((s) => s.isOpen)
    .map((s) => s.label);
  return open.length ? open.join('+') : 'Nghỉ phiên';
}

export function sessionPoints(session: string): { points: number; detail: string } {
  if (session === CLOSED_SESSION) return { points: 0, detail: CLOSED_SESSION };
  // P1-kaizen 16/10/2026: finding "Phien giao dich khong phan biet thang/thua" (WR 21-31%) -> giam 50%
  if (session.includes('London') || session.includes('New York'))
    return { points: 5, detail: `Phiên ${session} — thanh khoản cao` };
  if (session.includes('Tokyo') || session.includes('Sydney'))
    return { points: 3, detail: `Phiên ${session} — thanh khoản trung bình` };
  return { points: 2, detail: 'Ngoài giờ phiên chính — thanh khoản thấp' };
}

/* ---------- quản lý lịch sử ---------- */

export class PriceHistory {
  private map = new Map<string, number[]>();

  // Timestamps are observation metadata only. Keep the same dedup and trim as live prices.
  private times = new Map<string, number[]>();

  seed(symbol: string, closes: number[], timestamps?: number[]) {
    this.map.set(symbol, closes.slice(-MAX_HISTORY));
    this.times.set(symbol, (timestamps ?? closes.map(() => NaN)).slice(-MAX_HISTORY));
  }

  spanSec(symbol: string): number | null {
    const ts = this.times.get(symbol);
    if (!ts?.length) return null;
    const span = ts[ts.length - 1] - ts[0];
    return Number.isFinite(span) && span >= 0 ? span / 1000 : null;
  }

  push(symbol: string, price: number) {
    const arr = this.map.get(symbol) || [];
    const last = arr[arr.length - 1];
    if (last === price) return; // không trùng lặp
    arr.push(price);
    if (arr.length > MAX_HISTORY) arr.shift();
    this.map.set(symbol, arr);
    const ts = this.times.get(symbol) || [];
    ts.push(Date.now());
    if (ts.length > MAX_HISTORY) ts.shift();
    this.times.set(symbol, ts);
  }

  get(symbol: string): number[] {
    return this.map.get(symbol) || [];
  }

  warmup(symbol: string): string {
    const n = this.get(symbol).length;
    return `${Math.min(n, WARMUP_MIN)}/${WARMUP_MIN}`;
  }

  isReady(symbol: string): boolean {
    return this.get(symbol).length >= WARMUP_MIN;
  }
}

/* ---------- đánh giá tín hiệu ---------- */

export interface EngineInput {
  previousSignal?: Signal;
  asset: Asset;
  price: number;
  change24h: number;
  dataSource: DataSource;
  sourceName: string;
  news: NewsEvent[];
  equity: number;
  riskPct: number;
  /** Engine nào đang bật (tab SIG). Engine bị tắt → tín hiệu loại đó bị chặn. */
  engines?: Partial<Record<EngineId, boolean>>;
  /** Điểm vĩ mô Blueprint (-100..+100, null = thiếu dữ liệu) — lớp xác nhận hướng */
  macroScore?: number | null;
  /** Coverage vĩ mô (%) — <70% thì không dùng để xác nhận */
  macroCoverage?: number;
}

export function pickEngine(rsiV: number, rocV: number): EngineId {
  if (rsiV <= 32 || rsiV >= 68) return 'MEAN_REV'; // cực đoan → bắt đảo chiều
  if (Math.abs(rocV) > 0.4) return 'TREND';        // động lượng rõ → theo trend
  return 'SMC';                                    // mặc định: cấu trúc giá
}

export function evaluateSignal(
  input: EngineInput,
  history: PriceHistory,
  logKaizen = true
): { signal: Signal | null; snapshot: MarketSnapshot; rawFeatures: RawFeatureInputs } {
  const { asset, price, change24h, dataSource, sourceName, news, equity, riskPct } = input;
  const hist = history.get(asset.symbol);
  const session = currentSession();
  const atrP = stdevPct(hist, 20);
  const rocV = roc(hist, 10);
  const rsiV = rsi(hist, 14);
  const ema20 = ema(hist, 20);
  const newsFilter = checkNewsFilter(asset.symbol, news);
  const nearNews = newsNearSymbol(asset.symbol, news, currenciesForSymbol, 60);
  const historyReady = history.isReady(asset.symbol);
  const spreadOk = asset.spread <= 2.5;

  const rawFeatures: RawFeatureInputs = {
    price,
    ema20,
    roc10: rocV,
    stdev20: atrP,
    rsi14: rsiV,
    session,
    newsBlocked: newsFilter.blocked,
    spreadOk,
    change24h,
    historyReady,
  };

  // --- chấm điểm từng yếu tố trên số liệu THẬT (tính luôn cả khi warmup để UI xem trước) ---
  const fTrend = Math.min(20, Math.max(0, 10 + Math.abs(rocV) * 12));
  const fMom = Math.min(20, Math.max(0, 10 + Math.abs(rocV) * 10));
  // ĐB1-kaizen 16/10/2026 (user duyệt): BỎ 4 factor nhiễu khỏi công thức —
  // bien_dong, rsi, spread, tin_tuc (WR 21-31% khi "đạt", không phân biệt thắng/thua).
  // Chỉ giữ xu_huong + dong_luong + phien → max mới 45, chuẩn hóa 0-100 giữ nguyên.
  // (newsFilter vẫn chạy riêng ở checkNewsFilter/isHeadsUp, không mất lớp lọc tin.)
  const sess = sessionPoints(session);
  const prelimDirection = price > ema20 && rocV > 0 ? 'BUY' : price < ema20 && rocV < 0 ? 'SELL' : 'FLAT';

  const factors = [
    { id: 'xu_huong', label: 'Xu hướng EMA20', points: Math.round(fTrend), maxPoints: 20, passed: fTrend >= 12, detail: `Giá ${price} vs EMA20 ${ema20.toFixed(asset.digits)} — ${prelimDirection}` },
    { id: 'dong_luong', label: 'Động lượng ROC(10)', points: Math.round(fMom), maxPoints: 20, passed: fMom >= 12, detail: `ROC ${rocV.toFixed(2)}% trên 10 mẫu` },
    { id: 'phien', label: 'Phiên giao dịch', points: sess.points, maxPoints: 5, passed: sess.points >= 3, detail: sess.detail },
  ];

  const snapshot: MarketSnapshot = {
    price,
    change24h,
    atrProxy: Number(atrP.toFixed(3)),
    roc: Number(rocV.toFixed(3)),
    session,
    newsNear: nearNews.slice(0, 3),
    dataSource,
    warmup: history.warmup(asset.symbol),
    pendingFactors: historyReady ? undefined : (factors as any),
  };

  if (!historyReady) return { signal: null, snapshot, rawFeatures };

  const direction = prelimDirection;
  const engine = pickEngine(rsiV, rocV);

  // Engine bị user tắt ở tab SIG → chặn tín hiệu (minh bạch, không âm thầm)
  if (input.engines?.[engine] === false) {
    return { signal: null, snapshot, rawFeatures };
  }

  // ĐB1-kaizen 16/10/2026: tong maxPoints moi = 45 (20+20+5) -> chuan hoa ve thang 0-100
  // de nguong verdict (80/65/50) van giu nguyen y nghia. Dai dong that 28 -> 45 diem.
  const baseScore = Math.round((totalScore(factors as any) / maxScore(factors as any)) * 100);

  // --- LỚP XÁC NHẬN VĨ MÔ (Blueprint §9): cộng/trừ điểm theo độ đồng thuận ---
  // macroScore: -100..+100 (dương = ủng hộ BUY, âm = ủng hộ SELL)
  // Chỉ áp dụng khi coverage >= 70% (đủ dữ liệu tin cậy)
  let macroAdj = 0;
  let macroNote = 'Chưa có dữ liệu vĩ mô';
  const mScore = input.macroScore;
  const mCov = input.macroCoverage || 0;
  if (mScore !== null && mScore !== undefined && mCov >= 70 && direction !== 'FLAT') {
    const macroBullish = mScore >= 20;
    const macroBearish = mScore <= -20;
    const aligned = (direction === 'BUY' && macroBullish) || (direction === 'SELL' && macroBearish);
    const opposed = (direction === 'BUY' && macroBearish) || (direction === 'SELL' && macroBullish);
    if (aligned) {
      macroAdj = Math.min(8, Math.round(Math.abs(mScore) / 12));
      macroNote = `Vĩ mô đồng thuận (${mScore >= 0 ? '+' : ''}${mScore}): +${macroAdj}`;
    } else if (opposed) {
      macroAdj = -Math.min(12, Math.round(Math.abs(mScore) / 8));
      macroNote = `Vĩ mô ngược hướng (${mScore >= 0 ? '+' : ''}${mScore}): ${macroAdj}`;
    } else {
      macroNote = `Vĩ mô trung tính (${mScore}): không điều chỉnh`;
    }
  } else if (mCov > 0 && mCov < 70) {
    macroNote = `Vĩ mô thiếu dữ liệu (${mCov}% < 70%): không dùng`;
  }
  const score = Math.max(0, Math.min(100, baseScore + macroAdj));
  const verdict = getVerdict(score);
  const quality = score >= 80 ? 'Q5' : score >= 65 ? 'Q4' : score >= 50 ? 'Q3' : score >= 35 ? 'Q2' : 'Q1';

  // Giá vào/SL/TP suy từ biến động thật: risk = 1.5 × ATR-proxy
  const timeframe = dataSource === 'LIVE' ? 'M15' : 'H1';
  const prior = input.previousSignal;
  const sameSetup = prior && prior.symbol === asset.symbol && prior.direction === direction &&
    prior.engine === engine && prior.timeframe === timeframe && direction !== 'FLAT';
  const entry = sameSetup ? prior.entryPrice : price;
  const atr = sameSetup && prior.atrAtEntry ? prior.atrAtEntry : Math.max(price * atrP / 100, price * 0.0005 / 1.5);
  const riskDist = 1.5 * atr;
  const isBuy = direction === 'BUY';
  const sl = isBuy ? entry - riskDist : entry + riskDist;
  const tp1 = isBuy ? entry + 2.5 * atr : entry - 2.5 * atr;
  const tp2 = isBuy ? entry + riskDist * 2 : entry - riskDist * 2;
  const tp3 = isBuy ? entry + riskDist * 3 : entry - riskDist * 3;
  const pipSize = pipSizeOf(asset.symbol);
  const toPips = (d: number) => Number((Math.abs(d) / pipSize).toFixed(1));
  const r = (x: number) => Number(x.toFixed(asset.digits));

  // Lot theo % rủi ro trên số liệu thật
  const riskAmount = equity * (riskPct / 100);
  const pipValue = usdPerPipPerLot(asset.symbol, price);
  const slPips = Math.max(toPips(riskDist), 1);
  const suggestedLot = Math.max(0.01, Number((riskAmount / (slPips * pipValue)).toFixed(2)));

  const signal: Signal = {
    id: sameSetup ? prior.id : `sig-${asset.symbol}-${Date.now()}`,
    symbol: asset.symbol,
    timeframe,
    atrAtEntry: atr,
    direction,
    engine,
    engineName: ENGINE_NAMES[engine],
    entryPrice: r(entry),
    stopLoss: r(sl),
    tp1: r(tp1),
    tp2: r(tp2),
    tp3: r(tp3),
    // P0-kaizen 16/10/2026: KHONG tinh tpOdds/pWin gia tu score nua.
    // Day khong phai xac suat hieu chinh (truoc day: tp1Odds=score*0.95, pWin=score*0.92).
    // Se bo sung calibration that tu du lieu journal o P2. Tam thoi UI chi hien DIEM SO.
    quality: quality as any,
    pipsSL: slPips,
    pipsTP1: toPips(tp1 - entry),
    pipsTP2: toPips(tp2 - entry),
    pipsTP3: toPips(tp3 - entry),
    suggestedLot,
    rationale: `${ENGINE_NAMES[engine]}: EMA20 ${isBuy ? 'hỗ trợ' : 'kháng cự'} + ROC ${rocV.toFixed(2)}% + RSI ${rsiV.toFixed(1)} — tính trên ${hist.length} mẫu giá thật (${sourceName})`,
    isHeadsUp: newsFilter.blocked,
    timestamp: 'Vừa cập nhật từ dữ liệu thật',
    scoreBreakdown: factors as any,
    verdict,
    macroAdj, macroNote, baseScore,
  };

  const gate = entryGate(signal, price);
  signal.rrTp1 = gate.rrTp1;
  signal.fomo = gate.fomo;

  // Nhật ký Kaizen: ghi mọi đánh giá có hướng (chống trùng 15')
  if (logKaizen && direction !== 'FLAT') {
    const rec: KaizenRecord = {
      id: `KZ-${Date.now()}-${asset.symbol}`,
      ts: Date.now(),
      time: new Date().toISOString(),
      symbol: asset.symbol,
      direction,
      engine,
      engineName: ENGINE_NAMES[engine],
      score,
      verdict,
      quality: quality as any,
      factors: factors.map((f) => ({ id: f.id, label: f.label, points: f.points, maxPoints: f.maxPoints, passed: f.passed })),
      snapshot,
      newsBlocked: newsFilter.blocked,
    };
    appendKaizen(rec, 15);
  }

  return { signal, snapshot, rawFeatures };
}
