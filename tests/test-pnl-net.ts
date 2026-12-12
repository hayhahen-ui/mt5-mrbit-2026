// test-pnl-net.ts — Wave 1 kaizen 11/12/2026: tách P&L gross/net + sàn ngưỡng cắt.
// Bài học A1 Trade.2026: ngưỡng $ so với GROSS, sổ ghi NET, ngưỡng hiệu dụng
// không nhỏ hơn 2× chi phí khứ hồi (lệnh không được chết vì phí).
// Chạy từ gốc repo bằng node --loader ./ts-resolve-loader.mjs tests/test-pnl-net.ts
import {
  livePnlUsd, livePnlNetUsd, entryPnlUsd, entryPnlNetUsd,
  feeRoundTripUsd, swapUsd, nightsHeld, usdCutFloor, realizedPnlNetUsd,
} from '../src/lib/account.ts';

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => {
  if (cond) { pass++; } else { fail++; console.error('FAIL:', name, extra ?? ''); }
};
const eq = (a: number, b: number) => Math.abs(a - b) < 0.005;

// ── Phí khứ hồi XAUUSD ──────────────────────────────────────────────────
// Standard: spread $0.41/oz × 100 oz × lot; Raw: $0.16/oz + $6/lot commission
ok('phí XAU 0.02 Standard = $0.82', eq(feeRoundTripUsd('XAUUSD', 0.02, 'standard'), 0.82), feeRoundTripUsd('XAUUSD', 0.02, 'standard'));
ok('phí XAU 0.02 Raw = $0.44', eq(feeRoundTripUsd('XAUUSD', 0.02, 'raw'), 0.44), feeRoundTripUsd('XAUUSD', 0.02, 'raw'));
ok('phí XAU 1.0 Standard = $41.00', eq(feeRoundTripUsd('XAUUSD', 1.0, 'standard'), 41.0));
ok('phí XAU 1.0 Raw = $22.00', eq(feeRoundTripUsd('XAUUSD', 1.0, 'raw'), 22.0));
// Forex: Standard 1.2 pip × $10 × lot; Raw 0.1 pip + $6/lot
ok('phí EURUSD 0.1 Standard = $1.20', eq(feeRoundTripUsd('EURUSD', 0.1, 'standard'), 1.2), feeRoundTripUsd('EURUSD', 0.1, 'standard'));
ok('phí EURUSD 0.1 Raw = $0.70', eq(feeRoundTripUsd('EURUSD', 0.1, 'raw'), 0.7), feeRoundTripUsd('EURUSD', 0.1, 'raw'));
// Mã chưa có hằng số phí → 0 (ghi rõ chưa đo, không bịa)
ok('phí BTCUSD = 0 (chưa đo)', feeRoundTripUsd('BTCUSD', 0.01, 'standard') === 0);
ok('phí US30 = 0 (giá SIM)', feeRoundTripUsd('US30', 0.1, 'standard') === 0);

// ── Gross vs Net: vụ thật 14/10 ─────────────────────────────────────────
// XAUUSD BUY 0.02 @4161.3 → 4153.47: gross -$15.66, net Standard -$16.48
ok('gross 14/10 = -15.66 (không đổi)', eq(livePnlUsd('XAUUSD', 'BUY', 4161.3, 4153.47, 0.02), -15.66));
ok('net 14/10 Standard = -16.48', eq(livePnlNetUsd('XAUUSD', 'BUY', 4161.3, 4153.47, 0.02, 'standard'), -16.48),
  livePnlNetUsd('XAUUSD', 'BUY', 4161.3, 4153.47, 0.02, 'standard'));
// Ăn-non +$5 gross ở lot 0.02 → net +$4.18 (phí ăn 16% ngưỡng)
ok('net ăn-non +5 gross = +4.18', eq(livePnlNetUsd('XAUUSD', 'BUY', 4161.3, 4163.8, 0.02, 'standard'), 4.18));
// Cắt-lỗ-sớm -$2 gross → net -$2.82 (phí cộng thêm 41% vào lỗ)
ok('net cắt-lỗ -2 gross = -2.82', eq(livePnlNetUsd('XAUUSD', 'BUY', 4161.3, 4160.3, 0.02, 'standard'), -2.82));

// ── Sàn ngưỡng cắt: 2× phí khứ hồi ──────────────────────────────────────
// Lot 0.02 Standard: sàn $1.64 < ngưỡng $2/$5 → KHÔNG đổi hành vi hiện tại
ok('sàn XAU 0.02 Standard = $1.64', eq(usdCutFloor('XAUUSD', 0.02, 'standard'), 1.64), usdCutFloor('XAUUSD', 0.02, 'standard'));
ok('sàn 0.02 < ngưỡng SL $2 (không chặn)', usdCutFloor('XAUUSD', 0.02, 'standard') < 2);
// Lot 0.10 Standard: sàn $8.20 > $5/$2 → ngưỡng $5/$2 bị nâng lên sàn
ok('sàn XAU 0.10 Standard = $8.20', eq(usdCutFloor('XAUUSD', 0.10, 'standard'), 8.2), usdCutFloor('XAUUSD', 0.10, 'standard'));
ok('sàn 0.10 > ngưỡng TP $5 (phải nâng)', usdCutFloor('XAUUSD', 0.10, 'standard') > 5);

// ── Swap + đêm giữ lệnh ─────────────────────────────────────────────────
ok('nightsHeld cùng ngày = 0', nightsHeld('2026-12-11T01:00:00Z', '2026-12-11T20:00:00Z') === 0);
ok('nightsHeld 2 đêm = 2', nightsHeld('2026-12-09T01:00:00Z', '2026-12-11T01:00:00Z') === 2);
ok('nightsHeld thiếu mốc = 0', nightsHeld(undefined, '2026-12-11T01:00:00Z') === 0);
ok('swap XAU long 0.02 × 2 đêm = -$0.48', eq(swapUsd('XAUUSD', 'BUY', 0.02, 2, 'standard'), -0.48), swapUsd('XAUUSD', 'BUY', 0.02, 2, 'standard'));
ok('swap XAU short = 0 (chưa đo)', swapUsd('XAUUSD', 'SELL', 0.02, 2, 'standard') === 0);
ok('swap intraday = 0', swapUsd('XAUUSD', 'BUY', 0.02, 0, 'standard') === 0);

// ── Sổ NET: entry + realized ────────────────────────────────────────────
const e1: any = {
  symbol: 'XAUUSD', direction: 'BUY', entryPrice: 4161.3, exitPrice: 4163.8, lot: 0.02,
  openTime: '2026-12-11T01:00:00Z', closeTime: '2026-12-11T05:00:00Z',
};
ok('entry gross = +5.00', eq(entryPnlUsd(e1), 5.0));
ok('entry net intraday = +4.18', eq(entryPnlNetUsd(e1, 'standard'), 4.18), entryPnlNetUsd(e1, 'standard'));
const e2: any = { ...e1, closeTime: '2026-12-13T05:00:00Z' }; // giữ 2 đêm
ok('entry net 2 đêm = +3.70 (trừ swap $0.48)', eq(entryPnlNetUsd(e2, 'standard'), 3.7), entryPnlNetUsd(e2, 'standard'));
ok('realized net 2 lệnh = 4.18 + 3.70', eq(realizedPnlNetUsd([e1, e2], 'standard'), 7.88), realizedPnlNetUsd([e1, e2], 'standard'));
// Raw rẻ hơn Standard cho cùng lệnh
ok('net Raw > net Standard', entryPnlNetUsd(e1, 'raw') > entryPnlNetUsd(e1, 'standard'));

console.log(`\n${pass}/${pass + fail} pass${fail ? `, ${fail} FAIL` : ''}`);
process.exit(fail ? 1 : 0);
