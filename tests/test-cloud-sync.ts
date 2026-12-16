import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../sync-worker/src/index.mjs';
import { bucket, database } from '../sync-worker/test/sqlite.mjs';
import { db, request, SHADOW_STORE, transaction, idbCount } from '../src/lib/idb.ts';
import { appendKaizen, linkKaizenOutcome, loadKaizen } from '../src/lib/kaizen.ts';
import { saveStartBalance, loadStartBalance, saveFeePreset, loadFeePreset } from '../src/lib/account.ts';
import { getForexJournal, takeForexSnapshot } from '../src/lib/forexJournal.ts';
import { getEngineToggles, setEngineToggle } from '../src/lib/engines.ts';
import { persistM5 } from '../src/lib/m5Shadow.ts';
import { saveNeuralRecord, loadNeuralRecords } from '../src/lib/neural/repository.ts';
import { config, item, OUT, STATE, LEGACY, keys, single, WRITES } from '../src/lib/sync/model.ts';
import { enqueue, queueLocal } from '../src/lib/sync/queue.ts';
import { applyPage, progress, meta, nextBatch, startMigration, prepare, stagePage } from '../src/lib/sync/store.ts';
import { getStatus, run, syncOnce } from '../src/lib/sync/client.ts';

const memory = new Map<string, string>();
let quota = '';
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem(k: string, v: string) { if (k === quota) throw new DOMException('full', 'QuotaExceededError'); memory.set(k, v); },
  removeItem: (k: string) => memory.delete(k),
  get length() { return memory.size; }, key: (i: number) => Array.from(memory.keys())[i],
} });
Object.defineProperty(globalThis, 'window', { value: new EventTarget() });
const network = { onLine: true };
Object.defineProperty(globalThis, 'navigator', { value: network });
const env = { DB: database(), ARCHIVE: bucket(), COCKPIT_ORIGIN: 'https://cockpit.invalid', SYNC_KEY: crypto.randomUUID() };
const url = 'https://sync.invalid';
const posted: any[] = [];
let failure = 0;
const forbidden = crypto.randomUUID();
async function server(path: string, rows?: any[]) {
  const response = await worker.fetch(new Request(url + '/v1/' + path, {
    method: rows ? 'POST' : 'GET',
    headers: { Origin: env.COCKPIT_ORIGIN, 'X-Sync-Key': env.SYNC_KEY, 'Content-Type': 'application/json' },
    body: rows ? JSON.stringify({ rows }) : undefined,
  }), env);
  assert.equal(response.status, 200);
  return response.json();
}
globalThis.fetch = async (input, options) => {
  assert.ok(network.onLine);
  assert.equal(options?.redirect, 'error');
  const req = new Request(input, options);
  req.headers.set('Origin', env.COCKPIT_ORIGIN);
  if (options?.body instanceof ArrayBuffer) {
    const json = await new Response(new Blob([options.body]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    assert.ok(!json.includes(forbidden));
    const rows = JSON.parse(json);
    assert.ok(rows.length <= 256);
    posted.push(...rows);
    if (failure) return Response.json({}, { status: failure });
  } else if (options?.body) {
    assert.ok(!String(options.body).includes(forbidden));
    const rows = JSON.parse(String(options.body)).rows;
    assert.ok(rows.length <= 32);
    assert.ok(rows.every((r: any) => ['settings','snapshot','paper'].includes(r.kind)));
    posted.push(...rows);
    if (failure) return Response.json({}, { status: failure });
  }
  return worker.fetch(req, env);
};
const kaizen = (id: string, ts = 10) => ({ id, ts, snapshot: { session: 'London' }, symbol: id, factors: [] });
const neural = (id: string) => ({ id, recordedAt: '2026-01-01T00:00:00Z', assessment: { status: 'not_trained' },
  snapshot: { setupId: id, asOf: '2026-01-01T00:00:00Z', features: { missing: {} }, dedupKey: id } });
const m5 = (i: number) => ({ candleT: i * 300000, symbol: 'EURUSD', closedAt: (i + 1) * 300000,
  observedAt: (i + 1) * 300000, markR15: null, markR30: null, dirShadow: 'FLAT' });
const snap = (id: string, at: number) => ({ backupId: id, at, prices: {}, heat: {}, sentiment: {}, newsHigh: 0, newsTop: [] });
const get = (store: string, id: IDBValidKey) => transaction([store], 'readonly', tx => request(tx.objectStore(store).get(id)));
const write = (row: any) => transaction(WRITES, 'readwrite', tx => enqueue(tx, row));

test('upgrade v4 keeps old rows, creates v6 stores and disabled mode makes no requests', async () => {
  const old = indexedDB.open('nexuspilot-v1', 4);
  old.onupgradeneeded = () => {
    old.result.createObjectStore('kaizen', { keyPath: 'id' }).put(kaizen('old'));
    old.result.createObjectStore('neural', { keyPath: 'id' }).put(neural('old'));
    const log = old.result.createObjectStore(SHADOW_STORE, { keyPath: ['candleT','symbol'] });
    log.createIndex('due', 'due');
    for (let i = 1; i <= 105; i++) log.put(m5(i));
  };
  (await request(old)).close();
  const conn = await db();
  assert.equal(conn.version, 6);
  for (const name of [OUT,STATE,LEGACY,'syncMeta']) assert.ok(conn.objectStoreNames.contains(name));
  assert.equal(await idbCount(SHADOW_STORE), 105);
  saveStartBalance(1000);
  await run();
  assert.equal((await progress()).pending, 0);
  assert.equal(posted.length, 0);
});
test('initial pull populates native stores and hot readers before migration, excludes secrets', async () => {
  Object.assign(config, { url, key: env.SYNC_KEY });
  for (const key of ['nexuspilot-gh-pat-v1','nexuspilot-twelvedata-v1','other']) memory.set(key, forbidden);
  memory.set(keys.snapshot, JSON.stringify([snap('legacy', 3)]));
  memory.set(keys.neural, JSON.stringify([neural('old'), neural('hot')]));
  memory.set(keys.kaizen, JSON.stringify([kaizen('old')]));
  memory.set(keys.engines, JSON.stringify({ SMC: true, TREND: false, MEAN_REV: true, extra: forbidden }));
  await server('paper', [single('capital', { startBalance: 5000 }, 50)]);
  await server('snapshot', [item('snapshot', snap('remote', 8), 8)]);
  env.DB.seed(item('kaizen', kaizen('from-server'), 8));
  env.DB.seed(item('neural', neural('from-server'), 8));
  await server('settings', [single('fees','raw', 5)]);
  env.DB.seed(item('m5', m5(106), 10));
  await syncOnce();
  assert.equal(loadStartBalance(), 5000);
  assert.equal((await get(LEGACY,['paper','capital'])).data.startBalance, 1000);
  assert.equal((await get(STATE,['snapshot','remote'])).updated_at, 8);
  assert.equal((await get('kaizen','from-server')).ts, 10);
  assert.equal((await get('neural','from-server')).id, 'from-server');
  assert.equal(await idbCount(SHADOW_STORE), 106);
  assert.equal(loadFeePreset(), 'raw');
  assert.deepEqual(getForexJournal().map(s => s.backupId), ['legacy','remote']);
  assert.deepEqual(await get('kv', 'forex-journal'), getForexJournal());
  assert.ok(!memory.has(keys.snapshot));
  assert.ok(loadKaizen().some(r => r.id === 'from-server'));
  assert.ok(loadNeuralRecords().some(r => r.snapshot.setupId === 'from-server'));
  assert.equal(posted.length, 0);
});
test('migration resumes from IDB after a failed upload, paginates, dedups and never clears local history', async () => {
  await startMigration();
  assert.equal(await stagePage(), true);
  failure = 503;
  await assert.rejects(syncOnce(), /503/);
  assert.equal((await progress()).migrating, true);
  assert.ok((await progress()).pending > 0);
  failure = 0;
  await syncOnce();
  const p = await progress();
  assert.equal(p.migrated, true);
  assert.equal(p.pending, 0);
  assert.ok(p.scanned >= 106);
  assert.equal(await idbCount(SHADOW_STORE), 106);
  assert.equal((await server('snapshot')).rows.length, 2);
  assert.equal((await server('neural')).rows.length, 1); // frozen legacy
  assert.equal(await idbCount('neural'), 3);
  assert.ok((await server('manifest')).rows.length);
  assert.equal((await server('kaizen')).rows.length, 1);
  assert.equal(await idbCount('kaizen'), 2);
  assert.equal((await server('paper')).rows[0].data.startBalance, 5000);
  assert.ok(await get(LEGACY,['snapshot','legacy']));
  assert.equal(posted.filter(r => r.kind === 'm5').length, 105);
  const count = posted.length;
  await startMigration();
  await syncOnce();
  assert.equal(posted.length, count);
});
test('offline writes use real Cockpit writers, one ID per latest edit, retry after HTTP failure', async () => {
  network.onLine = false;
  saveStartBalance(8000);
  saveStartBalance(9000);
  saveFeePreset('standard');
  queueLocal(single('mode', 'off'));
  setEngineToggle('SMC', false);
  queueLocal(single('auto', { mode: 'MANUAL', tp: true, sl: false, tpUsd: null, slUsd: null, timeStopMin: null }));
  assert.ok(takeForexSnapshot({ EURUSD: 1 }, 0));
  assert.ok(appendKaizen(kaizen('live') as any));
  linkKaizenOutcome('live', 'TP', 2);
  assert.ok(saveNeuralRecord(neural('live') as any));
  await persistM5([m5(110) as any], {}, 111 * 300000, 100000);
  await run();
  assert.equal(getStatus().offline, true);
  assert.equal((await progress()).pending, 9);
  network.onLine = true;
  failure = 429;
  await run();
  assert.match(getStatus().error, /429/);
  assert.equal((await progress()).pending, 9);
  failure = 0;
  await run(false, true);
  assert.equal(getStatus().error, '');
  assert.equal((await progress()).pending, 0);
  assert.equal((await server('paper')).rows[0].data.startBalance, 9000);
  assert.equal((await get('kaizen','live')).outcome, 'TP');
  assert.ok((await get(STATE, ['kaizen','live'])).pack);
  assert.equal(getEngineToggles().SMC, false);
  assert.equal(memory.get(keys.mode), 'off');
  assert.equal((await server('settings')).rows.length, 4);
  assert.equal((await server('snapshot')).rows.length, 3);
  assert.equal(await idbCount('neural'), 4);
  assert.ok((await get(STATE,['neural','live'])).pack);
});
test('marking an existing M5 candle and closing a paper entry enqueue updates', async () => {
  await persistM5([], {}, 117 * 300000, 100000);
  const entry = { id: 'J-1', symbol: 'EURUSD', lot: 1, entryPrice: 1, exitPrice: 1.1,
    openTime: '2026-01-01T00:00:00Z', closeTime: '2026-01-01T03:00:00Z' };
  queueLocal(item('paper', entry));
  await syncOnce();
  assert.equal((await get(SHADOW_STORE,[110 * 300000,'EURUSD'])).missed30, true);
  assert.deepEqual((await server('paper')).rows.find(r => r.id === 'entry:J-1').data, entry);
  assert.deepEqual(JSON.parse(memory.get(keys.ledger)!), [entry]);
});
test('reload recovers interrupted localStorage write and removes only its marker after commit', async () => {
  const name = 'nexuspilot-d1-pending:settings:fees';
  memory.set(name, JSON.stringify(single('fees','raw')));
  await prepare();
  assert.ok(!memory.has(name));
  assert.equal((await nextBatch())[0].id, 'fees');
  await syncOnce();
  assert.equal(loadFeePreset(), 'raw');
});
test('a delayed ACK cannot remove a newer offline edit', async () => {
  const time = Date.now() + 100;
  const first = single('capital',{ startBalance: 111 }, time);
  await write(first);
  const ack = await server('paper', [first]);
  await write(single('capital',{ startBalance: 222 }, time));
  await applyPage(ack.rows);
  const pending = await nextBatch();
  assert.equal(pending[0].updated_at, time + 1);
  assert.equal(pending[0].data.startBalance, 222);
  await syncOnce();
  assert.equal(loadStartBalance(), 222);
});
test('newer remote value wins and equal-time retries converge without echo', async () => {
  const time = Date.now() + 200;
  await write(single('capital',{ startBalance: 333 }, time));
  await server('paper', [single('capital',{ startBalance: 444 }, time)]);
  const count = posted.length;
  await syncOnce();
  await syncOnce();
  assert.equal(loadStartBalance(), 444);
  assert.equal(posted.length, count);
  assert.equal((await progress()).pending, 0);
});
test('failed hot projection rolls back cursor and IDB cache, replay then succeeds', async t => {
  const before = await meta('cursor');
  await server('snapshot', [item('snapshot', snap('replay', 99), 99)]);
  quota = keys.snapshot; // D1 must not use the old localStorage key even during replay
  const put = IDBObjectStore.prototype.put;
  const fail = t.mock.method(IDBObjectStore.prototype, 'put', function(this: IDBObjectStore, ...args: any[]) {
    if (this.name === 'kv') throw new DOMException('full', 'QuotaExceededError');
    return put.apply(this, args);
  });
  await assert.rejects(syncOnce());
  assert.equal(await meta('cursor'), before);
  assert.equal(await get(STATE, ['snapshot','replay']), undefined);
  assert.ok(!getForexJournal().some(s => s.backupId === 'replay'));
  fail.mock.restore();
  await syncOnce();
  assert.ok(!memory.has(keys.snapshot));
  quota = '';
  assert.ok(getForexJournal().find(s => s.backupId === 'replay'));
});
test('auth failure is visible, keeps the queue and never persists the shared key', async () => {
  config.key = crypto.randomUUID();
  await write(single('mode', 'shadow'));
  await run();
  assert.match(getStatus().error, /401/);
  assert.equal((await progress()).pending, 1);
  assert.equal(config.key, '');
  config.key = env.SYNC_KEY;
  await run();
  assert.equal(memory.get(keys.mode), 'shadow');
  assert.ok(!JSON.stringify([...memory]).includes(env.SYNC_KEY));
});
test('a different Worker URL cannot silently receive the pending dataset', async () => {
  const old = config.url;
  config.url = 'https://other.invalid';
  try { await assert.rejects(syncOnce(), /URL/); } finally { config.url = old; }
});
test('malformed ACK leaves the complete batch for retry', async () => {
  await write(single('mode', 'off'));
  const real = globalThis.fetch;
  globalThis.fetch = async (url, options) => options?.body ? Response.json({ rows: [] }) : real(url, options);
  try {
    await assert.rejects(syncOnce(), /xác nhận/);
    assert.equal((await progress()).pending, 1);
  } finally { globalThis.fetch = real; }
  await syncOnce();
  assert.equal((await progress()).pending, 0);
  assert.equal(memory.get(keys.mode), 'off');
});

test('pre-backupId snapshots use their time and merge deterministically', async () => {
  const data = { ...snap('unused', 123456), backupId: undefined };
  const row = item('snapshot', data, 100);
  assert.equal(row.id, '123456');
  await server('snapshot', [row]);
  await syncOnce();
  await server('snapshot', [{ ...row, updated_at: 101, data: { ...data, newsHigh: 2 } }]);
  await syncOnce();
  const matches = getForexJournal().filter(s => s.at === data.at);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].newsHigh, 2);
});
