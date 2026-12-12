import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, webcrypto } from 'node:crypto';
import 'fake-indexeddb/auto';
import { db, idbClear, idbCount, idbPut, request, transaction } from '../src/lib/idb.ts';
import { neuralCapacity, invalidateColdCount, loadNeuralRecordsAll } from '../src/lib/neural/repository.ts';
import { Md5, blobMd5 } from '../src/lib/archive/md5.ts';
import { pack, batchSize, mergeManifest, verifyBytes, SUMMARY_KEY } from '../src/lib/archive/model.ts';
import type { Job, Row, Summary } from '../src/lib/archive/model.ts';
import { archiveGet, checkpoint, deleteVerified, epoch, oldestKeys, readRows, restoreRows } from '../src/lib/archive/store.ts';
import { decode } from '../src/lib/archive/restore.ts';
import { connect, config, saveConfig, connected, disconnect } from '../src/lib/archive/auth.ts';
import { CHUNK, resumable, catalog } from '../src/lib/archive/drive.ts';
import { freeze, upload, activity } from '../src/lib/archive/controller.ts';

const storage = new Map<string,string>();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k,v),
} });
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto });
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
const win = new EventTarget();
Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
Object.defineProperty(navigator, 'locks', { configurable: true, value: {
  request: (_: string, __: unknown, callback: (lock: object) => Promise<void>) => callback({}),
} });
async function login() {
  Object.assign(win, { google: { accounts: { oauth2: {
    initTokenClient: (opts: any) => ({ requestAccessToken: () => opts.callback({ access_token: 'token-fixture',
      expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive.file' }) }),
    revoke: (_: string, cb: Function) => cb({ successful: true }),
  } } } });
  saveConfig({ client: 'test', folder: 'folder' });
  await connect(config().client);
}
const asOf = '2026-12-11T00:00:00.000Z';
const row = (id: string, time = asOf): Row =>
  ({ id, snapshot: { setupId: id, asOf: time }, recordedAt: time } as Row);
async function* stream<T>(rows: T[]) { yield* rows; }
async function collect<T>(rows: AsyncIterable<T>) { const result: T[] = []; for await (const r of rows) result.push(r); return result; }
async function stage(rows: Row[]) {
  await idbClear('neural');
  await transaction(['neural'], 'readwrite', tx => Promise.all(rows.map(r => request(tx.objectStore('neural').put(r)))));
  const { payload, info } = await pack(stream(rows), false);
  const job: Job = { ...info, id: 'active', epoch: await epoch(), batchId: 'batch',
    status: 'pending', fileId: '', uploadedAt: '', folder: 'folder', client: 'test' };
  await checkpoint(job, payload);
  return { job, payload };
}

for (const [i, [input, expected]] of [
  ['', 'd41d8cd98f00b204e9800998ecf8427e'],
  ['a', '0cc175b9c0f1b6a831c399e269772661'],
  ['abc', '900150983cd24fb0d6963f7d28e17f72'],
  ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
  ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
  ['ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', 'd174ab98d277d9f5a5611c2c9f419d9f'],
  ['1234567890'.repeat(8), '57edf4a22be3c955ac49da2e2107b67a'],
].entries()) {
  test(`MD5 RFC 1321 vector ${i + 1}`, () => {
    const md5 = new Md5();
    for (const byte of new TextEncoder().encode(input)) md5.update(Uint8Array.of(byte));
    assert.equal(md5.hex(), expected);
  });
}
test('MD5 từng khối với đuôi sát biên 64 byte', async () => {
  for (const size of [55,56,63,64,65,119,120,128,65001]) {
    const data = Buffer.alloc(size, 197);
    assert.equal(await blobMd5(new Blob([data])), createHash('md5').update(data).digest('hex'));
  }
});
test('Ngưỡng tự động và đóng gói tay không vượt 50.000', () => {
  assert.deepEqual([batchSize(149999,false),batchSize(150000,false),batchSize(200000,true),batchSize(9,true)], [0,50000,50000,9]);
});
test('Nâng v1 bị chặn báo banner, giữ dữ liệu, index sắp theo asOf rồi ID', async () => {
  const old = indexedDB.open('nexuspilot-v1', 1);
  old.onupgradeneeded = () => {
    const store = old.result.createObjectStore('neural', { keyPath: 'id' });
    for (const r of [row('a','2026-12-12'),row('b'),row('c')]) store.put(r);
  };
  const conn = await request(old);
  const blocked = new Promise<void>(resolve => win.addEventListener('idb-upgrade', () => { conn.close(); resolve(); }, { once: true }));
  const opening = db();
  await blocked;
  const upgraded = await opening;
  assert.equal(upgraded.version, 4);
  assert.ok(upgraded.objectStoreNames.contains('m5ShadowLog'));
  assert.ok(upgraded.objectStoreNames.contains('neuralArchive'));
  assert.deepEqual(await oldestKeys('neural','snapshot.asOf',2), ['b','c']);
  assert.deepEqual((await collect(readRows('neural',['a','c']))).map(r => r.id), ['a','c']);
});
for (const gzip of [true,false]) {
  test(gzip ? 'Gzip round trip và MD5 của bytes nén' : 'Fallback JSONL thô khi thiếu CompressionStream', async t => {
    if (!gzip) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'CompressionStream')!;
      Object.defineProperty(globalThis, 'CompressionStream', { configurable: true, value: undefined });
      t.after(() => Object.defineProperty(globalThis, 'CompressionStream', descriptor));
    }
    const rows = [row('bạc'),row('gold')];
    const { info, payload } = await pack(stream(rows));
    assert.equal(info.gzip, gzip);
    assert.equal(info.name.endsWith('.jsonl.gz'), gzip);
    if (!gzip) assert.equal(await payload.blob.text(), rows.map(r => JSON.stringify(r)+'\n').join(''));
    const entry = { ...info, fileId: 'f', uploadedAt: asOf };
    assert.deepEqual(await collect(decode(payload.blob, entry)), rows);
    await assert.rejects(collect(decode(new Blob(['bad']), entry)), /MD5/);
    await assert.rejects(collect(decode(payload.blob, { ...entry, count: 3 })), /Số bản/);
  });
}
test('Sai MD5, thiếu checksum hoặc sai size đều dừng', () => {
  const expected = { md5: 'e'.repeat(32), size: 5 };
  for (const actual of [{size:5}, {size:'4',md5Checksum:expected.md5}, {size:'5',md5Checksum:'b'.repeat(32)}])
    assert.throws(() => verifyBytes(expected,actual),/MD5/);
});
test('Chưa archived thì không xóa, cấm nhảy trạng thái', async () => {
  const { job, payload } = await stage([row('old')]);
  await assert.rejects(deleteVerified(job,payload));
  await assert.rejects(checkpoint({...job,status:'archived'}));
  assert.equal(await idbCount('neural'),1);
});
test('Xóa nhiều transaction, retry lô đầu đã commit, giữ ID upsert và cập nhật coldCount', async () => {
  const rows = Array.from({length:2207},(_,i)=>row('id-'+i));
  const { job, payload } = await stage(rows);
  job.status = 'uploading'; await checkpoint(job);
  job.status = 'archived'; await checkpoint(job);
  await invalidateColdCount();
  assert.equal(neuralCapacity().count,2207);
  await transaction(['neural'],'readwrite',tx => Promise.all(rows.slice(0,1000).map(r => request(tx.objectStore('neural').delete(r.id)))));
  await idbPut('neural',{...rows[2100], recordedAt:'newer'});
  await deleteVerified(job,payload);
  assert.equal(neuralCapacity().count,1);
  assert.equal((await archiveGet<Job>('active'))?.status,'deleted');
  assert.equal(await archiveGet('payload'),undefined);
  assert.equal((await collect(readRows('neural',[rows[2100].id])))[0].recordedAt,'newer');
});
test('Reset giữa các lô chặn job cũ xóa ID tái sử dụng', async () => {
  const {job,payload} = await stage([row('same')]);
  job.status='uploading'; await checkpoint(job); job.status='archived'; await checkpoint(job);
  await idbClear('neural');
  await idbPut('neural',row('same'));
  await assert.rejects(deleteVerified(job,payload),/xóa/);
  assert.equal(await idbCount('neural'),1);
});
test('Restore dedup và loader ghép kho được chọn, ưu tiên bản local', async () => {
  await idbClear('neural');
  const generation=await epoch();
  assert.equal(await restoreRows([row('a'),row('a')],generation),1);
  assert.equal(await restoreRows([row('a'),row('b')],generation),1);
  storage.set(SUMMARY_KEY,JSON.stringify([{fileId:'archive-a',count:2}]));
  try {
    await assert.rejects(loadNeuralRecordsAll(), /archive/);
    assert.equal((await loadNeuralRecordsAll(stream([row('b'),row('c')]))).length,3);
  } finally { storage.delete(SUMMARY_KEY); }
});
test('Session 5xx hỏi offset, 404 init lại, 401 giữ session chờ click; chunk bội 256 KiB', async t => {
  await login();
  const job = {fileId:'resumable-fixture'} as Job;
  const blob=new Blob([new Uint8Array(CHUNK + 9)]);
  const ranges: string[] = [];
  const responses = [503,404,308,401,308,200];
  let starts=0;
  t.mock.method(globalThis,'fetch',async (_:string, init:RequestInit) => {
    const range = new Headers(init.headers).get('Content-Range')!; ranges.push(range);
    const status=responses.shift()!;
    return new Response('', {status,headers:status===308?{Range:`bytes=0-${CHUNK-1}`}:{}});
  });
  const start=async()=> 'https://www.googleapis.com/session/'+ ++starts;
  try {
    await assert.rejects(resumable(job,blob,start,async()=>{}), /hết hạn/);
    assert.equal(connected(),false);
    await login();
    await resumable(job,blob,start,async()=>{});
    const probe='bytes */'+blob.size, chunk=`bytes 0-${CHUNK-1}/${blob.size}`, last=`bytes ${CHUNK}-${blob.size-1}/${blob.size}`;
    assert.deepEqual(ranges,[chunk,probe,chunk,last,probe,last]);
    assert.equal(CHUNK % 262144,0); assert.equal(starts,2);
    assert.ok(![...storage.values()].join('').includes('token-fixture'));
  } finally { await disconnect(); }
});
test('Ledger union theo fileId, phân trang và lọc manifest thiếu file thực', async t => {
  await login();
  const {job} = await stage([row('a')]);
  const toFile = (id:string) => ({id,name:job.name,size:String(job.size),md5Checksum:job.md5,createdTime:asOf,
    appProperties:{format:'neural-v1',size:String(job.size),count:'1',md5:job.md5,from:asOf,to:asOf,encoding:'raw'}});
  const summary={...job,fileId:'a',uploadedAt:asOf};
  assert.equal(mergeManifest([summary],[summary]).length,1);
  t.mock.method(globalThis,'fetch',async (url:string) => {
    if(url.includes('alt=media')) return Response.json([summary,{...summary,fileId:'absent'}]);
    if(url.includes('pageToken=')) return Response.json({files:[toFile('b'),{id:'m',name:'manifest-dev-1.json',size:'100'}]});
    return Response.json({files:[toFile('a')],nextPageToken:'page2'});
  });
  try { assert.deepEqual((await catalog('folder')).map(r=>r.fileId),['a','b']); }
  finally { await disconnect(); }
});
test('Upload tiếp tục sau crash: quota/checksum/manifest fail giữ local, retry xóa đúng một lần', async t => {
  await login();
  const {job}=await stage([row('1'),row('2')]);
  await checkpoint({...job,status:'uploading',fileId:'remote'});
  let mode='quota';
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit) => {
    if(url.includes('/remote?')) {
      if(mode==='quota') return Response.json({error:{errors:[{reason:'storageQuotaExceeded'}]}},{status:403});
      return Response.json({id:'remote',name:job.name,parents:['folder'],createdTime:asOf,size:String(job.size),
        md5Checksum:mode==='md5'?'0'.repeat(32):job.md5,
        appProperties:{format:'neural-v1',batch:job.batchId,md5:job.md5,size:String(job.size),count:'2',encoding:'raw',from:asOf,to:asOf}});
    }
    if(url.includes('uploadType=media')) return mode==='manifest'?new Response('',{status:403}):Response.json({});
    if(init.method==='POST') return Response.json({id:'manifest'});
    return Response.json({files:[]});
  });
  try {
    for (mode of ['quota','md5','manifest']) {
      await upload(); assert.ok(activity.error,mode); assert.equal(activity.quota,mode==='quota');
      assert.equal(await idbCount('neural'),2);
    }
    mode='ok'; await upload();
    assert.equal(activity.error,''); assert.equal(await idbCount('neural'),0);
    assert.equal((await archiveGet<Job>('active'))?.status,'deleted');
    const saved=JSON.parse(storage.get(SUMMARY_KEY)!);
    assert.equal(saved.length,1); assert.equal(saved[0].fileId,'remote'); assert.ok(!('ids' in saved[0]));
  } finally { await disconnect(); }
});

test('Chưa có token thì không tạo đợt kể cả bấm tay', async () => {
  await idbClear('neural');
  await idbPut('neural', row('keep'));
  await freeze(true);
  assert.match(activity.error, /Kết nối/);
  assert.equal(await archiveGet('active'), undefined);
  assert.equal(await idbCount('neural'), 1);
});

test('Web Lock bận ở tab khác thì không đổi checkpoint hay xóa bản lạnh', async t => {
  const { job } = await stage([row('locked')]);
  await login();
  t.mock.method(navigator.locks, 'request', async (name: string, opts: LockOptions, cb: Function) => {
    assert.equal(name, 'nexuspilot-neural-archive');
    assert.equal(opts.ifAvailable, true);
    await cb(null);
  });
  try {
    await upload();
    assert.match(activity.error, /Tab khác/);
    assert.deepEqual(await archiveGet('active'), job);
    assert.equal(await idbCount('neural'), 1);
  } finally { await disconnect(); }
});
