import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { idbCount, request, SHADOW_STORE, transaction } from '../src/lib/idb.ts';
import { exportM5Shadow } from '../src/lib/m5ShadowExport.ts';

const clock = () => Date.UTC(2026, 0, 2, 3, 4, 59);
const readAll = () => transaction([SHADOW_STORE], 'readonly',
  tx => request(tx.objectStore(SHADOW_STORE).getAll()));

test('M5 rỗng → tệp 0 byte, tên UTC và count 0', async () => {
  const { filename, blob, count } = await exportM5Shadow(clock);
  assert.equal(filename, 'm5-shadow-20260102-0304-0.jsonl');
  assert.equal(count, 0);
  assert.equal(blob.size, 0);
  assert.equal(await blob.text(), '');
});

test('JSONL giữ nguyên từng bản ghi và thứ tự khóa qua hai lô 2.000 dòng và lô cuối', async () => {
  const rows = Array.from({ length: 4001 }, (_, i) => ({
    v: 1, candleT: clock() + Math.floor(i / 2) * 300_000, symbol: i % 2 ? 'XAUUSD' : 'EURUSD',
    markR15: i % 3 ? null : -0.12345, missed30: false, markedAt: null,
    extra: { note: 'Vàng "M5"\nđã đóng', values: [i, 0, null] },
  }));
  await transaction([SHADOW_STORE], 'readwrite', async tx => {
    const log = tx.objectStore(SHADOW_STORE);
    for (let i = rows.length - 1; i >= 0; --i) await request(log.add(rows[i]));
  });
  const { filename, blob, count } = await exportM5Shadow(clock);
  assert.equal(count, rows.length);
  assert.equal(filename, 'm5-shadow-20260102-0304-4001.jsonl');
  const lines = (await blob.text()).split('\n');
  assert.equal(lines.pop(), '');
  assert.equal(lines.length, count);
  assert.deepEqual(lines.map(line => JSON.parse(line)), rows);
  assert.equal(await idbCount(SHADOW_STORE), count);
  assert.deepEqual(await readAll(), rows);
});
