import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { entryFromPosition, loadJournal } from '../src/lib/journal.ts';
import type { Position } from '../src/types.ts';

const pos = { id: 'p1', symbol: 'XAUUSD', signalId: 'sig1', type: 'BUY', tier: 'TP1', openedAt: 1700000000000,
  entryPrice: 100, currentPrice: 102, lot: .01, sl: 99, tp: 102 } as Position;
const entry = entryFromPosition(pos, 'TP', 102, 2);

test('Journal dùng thời điểm mở thật và signalId của vị thế', () => {
  assert.equal(entry.signalId, pos.signalId);
  assert.equal(entry.entryTs, pos.openedAt);
  assert.equal(Date.parse(entry.openTime), pos.openedAt);
  assert.ok(Date.parse(entry.closeTime) > pos.openedAt);
});

test('Nạp journal giữ bản cũ, ba tier và lần mở mới; loại bản gửi lại', (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const legacy = { ...entry, signalId: undefined, entryTs: undefined };
  const rows = [legacy, entry, { ...entry, id: 'retry' }, { ...entry, tier: 'TP2' },
    { ...entry, tier: 'TP3' }, { ...entry, entryTs: pos.openedAt + 1 }];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => JSON.stringify(rows) } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const saved = loadJournal();
  assert.equal(saved.length, 5);
  assert.equal(saved[0].signalId, undefined);
  assert.deepEqual(saved.slice(1).map(j => j.tier), ['TP1', 'TP2', 'TP3', 'TP1']);
});

test('Builder Python: retransmission, tier, hai lượt vào và khóa legacy', () => {
  const old = { symbol: 'XAUUSD', direction: 'BUY', entry: 100, exit: 102, ts: 1000, rMultiple: 0 };
  const modern = { ...old, signalId: 'sig', entryTs: 900, tier: 'TP1' };
  const rows = [modern, { ...modern, ts: 1001 }, { ...modern, tier: 'TP2' }, { ...modern, tier: 'TP3' },
    { ...modern, entryTs: 901 }, old, { ...old, ts: 2000 }, { ...old, ts: 2000 },
    { ...old, ts: 3000, note: '[auto] TP1 SMC' }, { ...old, ts: 3000, note: '[auto] TP2 SMC' }];
  const result = execFileSync('python3', ['-c', [
    'import json,runpy,sys',
    'm=runpy.run_path("tools/ml/build-dataset.py")',
    'assert m["MIN_SAMPLES"] == 100',
    'print(json.dumps(m["dedup_trades"](json.load(sys.stdin))))',
  ].join('\n')], { input: JSON.stringify(rows), encoding: 'utf8' });
  const uniq = JSON.parse(result);
  assert.equal(uniq.length, 7);
  assert.equal(uniq.filter((e: typeof modern) => e.signalId).length, 4);
});
