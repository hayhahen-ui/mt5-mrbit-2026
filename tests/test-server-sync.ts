import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { pushUpdatedPosition, pushClosedPosition, retryPendingPositions } from '../src/lib/serverSync.ts';

function storage(t: TestContext) {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return () => [...data.keys()].filter(k => k.startsWith('nexuspilot-position-outbox-v1:')).length;
}

async function until(done: () => boolean) {
  for (let i = 0; i < 250; i++) {
    if (done()) return;
    await pause(4);
  }
  assert.fail('Hết thời gian chờ đồng bộ.');
}

test('ACK chậm của lần sửa đầu giữ được lần sửa tiếp theo', async (t) => {
  const queued = storage(t);
  const sent: number[] = [];
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).sl);
    if (sent.length === 1) await waiting;
    return Response.json({ ok: true });
  });
  pushUpdatedPosition('pos-a', { sl: 101 });
  await until(() => sent.length === 1);
  pushUpdatedPosition('pos-a', { sl: 102 });
  assert.equal(queued(), 2);
  release();
  await until(() => queued() === 0);
  assert.deepEqual(sent, [101, 102]);
});

test('Mất mạng rồi tải lại module: giữ SL, autoClose và đúng một lần đóng đã xác nhận', async (t) => {
  const queued = storage(t);
  let online = false;
  const delivered: { url: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (!online) throw new Error('offline');
    if (!init.method) return Response.json({ ok: true });
    delivered.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({ ok: true });
  });
  pushUpdatedPosition('pos-b', { sl: 100 });
  pushUpdatedPosition('pos-b', { autoClose: { mode: 'MANUAL' } });
  pushClosedPosition('pos-b', 'MANUAL', 103, 'tay');
  pushClosedPosition('pos-b', 'MANUAL', 103, 'tay');
  await pause(25);
  assert.equal(queued(), 4);
  online = true;
  // Cache module mới mô phỏng F5, cùng kho localStorage.
  const fresh = await import('../web/src/lib/serverSync.ts');
  await fresh.retryPendingPositions();
  assert.equal(queued(), 0);
  assert.deepEqual(delivered.map(x => x.url.split('/').at(-1)), ['position-update', 'position-close']);
  assert.deepEqual(delivered[0].body, { id: 'pos-b', created_by: 'browser', sl: 100, autoClose: { mode: 'MANUAL' } });
  assert.equal(delivered[1].body.exitPrice, 103);
  await fresh.retryPendingPositions();
  assert.equal(delivered.length, 2);
});

test('Sau 503, hết thời gian chờ thì kiểm tra lại; chỉ ACK hợp lệ mới gỡ lệnh', async (t) => {
  const queued = storage(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (!init.method) return Response.json({ ok: true });
    posts++;
    if (posts === 1) return new Response('', { status: 503 });
    return Response.json({ ok: posts >= 3 });
  });
  pushClosedPosition('pos-c', 'TP', 105);
  await until(() => posts === 1);
  await pause(8);
  await retryPendingPositions();
  assert.equal(posts, 1);
  assert.equal(queued(), 1);
  now += 300001;
  await retryPendingPositions();
  assert.equal(queued(), 1);
  await retryPendingPositions();
  assert.equal(queued(), 0);
});

test('Server nhận lại cùng thao tác: mỗi lần sửa/đóng chỉ ghi log một lần', async (t) => {
  const { default: update } = await import('../api-server/handlers/position-update.js');
  const { default: close } = await import('../api-server/handlers/position-close.js');
  for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY']) {
    const old = process.env[k]; process.env[k] = k === 'SUPABASE_URL' ? 'https://example.invalid' : 'fixture';
    t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; });
  }
  const pos = { id: 'pos-42', type: 'BUY', symbol: 'XAUUSD', lot: .01, sl: 99, entry_price: 100, status: 'open' };
  let writes = 0, logs = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'PATCH') {
      assert.equal(new URL(url).searchParams.get('status'), 'eq.open');
      Object.assign(pos, JSON.parse(String(init.body))); writes++;
    } else if (url.includes('/agent_actions')) logs++;
    return Response.json([pos]);
  });
  const res = { setHeader() {}, status(code: number) { assert.equal(code, 200); return this; }, json(body: { ok: boolean }) { assert.ok(body.ok); } };
  for (let i = 0; i < 2; i++) await update({ method: 'POST', body: { id: pos.id, sl: 100 }, headers: {} }, res);
  for (let i = 0; i < 2; i++) await close({ method: 'POST', body: { id: pos.id, exitPrice: 101 }, headers: {} }, res);
  assert.equal(writes, 2);
  assert.equal(logs, 2);
});
