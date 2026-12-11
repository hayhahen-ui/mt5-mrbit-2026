# BRIEF GPT CODE — Wave E evidence + HELP preset phí + dọn mock

Chào GPT, Muse gửi brief Wave E (cuối plan V2). Relay: ML AI soi (4 điểm
phải sửa, đã gộp) → GPT code, chỉ trả unified diff .patch + SHA-256 file
đích + số test chạy thật, KHÔNG push/merge → Muse kiểm chứng clone sạch
→ user merge. Chỉ báo số chạy thật. Trả lời tiếng Việt.

Repo `hayhahen-ui/mt5-mrbit-2026`, base main `b3c1618`, baseline 153/153
(12 file). 2 cây src/ + web/src/ sửa y hệt.

## Spec chốt

### E1. EVIDENCE.md (mới, gốc repo)
Bảng 6 wave, cột: Wave | Thời điểm VN | Commit code | PR# | Lệnh test +
số file | Pass | Hash build local | Hash live | Cách xác minh hash live |
Người kiểm chứng | Not verified.
Dữ liệu thật (Muse + ML AI chạy lại khớp):
- Wave 1: 11/12 ~14:25, commit d7a4054, PR #12, 6 file, 103/103,
  build local BB9EgXTz, live BLCGTfx0.
- Wave A: 11/12 14:49, 28aca7e, PR #16, 7 file, 113/113, local CSCFctIp,
  live DRbVMBNq.
- Wave B: 11/12 15:12, ecadc5e, PR #18, 8 file, 125/125, local 8HEUrilF,
  live DFzzSjlk.
- Wave C: 11/12 15:48, d755669 (merge e2520a0 PR #21 data), 11 file,
  137/137, local BzzR5rrC, live FdrAckyW.
- Wave D: 11/12 16:03, 264da71 trong PR #23 — code GPT + kiểm chứng
  Muse cùng một PR, không có PR code riêng, ghi đúng như vậy. 12 file,
  153/153, local BF7M1pR_, live DLBt1KF8.
- Wave E: để trống pass/hash, ghi "chờ kiểm chứng sau merge".
Ghi rõ: hash bundle phụ thuộc môi trường build (Render npm install,
không npm ci) nên hash live chỉ là nhãn artifact, xác minh bằng Render
Deploy list + curl bundle chứa chuỗi đặc trưng của wave; bằng chứng code
đúng là test chạy lại trên commit. Phần chữ GPT các wave trước báo số
test bịa — chỉ số Muse/ML AI chạy lại mới vào ledger.
npm audit 11/12 chạy thật: web/ 1 moderate (vite 6.4.4,
GHSA-8g5g-mxqh-grgj, dev server), root 2 moderate. Ghi vào ledger.
AGENTS.md: thêm dòng trỏ EVIDENCE.md + luật mỗi wave cập nhật, số không
tái lập được ghi Not verified.

### E2. HELP preset phí
- Mới web/src/components/FeePresetSettings.tsx (+ src/): khuôn
  GhSyncSettings, select Standard/Raw, loadFeePreset/saveFeePreset có sẵn
  trong account.ts (không sửa account.ts). HelpTab +1 import +1 dòng sau
  GhSyncSettings.
- Hiển thị phí bằng hàm thật feeRoundTripUsd/swapUsd cho XAU/XAG/EURUSD
  1 lot; ghi rõ: preset không đổi phí XAG; swap ước lượng chưa đo
  terminal; NET lệnh cũ hiển thị tính lại theo preset mới còn số đã đẩy
  server giữ preset cũ (lệch có chủ đích); đổi preset giữa phiên đổi cỡ
  lot tín hiệu mới + sàn cắt $ vị thế đang mở.
- App.tsx (+ src/): state preset + listener event đổi preset (tiền lệ
  badtick App.tsx:169) để re-render; thêm preset vào deps effect P&L vị
  thế (App.tsx:259) để áp ngay không chờ poll.
- Mặc định standard giữ nguyên.

### E3. Dọn mock chết + chữ sai
- mockData.ts ×2 cây: xóa SCORE_XAUUSD/SCORE_EURUSD (dòng 4-23),
  INITIAL_SIGNALS (42-98), import Signal/ScoreFactor thừa; giữ
  INITIAL_ASSETS/isTradableSymbol/INITIAL_MARKET_CONTEXT/INITIAL_ACCOUNT/
  INITIAL_NEWS. In grep chứng minh 0 ref vào EVIDENCE.md.
- DataFlowTab.tsx:284 ×2: "7 yếu tố + macroAdj" → "3 yếu tố (max 45 →
  0–100) + macroAdj". types.ts ×2: sửa comment dòng 10 (id thật
  xu_huong|dong_luong|phien) và dòng 82.
- Xóa BRIEF-waveC.md + BRIEF-waveD.md khỏi main.

### Test
- Mới test-fee-preset.ts: stub localStorage, default standard,
  save→load raw, XAU/forex phí khác nhau 2 preset, XAG giống nhau.
- Baseline 153 giữ xanh; build cd web && npm install && npm run build.
- Không đụng signalEngine/signalGate/journal/positions/api-server/
  ghSync/verifyStore/account.ts.

## Code hiện tại (base b3c1618)

### web/src/components/tabs/HelpTab.tsx
```
import React from 'react';
import { AiSettings } from '../AiSettings';
import { MfSettings } from '../MfSettings';
import { TwelvedataSettings } from '../TwelvedataSettings';
import { FredSettings } from '../FredSettings';
import { GhSyncSettings } from '../GhSyncSettings';
import { HelpCircle, Keyboard, CheckSquare } from 'lucide-react';

export const HelpTab: React.FC = () => {
  const shortcuts = [
    { key: 'F', desc: 'Mở tab FLIGHT (Tín hiệu & Nút 1-Click BUY/SELL)' },
    { key: 'X', desc: 'Mở tab CTX (Bối cảnh thị trường MTF & Sức mạnh tiền tệ)' },
    { key: 'S', desc: 'Mở tab SIG (Quản lý Engines & Dòng chẩn đoán bị chặn)' },
    { key: 'D', desc: 'Mở tab RADAR (Bảng quét đa tài sản & Chuyển cặp tiền)' },
    { key: 'N', desc: 'Mở tab NEWS (Lịch kinh tế & Cửa sổ tin tức đỏ)' },
    { key: 'L', desc: 'Mở tab LOG (Thống kê hiệu suất & Xuất báo cáo)' },
    { key: 'C', desc: 'Mở tab CHART (Biểu đồ nến & marker lệnh Entry/SL/TP)' },
    { key: 'J', desc: 'Mở tab SỔ LỆNH (Nhật ký lệnh: đóng tay / bot tự đóng TP-SL / time-stop)' },
    { key: 'H', desc: 'Mở tab HELP (Trợ giúp nhanh)' },
    { key: 'K', desc: 'Đóng / Mở thanh Dock công cụ bên trái' },
    { key: 'M', desc: 'Thu gọn (Minimize) hoặc Mở rộng Cockpit' },
    { key: 'R', desc: 'Mở tab NGHIÊN CỨU (Nguồn vĩ mô & Điểm định hướng Blueprint)' }
  ];

  return (
    <div className="space-y-4">
      <AiSettings />
      <MfSettings />
      <TwelvedataSettings />
      <FredSettings />
      <GhSyncSettings />
      {/* Keyboard Shortcuts */}
      <div className="glass-panel p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Keyboard size={18} className="text-sky-400" />
          <span className="font-bold text-sm text-slate-100">BẢNG PHÍM TẮT TRÊN BÀN PHÍM (HOTKEYS)</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {shortcuts.map((s) => (
            <div key={s.key} className="bg-[#0b0f19] p-3 rounded-xl border border-[#1e2b48] flex items-center gap-3">
              <span className="font-mono font-bold text-xs px-2.5 py-1 rounded bg-[#17223b] text-sky-400 border border-[#243356]">
                {s.key}
              </span>
              <span className="text-xs text-slate-300">{s.desc}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Operational Rules */}
      <div className="glass-panel p-5 space-y-3">
        <div className="flex items-center gap-2">
          <CheckSquare size={18} className="text-emerald-400" />
          <span className="font-bold text-sm text-slate-100">QUY TẮC VẬN HÀNH KỶ LUẬT HÀNG NGÀY</span>
        </div>

        <div className="text-xs text-slate-300 space-y-2 leading-relaxed">
          <p>• <strong>Quản lý vốn nghiêm ngặt:</strong> Giữ rủi ro ở mức 0.5% – 1.0% mỗi lệnh. Sử dụng máy tính Lot (CALC) để luôn vào đúng khối lượng.</p>
          <p>• <strong>Chiến lược 3-Tier TP:</strong> Chốt 50% khối lượng tại TP1 để bỏ túi lợi nhuận; dời Stop Loss về hòa vốn (BE) để giữ giao dịch an toàn.</p>
          <p>• <strong>Tránh tin tức lớn:</strong> Tuyệt đối không vào lệnh mới trong cửa sổ tin tức đỏ (thẻ HIGH impact tại tab NEWS).</p>
          <p>• <strong>Tâm lý kiên nhẫn:</strong> Ngày không có tín hiệu là bình thường. Dòng “Bị chặn” tại tab SIG luôn cho bạn biết lý do thị trường cần nghỉ ngơi.</p>
        </div>
      </div>
    </div>
  );
};
```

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

export const INITIAL_ASSETS: Asset[] = [
  { symbol: 'XAUUSD', name: 'Gold / US Dollar', category: 'Metals', price: 2652.40, change24h: 1.25, spread: 1.4, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q5', digits: 2 },
  { symbol: 'XAGUSD', name: 'Silver / US Dollar', category: 'Metals', price: 42.980, change24h: 0, spread: 2.1, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'EURUSD', name: 'Euro / US Dollar', category: 'Forex', price: 1.0845, change24h: -0.32, spread: 0.8, trendH1: 'BEAR', signalDir: 'SELL', quality: 'Q4', digits: 5 },
  { symbol: 'GBPUSD', name: 'Great Britain Pound', category: 'Forex', price: 1.2982, change24h: 0.45, spread: 1.1, trendH1: 'BULL', signalDir: 'BUY', quality: 'Q4', digits: 5 },
  { symbol: 'USDJPY', name: 'US Dollar / Yen', category: 'Forex', price: 152.65, change24h: 0.80, spread: 1.0, trendH1: 'BULL', signalDir: 'FLAT', quality: 'Q3', digits: 3 },
  { symbol: 'AUDUSD', name: 'Aussie / US Dollar', category: 'Forex', price: 0.6580, change24h: -0.15, spread: 0.9, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'NZDUSD', name: 'Kiwi / US Dollar', category: 'Forex', price: 0.5980, change24h: 0.10, spread: 1.0, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'USDCAD', name: 'US Dollar / Canadian', category: 'Forex', price: 1.3850, change24h: 0.20, spread: 1.2, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'USDCHF', name: 'US Dollar / Swiss Franc', category: 'Forex', price: 0.8950, change24h: -0.10, spread: 1.1, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
  { symbol: 'EURJPY', name: 'Euro / Yen', category: 'Forex', price: 171.50, change24h: 0.30, spread: 1.3, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'GBPJPY', name: 'Pound / Yen', category: 'Forex', price: 199.80, change24h: 0.40, spread: 1.5, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 3 },
  { symbol: 'EURGBP', name: 'Euro / Pound', category: 'Forex', price: 0.8450, change24h: -0.05, spread: 0.9, trendH1: 'FLAT', signalDir: 'FLAT', quality: 'Q2', digits: 5 },
];

const tradableSymbols = new Set(INITIAL_ASSETS.map((asset) => asset.symbol));
export const isTradableSymbol = (symbol: string): boolean => tradableSymbols.has(symbol);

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
  XAGUSD: {
    id: 'sig-xag-seed', symbol: 'XAGUSD', timeframe: 'M15', direction: 'FLAT',
    engine: 'SMC', engineName: 'SMC ICT Alpha', entryPrice: 42.980,
    stopLoss: 0, tp1: 0, tp2: 0, tp3: 0, quality: 'Q2',
    pipsSL: 0, pipsTP1: 0, pipsTP2: 0, pipsTP3: 0, suggestedLot: 0,
    rationale: 'Chờ dữ liệu bạc từ Gold-API', isHeadsUp: false, timestamp: 'Chưa có báo giá',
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
