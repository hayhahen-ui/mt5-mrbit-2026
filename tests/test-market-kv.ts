import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { db, KV, request, transaction, upgradeBlocked } from '../src/lib/idb.ts';
import { createMarketKv, marketKv } from '../src/lib/marketKv.ts';
import { getTdCache, mergeTdCandles } from '../src/lib/tdStore.ts';
import { readSilverBars } from '../src/lib/m5Shadow.ts';
import { recordPrices, recordPricePoints, seedPoints } from '../src/lib/priceHistory.ts';
import { getForexJournal, maybeForexSnapshot } from '../src/lib/forexJournal.ts';
import { resetAllLocalData, resetMarketData } from '../src/lib/reset.ts';
import { config, META, OUT } from '../src/lib/sync/model.ts';

const memory = new Map<string, string>(), removed: string[] = [];
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => memory.set(key, value),
  removeItem(key: string) { removed.push(key); memory.delete(key); },
} });
const legacy = (key: string) => 'nexuspilot-' + key + '-v1';
const at = Math.floor(Date.now() / 300000) * 300000 - 300000;
const bar = { t: at, o: 1, h: 2, l: 1, c: 2 };
const td = { at, candles: { EURUSD: [bar] }, utcAsOf: { EURUSD: at } };
const snaps = [{ at, prices: {}, heat: {}, sentiment: {}, newsTop: [], newsHigh: 0 }];
const history = { EURUSD: [{ t: at, p: 2 }] };
const fixture = { 'td-candles': td, 'xag-bars': [{ ...bar, n: 4 }], 'forex-journal': snaps, pricehist: history };
const get = (key: IDBValidKey, name = KV) =>
  transaction([name], 'readonly', tx => request(tx.objectStore(name).get(key)));
async function fresh() {
  await transaction([KV], 'readwrite', tx => request(tx.objectStore(KV).clear()));
  memory.clear();
  removed.length = 0;
  return createMarketKv();
}

test('v5 → v6 chờ tab cũ, không poll trong lúc hydrate, giữ cursor và outbox', async () => {
  const old = indexedDB.open('nexuspilot-v1', 5);
  old.onupgradeneeded = () => {
    old.result.createObjectStore(META).put(17, 'cursor');
    old.result.createObjectStore(OUT, { keyPath: ['kind', 'id'] }).put({ kind: 'paper', id: 'safe' });
  };
  const blocker = await request(old);
  const kv = createMarketKv();
  let calls = 0;
  const ready = kv.hydrate();
  assert.equal(kv.hydrate(), ready);
  void ready.then(() => calls++);
  for (let i = 0; i < 100 && !upgradeBlocked; i++) await new Promise(r => setTimeout(r, 2));
  assert.ok(upgradeBlocked);
  assert.equal(calls, 0);
  for (const store of [kv.td, kv.prices, kv.silver, kv.journal]) assert.throws(store.get, /Đang nạp/);
  blocker.close();
  await ready;
  assert.equal(calls, 1);
  assert.ok(!upgradeBlocked);
  assert.equal((await db()).version, 6);
  assert.equal(await get('cursor', META), 17);
  assert.equal((await get(['paper', 'safe'], OUT)).id, 'safe');
});

test('Hai tab chuyển đủ bốn kho, xóa mỗi khóa đúng một lần, reload từ IDB', async () => {
  const a = await fresh(), b = createMarketKv();
  for (const [name, value] of Object.entries(fixture)) memory.set(legacy(name), JSON.stringify(value));
  memory.set('other', 'safe');
  await Promise.all([a.hydrate(), b.hydrate()]);
  assert.equal(a.errors() + b.errors(), '');
  assert.deepEqual(removed.sort(), Object.keys(fixture).map(legacy).sort());
  assert.deepEqual([...memory], [['other','safe']]);
  for (const [name, value] of Object.entries(fixture)) {
    assert.equal(await get(['migrated', name]), true);
    assert.deepEqual(await get(name), value);
  }
  const reload = createMarketKv();
  await reload.hydrate();
  assert.deepEqual(reload.td.get(), td);
  assert.deepEqual(reload.prices.get(), history);
  assert.deepEqual(reload.silver.get(), fixture['xag-bars']);
  assert.deepEqual(reload.journal.get(), snaps);
  for (const stat of await reload.stats()) {
    assert.equal(stat.count, 1);
    assert.equal(stat.bytes, new TextEncoder().encode(JSON.stringify(fixture[stat.name])).length);
  }
});

test('Sai nội dung dù cùng số bản phải rollback, giữ legacy và retry', async t => {
  const kv = await fresh(), raw = JSON.stringify(history);
  memory.set(legacy('pricehist'), raw);
  const put = IDBObjectStore.prototype.put;
  const corrupt = t.mock.method(IDBObjectStore.prototype, 'put', function(value, key) {
    if (key === 'pricehist') value = { EURUSD: [{ t: at, p: 9 }] };
    return put.call(this, value, key);
  });
  await kv.hydrate();
  assert.match(kv.errors(), /Bản sao khác/);
  assert.deepEqual(kv.prices.get(), history);
  assert.equal(await get('pricehist'), undefined);
  assert.equal(await get(['migrated', 'pricehist']), undefined);
  assert.equal(memory.get(legacy('pricehist')), raw);
  corrupt.mock.restore();
  await kv.prices.flush();
  assert.equal(kv.errors(), '');
  assert.equal(memory.size, 0);
  assert.deepEqual(await get('pricehist'), history);
});

test('Không xóa legacy bị thay trong khi chuyển, không nhận JSON hỏng', async t => {
  const kv = await fresh(), key = legacy('pricehist');
  memory.set(key, JSON.stringify(history));
  memory.set(legacy('xag-bars'), '{');
  const changed = JSON.stringify({ EURUSD: [{ t: at, p: 7 }] });
  const put = IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype, 'put', function(value, k) {
    if (k === 'pricehist') memory.set(key, changed);
    return put.call(this, value, k);
  });
  await kv.hydrate();
  assert.equal(memory.get(key), changed);
  assert.equal(memory.get(legacy('xag-bars')), '{');
  assert.equal(await get('pricehist'), undefined);
  assert.equal(await get('xag-bars'), undefined);
  assert.match(kv.errors(), /xag-bars/);
  await kv.prices.flush();
  assert.deepEqual(kv.prices.get(), JSON.parse(changed));
});

test('IDB không đọc được dùng legacy, giữ sửa đổi RAM và thử lại không mất điểm', async t => {
  const kv = await fresh();
  memory.set(legacy('pricehist'), JSON.stringify(history));
  const fail = t.mock.method(IDBDatabase.prototype, 'transaction', () => { throw new Error('offline'); });
  await kv.hydrate();
  assert.deepEqual(kv.prices.get(), history);
  kv.prices.change(v => ({ ...v, JPY: [{ t: at, p: 158 }] }));
  await assert.rejects(kv.prices.flush(), /offline/);
  assert.equal(memory.get(legacy('pricehist')), JSON.stringify(history));
  assert.equal(kv.prices.get().JPY[0].p, 158);
  fail.mock.restore();
  await kv.prices.flush();
  assert.deepEqual(await get('pricehist'), { ...history, JPY: [{ t: at, p: 158 }] });
  assert.equal(memory.size, 0);
});

test('IDB có trước được ưu tiên, bản legacy khác nội dung không bị xóa hay ghi đè', async () => {
  const kv = await fresh();
  await transaction([KV], 'readwrite', tx => request(tx.objectStore(KV).put(history, 'pricehist')));
  const older = JSON.stringify({ EURUSD: [{ t: at, p: 1 }] });
  memory.set(legacy('pricehist'), older);
  await kv.hydrate();
  assert.deepEqual(kv.prices.get(), history);
  assert.deepEqual(await get('pricehist'), history);
  assert.equal(memory.get(legacy('pricehist')), older);
  assert.match(kv.errors(), /pricehist/);
});

test('Tab đóng sau commit trước khi dọn legacy, lần sau chỉ đọc lại và dọn', async t => {
  const kv = await fresh();
  memory.set(legacy('td-candles'), JSON.stringify(td));
  const fail = t.mock.method(localStorage, 'removeItem', () => { throw new Error('interrupted'); });
  await kv.hydrate();
  assert.match(kv.errors(), /interrupted/);
  assert.equal(await get(['migrated', 'td-candles']), true);
  assert.deepEqual(await get('td-candles'), td);
  assert.equal(memory.size, 1);
  fail.mock.restore();
  const write = t.mock.method(IDBObjectStore.prototype, 'put');
  const reload = createMarketKv();
  await reload.hydrate();
  assert.equal(write.mock.callCount(), 0);
  assert.deepEqual(reload.td.get(), td);
  assert.equal(memory.size, 0);
});

test('Serialize RMW hai tab, giao dịch thứ hai đọc lại bản vừa commit', async () => {
  const a = await fresh(), b = createMarketKv();
  await Promise.all([a.hydrate(), b.hydrate()]);
  for (let i = 1; i <= 10; i++) {
    const slot = (i % 2 ? a : b).prices;
    slot.change(h => ({ GBP: [...(h.GBP ?? []), { t: at + i, p: i }] }));
  }
  await Promise.all([a.prices.flush(), b.prices.flush()]);
  const prices = (await get('pricehist')).GBP.map(p => p.p).sort((x, y) => x - y);
  assert.deepEqual(prices, [1,2,3,4,5,6,7,8,9,10]);
  await a.prices.flush(true);
  assert.deepEqual(a.prices.get(), await get('pricehist'));
});

test('RAM ngay lập tức, quota giữ snapshot và outbox cùng rollback, retry không trùng', async t => {
  await fresh();
  memory.set(legacy('xag-bars'), JSON.stringify(fixture['xag-bars']));
  await marketKv.hydrate();
  assert.equal(readSilverBars(at + 300000).length, 1);
  mergeTdCandles('EURUSD', [bar]);
  mergeTdCandles('GBPUSD', [bar]);
  assert.equal(getTdCache()!.candles.EURUSD.length, 1);
  recordPricePoints('EURUSD', [{ t: at, p: 2 }]);
  recordPrices({ EURUSD: 3 });
  assert.deepEqual(seedPoints('EURUSD').map(p => p.p), [2,3]);
  await Promise.all([marketKv.td.flush(), marketKv.prices.flush()]);
  config.url = 'https://sync.invalid';
  t.after(() => { config.url = ''; });
  const put = IDBObjectStore.prototype.put;
  const fail = t.mock.method(IDBObjectStore.prototype, 'put', function(value, key) {
    if (key === 'forex-journal') throw new DOMException('full', 'QuotaExceededError');
    return put.apply(this, arguments);
  });
  const snap = maybeForexSnapshot({ EURUSD: 3 }, 0)!;
  assert.equal(maybeForexSnapshot({ EURUSD: 4 }, 0), null);
  await assert.rejects(marketKv.journal.flush(), /full/);
  assert.deepEqual(getForexJournal(), [snap]);
  assert.equal(await get('forex-journal'), undefined);
  assert.equal(await get(['snapshot', snap.backupId!], OUT), undefined);
  assert.match(marketKv.errors(), /forex-journal/);
  fail.mock.restore();
  await marketKv.journal.flush();
  assert.deepEqual(await get('forex-journal'), [snap]);
  assert.deepEqual((await get(['snapshot', snap.backupId!], OUT)).data, snap);
  assert.equal(memory.size, 0);
});

test('Reset giao dịch giữ cả bốn kho, xóa thị trường riêng giữ sổ và cursor', async () => {
  resetAllLocalData();
  const before = await marketKv.stats();
  assert.ok(before.every(v => v.count > 0));
  memory.set('nexuspilot-journal-v1', 'keep');
  await resetMarketData();
  for (const key of Object.keys(fixture)) assert.equal(await get(key), undefined);
  assert.equal(getTdCache(), null);
  assert.equal(readSilverBars(Date.now()).length, 0);
  assert.deepEqual(seedPoints('EURUSD'), []);
  assert.deepEqual(getForexJournal(), []);
  assert.equal(await get('cursor', META), 17);
  assert.equal(memory.get('nexuspilot-journal-v1'), 'keep');
});

test('versionchange nhường kết nối cho tab nâng cấp tiếp theo', async () => {
  const next = await request(indexedDB.open('nexuspilot-v1', 7));
  assert.equal(next.version, 7);
  next.close();
});
