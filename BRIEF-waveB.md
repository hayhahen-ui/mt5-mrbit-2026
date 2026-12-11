# BRIEF GPT CODE — Wave B phạm vi XAU/XAG/forex (MT5-MRBIT-2026)

Chào GPT, Muse gửi brief Wave B. Relay 3 bên: ML AI đã soi spec (verdict
CHƯA ĐẠT + 4 điểm bắt buộc, đã gộp hết vào spec chốt dưới) → **GPT code,
chỉ trả unified diff (file .patch đính kèm như Wave A) + SHA-256 từng file
đích + số test chạy thật, KHÔNG tự push/merge** → Muse kiểm chứng clone
sạch → user merge. Lưu ý Wave A: phần chữ trả lời của bạn có số bịa
(SHA tuần tự, claim 165/165) trong khi patch thì đúng — lần này chỉ báo
số đã chạy thật, chưa chạy nói chưa chạy. Trả lời tiếng Việt.

Repo `hayhahen-ui/mt5-mrbit-2026`, base main `28aca7e`. Baseline test
113/113. Repo 2 cây trùng `src/` + `web/src/`: sửa cả hai y hệt.
Code hiện tại các file liên quan ở cuối brief (bản web/src + api).

## Spec chốt Wave B

Phạm vi giao dịch đúng 12 mã: XAUUSD, XAGUSD, EURUSD, GBPUSD, USDJPY,
AUDUSD, NZDUSD, USDCAD, USDCHF, EURJPY, GBPJPY, EURGBP.
Gỡ BTCUSD/ETHUSD/US30 khỏi danh sách giao dịch/UI/nguồn giá. Thêm XAGUSD
live. Dữ liệu cũ không xóa, không crash.

### Bắt buộc 1 — Legacy fallback GIỮ NGUYÊN, XAG thêm vào 3 file công thức
- KHÔNG gỡ fallback P&L/margin legacy trong `lib/account.ts`
  (usdPerPipPerLot/pipSizeOf trả 0.1 cho mã lạ), `lib/positions.ts`
  (margin BTC/ETH/US30), `api/_supa.js`. Lịch sử BTC/US30 recompute qua
  đường này. Chỉ gỡ coin/US30 khỏi INITIAL_ASSETS, nguồn giá, UI chọn mã.
- Thêm nhánh XAGUSD đồng thời ở cả 3 file: account.ts (pipSizeOf 0.01,
  usdPerPipPerLot 50, entry/livePnl theo 5.000 oz, feeRoundTrip spread
  0.021/oz = $105/lot, commission 0, swap 0 ghi rõ ước lượng),
  positions.ts margin 5.000 oz, api/_supa.js (FEE, pipSizeOf,
  usdPerPipPerLot, pnlUsd, marginOf mirror client).
- Số kiểm chứng XAG: tick 0.001 = $5/lot; pip 0.01 = $50/lot; margin
  0.01 lot @42.98 = $21.49; P&L 0.01 lot giá nhích 0.01 = $0.50;
  fee 0.01 lot = $1.05.

### Bắt buộc 2 — Danh sách file đầy đủ (20 file web/src × 2 cây + api)
web/src: components/ChartPanel.tsx, components/LeftDock.tsx,
components/tabs/DataFlowTab.tsx, components/tabs/RadarTab.tsx,
components/tabs/SigTab.tsx, data/mockData.ts, data/researchRegistry.ts,
hooks/useMarketData.ts, lib/account.ts, lib/candles.ts, lib/journal.ts,
lib/marketData.ts, lib/neural/acceptance.ts, lib/neural/contracts.ts,
lib/positions.ts, lib/priceHistory.ts, lib/quoteGuard.ts,
lib/signalEngine.ts, lib/symbolNews.ts, types.ts.
api dùng chung: api/_supa.js, api-server/handlers/positions.js.
App.tsx: chỉ sửa nếu guard vị thế cũ cần (khai rõ).
- LeftDock pointValue: XAG = 50 (không dùng chung Metals 1.0 của XAU —
  sai lot 50 lần). XAU giữ 1.0.
- XAGUSD asset: digits 3, spread field 2.1 (số tĩnh cùng thang XAU 1.4,
  qua spreadOk ≤2.5), category Metals.
- priceHistory HEATMAP_SYMBOLS: thêm XAGUSD (10 → 11 mã; EURGBP đang
  thiếu trong heatmap là lỗ hổng có sẵn — thêm luôn EURGBP thành 12 nếu
  không phá gì, hoặc ghi chú rõ ngoài phạm vi; snapshot cũ thiếu key
  phải an toàn nhờ optional chaining).
- quoteGuard: XAG map Metals, ngưỡng nhảy 2% như XAU.
- marketData: fetchSilverQuote() Gold-API /price/XAG song song
  fetchGoldQuote, SOURCE_DEFS thêm silver, bỏ kraken/sim + fetchKraken
  nếu hết caller. Poll XAG cùng tick vàng 20s ở useMarketData; bỏ vòng
  Kraken + SIM random walk US30 + KRAKEN_PAIR.
- mockData: bỏ SCORE_BTCUSD + seed BTC, thêm seed XAGUSD như XAU.
- Giữ 'SIM' trong types.ts union và 'Kraken'/'SIM' trong
  neural/contracts.ts cho bản ghi cũ hiển thị nguyên.
- symbolNews/researchRegistry/candles/signalEngine/journal/ChartPanel/
  RadarTab/SigTab/DataFlowTab: gỡ nhánh coin/US30, XAG dùng chung lịch
  tin USD/kim loại như XAU.

### Bắt buộc 3 — Guard vị thế cũ
- Khi load vị thế, symbol ngoài 12 mã → hạ AUTO về MANUAL + badge
  "không còn nguồn giá — đóng tay". Đóng tay dùng currentPrice đã đóng
  băng, không phụ thuộc giá live. Không hứa auto-close cho mã đã gỡ.
- Vị thế/journal/neural record cũ đọc được, không crash, không tự xóa.

### Bắt buộc 4 — Allowlist server
- api-server/handlers/positions.js: allowlist đúng 12 mã, ngoài danh
  sách trả 400 rõ ràng (coin không mở lại được qua API/agent).

### Kèm theo
- AGENTS.md: thêm câu chốt dual-write: "local là chính cho lệnh browser,
  server là mirror + là chính cho lệnh agent; đẩy đóng lệnh fire-once
  chưa retry (Wave C), browser không đọc lại vị thế từ server."
- Test mới test-waveb-scope.ts: INITIAL_ASSETS đúng 12 mã, không
  BTC/ETH/US30; XAG math (P&L 0.5, fee 1.05, margin 21.49); legacy
  fallback BTC fee = 0 giữ nguyên. Baseline 113 giữ xanh; test cũ dùng
  BTCUSD làm fixture (test-signal-gate, test-kaizen-phaseA) không đụng.
- Test: node --loader ./ts-resolve-loader.mjs test-*.ts từng file;
  build cd web && npm install && npm run build.
- Diff: context ≥1 dòng mỗi đầu hunk, count đúng gồm context, thứ tự
  file; SHA-256 từng file đích; số test chạy thật từng file.

## Code hiện tại (base 28aca7e)

### web/src/data/mockData.ts
```
import { Asset, Signal, MarketContextState, AccountState, NewsEvent, ScoreFactor } from '../types';

/** Thang chấm điểm minh bạch 100đ — 7 yếu tố (đồng bộ chuẩn Trade.2026) */
const SCORE_XAUUSD: ScoreFactor[] = [
  { id: 'cau_truc', label: 'Cấu trúc BOS/CHoCH', points: 18, maxPoints: 20, passed: true, detail: 'Phá vỡ đỉnh phụ + đóng nến trên BOS' },
  { id: 'ob_fvg', label: 'Order Block / FVG', points: 17, maxPoints: 20, passed: true, detail: 'Retest FVG tăng + phản ứng Demand OB' },
  { id: 'nen', label: 'Nến xác nhận', points: 13, maxPoints: 15, passed: true, detail: 'Pinbar tăng đuôi dài tại vùng cầu' },
  { id: 'phien', label: 'Phiên giao dịch', points: 8, maxPoints: 10, passed: true, detail: 'Phiên London mở cửa, thanh khoản cao' },
  { id: 'rr', label: 'Tỉ lệ RR', points: 13, maxPoints: 15, passed: true, detail: 'RR tới TP1 = 1.0, TP2 = 2.06' },
  { id: 'spread', label: 'Spread trong ngưỡng', points: 8, maxPoints: 10, passed: true, detail: 'Spread 1.4 pips < ngưỡng 2.0' },
  { id: 'news', label: 'Lọc tin tức', points: 8, maxPoints: 10, passed: true, detail: 'Không có tin HIGH trong cửa sổ tin' },
];

const SCORE_EURUSD: ScoreFactor[] = [
  { id: 'cau_truc', label: 'Cấu trúc BOS/CHoCH', points: 15, maxPoints: 20, passed: true, detail: 'Phá vỡ đáy phụ, cấu trúc giảm xác nhận' },
  { id: 'ob_fvg', label: 'Order Block / FVG', points: 14, maxPoints: 20, passed: true, detail: 'Giá hồi về vùng cung, chưa chạm OB mạnh' },
  { id: 'nen', label: 'Nến xác nhận', points: 11, maxPoints: 15, passed: true, detail: 'Nến từ chối tăng thân trung bình' },
  { id: 'phien', label: 'Phiên giao dịch', points: 7, maxPoints: 10, passed: true, detail: 'Cuối phiên London, thanh khoản vừa' },
  { id: 'rr', label: 'Tỉ lệ RR', points: 11, maxPoints: 15, passed: true, detail: 'RR tới TP1 = 1.0, TP2 = 2.0' },
  { id: 'spread', label: 'Spread trong ngưỡng', points: 7, maxPoints: 10, passed: true, detail: 'Spread 0.8 pips < ngưỡng 2.0' },
  { id: 'news', label: 'Lọc tin tức', points: 7, maxPoints: 10, passed: true, detail: 'Tin EUR MED 15:00 — ngoài cửa sổ vào lệnh' },
];

const SCORE_BTCUSD: ScoreFactor[] = [
  { id: 'cau_truc', label: 'Cấu trúc BOS/CHoCH', points: 19, maxPoints: 20, passed: true, detail: 'Quét đáy phiên Á + BOS tăng H4 rõ ràng' },
  { id: 'ob_fvg', label: 'Order Block / FVG', points: 18, maxPoints: 20, passed: true, detail: 'Phản ứng mạnh tại Demand OB H4' },
  { id: 'nen', label: 'Nến xác nhận', points: 13, maxPoints: 15, passed: true, detail: 'Nến nhấn chìm tăng trên H1' },
  { id: 'phien', label: 'Phiên giao dịch', points: 9, maxPoints: 10, passed: true, detail: 'Phiên Mỹ mở cửa, biến động thuận lợi' },
  { id: 'rr', label: 'Tỉ lệ RR', points: 13, maxPoints: 15, passed: true, detail: 'RR tới TP1 = 1.5, TP2 = 3.25' },
  { id: 'spread', label: 'Spread trong ngưỡng', points: 8, maxPoints: 10, passed: true, detail: 'Spread 12.0 trong ngưỡng crypto' },
  { id: 'news', label: 'Lọc tin tức', points: 8, maxPoints: 10, passed: true, detail: 'Không có tin HIGH trong cửa sổ tin' },
];

export const INITIAL_ASSETS: Asset[] = [
  { symbol: 'XAUUSD', name: 'Gold / US Dollar', category: 'Metals', price: 2652.40, change24h: 1.25, spread: 1.4, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q5', digits: 2 },
  { symbol: 'EURUSD', name: 'Euro / US Dollar', category: 'Forex', price: 1.0845, change24h: -0.32, spread: 0.8, trendH1: 'BEAR', signalDir: 'SELL', quality: 'Q4', digits: 5 },
  { symbol: 'GBPUSD', name: 'Great Britain Pound', category: 'Forex', price: 1.2982, change24h: 0.45, spread: 1.1, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q4', digits: 5 },
  { symbol: 'USDJPY', name: 'US Dollar / Yen', category: 'Forex', price: 152.65, change24h: 0.80, spread: 1.0, trendH1: 'BULL', signalDir: 'FLAT', quality: 'Q3', digits: 3 },
  { symbol: 'BTCUSD', name: 'Bitcoin / US Dollar', category: 'Crypto', price: 67450.00, change24h: 3.80, spread: 12.0, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q5', digits: 2 },
  { symbol: 'ETHUSD', name: 'Ethereum / US Dollar', category: 'Crypto', price: 2680.50, change24h: 2.10, spread: 2.5, trendH1: 'BULL', signalDir: 'FLAT', quality: 'Q3', digits: 2 },
  { symbol: 'AUDUSD', name: 'Aussie / US Dollar', category: 'Forex', price: 0.6580, change24h: -0.15, spread: 0.9, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'NZDUSD', name: 'Kiwi / US Dollar', category: 'Forex', price: 0.5980, change24h: 0.10, spread: 1.0, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'USDCAD', name: 'US Dollar / Canadian', category: 'Forex', price: 1.3850, change24h: 0.20, spread: 1.2, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'USDCHF', name: 'US Dollar / Swiss Franc', category: 'Forex', price: 0.8950, change24h: -0.10, spread: 1.1, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'EURJPY', name: 'Euro / Yen', category: 'Forex', price: 171.50, change24h: 0.30, spread: 1.3, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'GBPJPY', name: 'Pound / Yen', category: 'Forex', price: 199.80, change24h: 0.40, spread: 1.5, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'EURGBP', name: 'Euro / Pound', category: 'Forex', price: 0.8450, change24h: -0.05, spread: 0.9, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'US30', name: 'Dow Jones Industrial', category: 'Indices', price: 42800.00, change24h: 0.65, spread: 3.0, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q4', digits: 1 }
];

export const INITIAL_SIGNALS: Record<string, Signal> = {
  XAUUSD: {
    id: 'sig-xau-1',
    symbol: 'XAUUSD',
    timeframe: 'M15',
    direction: 'BUY',
    engine: 'SMC',
    engineName: 'SMC ICT Alpha',
    entryPrice: 2650.50,
    stopLoss: 2642.00,
    tp1: 2659.00,
    tp2: 2668.00,
    tp3: 2682.00,
    quality: 'Q5',
    pipsSL: 85.0,
    pipsTP1: 85.0,
    pipsTP2: 175.0,
    pipsTP3: 315.0,
    suggestedLot: 0.50,
    rationale: 'SMC Mitigation: FVG Retest + Bullish Pinbar + Phá vỡ cấu trúc đỉnh phụ (BOS)',
    isHeadsUp: false,
    timestamp: 'Vừa kích hoạt',
    scoreBreakdown: SCORE_XAUUSD,
    verdict: 'MANH'
  },
  EURUSD: {
    id: 'sig-eur-1',
    symbol: 'EURUSD',
    timeframe: 'M15',
    direction: 'SELL',
    engine: 'TREND',
    engineName: 'Trend Ribbon Pro',
    entryPrice: 1.0850,
    stopLoss: 1.0880,
    tp1: 1.0820,
    tp2: 1.0790,
    tp3: 1.0740,
    quality: 'Q4',
    pipsSL: 30.0,
    pipsTP1: 30.0,
    pipsTP2: 60.0,
    pipsTP3: 110.0,
    suggestedLot: 1.20,
    rationale: 'Trend Pullback: Giá hồi về dải EMA Ribbon 21-50 và đóng nến từ chối giảm',
    isHeadsUp: false,
    timestamp: '15 phút trước',
    scoreBreakdown: SCORE_EURUSD,
    verdict: 'TRUNG_BINH'
  },
  BTCUSD: {
    id: 'sig-btc-1',
    symbol: 'BTCUSD',
    timeframe: 'H1',
    direction: 'BUY',
    engine: 'SMC',
    engineName: 'SMC ICT Alpha',
    entryPrice: 67200.00,
    stopLoss: 66400.00,
    tp1: 68400.00,
    tp2: 69800.00,
    tp3: 72000.00,
    quality: 'Q5',
    pipsSL: 800.0,
    pipsTP1: 1200.0,
    pipsTP2: 2600.0,
    pipsTP3: 4800.0,
    suggestedLot: 0.15,
    rationale: 'Liquidity Sweep: Quét đáy phiên Á + Phản ứng Order Block tăng trưởng H4',
    isHeadsUp: false,
    timestamp: '42 phút trước',
    scoreBreakdown: SCORE_BTCUSD,
    verdict: 'MANH'
  }
};

export const INITIAL_MARKET_CONTEXT: MarketContextState = {
  trendM15: 'BULL',
  trendH1: 'BULL',
  trendH4: 'BULL',
  trendD1: 'BULL',
  atr: 14.85,
  spread: 1.4,
  candleRemainingSec: 412,
  sessions: {
    sydney: false,
    tokyo: true,
    london: true,
    newYork: false
  },
  csm: [
    { currency: 'USD', score: 78 },
    { currency: 'EUR', score: 42 },
    { currency: 'GBP', score: 68 },
    { currency: 'JPY', score: 28 },
    { currency: 'AUD', score: 55 },
    { currency: 'CAD', score: 50 },
    { currency: 'CHF', score: 45 },
    { currency: 'NZD', score: 38 }
  ]
};

export const INITIAL_ACCOUNT: AccountState = {
  balance: 100000.00,
  equity: 101420.50,
  dailyStartingEquity: 100000.00,
  dailyDrawdownPct: 0.85,
  maxDailyLossPct: 4.0,
  isPropFirmLocked: false,
  leverage: 100,
  riskPct: 1.0
};

export const INITIAL_NEWS: NewsEvent[] = [
  { id: 'n1', time: '19:30', currency: 'USD', impact: 'HIGH', title: 'US Core CPI Inflation m/m', forecast: '0.3%', previous: '0.3%', inWindow: false },
  { id: 'n2', time: '21:00', currency: 'USD', impact: 'HIGH', title: 'FOMC Member Williams Speech', forecast: '-', previous: '-', inWindow: false },
  { id: 'n3', time: '15:00', currency: 'EUR', impact: 'MED', title: 'ECB Economic Bulletin', forecast: '-', previous: '-', inWindow: false },
  { id: 'n4', time: '13:00', currency: 'GBP', impact: 'MED', title: 'UK GDP Monthly Estimate', forecast: '0.2%', previous: '0.1%', inWindow: false },
  { id: 'n5', time: '08:30', currency: 'AUD', impact: 'HIGH', title: 'RBA Interest Rate Decision', forecast: '4.35%', previous: '4.35%', actual: '4.35%', inWindow: false }
];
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
  sourceName: string;    // 'Gold-API', 'Kraken', 'ER-API', 'Mô phỏng'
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
  category: 'Forex' | 'Metals' | 'Crypto' | 'Indices';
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

### web/src/lib/marketData.ts
```
import { Quote } from '../types';

/**
 * Tầng dữ liệu thị trường THẬT — toàn bộ nguồn free, không cần API key.
 * - XAUUSD: Gold-API (realtime, CORS *)
 * - Forex: Open ER-API (tỷ giá thật, cập nhật hằng ngày)
 * - BTCUSD/ETHUSD: Kraken public ticker + OHLC (CORS ok)
 * - US30: không có nguồn keyless → SIM (ghi rõ badge)
 * Mọi fetch đều có timeout + fallback, không bao giờ làm sập app.
 */

const TIMEOUT_MS = 12000;

async function fetchJson(url: string): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

const now = () => Date.now();

/* ---------- Theo dõi sức khỏe nguồn (phục vụ kiểm chứng) ---------- */

export interface SourceHealth {
  id: string;
  name: string;
  endpoint: string;
  serves: string;
  interval: string;
  lastOk: boolean | null; // null = chưa thử lần nào
  lastAt: number;
  latencyMs: number | null;
  error: string | null;
}

const healthMap = new Map<string, SourceHealth>();

function initSource(id: string, name: string, endpoint: string, serves: string, interval: string) {
  if (!healthMap.has(id)) {
    healthMap.set(id, { id, name, endpoint, serves, interval, lastOk: null, lastAt: 0, latencyMs: null, error: null });
  }
}

function markHealth(id: string, ok: boolean, latencyMs: number | null, error: string | null = null) {
  const h = healthMap.get(id);
  if (!h) return;
  h.lastOk = ok;
  h.lastAt = now();
  h.latencyMs = latencyMs;
  h.error = error;
}

export function getSourcesHealth(): SourceHealth[] {
  return [...healthMap.values()];
}

export const SOURCE_DEFS = [
  { id: 'gold', name: 'Gold-API', endpoint: 'https://api.gold-api.com/price/XAU', serves: 'XAUUSD realtime', interval: '60 giây' },
  { id: 'kraken', name: 'Kraken', endpoint: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD', serves: 'BTCUSD, ETHUSD realtime + lịch sử OHLC', interval: '60 giây' },
  { id: 'erapi', name: 'ER-API', endpoint: 'https://open.er-api.com/v6/latest/USD', serves: 'EURUSD, GBPUSD, USDJPY, AUDUSD (tỷ giá ngày)', interval: '10 phút' },
  { id: 'sim', name: 'Mô phỏng nội bộ', endpoint: '—', serves: 'US30 (không có nguồn keyless)', interval: '1 giây' },
] as const;

SOURCE_DEFS.forEach((d) => initSource(d.id, d.name, d.endpoint, d.serves, d.interval));

/** Vàng realtime */
export async function fetchGoldQuote(): Promise<Quote | null> {
  const t0 = now();
  try {
    const d = await fetchJson('https://api.gold-api.com/price/XAU');
    if (!d || typeof d.price !== 'number') throw new Error('bad payload');
    markHealth('gold', true, now() - t0);
    return {
      symbol: 'XAUUSD',
      price: Number(d.price.toFixed(2)),
      change24h: 0, // tính từ lịch sử poll ở tầng hook
      source: 'LIVE',
      sourceName: 'Gold-API',
      updatedAt: now(),
    };
  } catch (e) {
    markHealth('gold', false, null, e instanceof Error ? e.message : 'fetch failed');
    return null;
  }
}

/** Forex từ ER-API (base USD) → suy ra các cặp */
export async function fetchForexQuotes(): Promise<Quote[]> {
  const t0 = now();
  try {
    const d = await fetchJson('https://open.er-api.com/v6/latest/USD');
    const r = d?.rates;
    if (!r) throw new Error('bad payload');
    markHealth('erapi', true, now() - t0);
    const q = (symbol: string, price: number): Quote => ({
      symbol,
      price,
      change24h: 0,
      source: 'DAILY',
      sourceName: 'ER-API',
      updatedAt: now(),
    });
    const jpy = (s: string) => s.endsWith('JPY');
    return [
      q('EURUSD', 1 / r.EUR),
      q('GBPUSD', 1 / r.GBP),
      q('USDJPY', r.JPY),
      q('AUDUSD', 1 / r.AUD),
      q('NZDUSD', 1 / r.NZD),
      q('USDCAD', r.CAD),
      q('USDCHF', r.CHF),
      q('EURJPY', r.JPY / r.EUR),
      q('GBPJPY', r.JPY / r.GBP),
      q('EURGBP', r.GBP / r.EUR),
    ].map((x) => ({ ...x, price: Number(x.price.toFixed(jpy(x.symbol) ? 3 : 5)) }));
  } catch (e) {
    markHealth('erapi', false, null, e instanceof Error ? e.message : 'fetch failed');
    return [];
  }
}

/** Crypto realtime từ Kraken ticker (có % 24h từ giá mở cửa) */
export async function fetchCryptoQuotes(): Promise<Quote[]> {
  const t0 = now();
  try {
    const d = await fetchJson('https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD');
    const res = d?.result;
    if (!res) throw new Error('bad payload');
    markHealth('kraken', true, now() - t0);
    const map: Record<string, string> = { XXBTZUSD: 'BTCUSD', XETHZUSD: 'ETHUSD' };
    const out: Quote[] = [];
    for (const [k, symbol] of Object.entries(map)) {
      const t = res[k];
      if (!t) continue;
      const last = Number(t.c[0]);
      const open = Number(t.o);
      const chg = open > 0 ? Number((((last - open) / open) * 100).toFixed(2)) : 0;
      out.push({
        symbol,
        price: Number(last.toFixed(2)),
        change24h: chg,
        source: 'LIVE',
        sourceName: 'Kraken',
        updatedAt: now(),
      });
    }
    return out;
  } catch (e) {
    markHealth('kraken', false, null, e instanceof Error ? e.message : 'fetch failed');
    return [];
  }
}

/** Lịch sử nến Kraken để seed engine ngay lập tức (BTC/ETH) */
export async function fetchKrakenHistory(krakenPair: string, intervalMin = 60): Promise<number[]> {
  try {
    const d = await fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${krakenPair}&interval=${intervalMin}`);
    const key = Object.keys(d?.result || {}).find((k) => k !== 'last');
    const candles = key ? d.result[key] : [];
    // close price = index 4
    return candles.map((c: any[]) => Number(c[4])).filter((n: number) => n > 0);
  } catch {
    return [];
  }
}

/** Gom tất cả nguồn — trả về map symbol → Quote */
export async function fetchAllQuotes(): Promise<Record<string, Quote>> {
  const [gold, forex, crypto] = await Promise.all([
    fetchGoldQuote(),
    fetchForexQuotes(),
    fetchCryptoQuotes(),
  ]);
  const map: Record<string, Quote> = {};
  if (gold) map[gold.symbol] = gold;
  for (const q of forex || []) map[q.symbol] = q;
  for (const q of crypto || []) map[q.symbol] = q;
  // Nguồn mô phỏng nội bộ luôn "khỏe"
  markHealth('sim', true, 0);
  return map;
}

/** Kiểm tra lại một nguồn theo yêu cầu người dùng (nút "Kiểm tra") */
export async function testSource(id: string): Promise<boolean> {
  if (id === 'gold') return (await fetchGoldQuote()) !== null;
  if (id === 'kraken') return (await fetchCryptoQuotes()).length > 0;
  if (id === 'erapi') return (await fetchForexQuotes()).length > 0;
  if (id === 'sim') {
    markHealth('sim', true, 0);
    return true;
  }
  return false;
}
```

### web/src/lib/account.ts
```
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

const FOREX = new Set(['EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'NZDUSD', 'USDCAD', 'USDCHF', 'EURJPY', 'GBPJPY', 'EURGBP']);

export function isForexSymbol(symbol: string): boolean {
  return FOREX.has(symbol);
}

/** $/pip cho 1 lot — khớp công thức floating pnl trong App */
export function usdPerPipPerLot(symbol: string, price?: number): number {
  if (symbol.includes('JPY')) return price && price > 0 ? 1000 / price : 6.3; // ~1000/158
  if (isForexSymbol(symbol)) return 10;
  if (symbol === 'XAUUSD') return 10; // vàng: 1 pip (0.1 $/oz) × 100 oz = $10/lot
  return 0.1; // crypto/US30: 1 pip (0.1 giá) = $0.10/lot
}

/** XAUUSD đặc biệt: 1 lot = 100 oz → $/pip = $10 (pip 0.1 = $1/oz × 100) */
export function pipSizeOf(symbol: string): number {
  if (symbol.includes('JPY')) return 0.01;
  return isForexSymbol(symbol) ? 0.0001 : 0.1;
}

/** P&L $ của một bản ghi sổ — tính lại từ giá để khớp công thức floating */
export function entryPnlUsd(e: JournalEntry): number {
  const diff = e.direction === 'BUY' ? e.exitPrice - e.entryPrice : e.entryPrice - e.exitPrice;
  const pips = diff / pipSizeOf(e.symbol);
  // XAUUSD: P&L = diff($/oz) × 100 oz × lot
  if (e.symbol === 'XAUUSD') return Number((diff * 100 * e.lot).toFixed(2));
  return Number((pips * e.lot * usdPerPipPerLot(e.symbol, e.exitPrice)).toFixed(2));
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
    forexSpreadPips: 1.2,
    commissionPerLotRt: 0,
    xauSwapLongPerLotNight: -12,
    xauSwapShortPerLotNight: 0,
  },
  raw: {
    xauSpreadUsdPerOz: 0.16,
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
  } catch {
    /* bỏ qua */
  }
}

/**
 * Chi phí khứ hồi (spread + commission) của một lệnh, USD.
 * Crypto/US30: 0 — US30 đang là giá SIM, crypto là paper; khi có nguồn
 * thật thì bổ sung hằng số tại đây.
 */
export function feeRoundTripUsd(symbol: string, lot: number, preset: FeePreset = loadFeePreset()): number {
  const m = FEE_MODELS[preset];
  let spread = 0;
  if (symbol === 'XAUUSD') spread = m.xauSpreadUsdPerOz * 100 * lot;
  else if (isForexSymbol(symbol)) spread = m.forexSpreadPips * lot * usdPerPipPerLot(symbol);
  const commission = isForexSymbol(symbol) || symbol === 'XAUUSD' ? m.commissionPerLotRt * lot : 0;
  return Number((spread + commission).toFixed(2));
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
export function entryPnlNetUsd(e: JournalEntry, preset: FeePreset = loadFeePreset()): number {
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
  } catch {
    /* bỏ qua */
  }
}

export function fmtUsd(v: number): string {
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
```

### web/src/lib/positions.ts
```
/**
 * positions.ts — Lưu/tải vị thế đang mở xuống localStorage.
 * F5 lại trang không mất lệnh: giá/pnl tính lại ở tick tiếp theo,
 * cấu hình auto-close (TP/SL/time-stop) được giữ nguyên nên bot vẫn làm việc.
 */
import { Position, AutoCloseConfig } from '../types';

export const POSITIONS_KEY = 'nexuspilot-positions-v1';

export const DEFAULT_AUTO_CLOSE: AutoCloseConfig = {
  mode: 'AUTO',
  tp: true,
  sl: true,
  timeStopMin: null,
  tpUsd: null,
  slUsd: null,
};

/** Đọc vị thế đã lưu — lọc bản ghi hỏng, reset giá trị live về mặc định an toàn */
export function loadPositions(): Position[] {
  try {
    const raw = localStorage.getItem(POSITIONS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((p) => p && typeof p.id === 'string' && typeof p.symbol === 'string' && p.entryPrice > 0 && p.lot > 0)
      .map((p) => ({
        ...p,
        currentPrice: p.entryPrice, // tính lại ở tick giá tiếp theo
        pnl: 0,
        pips: 0,
        openedAt: typeof p.openedAt === 'number' ? p.openedAt : Date.now(),
        autoClose: p.autoClose && typeof p.autoClose === 'object'
          ? { ...DEFAULT_AUTO_CLOSE, ...p.autoClose }
          : { ...DEFAULT_AUTO_CLOSE },
      })) as Position[];
  } catch {
    return [];
  }
}

/** Lưu vị thế đang mở */
export function savePositions(positions: Position[]): void {
  try {
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
  } catch {
    /* bộ nhớ đầy hoặc bị chặn — bỏ qua im lặng */
  }
}

/** Xóa vị thế đã lưu */
export function clearPositions(): void {
  try {
    localStorage.removeItem(POSITIONS_KEY);
  } catch {
    /* noop */
  }
}

/** Đòn bẩy mặc định của app (hiển thị 1:100 ở panel tài khoản) */
export const LEVERAGE = 100;

/**
 * Tính $ ĐẦU TƯ (margin) cho 1 vị thế.
 * - Forex: 1 lot = 100.000 đơn vị → margin = lot × 100.000 × giá / 100
 * - Vàng (XAUUSD): 1 lot = 100 oz → margin = lot × 100 × giá / 100 = lot × giá
 * - Crypto (BTCUSD): 1 lot = 1 coin → margin = lot × giá / 100
 */
export function positionMargin(p: Pick<Position, 'symbol' | 'lot' | 'entryPrice'>): number {
  const { symbol, lot, entryPrice } = p;
  if (symbol === 'XAUUSD') return (lot * 100 * entryPrice) / LEVERAGE; // 1 lot = 100 oz
  if (symbol === 'BTCUSD' || symbol === 'ETHUSD') return (lot * entryPrice) / LEVERAGE; // 1 lot = 1 coin
  if (symbol === 'US30') return (lot * entryPrice) / LEVERAGE; // indices: 1 lot ≈ $1/point
  // Forex: USD là đồng yết giá (EURUSD, GBPUSD...) → nhân giá; USD là đồng cơ sở (USDJPY) → không nhân giá
  if (symbol.startsWith('USD')) return (lot * 100000) / LEVERAGE;
  return (lot * 100000 * entryPrice) / LEVERAGE;
}

/** $ THỰC CÓ = margin + pnl */
export function positionEquity(p: Position): number {
  return positionMargin(p) + p.pnl;
}
```

### web/src/lib/quoteGuard.ts
```
/**
 * quoteGuard.ts — Lưới lọc "tick ảo" (bad-tick guard).
 * Vấn đề thật (10/10/2026): Gold-API thoáng trả giá stale 2652.4 thay vì 4195.6
 * (rớt 37% trong 1 poll) → P&L/Equity ảo +$462.96, suýt khiến bot auto-chốt TP nhầm.
 * Nguyên tắc: mọi quote đều qua đây trước khi vào giá/heatmap/engine.
 * - Nhảy quá ngưỡng theo loại tài sản → TỪ CHỐI, giữ giá cũ, không ghi history.
 * - 3 poll liên tiếp đồng thuận mức giá mới (±0.5%) → chấp nhận (gap thật, vd mở cửa cuối tuần).
 * - Không bao giờ tự "sửa" giá — chỉ chấp nhận hoặc từ chối.
 */

/** Ngưỡng nhảy tối đa cho 1 poll (60s) — biến động thật trong 60s không bao giờ vượt */
const MAX_JUMP: Record<string, number> = {
  Forex: 0.02,   // 2%
  Metals: 0.02,  // 2%
  Indices: 0.03, // 3%
  Crypto: 0.06, // 6%
};
/** Số poll liên tiếp đồng thuận để chấp nhận gap thật */
const CONFIRM_NEEDED = 3;
/** Dung sai đồng thuận giữa các poll */
const CONFIRM_TOL = 0.005;

function categoryOf(symbol: string): string {
  if (symbol === 'XAUUSD') return 'Metals';
  if (symbol === 'BTCUSD' || symbol === 'ETHUSD') return 'Crypto';
  if (symbol === 'US30') return 'Indices';
  return 'Forex';
}

interface Pending { price: number; count: number }
const pending = new Map<string, Pending>();

export interface RejectedTick { sym: string; old: number; bad: number; at: number; jumpPct: number }
const rejectedLog: RejectedTick[] = [];
let rejectedCount = 0;

export interface GuardResult {
  accept: boolean;
  /** Giá để dùng tiếp: giá mới nếu chấp nhận, giá cũ nếu từ chối */
  price: number;
  reason?: string;
}

export function guardQuote(symbol: string, newPrice: number, oldPrice: number): GuardResult {
  if (!(oldPrice > 0) || !(newPrice > 0) || !Number.isFinite(newPrice)) {
    return { accept: true, price: newPrice };
  }
  const maxJump = MAX_JUMP[categoryOf(symbol)] ?? 0.02;
  const jump = Math.abs(newPrice - oldPrice) / oldPrice;
  if (jump <= maxJump) {
    pending.delete(symbol);
    return { accept: true, price: newPrice };
  }
  // Vượt ngưỡng → cần xác nhận
  const p = pending.get(symbol);
  if (p && Math.abs(newPrice - p.price) / p.price < CONFIRM_TOL) {
    p.count += 1;
    if (p.count >= CONFIRM_NEEDED) {
      pending.delete(symbol);
      return { accept: true, price: newPrice, reason: `gap thật (${CONFIRM_NEEDED} poll xác nhận)` };
    }
    return { accept: false, price: oldPrice, reason: `chờ xác nhận gap (${p.count}/${CONFIRM_NEEDED})` };
  }
  pending.set(symbol, { price: newPrice, count: 1 });
  rejectedCount += 1;
  rejectedLog.push({ sym: symbol, old: oldPrice, bad: newPrice, at: Date.now(), jumpPct: jump * 100 });
  if (rejectedLog.length > 20) rejectedLog.shift();
  try {
    window.dispatchEvent(new CustomEvent('badtick', {
      detail: { sym: symbol, old: oldPrice, bad: newPrice, jumpPct: jump * 100 },
    }));
  } catch { /* noop */ }
  return { accept: false, price: oldPrice, reason: `nhảy ${ (jump * 100).toFixed(1)}% > ngưỡng ${(maxJump * 100).toFixed(0)}%` };
}

/** Thống kê cho panel chẩn đoán */
export function guardStats(): { rejected: number; log: RejectedTick[] } {
  return { rejected: rejectedCount, log: [...rejectedLog].reverse() };
}

/** Reset bộ đếm (khi user reset toàn bộ) */
export function resetGuardStats(): void {
  rejectedCount = 0;
  rejectedLog.length = 0;
  pending.clear();
}
```

### web/src/lib/priceHistory.ts
```
/**
 * priceHistory.ts — Lịch sử giá có timestamp (localStorage) để tự tính
 * heatmap đa khung (thay cho MyFxBook heat-map bị Cloudflare chặn).
 * - recordPrices: ghi nhận mỗi khi có quote thật (giới hạn 60s/mã).
 * - mtfChange/heatmap: % thay đổi giá so với 5m/15m/1h/4h/24h trước.
 */
const KEY = 'nexuspilot-pricehist-v1';
const MIN_GAP_MS = 60_000;          // tối đa 1 điểm/phút/mã
const KEEP_MS = 30 * 3600_000;      // giữ 30 giờ
const MAX_POINTS = 1500;            // trần an toàn/mã

interface Pt { t: number; p: number }
type Hist = Record<string, Pt[]>;

export const HEATMAP_SYMBOLS = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCAD', 'USDCHF', 'NZDUSD', 'EURJPY', 'GBPJPY'];
export const HEATMAP_TFS = [5, 15, 60, 240, 1440]; // phút
export const HEATMAP_TF_LABELS: Record<number, string> = { 5: '5m', 15: '15m', 60: '1h', 240: '4h', 1440: '24h' };

function read(): Hist {
  try {
    const raw = localStorage.getItem(KEY);
    const o = raw ? JSON.parse(raw) : {};
    return typeof o === 'object' && o ? o : {};
  } catch { return {}; }
}

function write(h: Hist) {
  try { localStorage.setItem(KEY, JSON.stringify(h)); } catch { /* bỏ qua */ }
}

/** Ghi giá mới — chỉ gọi khi có quote thật (dataSource !== OFFLINE). */
export function recordPrices(prices: Record<string, number>): void {
  if (!prices || Object.keys(prices).length === 0) return;
  const now = Date.now();
  const h = read();
  let changed = false;
  for (const [sym, price] of Object.entries(prices)) {
    if (!Number.isFinite(price) || price <= 0) continue;
    const arr = h[sym] || [];
    const last = arr[arr.length - 1];
    if (last && now - last.t < MIN_GAP_MS) continue; // chưa đủ 60s
    // KHÔNG skip khi giá đứng yên: 0.00% cũng là dữ liệu hợp lệ cho heatmap.
    // (Nguồn daily như ER-API nếu skip giá không đổi thì forex mãi chỉ có 1 điểm.)
    arr.push({ t: now, p: price });
    // Cắt cũ hơn 30h + trần số điểm
    const cutoff = now - KEEP_MS;
    while (arr.length > 0 && arr[0].t < cutoff) arr.shift();
    while (arr.length > MAX_POINTS) arr.shift();
    h[sym] = arr;
    changed = true;
  }
  if (changed) write(h);
}

/** Số điểm giá đã ghi cho từng mã — để kiểm chứng việc thu thập có chạy. */
export function pointCounts(): Record<string, number> {
  const h = read();
  const out: Record<string, number> = {};
  for (const s of HEATMAP_SYMBOLS) out[s] = h[s]?.length ?? 0;
  return out;
}

/** Dung lượng kho giá (byte, ước tính) */
export function priceHistorySize(): number {
  try { return (localStorage.getItem(KEY) || '').length * 2; } catch { return 0; }
}

/** Merge điểm giá có timestamp (từ nến TwelveData) vào kho — dedupe theo t. */
export function recordPricePoints(symbol: string, points: { t: number; p: number }[]): void {
  if (!points || points.length === 0) return;
  const h = read();
  const arr = h[symbol] || [];
  const seen = new Set(arr.map((x) => x.t));
  let changed = false;
  for (const pt of points) {
    if (!Number.isFinite(pt.p) || pt.p <= 0 || !Number.isFinite(pt.t) || pt.t <= 0) continue;
    if (seen.has(pt.t)) continue;
    arr.push({ t: pt.t, p: pt.p });
    seen.add(pt.t);
    changed = true;
  }
  if (!changed) return;
  arr.sort((a, b) => a.t - b.t);
  const now = Date.now();
  const cutoff = now - KEEP_MS;
  while (arr.length > 0 && arr[0].t < cutoff) arr.shift();
  while (arr.length > MAX_POINTS) arr.shift();
  h[symbol] = arr;
  write(h);
}

/** Lấy n giá đóng gần nhất của 1 mã (để seed engine warmup sau F5). */
export function seedCloses(symbol: string, n = 120): number[] {
  const arr = read()[symbol] || [];
  return arr.slice(-n).map((p) => p.p);
}

/** % thay đổi so với N phút trước — null khi thiếu dữ liệu (tolerance 50% khung). */
export function mtfChange(symbol: string, minutes: number): number | null {
  const arr = read()[symbol];
  if (!arr || arr.length < 2) return null;
  const now = Date.now();
  const target = now - minutes * 60_000;
  const tol = minutes * 60_000 * 0.5;
  // Điểm GẦN mốc target nhất (không phải điểm mới nhất trong cửa sổ)
  let ref: Pt | null = null;
  let bestDiff = Infinity;
  for (const pt of arr) {
    const d = Math.abs(pt.t - target);
    if (d < bestDiff) { bestDiff = d; ref = pt; }
  }
  if (!ref || bestDiff > tol) return null;
  const cur = arr[arr.length - 1];
  // Điểm hiện tại phải mới (trong 1/2 khung) — tránh so với giá cũ rích
  if (now - cur.t > tol) return null;
  if (ref.p <= 0) return null;
  return Number((((cur.p - ref.p) / ref.p) * 100).toFixed(2));
}

/** Heatmap đầy đủ: { SYM: { 5: %, 15: %, 60: %, 240: %, 1440: % } } */
export function heatmap(symbols: string[] = HEATMAP_SYMBOLS): Record<string, Record<number, number | null>> {
  const out: Record<string, Record<number, number | null>> = {};
  for (const s of symbols) {
    out[s] = {};
    for (const tf of HEATMAP_TFS) out[s][tf] = mtfChange(s, tf);
  }
  return out;
}

/** Giá mới nhất từng mã (điểm cuối của mỗi chuỗi). */
export function latestPrices(): Record<string, number> {
  const h = read();
  const out: Record<string, number> = {};
  for (const [sym, arr] of Object.entries(h)) {
    if (arr.length) out[sym] = arr[arr.length - 1].p;
  }
  return out;
}

/** Dòng tóm tắt cho prompt AI: "EURUSD: 5m +0.02%, 15m -0.05%..." */
export function heatmapSummary(symbols: string[] = HEATMAP_SYMBOLS): string {
  const hm = heatmap(symbols);
  return symbols.map((s) => {
    const parts = HEATMAP_TFS.map((tf) => {
      const v = hm[s][tf];
      return `${HEATMAP_TF_LABELS[tf]} ${v === null ? '—' : `${v >= 0 ? '+' : ''}${v}%`}`;
    });
    return `${s}: ${parts.join(', ')}`;
  }).join('\n');
}
```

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
import { currenciesForSymbol } from './symbolNews';

/**
 * Signal Engine chạy trên DỮ LIỆU THẬT:
 * - Lịch sử giá: seed từ Kraken OHLC (BTC/ETH) + tích lũy live poll (các mã còn lại)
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
  const spreadOk = asset.spread <= (asset.category === 'Crypto' ? 25 : 2.5);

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
  const pipSize = asset.symbol.includes('JPY') ? 0.01 : asset.category === 'Forex' ? 0.0001 : 0.1;
  const toPips = (d: number) => Number((Math.abs(d) / pipSize).toFixed(1));
  const r = (x: number) => Number(x.toFixed(asset.digits));

  // Lot theo % rủi ro trên số liệu thật
  const riskAmount = equity * (riskPct / 100);
  const pipValue = asset.category === 'Forex' ? 10 : 1;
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

### web/src/components/LeftDock.tsx
```
import React, { useState } from 'react';
import { AccountState, MarketContextState, Asset } from '../types';
import { ShieldCheck, ShieldAlert, Clock, Calculator, Send, AlertTriangle, X, Wallet } from 'lucide-react';
import { evalSessions } from '../lib/sessions';
import { CAPITAL_PRESETS, fmtUsd } from '../lib/account';

interface LeftDockProps {
  isOpen: boolean;
  onClose: () => void;
  account: AccountState;
  startBalance: number;
  onStartBalanceChange: (v: number) => void;
  marketContext: MarketContextState;
  selectedAsset: Asset;
  onCloseAllPositions: () => void;
  onTestTelegram: () => void;
  onUpdateRiskPct: (pct: number) => void;
}

export const LeftDock: React.FC<LeftDockProps> = ({
  isOpen,
  onClose,
  account,
  startBalance,
  onStartBalanceChange,
  marketContext,
  selectedAsset,
  onCloseAllPositions,
  onTestTelegram,
  onUpdateRiskPct
}) => {
  const [slPoints, setSlPoints] = useState<number>(85);
  const [customCapital, setCustomCapital] = useState<string>('');

  if (!isOpen) return null;

  // Calculate suggested lot
  const riskAmount = account.equity * (account.riskPct / 100);
  const pointValue = selectedAsset.category === 'Crypto' ? 1.0 : (selectedAsset.category === 'Metals' ? 1.0 : 10.0);
  const calculatedLot = Math.max(0.01, Number(((riskAmount / (slPoints * pointValue))).toFixed(2)));

  const timerMin = Math.floor(marketContext.candleRemainingSec / 60);
  const timerSec = marketContext.candleRemainingSec % 60;

  return (
    <aside className="w-80 bg-[#111625] border-r border-[#1e2b48] h-[calc(100vh-57px)] overflow-y-auto p-4 flex flex-col gap-4 z-40 transition-all duration-300 shadow-2xl">
      {/* Dock Title */}
      <div className="flex items-center justify-between pb-2 border-b border-[#1e2b48]">
        <div className="flex items-center gap-2">
          <span className="text-sky-400 font-bold text-sm">⚡ NEXUS DOCK</span>
          <span className="text-[10px] text-slate-400 font-mono">Phím K</span>
        </div>
        <button
          onClick={onClose}
          className="text-slate-400 hover:text-white p-1 rounded hover:bg-[#17223b]"
        >
          <X size={16} />
        </button>
      </div>

      {/* 1. Account & Prop Firm Guard */}
      <div className="glass-panel p-3.5 space-y-2.5">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>TÀI KHOẢN & VỐN</span>
          <span className="font-mono text-sky-400">1:{account.leverage}</span>
        </div>

        <div className="grid grid-cols-2 gap-2 text-xs">
          <div className="bg-[#0b0f19] p-2 rounded border border-[#1e2b48]">
            <div className="text-[10px] text-slate-400">Balance</div>
            <div className="font-mono font-bold text-slate-200">${account.balance.toLocaleString('en-US', { minimumFractionDigits: 2 })}</div>
          </div>
          <div className="bg-[#0b0f19] p-2 rounded border border-[#1e2b48]">
            <div className="text-[10px] text-slate-400">Equity</div>
            <div className="font-mono font-bold text-emerald-400">${account.equity.toLocaleString('en-US', { minimumFractionDigits: 2 })}</div>
          </div>
        </div>

        {/* Vốn ảo — chọn số vốn ban đầu */}
        <div className="bg-[#0b0f19] p-2.5 rounded border border-[#1e2b48] space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-semibold text-slate-300">
              <Wallet size={13} className="text-amber-400" />
              VỐN ẢO (PAPER)
            </span>
            <span className="text-[10px] font-mono text-slate-400">đang: {fmtUsd(startBalance)}</span>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {CAPITAL_PRESETS.map((p) => (
              <button
                key={p}
                onClick={() => onStartBalanceChange(p)}
                className={`py-1.5 rounded-lg text-[11px] font-mono font-bold border transition-all ${
                  startBalance === p
                    ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
                    : 'bg-[#17223b] border-[#243356] text-slate-400 hover:text-slate-200'
                }`}
              >
                {p >= 1000 ? `$${p / 1000}K` : `$${p}`}
              </button>
            ))}
          </div>
          <div className="flex gap-1.5">
            <input
              type="number"
              min={1}
              placeholder="Số vốn khác ($)"
              value={customCapital}
              onChange={(e) => setCustomCapital(e.target.value)}
              className="flex-1 min-w-0 bg-[#17223b] border border-[#243356] rounded-lg px-2 py-1.5 text-[11px] font-mono text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-amber-500/60"
            />
            <button
              onClick={() => {
                const v = Number(customCapital);
                if (v > 0) {
                  onStartBalanceChange(v);
                  setCustomCapital('');
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/50 text-amber-300 text-[11px] font-bold hover:bg-amber-500/30"
            >
              ĐẶT
            </button>
          </div>
          <div className="text-[10px] text-slate-500">
            Balance = vốn ảo + P&L đã thực hiện từ sổ · Equity = Balance + P&L thả nổi
          </div>
        </div>

        {/* Prop Firm Drawdown Meter */}
        <div className="bg-[#0b0f19] p-2.5 rounded border border-[#1e2b48] space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="flex items-center gap-1.5 font-semibold text-slate-300">
              {account.isPropFirmLocked ? (
                <ShieldAlert size={14} className="text-rose-500" />
              ) : (
                <ShieldCheck size={14} className="text-emerald-400" />
              )}
              PROP FIRM GUARD
            </span>
            <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded font-bold ${
              account.isPropFirmLocked ? 'bg-rose-950 text-rose-400' : 'bg-emerald-950 text-emerald-400'
            }`}>
              {account.isPropFirmLocked ? 'LOCKED' : 'SAFE'}
            </span>
          </div>

          <div className="w-full bg-[#17223b] h-2 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-500 ${
                account.dailyDrawdownPct > 3.0 ? 'bg-rose-500' : (account.dailyDrawdownPct > 2.0 ? 'bg-amber-500' : 'bg-emerald-400')
              }`}
              style={{ width: `${Math.min(100, (account.dailyDrawdownPct / account.maxDailyLossPct) * 100)}%` }}
            ></div>
          </div>
          <div className="flex justify-between text-[10px] font-mono text-slate-400">
            <span>DD hôm nay: {account.dailyDrawdownPct}%</span>
            <span>Giới hạn: {account.maxDailyLossPct}%</span>
          </div>
        </div>
      </div>

      {/* 2. Sessions & Candle Timer — trạng thái thật theo múi giờ sàn */}
      <div className="glass-panel p-3.5 space-y-2.5">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span className="flex items-center gap-1">
            <Clock size={13} />
            PHIÊN GIAO DỊCH
          </span>
          <span className="text-[10px] font-mono text-sky-400">giờ sàn thật</span>
        </div>

        <div className="grid grid-cols-2 gap-2 text-xs font-mono">
          {evalSessions(new Date()).map((s) => (
            <div
              key={s.id}
              className={`p-1.5 rounded text-center border ${
                s.isOpen
                  ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300 font-bold'
                  : 'bg-[#0b0f19] border-[#1e2b48] text-slate-400'
              }`}
              title={`${s.label} ${s.time} — ${s.nextLabel} ${Math.floor(s.minsToNext / 60)}h${String(Math.floor(s.minsToNext % 60)).padStart(2, '0')}p`}
            >
              {s.label.toUpperCase()} {s.isOpen ? '●' : '○'}
            </div>
          ))}
        </div>

        <div className="flex items-center justify-between bg-[#0b0f19] p-2 rounded border border-[#1e2b48] text-xs">
          <span className="text-slate-400">Đóng nến hiện tại:</span>
          <span className="font-mono font-bold text-sky-400 text-sm">
            {String(timerMin).padStart(2, '0')}:{String(timerSec).padStart(2, '0')}
          </span>
        </div>
      </div>

      {/* 3. MTF Trend Matrix — dữ liệu thật từ engine */}
      <div className="glass-panel p-3.5 space-y-2">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span>XU HƯỚNG ĐA KHUNG (MTF)</span>
          <span className="text-[10px] font-mono text-sky-400">#{selectedAsset.symbol}</span>
        </div>
        {(() => {
          const sig = selectedAsset.signalDir;
          const m15 = sig === 'BUY' ? 'BULL' : sig === 'SELL' ? 'BEAR' : 'FLAT';
          const h1 = selectedAsset.trendH1;
          const h4 = selectedAsset.change24h > 0.3 ? 'BULL' : selectedAsset.change24h < -0.3 ? 'BEAR' : 'FLAT';
          const d1 = selectedAsset.change24h > 0 ? 'BULL' : selectedAsset.change24h < 0 ? 'BEAR' : 'FLAT';
          const cell = (tf: string, t: string) => {
            const cls = t === 'BULL' ? 'text-emerald-400' : t === 'BEAR' ? 'text-rose-400' : 'text-slate-500';
            const arrow = t === 'BULL' ? '▲' : t === 'BEAR' ? '▼' : '●';
            return (
              <div className="bg-[#0b0f19] p-1.5 rounded border border-[#1e2b48]">
                <div className="text-[10px] text-slate-400 font-normal">{tf}</div>
                <div className={cls}>{arrow} {t}</div>
              </div>
            );
          };
          return (
            <div className="grid grid-cols-4 gap-1.5 text-center text-xs font-mono font-bold">
              {cell('M15', m15)}
              {cell('H1', h1)}
              {cell('H4', h4)}
              {cell('D1', d1)}
            </div>
          );
        })()}
        <div className="text-[10px] text-slate-500">M15/H1 từ engine · H4/D1 từ biến động 24h thật</div>
      </div>

      {/* 4. Risk & Lot Calculator (CALC) */}
      <div className="glass-panel p-3.5 space-y-3">
        <div className="flex items-center justify-between text-xs text-slate-400">
          <span className="flex items-center gap-1.5">
            <Calculator size={13} />
            MÁY TÍNH LOT (CALC)
          </span>
          <span className="font-mono text-emerald-400 font-bold">{calculatedLot} Lot</span>
        </div>

        <div className="space-y-1">
          <div className="flex justify-between text-[11px] text-slate-300">
            <span>Rủi ro vốn:</span>
            <span className="font-mono font-bold text-sky-400">{account.riskPct}% (${riskAmount.toFixed(0)})</span>
          </div>
          <input
            type="range"
            min="0.5"
            max="3.0"
            step="0.5"
            value={account.riskPct}
            onChange={(e) => onUpdateRiskPct(Number(e.target.value))}
            className="w-full accent-sky-400 cursor-pointer"
          />
        </div>

        <div className="flex items-center justify-between text-xs bg-[#0b0f19] p-2 rounded border border-[#1e2b48]">
          <span className="text-slate-400">Khoảng SL (Pips):</span>
          <input
            type="number"
            value={slPoints}
            onChange={(e) => setSlPoints(Math.max(10, Number(e.target.value)))}
            className="w-16 bg-[#17223b] text-right font-mono text-slate-200 px-1.5 py-0.5 rounded border border-[#243356] text-xs focus:outline-none focus:border-sky-500"
          />
        </div>
      </div>

      {/* 5. Telegram Bot Tester */}
      <div className="glass-panel p-3.5 space-y-2.5">
        <div className="text-xs text-slate-400">CẢNH BÁO TELEGRAM</div>
        <button
          onClick={onTestTelegram}
          className="w-full py-2 px-3 rounded-lg bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 border border-sky-500/30 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
        >
          <Send size={13} />
          BẤM TEST TELEGRAM
        </button>
      </div>

      {/* 6. Emergency Close All */}
      <div className="mt-auto pt-2">
        <button
          onClick={onCloseAllPositions}
          className="w-full py-2.5 px-3 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-400 border border-rose-500/40 text-xs font-bold flex items-center justify-center gap-2 transition-all hover:shadow-lg hover:shadow-rose-950"
        >
          <AlertTriangle size={15} />
          ĐÓNG TOÀN BỘ LỆNH (CLOSE ALL)
        </button>
      </div>
    </aside>
  );
};
```

### api/_supa.js
```
/**
 * api/_supa.js — Helper dùng chung cho API positions (nấc 2: Naive auto-operation).
 * File bắt đầu bằng _ nên Vercel KHÔNG route trực tiếp.
 *
 * Env cần (Vercel): SUPABASE_URL, SUPABASE_SERVICE_KEY, NAIVE_AGENT_KEY
 * Thiếu SUPABASE_* → mọi endpoint positions trả 503 "chưa cấu hình" (app chạy local-only).
 *
 * Công thức P&L/margin/pip là MIRROR của src/lib/account.ts + src/lib/positions.ts
 * (đã audit 27/27 pass ngày 13/10). Sửa công thức ở lib thì đồng bộ file này.
 */

export function env() {
  return {
    url: process.env.SUPABASE_URL || '',
    key: process.env.SUPABASE_SERVICE_KEY || '',
    agentKey: process.env.NAIVE_AGENT_KEY || '',
  };
}

export function configured() {
  const { url, key } = env();
  return !!(url && key);
}

export function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

/** Kiểm tra Bearer key của agent. Browser (created_by=browser) không cần key. */
export function agentAuth(req) {
  const { agentKey } = env();
  if (!agentKey) return false;
  const h = req.headers.authorization || '';
  return h === `Bearer ${agentKey}`;
}

async function rest(path, { method = 'GET', body, params } = {}) {
  const { url, key } = env();
  const qs = params ? '?' + new URLSearchParams(params).toString() : '';
  const r = await fetch(`${url}/rest/v1${path}${qs}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text().catch(() => '');
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* noop */ }
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${String(text).slice(0, 200)}`);
  return data;
}

export const q = (path, params) => rest(path, { method: 'GET', params });
export const ins = (path, body) => rest(path, { method: 'POST', body });
export const upd = (path, body, params) => rest(path, { method: 'PATCH', body, params });

// ── Công thức (mirror src/lib/account.ts, src/lib/positions.ts) ──
const LEVERAGE = 100;
const FOREX = ['EURUSD','GBPUSD','USDJPY','AUDUSD','NZDUSD','USDCAD','USDCHF','EURJPY','GBPJPY','EURGBP'];
// Mô hình phí Wave 1 (11/12/2026): server không có localStorage preset nên
// dùng hằng số Standard STP — khớp FEE_MODELS.standard trong account.ts.
// XAUUSD spread ≈ $0.41/oz (số đo công khai Vantage 10/11–09/12/2026),
// forex spread 1.2 pip, commission 0. Swap chưa tính phía server (thiếu
// mốc mở/đóng trong payload) — client là nơi ghi sổ NET đầy đủ.
const FEE = { xauSpreadUsdPerOz: 0.41, forexSpreadPips: 1.2, commissionPerLotRt: 0 };
export function feeRoundTripUsd(symbol, lot) {
  let spread = 0;
  if (symbol === 'XAUUSD') spread = FEE.xauSpreadUsdPerOz * 100 * lot;
  else if (FOREX.includes(symbol)) spread = FEE.forexSpreadPips * lot * usdPerPipPerLot(symbol);
  const commission = FOREX.includes(symbol) || symbol === 'XAUUSD' ? FEE.commissionPerLotRt * lot : 0;
  return Number((spread + commission).toFixed(2));
}
export function pipSizeOf(symbol) {
  if (symbol.includes('JPY')) return 0.01;
  if (FOREX.includes(symbol)) return 0.0001;
  return 0.1;
}
export function usdPerPipPerLot(symbol, price) {
  if (symbol.includes('JPY')) return price && price > 0 ? 1000 / price : 6.3;
  if (FOREX.includes(symbol)) return 10;
  return 0.1;
}
/** P&L NET (gross − phí khứ hồi) — mirror entryPnlNetUsd phía client. */
export function pnlUsd({ symbol, direction, lot, entryPrice, exitPrice }) {
  const diff = direction === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
  const gross = symbol === 'XAUUSD'
    ? diff * 100 * lot
    : (diff / pipSizeOf(symbol)) * lot * usdPerPipPerLot(symbol, exitPrice);
  return Number((gross - feeRoundTripUsd(symbol, lot)).toFixed(2));
}
export function marginOf({ symbol, lot, entryPrice }) {
  if (symbol === 'XAUUSD') return (lot * 100 * entryPrice) / LEVERAGE;
  if (symbol === 'BTCUSD' || symbol === 'ETHUSD') return (lot * entryPrice) / LEVERAGE;
  if (symbol === 'US30') return (lot * entryPrice) / LEVERAGE;
  if (symbol.startsWith('USD')) return (lot * 100000) / LEVERAGE;
  return (lot * 100000 * entryPrice) / LEVERAGE;
}

export function logAction({ agent, action, position_id, params, result }) {
  return ins('/agent_actions', [{ agent, action, position_id: position_id || null, params: params || null, result: String(result || '').slice(0, 500) }]).catch(() => null);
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
import { configured, cors, agentAuth, q, ins, marginOf, logAction } from '../../api/_supa.js';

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
