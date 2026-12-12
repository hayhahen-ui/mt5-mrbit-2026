import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  entryPnlNetUsd, entryPnlUsd, feeRoundTripUsd, livePnlNetUsd, loadFeePreset, nightsHeld,
  realizedPnlNetUsd, saveFeePreset,
} from '../src/lib/account.ts';
import { entryFromPosition, loadJournal, saveJournal } from '../src/lib/journal.ts';
import { DEFAULT_AUTO_CLOSE } from '../src/lib/positions.ts';
import type { JournalEntry, Position } from '../src/types.ts';

beforeEach(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
});

test('Kho trống dùng Standard', () => {
  assert.equal(loadFeePreset(), 'standard');
});

test('Lưu và đọc lại Raw, sau đó chuyển về Standard', () => {
  saveFeePreset('raw');
  assert.equal(loadFeePreset(), 'raw');
  saveFeePreset('standard');
  assert.equal(loadFeePreset(), 'standard');
});

const day = 86_400_000;
function position(overrides: Partial<Position> = {}): Position {
  return {
    id: 'pos', symbol: 'XAUUSD', type: 'BUY', lot: 0.02, tier: 'TP1',
    entryPrice: 4100, currentPrice: 4102.5, sl: 4099, tp: 4102.5, pnl: 0, pips: 0,
    openTime: 'hiển thị', openedAt: Date.now(), autoClose: DEFAULT_AUTO_CLOSE, ...overrides,
  };
}

test('XAU 0,02 Standard trong ngày chốt phí 0,82 USD cùng mốc đóng', () => {
  const entry = entryFromPosition(position(), 'TP', 4102.5, 2);
  assert.deepEqual(entry.feeSnapshot, {
    preset: 'standard', feeUsd: 0.82, swapUsd: 0, nights: 0, capturedAt: entry.closeTime,
  });
  assert.equal(entryPnlUsd(entry), 5);
  assert.equal(entryPnlNetUsd(entry), 4.18);
});

test('XAU BUY 2 đêm chốt swap −0,48 USD đúng một lần, kể cả sau lưu và đổi sang Raw', () => {
  const pos = position({ openedAt: Date.now() - 2 * day });
  const entry = entryFromPosition(pos, 'TP', pos.tp, 2, 'auto', 'auto-TP', 'standard');
  assert.equal(entry.openTime, new Date(pos.openedAt).toISOString());
  assert.equal(nightsHeld(entry.openTime, entry.closeTime), 2);
  assert.deepEqual(entry.feeSnapshot, {
    preset: 'standard', feeUsd: 0.82, swapUsd: -0.48, nights: 2, capturedAt: entry.closeTime,
  });
  saveJournal([entry]);
  saveFeePreset('raw');
  const [saved] = loadJournal();
  assert.deepEqual(saved.feeSnapshot, entry.feeSnapshot);
  assert.equal(entryPnlNetUsd(saved), 3.7);
  assert.equal(entryPnlNetUsd(saved, 'raw'), 3.7);
  assert.equal(entryPnlNetUsd(saved, 'standard'), 3.7);
  assert.equal(livePnlNetUsd(pos.symbol, pos.type, pos.entryPrice, pos.tp, pos.lot), 4.56);
});

test('EURUSD 0,02 dùng preset lúc đóng, tham số tường minh ưu tiên hơn lựa chọn đã lưu', () => {
  const pos = position({ symbol: 'EURUSD', entryPrice: 1.1, tp: 1.101 });
  saveFeePreset('raw');
  const standard = entryFromPosition(pos, 'TP', pos.tp, 5, 'tay', undefined, 'standard');
  const raw = entryFromPosition(pos, 'TP', pos.tp, 5);
  assert.equal(standard.feeSnapshot?.feeUsd, 0.24);
  assert.equal(raw.feeSnapshot?.feeUsd, 0.14);
  assert.equal(raw.feeSnapshot?.preset, 'raw');
  assert.equal(entryPnlNetUsd(standard, 'raw'), 1.76);
  assert.equal(entryPnlNetUsd(raw, 'standard'), 1.86);
});

test('Phí USDJPY giữ 6,3 USD/pip/lot dù giá đóng là 125', () => {
  const pos = position({ symbol: 'USDJPY', lot: 1, entryPrice: 124, tp: 125 });
  const entry = entryFromPosition(pos, 'TP', pos.tp, 3);
  assert.equal(entry.feeSnapshot?.feeUsd, 7.56);
  assert.notEqual(entry.feeSnapshot?.feeUsd, feeRoundTripUsd('USDJPY', 1, 'standard', 125));
});

test('Thiếu openedAt dùng đúng mốc đóng cho cả hai chuỗi ISO, không phát sinh swap', () => {
  const entry = entryFromPosition(position({ openedAt: NaN }), 'MANUAL', 4101, 2);
  assert.equal(entry.openTime, entry.closeTime);
  assert.equal(entry.feeSnapshot?.nights, 0);
  assert.equal(entry.feeSnapshot?.swapUsd, 0);
});

test('Sổ hỗn hợp chỉ đổi NET của bản cũ, không tự thêm snapshot khi đọc', () => {
  const captured = entryFromPosition(position(), 'TP', 4102.5, 2);
  const { feeSnapshot, ...legacy } = captured;
  saveJournal([{ ...legacy, id: 'old' }, captured]);
  const rows = loadJournal();
  const before = localStorage.getItem('nexuspilot-journal-v1');
  assert.equal(entryPnlNetUsd(rows[0], 'standard'), 4.18);
  assert.equal(entryPnlNetUsd(rows[0], 'raw'), 4.56);
  assert.equal(realizedPnlNetUsd(rows, 'standard'), 8.36);
  assert.equal(realizedPnlNetUsd(rows, 'raw'), 8.74);
  assert.equal('feeSnapshot' in rows[0], false);
  assert.equal(localStorage.getItem('nexuspilot-journal-v1'), before);
});

test('Số phí đã lưu quyết định NET ngay cả khi khác bảng phí và số đêm hiện tại', () => {
  const entry = entryFromPosition(position(), 'TP', 4102.5, 2);
  const feeSnapshot = { ...entry.feeSnapshot!, feeUsd: 0, swapUsd: 0.25, nights: 3 };
  assert.equal(entryPnlNetUsd({ ...entry, feeSnapshot }, 'raw'), 5.25);
});

test('Snapshot thiếu phí hoặc có số không hữu hạn dùng lại cả phí và swap cũ', () => {
  const entry = entryFromPosition(position({ openedAt: Date.now() - 2 * day }), 'TP', 4102.5, 2);
  const snap = { ...entry.feeSnapshot!, swapUsd: 99 };
  const { feeUsd, ...missingFee } = snap;
  for (const broken of [missingFee, { ...snap, feeUsd: NaN }, { ...snap, swapUsd: Infinity },
    { ...snap, nights: NaN }, { ...snap, feeUsd: null }]) {
    const row = { ...entry, feeSnapshot: broken } as JournalEntry;
    assert.equal(entryPnlNetUsd(row, 'raw'), 4.08);
    assert.equal(entryPnlNetUsd(row, 'standard'), 3.7);
  }
});

for (const [symbol, standard, raw] of [
  ['XAUUSD', 41, 22],
  ['EURUSD', 12, 7],
  ['XAGUSD', 105, 105],
] as const) {
  test(`Phí khứ hồi 1 lot ${symbol} theo preset đã lưu`, () => {
    assert.equal(feeRoundTripUsd(symbol, 1), standard);
    saveFeePreset('raw');
    assert.equal(feeRoundTripUsd(symbol, 1), raw);
  });
}
