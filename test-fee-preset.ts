import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { feeRoundTripUsd, loadFeePreset, saveFeePreset } from './src/lib/account.ts';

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
