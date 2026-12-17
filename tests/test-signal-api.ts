import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSignalsHandler, validSignal } from '../api-server/handlers/signals.js';
import { buildObservation } from '../src/lib/signalFeed.ts';

const now = Date.parse('2026-12-17T03:45:00Z');
const writer = 'W'.repeat(40), reader = 'R'.repeat(40);
const env = { SIGNAL_WRITE_KEY: writer, SIGNAL_READ_TOKEN: reader };
const sample = {
  signal: { id: 'sig-XAUUSD-77', symbol: 'XAUUSD', direction: 'BUY', engine: 'SMC',
    baseScore: 68, entryPrice: 4000, stopLoss: 3997, tp1: 4005, tp2: 4006, tp3: 4009, atrAtEntry: 2 },
  quote: { symbol: 'XAUUSD', source: 'LIVE', sourceName: 'Gold-API', price: 4000, updatedAt: now },
  raw: { ema20: 3999, roc10: 0.2, historyReady: true },
};
const row = { ...buildObservation('XAUUSD', sample, null, now), revision: now };

function fixture(db = {}, settings = env) {
  let time = now;
  const calls = [];
  const handle = createSignalsHandler({
    ready: () => true,
    publish(p) { calls.push(p); return 'event'; },
    read(path, args) { calls.push({ path, args }); return []; },
    ...db,
  }, settings, () => time);
  async function request(path, key = reader, opts = {}) {
    const req = {
      path: '/api/v1/signals' + path, headers: { authorization: 'Bearer ' + key, ...opts.headers },
      method: opts.method ?? (path ? 'GET' : 'POST'), body: opts.body ?? row, query: opts.query ?? {},
    };
    const res = {
      code: 200, headers: {}, status(code) { this.code = code; return this; },
      setHeader(k,v) { this.headers[k] = v; }, type(mime) { this.mime = mime; return this; },
      json(data) { this.data = data; }, send(text) { this.text = text; }, end() {},
    };
    await handle(req, res);
    return res;
  }
  return { request, calls, advance(ms) { time += ms; } };
}

test('Separate Bearer credentials on all routes, fail closed on missing/equal secrets', async () => {
  const { request, calls } = fixture();
  for (const path of ['/latest','/events','/health']) {
    for (const key of [writer, '', reader.slice(0,-1)]) assert.equal((await request(path, key)).code, 401);
  }
  assert.equal((await request('', reader)).code, 401);
  assert.equal((await request('', writer, { method: 'GET' })).code, 405);
  assert.equal(calls.length, 0);
  for (const cfg of [{}, { ...env, SIGNAL_READ_TOKEN: writer }])
    assert.equal((await fixture({},cfg).request('', writer)).code, 503);
});

test('Exact origin preflight, no browser wildcard, no cache, native GET without Origin', async () => {
  const { request } = fixture();
  const origin = 'https://mt5-mrbit-2026-v2.onrender.com';
  const opt = await request('', '', { method: 'OPTIONS', headers: { origin } });
  assert.equal(opt.code, 204);
  assert.equal(opt.headers['Access-Control-Allow-Origin'], origin);
  assert.equal((await request('', writer, { headers: { origin: origin + '.invalid' } })).code, 403);
  assert.match((await request('/latest')).headers['Cache-Control'], /no-store/);
});

test('Reject bad schema, inconsistent state, mismatched RR, extra fields and expired input before RPC', async () => {
  const { request, calls } = fixture();
  for (const patch of [{ symbol:'EURUSD' }, {signalId:'x|y'}, {source:'user'}, {lot:0.01},
    {direction:'FLAT'}, {marketClosed:true}, {status:'CLOSED'}, {basis:'M15'},
    {cadenceSec:10}, {rrNet:9}, {rrLive: 20}, {fomo:true}, {tp1:0},
    {baseScore:101}, {finalScore:99}, {blockedReasons:['BUY_NOW']}, {revision:1.1},
    {feeUsdPerOz:-1}, {feeBasis:'VANTAGE'}, {quoteAt:now+1}, {price:NaN}]) {
    assert.equal((await request('', writer, {body:{...row, ...patch}})).code, 400, JSON.stringify(patch));
  }
  const expired = { ...buildObservation('XAUUSD', undefined, null, now-60000), revision:now-60000 };
  assert.equal((await request('', writer, {body:expired})).code, 409);
  assert.equal(calls.length, 0);
});

test('RPC outcomes: return ACK for idempotent replay and heartbeat, refuse stale/conflict', async () => {
  for (const result of ['event', 'heartbeat', 'duplicate', 'conflict', 'stale']) {
    const h = fixture({ publish(p) { assert.deepEqual(p,row); return result; } });
    const res = await h.request('',writer);
    if (['conflict','stale'].includes(result)) assert.equal(res.code,409);
    else assert.deepEqual(res.data, { ok:true, signalId:row.signalId, revision:now, result });
  }
});

test('Database failure does not leak internal errors or return success on an unknown RPC result', async () => {
  for (const publish of [() => { throw new Error(writer); }, () => 'wrong']) {
    const res = await fixture({publish}).request('',writer);
    assert.equal(res.code,502);
    assert.ok(!JSON.stringify(res.data).includes(writer));
  }
});

test('Heartbeat health includes missing metal, stale latest stays explicitly stale', async () => {
  const h = fixture({read(path) {
    return path==='/feed_heartbeat' ? [{symbol:'XAUUSD',received_at:now,expires_at:now+60000}] : [{payload:row}];
  }});
  assert.deepEqual((await h.request('/health')).data.feeds.map(x=>x.stale),[false,true]);
  h.advance(60000);
  assert.deepEqual((await h.request('/health')).data.feeds.map(x=>x.stale),[true,true]);
  assert.equal((await h.request('/latest')).data.signals[0].stale,true);
});

test('Viewer format is bounded, fixed and unambiguous even without measured fees', async () => {
  const get = p => fixture({read:()=>[{payload:p}]}).request('/latest', reader,
    {query:{symbol:'XAUUSD',format:'viewer'}});
  const result = await get(row);
  assert.equal(result.mime,'text/plain');
  assert.deepEqual(result.text.split('|'), [
    'MR1','XAUUSD',String(now),String(now),String(now+60000),'ACTIVE','BUY','68',
    '4000.00000000','3997.00000000','4005.00000000','4006.00000000','4009.00000000',
    '1.66666667','1.66666667','-','0','-','END',
  ]);
  const empty = { ...buildObservation('XAUUSD', undefined, null, now), revision:now };
  assert.equal((await get(empty)).text.split('|').length,19);
  assert.equal((await get({...row,symbol:'XAGUSD'})).code,502);
  assert.ok(!validSignal({ ...row, signalId: 'sig-XAUUSD-77\n' }));
});

test('Events use a bounded, ascending cursor independent of per-symbol revision', async () => {
  const {calls, request} = fixture();
  const query = {after:'77',limit:'12',symbol:'XAGUSD'};
  assert.equal((await request('/events',reader,{query})).data.next,77);
  assert.deepEqual(calls[0].args, {id:'gt.77',limit:'12',symbol:'eq.XAGUSD',order:'id.asc',select:'id,payload,received_at'});
  for (const bad of [{limit:'201'}, {after:'1.5'}, {symbol:'XAUUSDm'}, {token:'secret'}, {after:['7'] }])
    assert.equal((await request('/events',reader,{query:bad})).code,400);
  assert.equal(calls.length,1);
});

test('Rate limit returns Retry-After and resets on the next window', async () => {
  const h = fixture();
  for (let i=0;i<60;i++) assert.equal((await h.request('',writer)).code,200);
  const limited = await h.request('',writer);
  assert.equal(limited.code,429);
  assert.equal(limited.headers['Retry-After'],'60');
  assert.equal((await h.request('/latest')).code,200);
  h.advance(60000);
  assert.equal((await h.request('/latest')).code,200);
  assert.equal((await h.request('',writer,{body:{...row, generatedAt:now+60000,expiresAt:now+120000,
    quoteAt:now+60000,revision:now+60000}})).code,200);
});

test('EA contains only the read endpoint, no order library, DLL or execution calls', () => {
  const ea = readFileSync(new URL('../NexusPilot/MRBIT_SignalViewer.mq5',import.meta.url),'utf8');
  assert.doesNotMatch(ea, /#\s*(include|import)|trade|ordersend|position(open|modify|close)|dll/i);
  assert.equal(ea.match(/WebRequest\(/g)?.length,1);
  assert.match(ea,/WebRequest\("GET"/);
  assert.match(ea,/login%10000==350/);
  assert.match(ea,/PERIOD_M15/);
  assert.match(ea,/POLL_SEC=5;/);
  assert.match(ea,/TIMEOUT_MS=3000;/);
});
