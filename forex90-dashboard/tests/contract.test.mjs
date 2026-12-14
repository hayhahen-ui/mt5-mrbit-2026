import test from 'node:test';
import assert from 'node:assert/strict';
import {validateSnapshot as valid, currentQuotes} from '../assets/forex90-contract.mjs';
const t = 1_800_000_000_000;
const good = {version:1,instanceId:'instance-a',mode:'fixture',status:'blocked',sequence:3,generatedAt:t,
  reasons:['parity pending'],quotes:[{symbol:'EURUSD',price:1.1,provider:'fixture',sourceAt:t-300,receivedAt:t-200}],
  signals:[],trace:[{symbol:'EURUSD',reasons:['parity pending']}]};
test('accepts a blocked fixture snapshot without inventing a signal', () => assert.equal(valid(good,t).signals.length,0));
test('rejects missing identity', () => assert.throws(() => valid({...good,instanceId:undefined},t)));
test('rejects snapshots from a stalled server or an implausible future', () => {
  assert.throws(() => valid(good,t+45_001)); assert.throws(() => valid(good,t-5_001));
});
test('rejects a decreasing sequence but accepts a new instance with a fresh timestamp', () => {
  assert.throws(() => valid({...good,sequence:2},t,good));
  assert.equal(valid({...good,sequence:1,instanceId:'instance-b',generatedAt:t+1},t+1,good).sequence,1);
});
test('rejects server signal on a blocked snapshot', () => {
  const signal={id:'a',symbol:'EURUSD',direction:'LONG',score:80,sourceAt:t-200};
  assert.throws(() => valid({...good,signals:[signal]},t));
  assert.throws(() => valid({...good,status:'ready',signals:[signal]},t));
});
test('rejects malformed quote timestamps and duplicate symbols', () => {
  assert.throws(() => valid({...good,quotes:[{...good.quotes[0],sourceAt:t}]},t));
  assert.throws(() => valid({...good,quotes:[...good.quotes,...good.quotes]},t));
});
test('hides a quote at its own expiry independently of snapshot age', () => {
  const y={...good,quotes:[{...good.quotes[0],sourceAt:t-119_999}]};
  assert.equal(currentQuotes(valid(y,t),t).length,1);
  assert.equal(currentQuotes(valid(y,t+1),t+1).length,0);
});
