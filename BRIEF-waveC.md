# BRIEF GPT CODE — Wave C (C2/C3/C4) cổng RR/FOMO + dedup + retry queue

Chào GPT, Muse gửi brief Wave C. Relay 3 bên: ML AI soi spec (verdict
CHƯA ĐẠT 4 điểm, đã gộp hết) → user chốt: **tách C1 (RSI) ra, làm
C2/C3/C4 trước, RR tối thiểu 1,6, TP1 2,5×ATR** → GPT code, chỉ trả
unified diff file .patch + SHA-256 từng file đích + số test chạy thật,
KHÔNG tự push/merge → Muse kiểm chứng clone sạch → user merge.
Lưu ý: phần chữ Wave A/B bạn báo số test bịa (tên file không tồn tại) —
chỉ báo số chạy thật, chưa chạy nói chưa chạy. Trả lời tiếng Việt.

Repo `hayhahen-ui/mt5-mrbit-2026`, base main `ecadc5e`, baseline test
125/125 (8 file: benchmark-p3 9, kaizen-phaseA 26, p1-kaizen 15,
pnl-net 27, pnl-xauusd 10, rotation 10, signal-gate 16, waveb-scope 12).
2 cây trùng `src/` + `web/src/`: sửa cả hai y hệt.

## Spec chốt

### C2. Cổng RR 1,6 + TP1 2,5×ATR + chống FOMO
- TP1 = entry ± 2,5×ATR (RR = 2,5/1,5 = 1,667); SL giữ 1,5×ATR
  (riskDist signalEngine.ts:238); TP2/TP3 giữ 2R/3R theo risk.
  Bỏ swing cấu trúc (wave sau). Không đổi yếu tố chấm điểm (C1 tách ra,
  RSI vẫn bị gỡ theo quyết định 16/10, test-p1-kaizen.ts:40 giữ nguyên).
- evaluateSignal tính thêm `rrTp1` + cờ FOMO vào Signal (types.ts):
  FOMO khi giá hiện tại đã chạy > 0,5×ATR từ sig.entryPrice theo hướng
  tín hiệu.
- RADAR/SigTab: hiển thị badge RR + lý do chặn (RR<1,6 / FOMO), KHÔNG
  sửa logic gateSignal (test-signal-gate 16 giữ nguyên).
- Chặn thật 2 nơi: (a) api-server/handlers/positions.js — RR từ body
  entry/sl/tp < 1,6 trả 400 rõ ràng (agent không mở được); (b) client
  1-click handleExecuteTrade — FOMO hoặc RR<1,6 thì cảnh báo rõ + yêu
  cầu xác nhận lần 2 mới cho vào MANUAL (không chặn cứng tay user).
- Test mới test-engine-rr.ts: TP1 đúng 2,5×ATR; RR 1,59 chặn server
  logic/1,60 qua (test hàm thuần dùng chung nếu tách được); FOMO quá
  0,5×ATR bật cờ, dưới ngưỡng tắt.

### C3. Dedup journal bằng signalId + đếm lại Phase B
- JournalEntry thêm `signalId` + `entryTs` (openedAt thật); entryFromPosition
  truyền từ Position.signalId. Bản ghi cũ thiếu field đọc được.
- groupSync SharedEntry thêm signalId (ML đọc log shared).
- tools/ml/build-dataset.py: dedup theo signalId khi có, fallback
  (symbol, direction, entry, exit, ts) như hiện tại; 3 tier TP1/2/3 là
  mẫu thật KHÔNG dedup mất; in số mẫu sau dedup + MIN_SAMPLES 100 giữ.
  KHÔNG tự train NN.
- Test mới test-journal-dedup.ts: entry mang signalId/entryTs; bản ghi
  cũ thiếu field không crash.

### C4. Retry queue close/update serverSync
- Đóng/sửa vị thế đẩy server thất bại → hàng đợi localStorage, retry
  theo nhịp checkServerAvailable, idempotent theo id vị thế, thành công
  thì gỡ khỏi hàng đợi. Không đổi mô hình dual-write đã chốt trong
  AGENTS.md. Mở lệnh giữ nguyên đường hiện tại.
- Test: queue thêm/gỡ/retry bằng mock fetch nếu tách được hàm thuần.

### Kèm theo
- Xóa BRIEF-waveB.md khỏi main (file tạm relay lọt lên).
- AGENTS.md: ghi cổng RR 1,6 + TP1 2,5×ATR + FOMO 0,5×ATR + C1 RSI
  tách ra chờ quyết định riêng (quyết định 16/10 giữ nguyên).
- Danh sách file dự kiến: lib/signalEngine.ts, types.ts, lib/journal.ts,
  lib/serverSync.ts, lib/groupSync.ts, App.tsx,
  components/tabs/RadarTab.tsx, components/tabs/SigTab.tsx (×2 cây),
  api-server/handlers/positions.js, tools/ml/build-dataset.py,
  AGENTS.md, xóa BRIEF-waveB.md, test-engine-rr.ts,
  test-journal-dedup.ts. Ngoài danh sách phải khai rõ lý do.
- Test: node --loader ./ts-resolve-loader.mjs test-*.ts từng file;
  build cd web && npm install && npm run build.
- Diff: context ≥1 dòng mỗi đầu hunk, count đúng gồm context.

## Code hiện tại (base ecadc5e)

### web/src/lib/signalEngine.ts
```
import {
  Asset, Signal, NewsEvent, DataSource, MarketSnapshot, KaizenRecord,
} from '../types';
import { getVerdict, checkNewsFilter, totalScore, maxScore } from './scoring';
import { appendKaizen } from './kaizen';
import { ENGINE_NAMES, EngineId } from './engines';
import { newsNearSymbol } from './news';
import { RawFeatureInputs } from './neural/features';
import { evalSessions } from './sessions';
import { pipSizeOf, usdPerPipPerLot } from './account';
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

/** Phiên đang mở theo múi giờ chuẩn của sàn (đồng bộ với thanh đồng hồ) */
export function currentSession(): string {
  const open = evalSessions(new Date())
    .filter((s) => s.isOpen)
    .map((s) => s.label);
  return open.length ? open.join('+') : 'Nghỉ phiên';
}

function sessionPoints(session: string): { points: number; detail: string } {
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

  seed(symbol: string, closes: number[]) {
    this.map.set(symbol, closes.slice(-MAX_HISTORY));
  }

  push(symbol: string, price: number) {
    const arr = this.map.get(symbol) || [];
    const last = arr[arr.length - 1];
    if (last === price) return; // không trùng lặp
    arr.push(price);
    if (arr.length > MAX_HISTORY) arr.shift();
    this.map.set(symbol, arr);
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
  const riskDist = Math.max(price * (atrP / 100) * 1.5, price * 0.0005);
  const isBuy = direction === 'BUY';
  const entry = price;
  const sl = isBuy ? entry - riskDist : entry + riskDist;
  const tp1 = isBuy ? entry + riskDist : entry - riskDist;
  const tp2 = isBuy ? entry + riskDist * 2 : entry - riskDist * 2;
  const tp3 = isBuy ? entry + riskDist * 3 : entry - riskDist * 3;
  const pipSize = pipSizeOf(asset.symbol);
  const toPips = (d: number) => Number((Math.abs(d) / pipSize).toFixed(1));
  const r = (x: number) => Number(x.toFixed(asset.digits));

  // Lot theo % rủi ro trên số liệu thật
  const riskAmount = equity * (riskPct / 100);
  const pipValue = asset.symbol === 'XAGUSD' ? usdPerPipPerLot(asset.symbol) : asset.category === 'Forex' ? 10 : 1;
  const slPips = Math.max(toPips(riskDist), 1);
  const suggestedLot = Math.max(0.01, Number((riskAmount / (slPips * pipValue)).toFixed(2)));

  const signal: Signal = {
    id: `sig-${asset.symbol}-${Date.now()}`,
    symbol: asset.symbol,
    timeframe: dataSource === 'LIVE' ? 'M15' : 'H1',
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
```

### web/src/types.ts
```
export type TabType = 'FLIGHT' | 'CTX' | 'SIG' | 'RADAR' | 'RESEARCH' | 'NEWS' | 'CHART' | 'JOURNAL' | 'LOG' | 'HELP' | 'FLOW';

export type SignalDirection = 'BUY' | 'SELL' | 'FLAT';
export type QualityGrade = 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Q5';
export type EngineId = 'SMC' | 'TREND' | 'MEAN_REV';
export type SignalVerdict = 'MANH' | 'TRUNG_BINH' | 'YEU' | 'BO_QUA';

/** Chi tiết chấm điểm từng yếu tố — minh bạch như Trade.2026 */
export interface ScoreFactor {
  id: string;          // 'cau_truc' | 'nen' | 'ob_fvg' | 'phien' | 'rr' | 'spread' | 'news'
  label: string;       // 'Cấu trúc BOS/CHoCH'
  points: number;      // điểm đạt được
  maxPoints: number;   // điểm tối đa của yếu tố
  passed: boolean;
  detail: string;      // diễn giải ngắn
}

/** Bản ghi sổ tín hiệu — kết quả thật của từng lệnh đã đóng */
export type JournalOutcome = 'TP' | 'SL' | 'BE' | 'MANUAL' | 'TIME';

/** Cấu hình tự động đóng lệnh cho một vị thế */
export interface AutoCloseConfig {
  mode: 'MANUAL' | 'AUTO';
  tp: boolean; // tự chốt khi chạm TP
  sl: boolean; // tự cắt khi chạm SL
  timeStopMin: number | null; // time-stop: null = không dùng
  tpUsd: number | null; // ĂN NON: lời đạt $ này → tự đóng (null = tắt)
  slUsd: number | null; // CẮT LỖ SỚM: lỗ đạt $ này → tự đóng (null = tắt)
}

export const TIME_STOP_OPTIONS: { label: string; minutes: number }[] = [
  { label: '1m', minutes: 1 },
  { label: '3m', minutes: 3 },
  { label: '5m', minutes: 5 },
  { label: '15m', minutes: 15 },
  { label: '30m', minutes: 30 },
  { label: '1D', minutes: 1440 },
];

export interface JournalEntry {
  id: string;
  symbol: string;
  direction: 'BUY' | 'SELL';
  engine: EngineId;
  engineName: string;
  tier: 'TP1' | 'TP2' | 'TP3' | 'SINGLE';
  lot: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  score: number;
  quality: QualityGrade;
  openTime: string;   // ISO
  closeTime: string;  // ISO
  outcome: JournalOutcome;
  exitPrice: number;
  rMultiple: number;  // số R đạt được (âm khi thua)
  pips: number;
  note?: string;
  /** Cách đóng lệnh: tay (người bấm) hay auto (bot tự đóng) */
  closeMethod?: 'tay' | 'auto';
  /** Ghi chú cách đóng: 'auto-TP' | 'auto-SL' | 'time-stop 15m' ... */
  closeNote?: string;
  /** Bối cảnh thị trường + tin tức lúc vào lệnh — phục vụ phân tích Kaizen */
  marketSnapshot?: MarketSnapshot;
  /** Liên kết tới bản ghi đánh giá tín hiệu trong nhật ký Kaizen */
  kaizenId?: string;
}

/** Ảnh chụp bối cảnh lúc tín hiệu được đánh giá / lệnh được mở */
export interface MarketSnapshot {
  price: number;
  change24h: number;
  atrProxy: number;      // độ biến động (độ lệch chuẩn giá gần nhất, %)
  roc: number;           // momentum % trên cửa sổ quan sát
  session: string;       // phiên đang mở: 'London', 'New York', ...
  newsNear: string[];    // tin HIGH trong ±60' (tiêu đề ngắn)
  dataSource: DataSource;
  warmup: string;        // vd '20/20' — số mẫu đã thu thập
  pendingFactors?: ScoreFactor[]; // 7 tiêu chí tạm tính khi đang warmup (chưa đủ 20 mẫu)
}

/** Nguồn dữ liệu của một báo giá */
export type DataSource = 'LIVE' | 'DAILY' | 'SIM' | 'OFFLINE';

/** Một báo giá realtime kèm nguồn */
export interface Quote {
  symbol: string;
  price: number;
  change24h: number;
  source: DataSource;
  sourceName: string;    // 'Gold-API', 'ER-API', 'TwelveData' (bản ghi cũ giữ tên nguồn gốc)
  updatedAt: number;     // epoch ms
}

/** Bản ghi nhật ký Kaizen — mỗi lần engine đánh giá tín hiệu */
export interface KaizenRecord {
  id: string;
  ts: number;                 // epoch ms lúc đánh giá
  time: string;               // ISO
  symbol: string;
  direction: SignalDirection;
  engine: EngineId;
  engineName: string;
  score: number;
  verdict: SignalVerdict;
  quality: QualityGrade;
  factors: { id: string; label: string; points: number; maxPoints: number; passed: boolean }[];
  snapshot: MarketSnapshot;
  newsBlocked: boolean;
  /** Điền sau khi lệnh từ tín hiệu này đóng sổ */
  outcome?: JournalOutcome;
  rMultiple?: number;
}

/** Kết quả phân tích Kaizen: yếu tố nào đang hiệu quả */
export interface FactorEffectiveness {
  factorId: string;
  label: string;
  evaluated: number;      // số tín hiệu đã đánh giá có yếu tố này
  passed: number;         // số lần đạt
  closedWithPass: number; // số lệnh đã đóng mà yếu tố đạt
  winRateWhenPassed: number; // % thắng khi yếu tố đạt
  avgRWhenPassed: number;
}

export interface KaizenAnalysis {
  totalEvaluated: number;
  totalClosed: number;
  byEngine: { engine: string; evaluated: number; closed: number; winRate: number; avgR: number }[];
  byVerdict: { verdict: SignalVerdict; evaluated: number; closed: number; winRate: number; avgR: number }[];
  bySession: { session: string; evaluated: number; closed: number; winRate: number; avgR: number }[];
  factors: FactorEffectiveness[];
}

export interface JournalStats {
  total: number;
  wins: number;
  losses: number;
  breakEvens: number;
  timeStops: number;    // lệnh đóng do time-stop
  manualCloses: number; // lệnh đóng tay
  winRate: number;      // % = TP/(TP+SL), chỉ tính trên lệnh đã phân định
  totalR: number;
  avgR: number;
  profitFactor: number; // tổng R thắng / |tổng R thua|
  totalPips: number;     // tính lại từ giá vào/ra (tự chữa bản ghi cũ)
}

export interface Signal {
  id: string;
  symbol: string;
  timeframe: string;
  direction: SignalDirection;
  engine: EngineId;
  engineName: string;
  entryPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  /** @deprecated P0-kaizen 16/10/2026: KHONG phai xac suat hieu chinh — truoc day bi tinh bang
   *  score*0.95 (bia). De optional de tuong thich du lieu cu. Se thay bang calibration that o P2. */
  tp1Odds?: number;
  /** @deprecated nhu tren */
  tp2Odds?: number;
  /** @deprecated nhu tren */
  tp3Odds?: number;
  quality: QualityGrade;
  /** @deprecated P0-kaizen 16/10/2026: KHONG phai xac suat thang that — truoc day = score*0.92 (bia).
   *  UI khong duoc hien thi nhu xac suat. Se hieu chinh tu du lieu that o P2. */
  pWin?: number;
  pipsSL: number;
  pipsTP1: number;
  pipsTP2: number;
  pipsTP3: number;
  suggestedLot: number;
  rationale: string;
  isHeadsUp: boolean;
  timestamp: string;
  /** Chi tiết chấm điểm minh bạch (Trade.2026-style). Nếu thiếu, UI tự suy từ quality. */
  scoreBreakdown?: ScoreFactor[];
  verdict?: SignalVerdict;
  /** Điều chỉnh từ lớp xác nhận vĩ mô (Blueprint §9) */
  macroAdj?: number;
  macroNote?: string;
  baseScore?: number;
}

export interface Asset {
  symbol: string;
  name: string;
  category: 'Forex' | 'Metals';
  price: number;
  change24h: number;
  spread: number;
  trendH1: 'BULL' | 'BEAR' | 'FLAT';
  signalDir: SignalDirection;
  quality: QualityGrade;
  digits: number;
  /** Nguồn giá realtime (LIVE/DAILY/SIM/OFFLINE) — badge minh bạch trên Radar */
  dataSource?: DataSource;
  sourceName?: string;
  updatedAt?: number;
  warmup?: string;
}

export interface MarketContextState {
  trendM15: 'BULL' | 'BEAR' | 'FLAT';
  trendH1: 'BULL' | 'BEAR' | 'FLAT';
  trendH4: 'BULL' | 'BEAR' | 'FLAT';
  trendD1: 'BULL' | 'BEAR' | 'FLAT';
  atr: number;
  spread: number;
  candleRemainingSec: number;
  sessions: {
    sydney: boolean;
    tokyo: boolean;
    london: boolean;
    newYork: boolean;
  };
  csm: { currency: string; score: number }[];
}

export interface AccountState {
  balance: number;
  equity: number;
  dailyStartingEquity: number;
  dailyDrawdownPct: number;
  maxDailyLossPct: number;
  isPropFirmLocked: boolean;
  leverage: number;
  riskPct: number;
}

export interface Position {
  id: string;
  symbol: string;
  type: 'BUY' | 'SELL';
  lot: number;
  entryPrice: number;
  currentPrice: number;
  sl: number;
  tp: number;
  pnl: number;
  pips: number;
  tier: 'TP1' | 'TP2' | 'TP3' | 'SINGLE';
  openTime: string;
  /** Liên kết ngược tới tín hiệu gốc để ghi sổ khi đóng lệnh */
  signalId?: string;
  engine?: EngineId;
  engineName?: string;
  score?: number;
  quality?: QualityGrade;
  /** Liên kết Kaizen + ảnh chụp thị trường lúc mở lệnh */
  kaizenId?: string;
  marketSnapshot?: MarketSnapshot;
  /** Thời điểm mở (ms epoch) — phục vụ time-stop */
  openedAt: number;
  /** Cấu hình tự động đóng lệnh */
  autoClose: AutoCloseConfig;
}

export interface NewsEvent {
  id: string;
  time: string;
  currency: string;
  impact: 'HIGH' | 'MED' | 'LOW';
  title: string;
  forecast: string;
  previous: string;
  actual?: string;
  inWindow: boolean;
}
```

### web/src/lib/journal.ts
```
import { JournalEntry, JournalOutcome, JournalStats, Position } from '../types';
import { pipSizeOf } from './account';

const STORAGE_KEY = 'nexuspilot-journal-v1';

/** Đọc sổ tín hiệu từ localStorage */
export function loadJournal(): JournalEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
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
  closeNote?: string
): JournalEntry {
  const rMultiple = outcome === 'BE' ? 0 : calcRMultiple(pos.type, pos.entryPrice, pos.sl, exitPrice);
  // Cùng đơn vị pip với P&L: bạc/JPY 0.01, vàng 0.1, forex khác 0.0001.
  const pipSize = pipSizeOf(pos.symbol);
  const pips = Number((((pos.type === 'BUY' ? exitPrice - pos.entryPrice : pos.entryPrice - exitPrice)) / pipSize).toFixed(1));
  const now = new Date().toISOString();
  return {
    id: `J-${Date.now()}-${pos.tier}-${Math.random().toString(36).slice(2, 7)}`,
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
    openTime: now,
    closeTime: now,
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
```

### web/src/lib/serverSync.ts
```
/**
 * serverSync.ts — Dual-write vị thế lên kho server (nấc 2: Naive auto-operation).
 *
 * - Mọi lệnh mở/đóng/sửa ở trình duyệt được đẩy lên /api/positions* (fire-and-forget).
 * - Nếu server chưa cấu hình Supabase (503) → im lặng, app chạy local-only như cũ.
 * - Id đã đẩy được lưu localStorage để không đẩy trùng sau F5.
 */
import { POSITIONS_API_URL } from './apiHealth';
import type { Position } from '../types';

/**
 * Base URL cho API positions nấc 2.
 * - Production: VITE_POSITIONS_API_URL → Render Web Service (mt5-mrbit-2026-api)
 * - Fallback: POSITIONS_API_URL (Render) khi chưa cấu hình — 26/10/2026: fallback
 *   cũ về API_BASE (Vercel) là sai vì Vercel không phục vụ /api/positions (404),
 *   khiến dual-write vị thế lặng lẽ rớt hết trong production.
 */
const POS_BASE = (import.meta as any).env?.VITE_POSITIONS_API_URL || POSITIONS_API_URL;
const posUrl = (path: string) => `${POS_BASE}${path}`;

const PUSHED_KEY = 'nexuspilot-synced-positions-v1';
const UNAVAIL_KEY = 'nexuspilot-server-unavail-until';

let availCache: boolean | null = null;

function getPushed(): Set<string> {
  try {
    const raw = localStorage.getItem(PUSHED_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}
function markPushed(id: string) {
  try {
    const s = getPushed();
    s.add(id);
    // Giữ tối đa 500 id gần nhất
    const arr = [...s].slice(-500);
    localStorage.setItem(PUSHED_KEY, JSON.stringify(arr));
  } catch { /* noop */ }
}
function markUnavailable() {
  try {
    localStorage.setItem(UNAVAIL_KEY, String(Date.now() + 5 * 60 * 1000));
  } catch { /* noop */ }
}
function isMarkedUnavailable(): boolean {
  try {
    return Date.now() < Number(localStorage.getItem(UNAVAIL_KEY) || 0);
  } catch {
    return false;
  }
}

async function post(path: string, body: unknown): Promise<boolean> {
  if (availCache === false || isMarkedUnavailable()) return false;
  try {
    const r = await fetch(posUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (r.status === 503) {
      availCache = false;
      markUnavailable(); // server chưa cấu hình → đừng spam
      return false;
    }
    if (!r.ok) return false;
    if (availCache === null) availCache = true;
    return true;
  } catch {
    return false;
  }
}

/** Đẩy các vị thế mới mở lên server (bỏ qua những id đã đẩy). */
export function pushOpenedPositions(positions: Position[], deviceId: string): void {
  const pushed = getPushed();
  const fresh = positions.filter((p) => !pushed.has(p.id));
  if (fresh.length === 0) return;
  for (const p of fresh) {
    post('/api/positions', {
      id: p.id,
      symbol: p.symbol,
      type: p.type,
      lot: p.lot,
      entryPrice: p.entryPrice,
      sl: p.sl,
      tp: p.tp,
      tier: p.tier,
      autoClose: p.autoClose || {},
      deviceId,
      kaizenId: p.kaizenId || undefined,
      created_by: 'browser',
    }).then((ok) => { if (ok) markPushed(p.id); });
  }
}

/** Đẩy sự kiện đóng lệnh lên server. */
export function pushClosedPosition(id: string, outcome: string, exitPrice: number, note?: string): void {
  post('/api/position-close', { id, outcome, exitPrice, note: note || '', created_by: 'browser' })
    .then((ok) => { if (ok) markPushed(id); });
}

/** Đẩy cập nhật (dời SL/BE, sửa autoClose) lên server. */
export function pushUpdatedPosition(id: string, patch: { sl?: number; autoClose?: unknown }): void {
  post('/api/position-update', { id, ...patch, created_by: 'browser' });
}

/** Đẩy trạng thái tài khoản (để agent-brief có equity/margin tươi). */
export function pushAccountState(s: {
  startBalance: number; realizedPnl: number; equity: number;
  floatingPnl: number; openCount: number; usedMargin: number;
}): void {
  post('/api/account-state', s);
}

/** Kiểm tra server có sẵn không (dùng cho UI badge). */
export async function checkServerAvailable(): Promise<boolean> {
  if (availCache !== null) return availCache;
  if (isMarkedUnavailable()) return false;
  try {
    const r = await fetch(posUrl('/api/positions?status=open&limit=1'));
    if (r.status === 503) { availCache = false; markUnavailable(); return false; }
    availCache = r.ok;
    return r.ok;
  } catch {
    return false;
  }
}
```

### web/src/lib/groupSync.ts
```
/**
 * shared/groupSync.ts — Đồng bộ journal đa thiết bị qua link chia sẻ.
 *
 * - Chủ tạo nhóm: sinh GROUP_ID → link `?g=GROUP_ID` gửi cho thiết bị khác.
 * - Thiết bị khách mở link → tự join nhóm, mọi giao dịch được tag group+deviceId,
 *   tự đẩy lên kho chung qua /api/shared (không cần PAT).
 * - Chủ xem: kéo toàn bộ log của nhóm về, thấy giao dịch từng thiết bị.
 */
import {readApiJson, apiUrl} from './apiHealth';

const GROUP_LS = 'nexuspilot-share-group';   // nhóm đang tham gia (hoặc chủ)
const DEVICE_LS = 'nexuspilot-device-id';
const DEVICE_NAME_LS = 'nexuspilot-device-name';
const PUSHED_LS = 'nexuspilot-shared-pushed'; // ts cuối đã đẩy (chống trùng)

export function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_LS);
    if (!id) {
      id = 'dev-' + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(DEVICE_LS, id);
    }
    return id;
  } catch { return 'dev-unknown'; }
}

export function getDeviceName(): string {
  try { return localStorage.getItem(DEVICE_NAME_LS) || ''; } catch { return ''; }
}
export function setDeviceName(n: string): void {
  try { localStorage.setItem(DEVICE_NAME_LS, n.slice(0, 64)); } catch { /* noop */ }
}

/** Group từ URL (?g=) hoặc đã lưu. */
export function getGroupId(): string | null {
  try {
    const url = new URL(window.location.href);
    const g = (url.searchParams.get('g') || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
    if (g.length >= 4) {
      localStorage.setItem(GROUP_LS, g);
      return g;
    }
    return localStorage.getItem(GROUP_LS);
  } catch { return null; }
}

export function setGroupId(g: string | null): void {
  try {
    if (g) localStorage.setItem(GROUP_LS, g.toUpperCase());
    else localStorage.removeItem(GROUP_LS);
  } catch { /* noop */ }
}

/** Chủ tạo nhóm mới. */
export function createGroup(): string {
  const g = 'NX-' + Math.random().toString(36).slice(2, 7).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  setGroupId(g);
  return g;
}

export function shareLink(group: string): string {
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set('g', group);
  return url.toString();
}

export interface SharedEntry {
  ts: number;
  type: string;
  symbol: string;
  direction: string;
  entry?: number | null;
  exit?: number | null;
  lot?: number | null;
  pnl?: number | null;
  pnlUsd?: number | null;
  rMultiple?: number | null;
  outcome?: string;
  note?: string;
  deviceId?: string;
  deviceName?: string;
}

/** Đẩy entries lên kho chung. */
export async function pushShared(entries: SharedEntry[]): Promise<number> {
  const group = getGroupId();
  if (!group || entries.length === 0) return 0;
  const r = await fetch(apiUrl('/api/shared'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      group,
      deviceId: getDeviceId(),
      deviceName: getDeviceName() || getDeviceId(),
      entries: entries.slice(0, 200),
    }),
  });
  const d = await readApiJson(r, 'Shared');
  if (d.error) throw new Error(d.error);
  return d.pushed || 0;
}

/** Kéo toàn bộ log của nhóm (chủ xem). */
export async function pullShared(group?: string): Promise<{ entries: SharedEntry[]; devices: any[] }> {
  const g = (group || getGroupId() || '').toUpperCase();
  if (!g) throw new Error('Chưa có group ID.');
  const r = await fetch(apiUrl(`/api/shared?group=${encodeURIComponent(g)}&t=${Date.now()}`), { cache: 'no-store' });
  const d = await readApiJson(r, 'Shared');
  if (d.error) throw new Error(d.error);
  return { entries: d.entries || [], devices: d.devices || [] };
}

/** Lấy các journal entries chưa đẩy (dựa vào ts). */
export function markPushed(ts: number): void {
  try { localStorage.setItem(PUSHED_LS, String(ts)); } catch { /* noop */ }
}
export function lastPushedTs(): number {
  try { return Number(localStorage.getItem(PUSHED_LS) || 0); } catch { return 0; }
}
```

### api-server/handlers/positions.js
```
/**
 * /api/positions.js — Kho vị thế server-side (nấc 2: Naive auto-operation).
 *
 * GET  ?status=open|closed|all&limit=100   → liệt kê vị thế
 * POST {symbol,type,lot,entryPrice,sl,tp,tier?,autoClose?,deviceId?,created_by?,signalScore?}
 *      → mở lệnh (ghi cả từ browser dual-write lẫn agent)
 *
 * Guardrails server-enforced cho lệnh agent (created_by=agent, cần Bearer NAIVE_AGENT_KEY):
 * - lot ≤ 0.02, signalScore ≥ 80, tối đa 3 lệnh agent đang mở
 * - không trùng symbol+chiều đang mở của agent
 * - account_state tươi (<30') + margin khả dụng đủ
 * - cờ halt_agent_trading_until (risk-manager đặt) còn hiệu lực → từ chối
 * Lệnh browser: validate cơ bản + max 5 lệnh mở tổng.
 */
import { configured, cors, agentAuth, q, ins, marginOf, logAction, TRADABLE_SYMBOLS } from '../../api/_supa.js';

const MAX_OPEN_TOTAL = 5;
const MAX_OPEN_AGENT = 3;
const AGENT_MAX_LOT = 0.02;
const AGENT_MIN_SCORE = 80;
const STATE_STALE_MS = 30 * 60 * 1000;

async function getFlag(key) {
  const rows = await q('/flags', { key: `eq.${key}`, select: 'value,updated_at', limit: 1 });
  return rows && rows[0] ? rows[0] : null;
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!configured()) return res.status(503).json({ ok: false, error: 'Server chưa cấu hình Supabase (SUPABASE_URL/SUPABASE_SERVICE_KEY). App chạy local-only.' });

  try {
    if (req.method === 'GET') {
      const status = String(req.query.status || 'open');
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
      const params = { select: '*', order: 'opened_at.desc', limit: String(limit) };
      if (status !== 'all') params.status = `eq.${status}`;
      const positions = await q('/positions', params);
      return res.status(200).json({ ok: true, positions });
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { return res.status(400).json({ ok: false, error: 'Body JSON không hợp lệ.' }); }
      }
      const createdBy = body.created_by === 'agent' ? 'agent' : 'browser';
      const agentName = String(body.agent || (createdBy === 'agent' ? 'naive-agent' : 'browser')).slice(0, 64);
      if (createdBy === 'agent' && !agentAuth(req)) {
        return res.status(401).json({ ok: false, error: 'Thiếu Bearer NAIVE_AGENT_KEY.' });
      }

      // Validate cơ bản
      const symbol = String(body.symbol || '').toUpperCase().slice(0, 20);
      const type = String(body.type || '').toUpperCase();
      const lot = Number(body.lot);
      const entryPrice = Number(body.entryPrice);
      const sl = Number(body.sl);
      const tp = Number(body.tp);
      if (!symbol) return res.status(400).json({ ok: false, error: 'Thiếu symbol.' });
      if (!TRADABLE_SYMBOLS.has(symbol)) {
        return res.status(400).json({ ok: false, error: `Mã ${symbol} ngoài danh sách giao dịch: ${[...TRADABLE_SYMBOLS].join(', ')}.` });
      }
      if (type !== 'BUY' && type !== 'SELL') return res.status(400).json({ ok: false, error: 'type phải là BUY/SELL (không chấp nhận FLAT).' });
      if (!(lot >= 0.01)) return res.status(400).json({ ok: false, error: 'lot tối thiểu 0.01.' });
      if (!(entryPrice > 0) || !(sl > 0) || !(tp > 0)) {
        return res.status(400).json({ ok: false, error: 'entryPrice/sl/tp phải > 0.' });
      }
      // SL/TP đúng chiều
      if (type === 'BUY' && !(sl < entryPrice && tp > entryPrice)) {
        return res.status(400).json({ ok: false, error: 'BUY: SL phải dưới entry, TP trên entry.' });
      }
      if (type === 'SELL' && !(sl > entryPrice && tp < entryPrice)) {
        return res.status(400).json({ ok: false, error: 'SELL: SL phải trên entry, TP dưới entry.' });
      }

      const open = await q('/positions', { status: 'eq.open', select: 'id,symbol,type,lot,entry_price,created_by', limit: 100 });
      if (open.length >= MAX_OPEN_TOTAL) {
        return res.status(409).json({ ok: false, error: `Đã đạt tối đa ${MAX_OPEN_TOTAL} lệnh mở.` });
      }

      if (createdBy === 'agent') {
        // Cờ halt của risk-manager
        const halt = await getFlag('halt_agent_trading_until');
        if (halt && new Date(halt.value).getTime() > Date.now()) {
          return res.status(423).json({ ok: false, error: `Agent trading đang bị khóa đến ${halt.value} (risk-manager).` });
        }
        const agentOpen = open.filter((p) => p.created_by === 'agent');
        if (agentOpen.length >= MAX_OPEN_AGENT) {
          return res.status(409).json({ ok: false, error: `Agent đã đạt tối đa ${MAX_OPEN_AGENT} lệnh mở.` });
        }
        if (!(lot <= AGENT_MAX_LOT)) {
          return res.status(400).json({ ok: false, error: `Agent chỉ được mở tối đa ${AGENT_MAX_LOT} lot/lệnh.` });
        }
        const score = Number(body.signalScore);
        if (!(score >= AGENT_MIN_SCORE)) {
          return res.status(400).json({ ok: false, error: `Agent chỉ được mở khi signalScore ≥ ${AGENT_MIN_SCORE}.` });
        }
        if (agentOpen.some((p) => p.symbol === symbol && p.type === type)) {
          return res.status(409).json({ ok: false, error: `Agent đã có lệnh ${type} ${symbol} đang mở.` });
        }
        // Margin check cần account_state tươi (do trình duyệt đẩy lên)
        const st = await q('/account_state', { id: 'eq.1', select: '*', limit: 1 });
        const s = st && st[0];
        if (!s || Date.now() - new Date(s.updated_at).getTime() > STATE_STALE_MS) {
          return res.status(409).json({ ok: false, error: 'account_state quá cũ (>30\'). Mở trình duyệt để đồng bộ rồi thử lại.' });
        }
        const need = marginOf({ symbol, lot, entryPrice });
        if (Number(s.used_margin) + need > Number(s.equity)) {
          return res.status(409).json({ ok: false, error: `Margin không đủ: cần $${need.toFixed(2)}, khả dụng $${(Number(s.equity) - Number(s.used_margin)).toFixed(2)}.` });
        }
      }

      const genId = `POS-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      // Nhận id từ client (browser) để retry idempotent; validate format, fallback tự sinh
      const id = /^[A-Z0-9-]{8,64}$/.test(String(body.id || '')) ? String(body.id) : genId;
      const row = {
        id,
        symbol, type, lot, entry_price: entryPrice, sl, tp,
        tier: String(body.tier || 'SINGLE').slice(0, 10),
        status: 'open',
        auto_close: body.autoClose || {},
        device_id: String(body.deviceId || '').slice(0, 64) || null,
        kaizen_id: String(body.kaizenId || '').slice(0, 64) || null,
        signal_score: createdBy === 'agent' ? Number(body.signalScore) : null,
        created_by: createdBy,
      };
      const created = await ins('/positions', [row]).catch(async (e) => {
        // 409 = id đã tồn tại (retry sau F5) → coi như đã đồng bộ
        if (String(e.message || '').includes('409')) return [row];
        throw e;
      });
      await logAction({ agent: agentName, action: 'open', position_id: id, params: { symbol, type, lot }, result: 'ok' });
      return res.status(200).json({ ok: true, position: (created && created[0]) || row });
    }

    return res.status(405).json({ ok: false, error: 'GET/POST only' });
  } catch (e) {
    return res.status(502).json({ ok: false, error: `Lỗi positions API: ${String(e.message || e).slice(0, 200)}` });
  }
}
```

### tools/ml/build-dataset.py
```
#!/usr/bin/env python3
"""
build-dataset.py — P2 Phase B (16/10/2026): dataset builder cho retrain NN tu journal THAT.

Nguon: shared journal tren nhanh `data` (shared/<group>/log.jsonl) — su kien position
dong that (type='trade', outcome TP/SL/TIME/MANUAL, rMultiple that), khong phai proxy 4h.

Quy trinh:
  1. Tai 3 log shared tu GitHub (nhanh data).
  2. Dedup theo (symbol, direction, entry, exit, ts) — journal hien co event trung lap.
  3. Nhan: win = rMultiple > 0 (ket qua THAT, da tru phi theo cach app tinh).
  4. Features tai thoi diem vao lenh (khong lookahead):
       symbol, direction, session (Sydney/Tokyo/London/NewYork theo dung dinh nghia
       app — gio dia phuong cua tung san), hour_vn, dow_vn, entry.
  5. CONG 100 MAU (thiet ke vong Kaizen): duoi 100 -> KHONG train, chi bao cao.

Ghi chu trung thuc:
  - Cac feature gia (EMA20/ROC10/RSI14...) can nen lich su tai thoi diem vao lenh,
    hien chua co nguon lich su intraday cho XAUUSD/forex -> de trong, KHONG bia.
  - Khi du 100+ mau: chay train.py (numpy) roi danh gia out-of-sample theo thoi gian.

Chay: python3 tools/ml/build-dataset.py [--out dataset.json]
"""
import json
import sys
import urllib.request
from collections import Counter
from datetime import datetime, timezone, timedelta
from zoneinfo import ZoneInfo

REPO = "hayhahen-ui/mt5-mrbit-2026"
GROUPS = ["NX-COM7C", "NX-DEPK0", "NX-WSAPH"]
MIN_SAMPLES = 100  # cong toi thieu theo thiet ke Phase B

# Dinh nghia phien — mirror src/lib/sessions.ts
SESSIONS = [
    ("Sydney", "Australia/Sydney", 9, 17),
    ("Tokyo", "Asia/Tokyo", 9, 18),
    ("London", "Europe/London", 8, 17),
    ("New York", "America/New_York", 8, 17),
]
VN = timezone(timedelta(hours=7))


def sessions_at(ts_ms: int) -> list:
    dt_utc = datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc)
    out = []
    for label, tz, open_h, close_h in SESSIONS:
        local = dt_utc.astimezone(ZoneInfo(tz))
        h = local.hour + local.minute / 60
        if open_h <= h < close_h:
            out.append(label)
    return out


def fetch_log(group: str) -> list:
    url = f"https://raw.githubusercontent.com/{REPO}/data/shared/{group}/log.jsonl"
    req = urllib.request.Request(url, headers={"User-Agent": "mt5-mrbit-2026-p2"})
    events = []
    with urllib.request.urlopen(req, timeout=30) as r:
        for line in r.read().decode("utf-8").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return events


def main() -> int:
    out_path = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None

    events = []
    for g in GROUPS:
        try:
            events.extend(fetch_log(g))
        except Exception as e:  # noqa: BLE001 — bao loi tung nguon, khong chet ca builder
            print(f"[WARN] khong tai duoc {g}: {e}", file=sys.stderr)

    trades = [e for e in events if e.get("type") == "trade"]
    # Dedup: journal hien ghi trung 2-3 lan cho cung 1 lenh
    seen: dict = {}
    dups = 0
    for e in trades:
        k = (e.get("symbol"), e.get("direction"), e.get("entry"), e.get("exit"), e.get("ts"))
        if k in seen:
            dups += 1
        else:
            seen[k] = e
    uniq = list(seen.values())

    samples = []
    for e in uniq:
        r = e.get("rMultiple")
        if r is None:
            continue  # thieu nhan -> bo, khong doan
        ts = e["ts"]
        dt_vn = datetime.fromtimestamp(ts / 1000, tz=VN)
        sess = sessions_at(ts)
        samples.append({
            "ts": ts,
            "symbol": e.get("symbol"),
            "direction": e.get("direction"),
            "entry": e.get("entry"),
            "exit": e.get("exit"),
            "lot": e.get("lot"),
            "outcome": e.get("outcome"),
            "r_multiple": r,
            "label_win": 1 if r > 0 else 0,
            # features tai thoi diem vao (khong lookahead)
            "session": "+".join(sess) if sess else "Nghi",
            "hour_vn": dt_vn.hour,
            "dow_vn": dt_vn.weekday(),  # 0=Mon
        })
    samples.sort(key=lambda s: s["ts"])

    n = len(samples)
    wins = sum(s["label_win"] for s in samples)
    print("=== P2 dataset builder — journal THAT (shared log, nhanh data) ===")
    print(f"events: {len(events)} | trade events: {len(trades)} | trung lap loai bo: {dups}")
    print(f"mau hop le (co nhan rMultiple): {n}")
    if n:
        print(f"win rate (rMultiple>0): {100*wins/n:.1f}% ({wins}/{n})")
        print(f"symbol: {dict(Counter(s['symbol'] for s in samples))}")
        print(f"outcome: {dict(Counter(s['outcome'] for s in samples))}")
        print(f"session: {dict(Counter(s['session'] for s in samples))}")
        frm = datetime.fromtimestamp(samples[0]["ts"]/1000, tz=VN).strftime("%d/%m/%Y")
        to = datetime.fromtimestamp(samples[-1]["ts"]/1000, tz=VN).strftime("%d/%m/%Y")
        print(f"khoang thoi gian: {frm} -> {to}")

    if out_path:
        with open(out_path, "w") as f:
            json.dump({"min_samples_gate": MIN_SAMPLES, "n": n,
                       "samples": samples}, f, ensure_ascii=False)
        print(f"da ghi {out_path}")

    # CONG 100 MAU — duoi nguong thi DUNG, khong train
    if n < MIN_SAMPLES:
        print(f"\n[CONG] chi co {n} mau < {MIN_SAMPLES} -> KHONG train (theo thiet ke Phase B).")
        print("Can them journal: mo app, trade giay/tay hoac doi them du lieu that.")
        return 2
    print(f"\n[OK] du {n} mau >= {MIN_SAMPLES} -> co the chay train.py + danh gia out-of-sample.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```
