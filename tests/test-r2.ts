import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../sync-worker/src/index.mjs';
import { bucket, database } from '../sync-worker/test/sqlite.mjs';
import { idbCount, request, transaction, SHADOW_STORE } from '../src/lib/idb.ts';
import { config, item, keys, OUT, STATE, WRITES, type Row } from '../src/lib/sync/model.ts';
import { enqueue } from '../src/lib/sync/queue.ts';
import { candidates, progress, meta, setCacheLimit, trimVerified } from '../src/lib/sync/store.ts';
import { makePack, MAX_RAW, MAX_ROWS, PACK_MS, unpack } from '../src/lib/sync/pack.ts';
import { run, syncOnce, getStatus } from '../src/lib/sync/client.ts';

const memory = new Map<string, string>();
let full = false;
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem(k: string, v: string) {
    if (full && k === keys.kaizen) throw new DOMException('full', 'QuotaExceededError');
    memory.set(k, v);
  },
  removeItem: (k: string) => memory.delete(k),
  get length() { return memory.size; }, key: (i: number) => Array.from(memory.keys())[i],
} });
Object.defineProperty(globalThis, 'window', { value: new EventTarget() });
const network = { onLine: true };
Object.defineProperty(globalThis, 'navigator', { value: network });
const env = { DB: database(), ARCHIVE: bucket(), SYNC_KEY: crypto.randomUUID(), COCKPIT_ORIGIN: 'https://cockpit.invalid' };
Object.assign(config, { url: 'https://sync.invalid', key: env.SYNC_KEY });
const k = (id: string, t = 123, outcome = '') => item('kaizen',
  { id, ts: 100, outcome, factors: [], snapshot: { session: 'Á · Mỹ' } }, t);
const n = (id: string, t = 123) => item('neural', {
  id, recordedAt: '2026-01-01T00:00:00Z', assessment: { status: 'not_trained' },
  snapshot: { setupId: id, asOf: '2026-01-01T00:00:00Z', features: { missing: {} }, dedupKey: id },
}, t);
const m = (i: number) => item('m5', { candleT: i * 300000, symbol: 'EURUSD',
  observedAt: (i + 1) * 300000, closedAt: (i + 1) * 300000 }, 123);
const get = (store: string, id: IDBValidKey) => transaction([store], 'readonly', tx => request(tx.objectStore(store).get(id)));
const write = (row: Row) => transaction(WRITES, 'readwrite', tx => enqueue(tx, row));
const head = async () => (await progress()).pack?.rev ?? 0;
const send = async (input: any, options: any) => {
  const req = new Request(input, options);
  req.headers.set('Origin', env.COCKPIT_ORIGIN);
  assert.ok(network.onLine);
  assert.ok(!req.url.includes(config.key));
  if (req.method === 'POST') assert.equal(new URL(req.url).pathname, '/v1/packs');
  return worker.fetch(req, env);
};
globalThis.fetch = send;
async function external(rows: Row[], after: number) {
  const p = await makePack(rows);
  const reply = await send(config.url + '/v1/packs?after=' + after + '&id=' + p.id, {
    method: 'POST', headers: { 'Content-Type': 'application/gzip', 'X-Sync-Key': env.SYNC_KEY }, body: p.body,
  });
  assert.equal(reply.status, 200);
  return (await reply.json()).rows[0];
}

test('canonical mixed gzip, Unicode, stable ID despite order, no local metadata, integrity checks', async () => {
  const a = [n('n'), k('k'), m(2)], b = [...a].reverse();
  b[1] = { ...b[1], data: Object.fromEntries(Object.entries(b[1].data).reverse()) };
  const first = await makePack(a), second = await makePack(b.map(r => ({ ...r, queuedAt: 999 })));
  assert.equal(first.id, second.id);
  const raw = await new Response(new Blob([first.body]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  assert.ok(!raw.includes('queuedAt'));
  const entry = { id: first.id, bytes: first.body.byteLength, raw_bytes: new TextEncoder().encode(raw).length,
    count: 3, rev: 1, first_at: 123, last_at: 123, created_at: 123 };
  const rows = await unpack(first.body, entry);
  assert.deepEqual(rows.map(r => r.kind), ['kaizen', 'm5', 'neural']);
  assert.equal(rows[0].data.snapshot.session, 'Á · Mỹ');
  for (const bad of [{ count: 2 }, { id: 'a'.repeat(64) }, { last_at: 124 }, { raw_bytes: entry.raw_bytes - 1 }])
    await assert.rejects(unpack(first.body, { ...entry, ...bad }), /Sai/);
  await assert.rejects(makePack([k('k'), k('k')]));
});

test('row limit and UTF-8 byte limit split instead of cutting a record', async () => {
  const rows = Array.from({ length: 300 }, (_, i) => k('key-' + i));
  assert.equal((await makePack(rows)).count, MAX_ROWS);
  for (const row of rows) row.data.factors = ['€'.repeat(10000)];
  const packed = await makePack(rows);
  assert.equal(packed.count, Math.floor(MAX_RAW / 30150));
});

test('frozen D1 + newer R2 + v5 outbox of 601 rows survive offline and resume in bounded packs', async () => {
  env.DB.seed(k('both', 100, 'old'));
  env.DB.seed(n('D1'));
  env.DB.seed(m(1));
  await external([k('both', 150, 'new'), n('R2')], 0);
  network.onLine = false;
  await transaction(WRITES, 'readwrite', async tx => {
    // v5 shape from before upgrade. No queuedAt and no new store.
    for (const r of [k('both', 120, 'pending'), ...Array.from({ length: 600 }, (_, i) => n('old-' + i))]) {
      await request(tx.objectStore(STATE).put({ kind: r.kind, id: r.id, updated_at: r.updated_at, rev: 0 }));
      await request(tx.objectStore(OUT).put(r));
    }
  });
  await run();
  assert.equal((await progress()).pending, 601);
  network.onLine = true;
  await run();
  assert.equal(getStatus().error, '');
  assert.equal((await progress()).pending, 0);
  assert.equal((await get('kaizen', 'both')).outcome, 'new');
  assert.equal(await idbCount('neural'), 602);
  assert.equal(await idbCount(SHADOW_STORE), 1);
  assert.equal(env.ARCHIVE.puts, 4);
  assert.equal(await head(), 4);
  assert.equal(env.DB.prepare('SELECT count(*) AS total FROM sync_records').bind().all().results[0].total, 3);
  await syncOnce();
  assert.equal(env.ARCHIVE.puts, 4);
});

test('background polls batch 190 rows for ten minutes, same-ID edits do not postpone a pack', async () => {
  const start = Date.now(), now = Date.now;
  try {
    Date.now = () => start;
    for (let i = 0; i < 190; i++) await write(k('tick' + i, start));
    const before = await head();
    Date.now = () => start + PACK_MS - 1;
    await write(k('tick1', Date.now(), 'TP'));
    await syncOnce(false);
    assert.equal(await head(), before);
    assert.equal((await progress()).archivePending, 190);
    Date.now = () => start + PACK_MS;
    assert.equal((await candidates(false)).rows.length, 190);
    await syncOnce(false);
    assert.equal(await head(), before + 1);
    assert.equal((await get('kaizen', 'tick1')).outcome, 'TP');
  } finally { Date.now = now; }
});

test('quota 503 and interrupted gzip download preserve outbox and cursor until verified replay', async () => {
  const before = await head(), puts = env.ARCHIVE.puts;
  await write(k('retry'));
  try {
    globalThis.fetch = async (url, options) => options?.body
      ? Response.json({ error: 503, code: 'D1_QUOTA' }, { status: 503 }) : send(url, options);
    await run(false, true);
    assert.match(getStatus().error, /hạn mức D1/);
    assert.equal((await progress()).pending, 1);
    globalThis.fetch = async (url, options) => String(url).includes('/packs?id=')
      ? new Response(new Uint8Array([0])) : send(url, options);
    await assert.rejects(syncOnce(), /SHA-256/);
    assert.equal((await progress()).pending, 1);
    assert.equal(await head(), before);
  } finally { globalThis.fetch = send; }
  await syncOnce();
  assert.equal((await progress()).pending, 0);
  assert.equal(env.ARCHIVE.puts, puts + 1);
});

test('local storage quota during apply rolls back manifest checkpoint and pending delete', async () => {
  const before = await head();
  await write(k('storage'));
  full = true;
  try { await assert.rejects(syncOnce(), /full/); } finally { full = false; }
  assert.equal(await head(), before);
  assert.equal((await progress()).pending, 1);
  assert.ok(!await get('kaizen', 'storage'));
  await syncOnce();
  assert.equal(await head(), before + 1);
  assert.equal((await progress()).pending, 0);
});

test('two writers with overlapping and unique IDs reconcile on 409 and preserve disjoint rows', async () => {
  const before = await head();
  await write(k('same', 300, 'A'));
  await write(n('only-A'));
  let inserted = false;
  globalThis.fetch = async (url, options) => {
    if (options?.body && !inserted) {
      inserted = true;
      await external([k('same', 300, 'B'), n('only-B')], before);
    }
    return send(url, options);
  };
  try { await syncOnce(); } finally { globalThis.fetch = send; }
  assert.equal((await get('kaizen','same')).outcome, 'B');
  assert.equal((await progress()).pack?.count, 1); // A resubmitted only its disjoint tail
  assert.equal(await head(), before + 2);
  for (const id of ['only-A','only-B']) assert.ok(await get('neural', id));
  assert.equal((await progress()).pending, 0);
  await external([k('same', 200, 'late')], await head());
  await syncOnce();
  assert.equal((await get('kaizen','same')).outcome, 'B');
});

test('a newer local write racing verified read-back remains pending and subsequently wins', async () => {
  const before = await head();
  await write(k('race', 100, 'old'));
  let edited = false;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/packs?id=') && !edited) {
      edited = true;
      await write(k('race', 101, 'new'));
    }
    return send(url, options);
  };
  try { await syncOnce(); } finally { globalThis.fetch = send; }
  assert.equal(await head(), before + 2);
  assert.equal((await get('kaizen', 'race')).outcome, 'new');
  assert.equal((await progress()).pending, 0);
});

test('manifest gaps cannot advance the checkpoint and authentication stays out of storage', async () => {
  const before = await head(), valid = await meta<any>('lastPack');
  globalThis.fetch = async (url, options) => String(url).includes('/manifest?')
    ? Response.json({ rows: [{ ...valid, rev: before + 2 }], next: before + 2, more: false }) : send(url, options);
  try { await assert.rejects(syncOnce(), /manifest/); } finally { globalThis.fetch = send; }
  assert.equal(await head(), before);
  assert.ok(!JSON.stringify([...memory]).includes(env.SYNC_KEY));
});

test('cache cleanup needs consent and a verified pack, preserves hot, changed and queued Neural rows', async () => {
  const entry = await external(['keep-hot','keep-edit','keep-pending','remove'].map(id => n(id)), await head());
  await syncOnce();
  const bytes = env.ARCHIVE.objects.get('v1/' + entry.id + '.json.gz').buffer;
  assert.equal(await trimVerified(entry, bytes), 0);
  await setCacheLimit(true);
  await assert.rejects(trimVerified(entry, bytes.slice(0, -1)));
  assert.ok(await get('neural', 'remove'));
  memory.set(keys.neural, JSON.stringify([n('keep-hot').data]));
  await write(n('keep-pending', 800));
  await transaction(['neural'], 'readwrite', tx =>
    request(tx.objectStore('neural').put({ ...n('keep-edit').data, extra: 1 })));
  assert.equal(await trimVerified(entry, bytes), 1);
  assert.equal(await get('neural', 'remove'), undefined);
  for (const id of ['keep-hot','keep-edit','keep-pending','D1']) assert.ok(await get('neural', id));
  assert.equal((await progress()).pending, 1);
  assert.equal(await trimVerified(entry, bytes), 0);
  await setCacheLimit(false);
  await syncOnce();
});

test('one synthetic day at 19 rows/min: 144 mixed gzip packs, 27360 rows, zero new heavy D1 rows', async () => {
  const before = await head(), puts = env.ARCHIVE.puts;
  const previous = env.DB.prepare('SELECT count(*) AS n FROM sync_records').bind().all().results[0].n;
  let count = 0, bytes = 0, raw = 0;
  for (let i = 0; i < 144; i++) {
    const rows = Array.from({ length: 190 }, (_, j) => {
      const index = 10000 + i * 190 + j;
      const r = j < 105 ? n('NN-' + index) : j < 165 ? k('K-' + index) : m(index);
      r.data.fixture = 'synthetic'.repeat(j < 105 ? 400 : j < 165 ? 180 : 80);
      return r;
    });
    const entry = await external(rows, before + i);
    raw += entry.raw_bytes;
    bytes += entry.bytes;
    count += entry.count;
  }
  assert.ok(bytes < raw);
  assert.equal(count, 27360);
  assert.equal(env.ARCHIVE.puts - puts, 144);
  assert.equal(env.DB.prepare('SELECT count(*) AS n FROM sync_records').bind().all().results[0].n, previous);
});

test('fresh synthetic profile replays the brief counts from D1 then verified R2 without touching legacy rows', async () => {
  // Isolated fake-indexeddb and in-memory SQLite fixtures only.
  const stores = [OUT, STATE, 'syncLegacy', 'syncMeta', SHADOW_STORE, 'neural', 'kaizen'];
  await transaction(stores, 'readwrite', async tx => {
    for (const store of stores) await request(tx.objectStore(store).clear());
  });
  memory.clear();
  env.DB = database();
  env.ARCHIVE = bucket();
  for (let i = 1; i <= 305; i++) env.DB.seed(item('snapshot', {
    at: i, prices: {}, heat: {}, sentiment: {}, newsTop: [], backupId: 's' + i,
  }, i));
  for (let i = 1; i <= 2839; i++) env.DB.seed(m(i));
  for (let i = 1; i <= 7102; i++) env.DB.seed(k('K' + i));
  for (let i = 1; i <= 12459; i++) env.DB.seed(n('N' + i));
  await external([k('K2', 400, 'TP'), n('new')], 0);
  await syncOnce();
  assert.equal(await meta('cursor'), 22705);
  assert.equal(await head(), 1);
  assert.equal((await get('kv', 'forex-journal')).length, 305);
  assert.ok(!memory.has(keys.snapshot));
  assert.equal(await idbCount(SHADOW_STORE), 2839);
  assert.equal(await idbCount('kaizen'), 7102);
  assert.equal(await idbCount('neural'), 12460);
  assert.equal((await get('kaizen','K2')).outcome, 'TP');
  const legacy = env.DB.prepare('SELECT count(*) AS n, max(rev) AS hi FROM sync_records').bind().all().results[0];
  assert.equal(legacy.n, 22705);
  assert.equal(legacy.hi, 22705);
  assert.equal((await progress()).pending, 0);
  assert.equal(env.ARCHIVE.puts, 1);
});
