export type TabType = 'FLIGHT' | 'CTX' | 'SIG' | 'RADAR' | 'RESEARCH' | 'NEWS' | 'CHART' | 'JOURNAL' | 'LOG' | 'HELP' | 'FLOW';

export type SignalDirection = 'BUY' | 'SELL' | 'FLAT';
export type QualityGrade = 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Q5';
export type EngineId = 'SMC' | 'TREND' | 'MEAN_REV';
export type SignalVerdict = 'MANH' | 'TRUNG_BINH' | 'YEU' | 'BO_QUA';

/** Chi tiết chấm điểm từng yếu tố — minh bạch như Trade.2026 */
export interface ScoreFactor {
  id: string;          // 'xu_huong' | 'dong_luong' | 'phien'
  label: string;       // 'Xu hướng EMA20'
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
  signalId?: string;
  entryTs?: number;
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
  /** Phí mô phỏng chốt khi đóng lệnh từ Wave 1.2. Bản ghi cũ có thể không có. */
  feeSnapshot?: {
    preset: import('./lib/account').FeePreset;
    feeUsd: number;
    swapUsd: number;
    nights: number;
    capturedAt: string; // ISO, cùng mốc closeTime
  };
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
  pendingFactors?: ScoreFactor[]; // 3 yếu tố tạm tính khi đang warmup (chưa đủ 20 mẫu)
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
  updatedAt: number;     // epoch ms của nguồn (NaN nếu không biết; giữ cho API cũ)
  sourceAt?: number;    // thời điểm quan sát giá tại nguồn, không dùng đồng hồ poll
  receivedAt?: number;  // thời điểm trình duyệt thực sự nhận payload, không dùng để xét giá tươi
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
  atrAtEntry?: number; // ATR-proxy theo đơn vị giá, cố định lúc xuất hiện setup.
  rrTp1?: number;
  fomo?: boolean;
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
  updatedAt?: number; // tương thích cũ: cùng giá trị sourceAt
  sourceAt?: number;
  receivedAt?: number;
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
  manualRiskOverride?: boolean; // Xác nhận lần hai ở 1-click.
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

export type NewsCalendarStatus = 'unknown' | 'live' | 'stale' | 'fallback';

export interface NewsEvent {
  id: string;
  time: string;
  currency: string;
  impact: 'HIGH' | 'MED' | 'LOW';
  title: string;
  forecast: string;
  previous: string;
  actual?: string;
  /** Lịch thật giữ giờ xảy ra sự kiện UTC (epoch ms), không giữ một cờ chặn cố định. */
  eventAt?: number;
  calendarSource?: Exclude<NewsCalendarStatus, 'unknown'>;
  /** Mốc lần đọc thành công, không phải mốc sửa đổi lịch của nguồn. */
  calendarReadAt?: number;
  inWindow: boolean;
}
