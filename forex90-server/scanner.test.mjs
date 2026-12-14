import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { createScanner, intervalMs } from './scanner.mjs';

const approved = { FOREX90_MODE:'live', FOREX90_APPROVED_SOURCE:'gold-api-metals' };
const start = Date.parse('2026-12-14T08:43:00Z');
function response(url,stamp,extra={}) {
  return Response.json({ symbol:url.slice(-3), price:2000, updatedAt:stamp, ...extra });
}

test('invalid mode, unapproved host, unexpected scanner flags and invalid ports fail before polling',()=>{
  for (const env of [{FOREX90_MODE:'LIVE'}, {FOREX90_MODE:'live'},
    {...approved, FOREX90_APPROVED_SOURCE:'https://example.org'}, {FOREX90_SEND:'true'}, {PORT:'65536'}])
    assert.throws(()=>createScanner(env));
});

test('fixture does not fetch; canonical engine reaches warmup but never publishes',async()=>{
  let t=start, count=0;
  const s=createScanner({},{now:()=>t,request:()=>{ count++; }});
  for(let i=1;i<=21;i++){
    const data=await s.cycle();
    assert.equal(data.sequence,i);
    assert.equal(data.status,'blocked');
    assert.deepEqual(data.signals,[]);
    assert.equal(data.quotes.length,2);
    for(const row of data.trace) {
      assert.equal(row.samples,i);
      assert.equal(row.evaluated,true);
      assert.ok(row.reasons.includes(i<20?'WARMUP':'SAFETY_VETO'));
    }
    t+=intervalMs;
  }
  assert.equal(count,0);
});

test('concurrent requests share a single cycle; fixed destinations, GET only, no redirects, source timestamp preserved',async()=>{
  const calls=[];
  const s=createScanner(approved,{now:()=>start+20000,request:async(url,opts)=>{
    calls.push([url,opts.method,opts.redirect]);
    return response(url,new Date(start).toISOString());
  }});
  const a=s.cycle(), b=s.cycle();
  assert.equal(a,b);
  const snapshot=await a;
  assert.deepEqual(calls,['XAU','XAG'].map(m=>['https://api.gold-api.com/price/'+m,'GET','error']));
  assert.equal(snapshot.quotes.length,2);
  assert.equal(snapshot.quotes[0].sourceAt,start);
  assert.equal(snapshot.quotes[0].receivedAt,start+20000);
  assert.deepEqual(snapshot.signals,[]);
  assert.ok(snapshot.reasons.includes('CALENDAR_UNVERIFIED'));
  assert.ok(snapshot.reasons.includes('KNOWLEDGE_UNVERIFIED'));
  assert.ok(snapshot.reasons.includes('CLOSED_CANDLES_UNVERIFIED'));
  assert.deepEqual((await s.cycle()).quotes,[]);
});

test('incorrect provider metadata, missing/invalid/future/stale timestamps and bad prices rejected',async()=>{
  for(const extra of [{updatedAt:null},{updatedAt:'2026-12-14T08:43:00'},
    {updatedAt:'2026-11-31T08:43:00Z'}, {updatedAt:new Date(start+1).toISOString()},
    {updatedAt:new Date(start-120000).toISOString()}, {symbol:'wrong'}, {currency:'EUR'}, {price:-1},{price:'123'}]){
    const s=createScanner(approved,{now:()=>start,request:async url=>response(url,new Date(start).toISOString(),extra)});
    assert.deepEqual((await s.cycle()).quotes,[]);
  }
});

test('failed cycle never reuses previous quotes or exposes provider error text',async()=>{
  let fail=false,t=start;
  const s=createScanner(approved,{now:()=>t,request:async url=>{
    if(fail) throw Error('private-data');
    return response(url,new Date(t).toISOString());
  }});
  assert.equal((await s.cycle()).quotes.length,2);
  t+=45001;
  assert.deepEqual(s.snapshot().quotes,[]);
  assert.ok(s.snapshot().reasons.includes('SNAPSHOT_STALE'));
  fail=true;
  const next=await s.cycle();
  assert.deepEqual(next.quotes,[]);
  assert.ok(next.trace.every(item=>item.reasons.includes('PROVIDER_ERROR')));
  assert.ok(!JSON.stringify(next).includes('private-data'));
});

test('entrypoint serves dashboard and API without writes, file traversal, CORS or request-driven scans',async(t)=>{
  const probe=createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  probe.close();
  await once(probe,'close');
  const child=spawn(process.execPath,['--no-warnings','--loader','./ts-resolve-loader.mjs','forex90-server/main.mjs'],
    {env:{PORT:String(port),FOREX90_WEB_DIR:'forex90-dashboard',NODE_PATH:process.env.NODE_PATH},stdio:['ignore','pipe','inherit']});
  let logs='';
  child.stdout.on('data',chunk=>{logs+=chunk;});
  t.after(async()=>{ if(child.exitCode===null && child.signalCode===null){ const exited=once(child,'exit');child.kill();await exited; } });
  const get=(path,opts)=>fetch('http://127.0.0.1:'+port+path,opts);
  let health;
  for(let i=0;i<120;i++) {
    health=await get('/healthz').catch(()=>null);
    if(health?.ok) break;
    await pause(100);
  }
  assert.ok(health?.ok);
  const state=await health.json();
  assert.equal(state.status,'blocked');
  assert.equal(state.ready,false);
  assert.equal(state.quoteCount,2);
  const html=await get('/');
  assert.match(await html.text(),/forex90-view/);
  assert.match(html.headers.get('Content-Security-Policy'),/connect-src 'self'/);
  assert.match((await get('/assets/forex90.mjs')).headers.get('content-type'),/javascript/);
  const api='/api/forex90/snapshot';
  const r=await get(api);
  assert.equal(r.headers.get('cache-control'),'no-store');
  assert.equal(r.headers.get('access-control-allow-origin'),null);
  const snapshot=await r.json();
  assert.equal(snapshot.mode,'fixture');
  assert.equal(snapshot.sequence,1);
  const log=JSON.parse(logs.trim());
  assert.equal(log.event,'forex90.cycle');
  assert.equal(log.instanceId,snapshot.instanceId);
  assert.equal(log.symbols[0].sourceAt,snapshot.quotes[0].sourceAt);
  assert.equal(log.symbols[0].receivedAt,snapshot.quotes[0].receivedAt);
  assert.equal(log.signalCount,0);
  assert.ok(!logs.includes('"price"'));
  assert.deepEqual(await (await get(api)).json(),snapshot);
  assert.equal((await get(api,{method:'POST'})).status,405);
  for (const path of ['/assets/%2e%2e%2fpackage.json','/package.json','/api/account-state','/tests/contract.test.mjs'])
    assert.equal((await get(path)).status,404);
});

test('two pending jumps cannot combine with a single post-outage jump; replay remains rejected',async()=>{
  let t=start, price=2000, fail=false, stamp=t;
  const s=createScanner(approved,{now:()=>t,request:async url=>{
    if(fail) throw Error('outage');
    return response(url,new Date(stamp).toISOString(),{price});
  }});
  async function scan(step=30000) {
    t+=step;
    stamp=t;
    return (await s.cycle()).quotes.length;
  }
  assert.equal(await scan(),2);
  price=2500;
  assert.equal(await scan(),0);
  assert.equal(await scan(),0);
  fail=true;
  assert.equal(await scan(),0);
  fail=false;
  assert.equal(await scan(3600000),0);
  assert.equal((await s.cycle()).quotes.length,0);
  assert.equal(await scan(),0);
  assert.equal(await scan(),0);
  assert.equal(await scan(),2);
  price=2000;
  assert.equal(await scan(),0);
  assert.equal(await scan(),0);
  fail=true;
  assert.equal(await scan(),0);
  fail=false;
  assert.equal(await scan(),0);
});
