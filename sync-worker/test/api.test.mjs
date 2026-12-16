import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';
import { database } from './sqlite.mjs';

const origin = 'https://mt5-mrbit-2026-v2.onrender.com';
// Optional local workerd run on an empty, disposable D1 database.
const local = process.env.LOCAL_WRANGLER === '1';
const env = { COCKPIT_ORIGIN: origin, SYNC_KEY: local ? process.env.LOCAL_TEST_KEY : crypto.randomUUID(), DB: database() };
const base = local ? 'http://127.0.0.1:8787' : 'https://example.invalid';
function api(path, rows, extra = {}, method = rows ? 'POST' : 'GET', bindings = env) {
  const headers = new Headers({ Origin: origin, 'X-Sync-Key': env.SYNC_KEY, 'Content-Type': 'application/json' });
  for (const [key, value] of Object.entries(extra)) {
    if (value === null) headers.delete(key); else headers.set(key, value);
  }
  const req = new Request(base + '/v1/' + path, {
    method, headers, body: rows ? (typeof rows === 'string' ? rows : JSON.stringify({ rows })) : undefined,
  });
  return local ? fetch(req) : worker.fetch(req, bindings);
}
async function ok(path, rows) {
  const r = await api(path, rows);
  assert.equal(r.status, 200, path);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
  return r.json();
}
const snap = (id, updated_at = 10, price = 1) => ({ id, updated_at, data: {
  backupId: id, at: 1, prices: { EURUSD: price }, heat: {}, sentiment: {}, newsHigh: 0, newsTop: [],
} });

test('CORS allows only the configured origin and approved preflight headers', async () => {
  const opts = { 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type, X-Sync-Key', 'X-Sync-Key': null };
  const r = await api('m5', null, opts, 'OPTIONS');
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
  assert.match(r.headers.get('Access-Control-Allow-Headers'), /X-Sync-Key/);
  for (const Origin of [null, 'null', origin + '.invalid']) {
    for (const method of ['GET', 'OPTIONS']) {
      const response = await api('m5', null, { ...opts, Origin }, method);
      assert.equal(response.status, 403);
      assert.equal(response.headers.has('Access-Control-Allow-Origin'), false);
    }
  }
  assert.equal((await api('m5', null, { ...opts, 'Access-Control-Request-Headers': 'X-Other' }, 'OPTIONS')).status, 403);
});
test('missing and wrong key rejected for reads and writes', async () => {
  for (const key of [null, crypto.randomUUID()]) {
    for (const rows of [null, [snap('unauthorized')]]) {
      assert.equal((await api('snapshot', rows, { 'X-Sync-Key': key })).status, 401);
    }
  }
  assert.deepEqual((await ok('snapshot')).rows, []);
});
test('batch creates two snapshots and returns canonical rows', async () => {
  const result = await ok('snapshot', [snap('A'), snap('B')]);
  assert.deepEqual(result.rows.map(r => r.id).sort(), ['A', 'B']);
  assert.ok(result.rows.every(r => r.rev > 0 && r.kind === 'snapshot'));
});
test('same timestamp pages safely with revision, since is exclusive', async () => {
  const a = await ok('snapshot?limit=1&since=9');
  assert.equal(a.more, true);
  const b = await ok('snapshot?limit=1&since=9&after=' + a.next);
  assert.equal(b.more, false);
  assert.deepEqual([a.rows[0].id, b.rows[0].id], ['A','B']);
  assert.equal((await ok('snapshot?since=10')).rows.length, 0);
});
test('LWW advances revision once, older/equal retries return the actual winner', async () => {
  const before = (await ok('changes')).next;
  const winner = (await ok('snapshot', [snap('A', 20, 3)])).rows[0];
  assert.ok(winner.rev > before);
  for (const t of [9, 10, 20]) assert.deepEqual((await ok('snapshot', [snap('A', t, 8)])).rows[0], winner);
  assert.deepEqual((await ok('changes?after=' + before)).rows, [winner]);
  assert.deepEqual((await ok('snapshot?since=10')).rows, [winner]);
});
test('a late historical insert is visible after a newer watermark', async () => {
  const before = (await ok('changes')).next;
  await ok('snapshot', [snap('late', 1)]);
  assert.deepEqual((await ok('changes?after=' + before)).rows.map(r => r.id), ['late']);
});
test('v1 still reads legacy kinds separately but rejects new per-row archive writes', async () => {
  for (const [kind, id, data] of [
    ['m5', '300000:EURUSD', { candleT: 300000, symbol: 'EURUSD', observedAt: 610000, closedAt: 600000 }],
    ['neural','A', { id: 'A', snapshot: { setupId: 'A', features: { missing: {} }, dedupKey: 'a' }, assessment: {} }],
    ['kaizen','A', { id: 'A', ts: 9, snapshot: { session: 'London' }, factors: [] }],
    ['paper','capital', { startBalance: 5000 }],
    ['settings','fees', { value: 'standard' }],
  ]) {
    if (['kaizen','neural','m5'].includes(kind)) {
      assert.equal((await api(kind, [{ id, data, updated_at: 5 }])).status, 409);
      if (local) continue;
      env.DB.seed({ kind, id, data, updated_at: 5 });
    } else await ok(kind, [{ id, data, updated_at: 5 }]);
    const result = await ok(kind + '?since=4');
    assert.deepEqual(result.rows.map(r => r.data), [data]);
  }
  assert.equal(new Set((await ok('changes')).rows.map(r => r.kind)).size, local ? 3 : 6);
});
test('invalid or duplicate rows reject the entire batch before writing', async () => {
  for (const rows of [[snap('new'), snap('bad', -1)], [snap('new'), snap('new')], [snap('new', Date.now() + 600000)],
    [], [{ ...snap('new'), id: 'mismatch' }], Array.from({ length: 33 }, (_, i) => snap(String(i)))]) {
    assert.equal((await api('snapshot', rows)).status, 400);
  }
  assert.equal((await ok('snapshot')).rows.length, 3);
});
test('forbids arbitrary local storage keys, extra account and setting fields', async () => {
  for (const [kind,id,data] of [['settings','nexuspilot-gh-pat-v1',{}], ['settings','mode',{ value: 'off', extra: 1 }],
    ['paper','capital',{ startBalance: 5000, extra: 1 }], ['settings','fees',{ value: 'bad' }]]) {
    assert.equal((await api(kind, [{ id, data, updated_at: 2 }])).status, 400);
  }
});
test('malformed requests, oversized payloads, bad path, method and cursor', async () => {
  assert.equal((await api('snapshot', '{')).status, 400);
  assert.equal((await api('snapshot', [snap('A')], { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await api('snapshot', 'x'.repeat(262145))).status, 413);
  const row = snap('big'); row.data.newsTop = ['a'.repeat(32768)];
  assert.equal((await api('snapshot', [row])).status, 413);
  assert.equal((await api('unknown')).status, 404);
  assert.equal((await api('changes', [row])).status, 405);
  for (const q of ['after=-1', 'limit=0', 'limit=51', 'since=1.1']) assert.equal((await api('changes?' + q)).status, 400);
});
test('maximum 32-row batch reads back without losing rows', async () => {
  const rows = Array.from({ length: 32 }, (_, i) => snap('full-' + i, 90));
  assert.equal((await ok('snapshot', rows)).rows.length, 32);
  assert.equal((await ok('snapshot?since=89')).rows.length, 32);
});
if (!local) test('fails closed on missing secret or database failure, without revealing errors', async () => {
  for (const bindings of [{ ...env, SYNC_KEY: '' }, { ...env, DB: undefined }]) {
    const r = await api('changes', null, {}, 'GET', bindings);
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: 503, code: bindings.DB ? 'CONFIG' : 'D1_ERROR' });
  }
});
