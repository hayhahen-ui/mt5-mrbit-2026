import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import worker from '../src/index.mjs';
import { database, bucket } from './sqlite.mjs';

const origin = 'https://mt5-mrbit-2026-v2.onrender.com';
const fixture = () => ({ COCKPIT_ORIGIN: origin, SYNC_KEY: crypto.randomUUID(), DB: database(), ARCHIVE: bucket() });
const row = (id = 'A', updated_at = 100) => ({
  kind: 'kaizen', id, updated_at, data: { id, ts: 3, snapshot: { session: 'Tokyo' }, factors: [] },
});
function api(env, path, body, extra = {}, method = body ? 'POST' : 'GET') {
  const headers = { Origin: origin, 'X-Sync-Key': env.SYNC_KEY, 'Content-Type': 'application/gzip', ...extra };
  return worker.fetch(new Request('https://sync.invalid/v1/' + path, { headers, method, body }), env);
}
function pack(rows = [row()], level = 6) {
  const raw = JSON.stringify(rows);
  return { id: createHash('sha256').update(raw).digest('hex'), body: gzipSync(raw, { level }) };
}
const put = (env, p, after = 0) => api(env, 'packs?id=' + p.id + '&after=' + after, p.body);
const manifest = async (env, after = 0) => (await api(env, 'manifest?after=' + after)).json();

test('same origin, preflight and manually supplied key cover manifest, upload and download', async () => {
  const env = fixture();
  for (const [path, data] of [['manifest'], ['packs?id=' + pack().id], ['packs', pack().body]]) {
    assert.equal((await api(env, path, data, { Origin: origin + '.invalid' })).status, 403);
    assert.equal((await api(env, path, data, { 'X-Sync-Key': '' })).status, 401);
    const options = await api(env, path, undefined, { 'Access-Control-Request-Method': data ? 'POST' : 'GET',
      'Access-Control-Request-Headers': 'X-Sync-Key, Content-Type', 'X-Sync-Key': '' }, 'OPTIONS');
    assert.equal(options.status, 204);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), origin);
  }
  assert.equal((await api(env, 'packs?id=' + pack().id)).status, 404);
  assert.equal(env.ARCHIVE.reads, 0);
});

test('same rows, different gzip streams and retries give exactly one manifest and one object', async () => {
  const env = fixture(), first = pack(), other = pack([row()], 0);
  const reply = await put(env, first);
  assert.equal(reply.status, 200);
  assert.deepEqual(await (await put(env, other)).json(), await reply.json());
  const page = await manifest(env);
  assert.equal(page.next, 1);
  assert.equal(page.rows[0].bytes, first.body.length);
  assert.equal(env.ARCHIVE.puts, 1);
  const obj = await api(env, 'packs?id=' + first.id);
  assert.equal(obj.headers.get('Content-Type'), 'application/gzip');
  assert.deepEqual(JSON.parse(gunzipSync(await obj.arrayBuffer()).toString()), [row()]);
  assert.deepEqual((await (await api(env, 'changes')).json()).rows, []);
});

test('concurrent writers are fenced, stale base cannot put, catch-up allows distinct tail', async () => {
  const env = fixture(), a = pack(), b = pack([row('B')]);
  const attempts = await Promise.all([put(env, a), put(env, b)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200,409]);
  const retry = attempts[0].ok ? b : a;
  assert.equal((await put(env, retry)).status, 409);
  assert.equal(env.ARCHIVE.puts, 1);
  assert.equal((await put(env, retry, 1)).status, 200);
  assert.equal((await manifest(env, 1)).rows[0].rev, 2);
});

test('rejects gzip bombs, invalid hash, bad IDs, light rows, duplicates and invalid cursor', async () => {
  const env = fixture(), p = pack();
  for (const rows of [[row(), row()], [], [row('Z'),row('A')], [{ ...row(), id: 'B' }],
    [{ ...row(), kind: 'paper' }], [row('A', Date.now() + 600000)]]) {
    assert.equal((await put(env, pack(rows))).status, 400);
  }
  assert.equal((await put(env, { ...p, body: Buffer.from('bad') })).status, 400);
  assert.equal((await put(env, { ...p, id: '0'.repeat(64) })).status, 400);
  assert.equal((await put(env, pack(['a'.repeat(800000)]))).status, 413);
  assert.equal((await put(env, { ...p, body: Buffer.alloc(800000) })).status, 413);
  assert.equal((await api(env, 'manifest?after=-1')).status, 400);
  assert.equal((await api(env, 'packs?id=' + p.id, p.body)).status, 400);
  assert.equal((await api(env, 'packs?id=../bad')).status, 400);
  assert.equal(env.ARCHIVE.puts, 0);
});

test('failure after put keeps unpublished object private, retry repairs without another put', async () => {
  const env = fixture(), p = pack(), db = env.DB;
  const original = db.batch;
  const logs = [], log = console.error;
  console.error = value => logs.push(value);
  db.batch = () => { throw new Error('D1_ERROR', { cause: new Error('daily rows written quota ' + env.SYNC_KEY) }); };
  try {
    const failed = await put(env, p);
    assert.deepEqual(await failed.json(), { error: 503, code: 'D1_QUOTA' });
    assert.ok(logs[0].includes('daily rows written') && !logs[0].includes(env.SYNC_KEY));
  } finally { db.batch = original; console.error = log; }
  assert.equal((await api(env, 'packs?id=' + p.id)).status, 404);
  assert.equal((await manifest(env)).next, 0);
  assert.equal((await put(env, p)).status, 200);
  assert.equal((await manifest(env)).next, 1);
  assert.equal(env.ARCHIVE.puts, 1);
});

test('expired writer with a different retry payload completes publication then requires a fresh base', async () => {
  const env = fixture(), db = env.DB, original = db.batch;
  db.batch = () => { throw Error('D1 fault'); };
  assert.equal((await put(env, pack())).status, 503);
  db.batch = original;
  db.prepare('UPDATE archive_writer SET expires=?').bind(1).all();
  const other = pack([row('B')]);
  assert.equal((await put(env, other)).status, 409);
  assert.equal((await manifest(env)).rows[0].id, pack().id);
  assert.equal((await put(env, other, 1)).status, 200);
  assert.equal(env.ARCHIVE.puts, 2);
});

test('R2 quota, expired empty lease and missing object fail closed', async () => {
  const env = fixture(), original = env.ARCHIVE.put;
  env.ARCHIVE.put = () => { throw Error('quota exceeded'); };
  const p = pack();
  assert.deepEqual(await (await put(env, p)).json(), { error: 503, code: 'R2_QUOTA' });
  assert.equal((await manifest(env)).next, 0);
  env.ARCHIVE.put = original;
  env.DB.prepare('UPDATE archive_writer SET expires=?').bind(1).all();
  assert.equal((await put(env, p)).status, 200);
  env.ARCHIVE.objects.clear();
  assert.equal((await api(env, 'packs?id=' + p.id)).status, 503);
});

test('manifest paginates without gaps or heavy D1 rows', async () => {
  const env = fixture();
  for (let i = 0; i < 52; i++) assert.equal((await put(env, pack([row('K' + i)]), i)).status, 200);
  const first = await manifest(env);
  assert.equal(first.more, true);
  assert.equal(first.next, 50);
  const end = await manifest(env, first.next);
  assert.equal(end.more, false);
  assert.deepEqual(end.rows.map(r => r.rev), [51, 52]);
  assert.deepEqual((await (await api(env, 'changes')).json()).rows, []);
});
