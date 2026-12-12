import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createHash, webcrypto } from 'node:crypto';
import 'fake-indexeddb/auto';
import { db, idbClear, idbCount, idbGetAll, idbPut, request, transaction } from '../src/lib/idb.ts';
import { KAIZEN_KEY } from '../src/lib/kaizen.ts';
import { POSITIONS_KEY, savePositions } from '../src/lib/positions.ts';
import { bearer, config, connect, folderReady, forgetToken, saveConfig, setConfirmedFolder } from '../src/lib/archive/auth.ts';
import { SUMMARY_KEY, verifyBytes, mergeManifest } from '../src/lib/archive/model.ts';
import { archiveGet, checkpoint, epoch } from '../src/lib/archive/store.ts';
import {
  KAIZEN_BATCH, KAIZEN_SUMMARY_KEY, KAIZEN_WARN, currentKaizenJob, freezeKaizen, kaizenSummaries,
  listKaizenArchives, packKaizen, prepareKaizenFolder, protection, restoreKaizen, uploadKaizen,
} from '../src/lib/kaizenArchive.ts';

const storage = new Map<string,string>();
let full = '';
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (key === full) throw new Error('quota');
    storage.set(key, value);
  },
} });
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: {} });
Object.defineProperty(navigator, 'locks', { value: {
  request: (name: string, _: unknown, cb: Function) => {
    assert.equal(name, 'nexuspilot-kaizen-archive');
    return cb({});
  },
} });
Object.defineProperty(globalThis, 'window', { value: Object.assign(new EventTarget(), {
  google: { accounts: { oauth2: { initTokenClient: (opts: any) => ({
    requestAccessToken: () => opts.callback({ access_token: opts.client_id, expires_in: 3600, scope: opts.scope }),
  }) } } },
}) });
after(() => { forgetToken(); forgetToken('kaizen'); });
async function login() {
  saveConfig({ client: 'k-client', folder: 'kaizen-dir' }, 'kaizen');
  await connect('k-client', 'kaizen');
  setConfirmedFolder('kaizen-dir', 'kaizen');
}
const md5 = async (blob: Blob) => createHash('md5').update(new Uint8Array(await blob.arrayBuffer())).digest('hex');
const write = (rows: object[]) => transaction(['kaizen'], 'readwrite', tx =>
  Promise.all(rows.map(r => request(tx.objectStore('kaizen').put(r)))));

test('IDB v3 → v4 giữ dữ liệu 4 store cũ, thêm kaizenArchive, không index ts', async () => {
  const old = indexedDB.open('nexuspilot-v1', 3);
  old.onupgradeneeded = () => {
    for (const name of ['kaizen', 'neural', 'neuralArchive']) {
      const store = old.result.createObjectStore(name, { keyPath: 'id' });
      if (name === 'neural') store.createIndex('snapshot.asOf', 'snapshot.asOf');
      store.add({ id: 'old', ts: 10 });
    }
    const log = old.result.createObjectStore('m5ShadowLog', { keyPath: ['candleT','symbol'] });
    log.createIndex('due','due');
    log.add({ candleT: 7, symbol: 'XAUUSD', due: 8 });
  };
  (await request(old)).close();
  const upgraded = await db();
  assert.equal(upgraded.version, 4);
  assert.equal(upgraded.transaction('kaizenArchive').objectStore('kaizenArchive').keyPath, 'id');
  assert.equal(upgraded.transaction('kaizen').objectStore('kaizen').indexNames.length, 0);
  for (const name of ['kaizen','neural','neuralArchive'])
    assert.deepEqual(await request(upgraded.transaction(name).objectStore(name).get('old')), { id: 'old', ts: 10 });
  assert.deepEqual(await request(upgraded.transaction('m5ShadowLog').objectStore('m5ShadowLog').index('due').get(8)),
    { candleT: 7, symbol: 'XAUUSD', due: 8 });
});

test('Kaizen có phiên Drive, xác nhận folder và summary riêng, không tự đóng gói', async t => {
  saveConfig({ client: 'n-client', folder: 'neural-dir' });
  await connect('n-client');
  setConfirmedFolder('neural-dir');
  await login();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(url, /files\/kaizen-dir\?/);
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer k-client');
    return Response.json({ id: 'kaizen-dir', name: 'NexusPilot-Kaizen', mimeType: 'application/vnd.google-apps.folder' });
  });
  await prepareKaizenFolder();
  assert.ok(folderReady() && folderReady('kaizen'));
  assert.equal(bearer(), 'n-client');
  assert.equal(config().folder, 'neural-dir');
  assert.notEqual(KAIZEN_SUMMARY_KEY, SUMMARY_KEY);
  assert.equal(await currentKaizenJob(), undefined);
  forgetToken('kaizen');
  assert.ok(folderReady() && !folderReady('kaizen'));
});

test('Cursor id, ts min/max số, bảo vệ nóng và vị thế chưa có outcome kể cả lỗi ghi vị thế', async () => {
  await idbClear('kaizen');
  const rows = [{ id: 'a', ts: 90, outcome: 'WIN' }, { id: 'b', ts: 0, note: 'đóng\ngói' },
    { id: 'c', ts: 45 }, { id: 'hot', ts: 100 }, { id: 'open', ts: 101 }, { id: 'ram', ts: 102 }];
  await write(rows);
  storage.set(KAIZEN_KEY, JSON.stringify([rows[3]]));
  storage.set(POSITIONS_KEY, JSON.stringify([{ kaizenId: 'a' }, { kaizenId: 'open' }]));
  full = POSITIONS_KEY;
  savePositions([{ kaizenId: 'ram' } as any]);
  full = '';
  const { payload, info } = await packKaizen(protection());
  assert.deepEqual(payload.ids, ['a','b','c']);
  assert.equal(info.format, 'kaizen-v1');
  assert.deepEqual([info.count, info.fromTs, info.toTs], [3, 0, 90]);
  assert.match(info.name, /^kaizen-\d{8}-0-90\.jsonl\.gz$/);
  verifyBytes(info, { size: payload.blob.size, md5Checksum: await md5(payload.blob) });
  const lines = await new Response(payload.blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
  assert.deepEqual(lines.trimEnd().split('\n').map(s => JSON.parse(s)), rows.slice(0,3));
  assert.equal(await idbCount('kaizen'), 6);
  savePositions([]);
  storage.delete(KAIZEN_KEY);
});

test('Dừng an toàn khi thiếu ID, ts không hữu hạn hoặc danh sách bảo vệ hỏng', async () => {
  for (const bad of [{ id: '', ts: 1 }, { id: 'bad', ts: NaN }, { id: 'bad', ts: '1' }]) {
    await idbClear('kaizen');
    await idbPut('kaizen', bad);
    await assert.rejects(packKaizen(protection()), /ts/);
    assert.equal(await idbCount('kaizen'), 1);
  }
  for (const key of [KAIZEN_KEY, POSITIONS_KEY]) {
    storage.set(key, '{}');
    assert.throws(protection);
    storage.delete(key);
  }
});

test('15.000 chỉ cảnh báo, đóng gói tối đa 10.000, reset chỉ hủy epoch và payload Kaizen', async () => {
  await login();
  await idbClear('kaizen');
  assert.equal(KAIZEN_WARN, 15000);
  assert.equal(KAIZEN_BATCH, 10000);
  await write(Array.from({ length: KAIZEN_WARN }, (_, i) => ({ id: String(i).padStart(5,'0'), ts: i })));
  assert.equal(await currentKaizenJob(), undefined);
  assert.equal(await freezeKaizen(packKaizen), 10000);
  const job = (await currentKaizenJob())!;
  assert.equal(job.toTs, 9999);
  assert.equal(await idbCount('kaizen'), 15000);
  await assert.rejects(freezeKaizen(packKaizen), /chờ tải/);
  const neuralEpoch = await epoch();
  await idbClear('kaizen');
  assert.notEqual(await epoch('kaizenArchive'), job.epoch);
  assert.equal(await archiveGet('payload','kaizenArchive'), undefined);
  assert.equal(await currentKaizenJob(), undefined);
  await assert.rejects(checkpoint(job), /đã được xóa/);
  assert.equal(await epoch(), neuralEpoch);
  assert.deepEqual(await archiveGet('old'), { id: 'old', ts: 10 });
  assert.equal(await idbCount('neural'), 1);
});

// Mô phỏng HTTP và GIS. Dùng nguyên đường upload, checkpoint, manifest và restore của ứng dụng.
test('Drive lỗi giữ local, retry cùng ID, xác nhận manifest rồi mới dọn, restore không ghi đè', async t => {
  await idbClear('kaizen');
  await login();
  storage.set(SUMMARY_KEY, '[]');
  const initial = ['a','b','c','d','e','f'].map((id, ts) => ({ id, ts }));
  await write(initial);
  assert.equal(await freezeKaizen(packKaizen), 6);
  let meta: any, media: Blob | undefined, manifestName = '', manifest: any[] = [];
  let fault = 'md5', uploads = 0;
  const session = 'https://www.googleapis.com/session/kaizen';
  Object.defineProperty(globalThis, 'XMLHttpRequest', { configurable: true, value: class {
    status = 200;
    onload!: () => void;
    open(method: string, url: string) {
      assert.equal(method, 'POST');
      assert.match(url, /uploadType=resumable/);
    }
    setRequestHeader(name: string, value: string) {
      if (name === 'Authorization') assert.equal(value, 'Bearer k-client');
    }
    getResponseHeader() { return session; }
    send(body: string) { meta = JSON.parse(body); this.onload(); }
  } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'XMLHttpRequest'); });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer k-client');
    const u = new URL(url);
    const path = u.pathname;
    if (url === session) {
      uploads++;
      media = init.body as Blob;
      meta = { ...meta, size: String(media.size), md5Checksum: await md5(media), createdTime: '2026-12-12T00:00:00Z' };
      return Response.json(meta);
    }
    if (path.endsWith('/generateIds')) return Response.json({ ids: ['remote'] });
    if (path.endsWith('/remote')) {
      if (!media) return new Response('', { status: 404 });
      if (u.searchParams.has('alt')) return new Response(fault === 'download' ? new Blob(['tampered']) : media);
      if (fault === 'md5') return Response.json({ ...meta, md5Checksum: '0'.repeat(32) });
      if (fault === 'size') return Response.json({ ...meta, size: String(media.size + 1) });
      return Response.json(meta);
    }
    if (path.endsWith('/manifest')) {
      if (init.method === 'PATCH') {
        if (fault === 'patch') return new Response('', { status: 403 });
        manifest = JSON.parse(String(init.body));
        return Response.json({});
      }
      return Response.json(fault === 'readback' ? [] : manifest);
    }
    assert.ok(path.endsWith('/files'));
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.parents, ['kaizen-dir']);
      manifestName = body.name;
      return Response.json({ id: 'manifest' });
    }
    const q = u.searchParams.get('q')!;
    assert.match(q, /'kaizen-dir' in parents/);
    const files: any[] = manifestName ? [{ id: 'manifest', name: manifestName, size: manifest.length ? '250' : '0' }] : [];
    if (!q.includes('name =') && media) files.push(meta);
    return Response.json({ files });
  });

  for (const [kind, error] of [['md5', /MD5/], ['size', /Size/], ['patch', /403/],
    ['readback', /Manifest/], ['quota', /quota/]] as const) {
    fault = kind;
    full = kind === 'quota' ? KAIZEN_SUMMARY_KEY : '';
    await assert.rejects(uploadKaizen(), error);
    assert.deepEqual(await idbGetAll('kaizen'), initial);
    assert.ok(await archiveGet('payload', 'kaizenArchive'));
    assert.equal((await currentKaizenJob())?.status, 'uploading');
    assert.deepEqual(kaizenSummaries(), []);
  }
  fault = full = '';
  // Gây lỗi sau khi tất cả lệnh xóa bản lạnh đã chạy, trước khi transaction commit.
  const original = IDBObjectStore.prototype.delete;
  const failCleanup = t.mock.method(IDBObjectStore.prototype, 'delete', function(this: IDBObjectStore, key: IDBValidKey) {
    if (this.name === 'kaizenArchive' && key === 'payload') throw new Error('cleanup failed');
    return original.call(this, key);
  });
  await assert.rejects(uploadKaizen(), /cleanup failed/);
  failCleanup.mock.restore();
  assert.deepEqual(await idbGetAll('kaizen'), initial);
  assert.equal((await currentKaizenJob())?.status, 'archived');
  assert.ok(await archiveGet('payload', 'kaizenArchive'));

  const edited = { ...initial[1], outcome: 'WIN' };
  await idbPut('kaizen', edited);
  storage.set(POSITIONS_KEY, JSON.stringify([{ kaizenId: 'c' }]));
  storage.set(KAIZEN_KEY, JSON.stringify([{ id: 'd', ts: 999 }]));
  assert.deepEqual(await uploadKaizen(), { count: 6, removed: 3 });
  assert.deepEqual(await idbGetAll('kaizen'), [edited, initial[2], initial[3]]);
  assert.equal(uploads, 1);
  assert.equal(meta.appProperties.format, 'kaizen-v1');
  assert.deepEqual(meta.parents, ['kaizen-dir']);
  assert.match(manifestName, /^manifest-kaizen-[\w-]+\.json$/);
  assert.equal(manifest.length, 1);
  assert.deepEqual([manifest[0].fromTs, manifest[0].toTs], [0, 5]);
  assert.ok(!('ids' in manifest[0]) && !('hashes' in manifest[0]));
  assert.deepEqual(mergeManifest(manifest, manifest), manifest);
  assert.deepEqual(kaizenSummaries(), manifest);
  assert.equal(storage.get(SUMMARY_KEY), '[]');
  assert.equal((await currentKaizenJob())?.status, 'deleted');
  assert.equal(await archiveGet('payload','kaizenArchive'), undefined);

  const list = await listKaizenArchives();
  assert.deepEqual(list, manifest);
  fault = 'download';
  await assert.rejects(restoreKaizen(list[0]), /MD5/);
  assert.equal(await idbCount('kaizen'), 3);
  fault = '';
  const hot = JSON.stringify([{ id: 'a', ts: 999 }]);
  storage.set(KAIZEN_KEY, hot);
  assert.equal(await restoreKaizen(list[0]), 2);
  assert.equal(await restoreKaizen(list[0]), 0);
  assert.equal(storage.get(KAIZEN_KEY), hot);
  assert.deepEqual(await idbGetAll('kaizen'), [edited, ...initial.slice(2)]);
  assert.equal(await idbCount('neural'), 1);
  assert.ok(folderReady());
});

test('Reset trong lúc worker chạy ngăn checkpoint cũ, không đụng bản ghi mới', async () => {
  await login();
  await idbClear('kaizen');
  await idbPut('kaizen', { id: 'old', ts: 1 });
  await assert.rejects(freezeKaizen(async refs => {
    const result = await packKaizen(refs);
    await idbClear('kaizen');
    await idbPut('kaizen', { id: 'new', ts: 2 });
    return result;
  }), /đã được xóa/);
  assert.equal(await currentKaizenJob(), undefined);
  assert.deepEqual(await idbGetAll('kaizen'), [{ id: 'new', ts: 2 }]);
});

test('Restore kiểm tra hết tệp trước khi ghi, khử ID trùng trong JSONL và giữ bản đầu', async t => {
  await idbClear('kaizen');
  await login();
  storage.delete(KAIZEN_KEY);
  const first = { id: 'repeat', ts: 1 }, last = { id: 'last', ts: 2 };
  let meta: object, blob: Blob;
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url.includes('alt=media') ? new Response(blob) : Response.json(meta));
  async function restore(rows: object[]) {
    const content = new Blob(rows.map(r => JSON.stringify(r) + '\n'));
    blob = await new Response(content.stream().pipeThrough(new CompressionStream('gzip'))).blob();
    const info = { fileId: 'dup', name: 'kaizen-20261212-1-2.jsonl.gz', count: rows.length, size: blob.size,
      md5: await md5(blob), gzip: true, uploadedAt: '2026-12-12T00:00:00Z', format: 'kaizen-v1' as const, fromTs: 1, toTs: 2 };
    meta = { id: info.fileId, name: info.name, parents: ['kaizen-dir'], size: String(blob.size), md5Checksum: info.md5,
      createdTime: info.uploadedAt, appProperties: { format: info.format, from: '1', to: '2', encoding: 'gzip',
        count: String(rows.length), md5: info.md5, size: String(blob.size) } };
    return restoreKaizen(info);
  }
  await assert.rejects(restore([first, last, { id: 'invalid', ts: null }]), /không hợp lệ/);
  assert.equal(await idbCount('kaizen'), 0);
  assert.equal(await restore([first, { ...first, ts: 2 }, last]), 2);
  assert.deepEqual(await idbGetAll('kaizen'), [last, first]);
});
