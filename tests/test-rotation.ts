import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { marketKv } from '../src/lib/marketKv.ts';
import {
  planRotation, KEEP_LOCAL_SNAPS, MAX_SNAPS, takeForexSnapshot, getForexJournal, journalForExport,
} from '../src/lib/forexJournal.ts';

const snapData = { prices: {}, heat: {}, sentiment: {}, newsTop: [], newsHigh: 0 };
const batch = Array.from({ length: MAX_SNAPS }, (_, i) => ({ ...snapData, at: i + 1 }));
const rotate = (floor: number, through: number) =>
  planRotation(batch, floor, through, KEEP_LOCAL_SNAPS, MAX_SNAPS);

test('Đầy và đã sao lưu toàn bộ: giữ đúng 192 bản gần nhất', () => {
  assert.deepEqual(rotate(1, MAX_SNAPS), batch.slice(-192));
  assert.equal(batch.length, MAX_SNAPS);
});

test('Chưa có checkpoint hoặc không có bản đủ điều kiện', () => {
  assert.deepEqual(rotate(0, MAX_SNAPS), batch);
  assert.deepEqual(rotate(MAX_SNAPS, MAX_SNAPS), batch);
  assert.deepEqual(rotate(2, 1), batch);
});

test('Sao lưu một phần: giữ bản dưới sàn và trên mốc, xóa cả hai biên', () => {
  assert.deepEqual(rotate(3, 7), [...batch.slice(0, 2), ...batch.slice(7)]);
});

test('Chưa đầy dù đã sao lưu', () => {
  const rows = batch.slice(1);
  assert.deepEqual(planRotation(rows, 1, MAX_SNAPS, 0, MAX_SNAPS), rows);
});

test('Biên keepLocal bằng 0, bằng hoặc lớn hơn maxSnaps', () => {
  assert.deepEqual(planRotation(batch, 1, MAX_SNAPS, 0, MAX_SNAPS), []);
  for (const keep of [MAX_SNAPS, MAX_SNAPS + 1]) {
    assert.deepEqual(planRotation(batch, 1, MAX_SNAPS, keep, MAX_SNAPS), batch);
  }
});

test('Đúng ngưỡng một bản và vượt ngưỡng', () => {
  assert.deepEqual(planRotation([{ at: 1 }], 1, 1, 0, 1), []);
  assert.deepEqual(planRotation(batch, 1, MAX_SNAPS, 1, 2), batch.slice(-1));
});

test('Đồng hồ lùi: giữ bản mới nhất theo thời gian và giữ thứ tự ghi', () => {
  const rows = [4, 1, 2, 3].map((at) => ({ at }));
  assert.deepEqual(planRotation(rows, 2, 4, 2, 4), [rows[0], rows[1], rows[3]]);
});

test('Hai bản cùng mili giây: chỉ xoay bản đã xác minh', () => {
  const rows = ['old', 'new'].map((backupId) => ({ at: 3, backupId }));
  assert.deepEqual(planRotation(rows, 1, 4, 0, 2, new Set(['old'])), [rows[1]]);
});

test('Xoay và ghi nguyên tử, giữ RAM khi lỗi quota rồi retry đúng một lần', async t => {
  await marketKv.hydrate();
  marketKv.journal.change(() => batch);
  await marketKv.journal.flush();
  const sync = { floorAt: 1, syncedThroughAt: MAX_SNAPS };
  assert.equal(journalForExport().length, MAX_SNAPS);
  const fail = t.mock.method(IDBObjectStore.prototype, 'put', () => { throw new Error('quota'); });
  const snap = takeForexSnapshot({}, 0, [], sync);
  assert.ok(snap?.rotated);
  await assert.rejects(marketKv.journal.flush(), /quota/);
  assert.deepEqual(getForexJournal(), [...batch.slice(-192), snap]);
  assert.deepEqual(journalForExport(), [...batch.slice(-191), snap]);
  fail.mock.restore();
  await marketKv.journal.flush(true);
  assert.deepEqual(getForexJournal(), [...batch.slice(-192), snap]);
});

test('Checkpoint theo file, khôi phục sau lỗi quota và retry không ghi trùng', async () => {
  const { ghSyncNow, ghSyncStatus, ghSyncStateError } = await import('../src/lib/ghSync.ts');
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalFetch = globalThis.fetch;
  const first = { at: Date.UTC(2026, 0, 1, 12), backupId: 'a' };
  const second = { at: Date.UTC(2026, 0, 2, 12), backupId: 'b' };
  const journal = [first, second].map(s => ({ ...snapData, ...s }));
  marketKv.journal.change(() => journal);
  await marketKv.journal.flush();
  const files = new Map<string, string>();
  let state: string | null = JSON.stringify({ lastAt: second.at, pushed: 2, lastOk: '' });
  let failSecond = true;
  let failCheckpoint = false;
  let successfulPuts = 0;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem(k: string) {
      if (k.includes('journal')) throw new Error('legacy journal read');
      if (k.includes('sync')) return state;
      return 'fixture';
    },
    setItem(_k: string, value: string) {
      if (failCheckpoint) throw new Error('quota');
      state = value;
    },
  } });
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.includes('/git/ref/')) return Response.json({});
    if (init?.method === 'PUT') {
      if (files.size === 1 && failSecond) return new Response('', { status: 503 });
      files.set(path, JSON.parse(String(init.body)).content);
      successfulPuts++;
      return Response.json({});
    }
    return files.has(path)
      ? Response.json({ sha: 'fixture', encoding: 'base64', content: files.get(path) })
      : new Response('', { status: 404 });
  };
  try {
    assert.equal(ghSyncStatus().floorAt, 0);
    await assert.rejects(ghSyncNow(), /503/);
    assert.equal(ghSyncStatus().floorAt, first.at);
    assert.equal(ghSyncStatus().lastAt, first.at);
    failSecond = false;
    failCheckpoint = true;
    await assert.rejects(ghSyncNow(), /checkpoint/);
    assert.ok(ghSyncStateError());
    assert.equal(ghSyncStatus().lastAt, first.at);
    failCheckpoint = false;
    assert.equal((await ghSyncNow()).pushed, 0);
    assert.equal(ghSyncStateError(), '');
    assert.equal(ghSyncStatus().lastAt, second.at);
    assert.equal(successfulPuts, 2);
    marketKv.journal.change(a => [...a, { ...snapData, at: first.at, backupId: 'clock-rollback' }]);
    assert.equal((await ghSyncNow()).pushed, 1);
    assert.deepEqual(ghSyncStatus().verified, ['a', 'b', 'clock-rollback']);
  } finally {
    globalThis.fetch = originalFetch;
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});
