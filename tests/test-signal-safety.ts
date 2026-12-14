import test from 'node:test';
import assert from 'node:assert/strict';
import { assessSignalSafety } from '../src/lib/signalSafety';
import type { Asset, NewsEvent, Signal } from '../src/types';
import type { KnowledgeEntry } from '../src/lib/knowledge';

const now = Date.parse('2026-12-14T08:00:00Z');
const signal = { direction: 'BUY', symbol: 'USDJPY', entryPrice: 150, stopLoss: 149, tp1: 152, atrAtEntry: 1, verdict: 'MANH', scoreBreakdown: [] } as unknown as Signal;
const asset = { symbol: 'USDJPY', price: 150, spread: 1, dataSource: 'LIVE', sourceAt: now - 1_000, receivedAt: now } as unknown as Asset;
const baseline = { asset, signal, news: [] as NewsEvent[], calendarStatus: 'live' as const, knowledge: [] as KnowledgeEntry[], knowledgeReady: true, marketOpen: true, now };
const run = (override: Partial<Parameters<typeof assessSignalSafety>[0]> = {}) => assessSignalSafety({ ...baseline, ...override });
const event = (eventAt: number, currency = 'JPY'): NewsEvent => ({
  id: 'fixture', time: '01:00', currency, impact: 'HIGH', title: 'fixture', forecast: '-', previous: '-', inWindow: false, eventAt, calendarSource: 'live',
});

test('clear fresh candidate passes the common gate', () => assert.equal(run().allowed, true));
test('fresh browser receipt cannot make an old source price eligible', () => assert.equal(run({ asset: { ...asset, sourceAt: now - 40 * 60_000, updatedAt: now } }).allowed, false));
test('DAILY, missing source time, and mismatched symbol are not eligible', () => {
  for (const a of [{ ...asset, dataSource: 'DAILY' as const }, { ...asset, sourceAt: undefined }, { ...asset, symbol: 'EURUSD' }]) {
    assert.equal(run({ asset: a }).allowed, false);
  }
});
test('a real event is checked against actual time and correct currency', () => {
  assert.equal(run({ news: [event(now - 29 * 60_000)] }).allowed, false);
  assert.equal(run({ news: [event(now - 31 * 60_000)] }).allowed, true);
  assert.equal(run({ news: [event(now, 'EUR')] }).allowed, true);
});
test('fallback, stale calendar, and mismatched cached rows fail closed', () => {
  for (const calendarStatus of ['fallback', 'stale', 'unknown'] as const) assert.equal(run({ calendarStatus }).allowed, false);
  assert.equal(run({ news: [{ ...event(now - 31 * 60_000), calendarSource: 'stale' }] }).allowed, false);
});
test('the common gate preserves RR/FOMO and includes market and spread limits', () => {
  const out = run({ asset: { ...asset, price: 150.6, spread: 3 }, marketOpen: false });
  assert.equal(out.allowed, false);
  assert.equal(out.reasons.length, 4);
  assert.equal(out.entry.fomo, true);
});
test('knowledge block is enforced; knowledge warning is returned but is not a block', () => {
  const rule = { id: 'rule-fixture', active: true, effect: 'block', rule: 'fixture rule', conditions: [] } as unknown as KnowledgeEntry;
  assert.equal(run({ knowledge: [rule] }).allowed, false);
  const warn = run({ knowledge: [{ ...rule, effect: 'warn' }] });
  assert.equal(warn.allowed, true);
  assert.deepEqual(warn.warnings, ['fixture rule']);
});

test('unverified shared knowledge cannot authorize an automatic signal', () => assert.equal(run({ knowledgeReady: false }).allowed, false));

test('Kaizen newsHigh uses ±60 min without changing the base ±30 min veto', () => {
  const rule = { id: 'custom', rule: 'Kaizen 60', active: true, effect: 'block',
    conditions: [{ field: 'newsHigh', op: 'eq', value: true }] } as KnowledgeEntry;
  const gate = (delta: number, ccy = 'JPY') => run({ news: [event(now + delta * 60_000, ccy)], knowledge: [rule] });
  assert.equal(run({ news: [event(now + 45 * 60_000)] }).allowed, true);
  for (const delta of [-60, -45, 45, 60]) assert.deepEqual(gate(delta).reasons, [rule.rule]);
  assert.equal(gate(61).allowed, true);
  assert.equal(gate(45, 'EUR').allowed, true);
});

test('bad predicates fail closed without silently discarding the configured block', async () => {
  const { validGateCondition } = await import('../src/lib/knowledge');
  const { getSignalKnowledge, refreshSignalKnowledge, isSignalKnowledgeReady } = await import('../src/lib/signalKnowledge');
  const rule = { id: 'custom', rule: 'fixture', active: true, effect: 'block', conditions: [] } as unknown as KnowledgeEntry;
  for (const [field, op, value] of [
    ['symbol','eq','USDJPY'], ['newsHigh','neq',false], ['hour','in',[9,17]], ['score','gte',80],
    ['score','lte',75.5], ['verdict','in',['YEU','BO_QUA']], ['direction','eq','BUY'], ['session','eq','Tokyo'],
  ]) assert.equal(validGateCondition({ field, op, value } as any), true);
  for (const [field, op, value] of [
    ['symbol','INVALID','USDJPY'], ['symbol','gte',1], ['hour','lte',24], ['score','eq','80'],
    ['score','in',[]], ['score','in',[0,'30']], ['newsHigh','eq','false'], ['direction','eq','UP'],
    ['unknown','eq',0], ['hour','in',null], ['hour','eq',NaN], ['session','eq',null],
  ]) {
    const condition = { field, op, value } as any;
    assert.equal(validGateCondition(condition), false);
    assert.equal(run({ knowledge: [{ ...rule, conditions: [condition] }] }).allowed, false);
  }
  const orig = globalThis.fetch;
  try {
    let knowledge: unknown[] = [rule];
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, knowledge }));
    const start = Date.now();
    await refreshSignalKnowledge(start);
    assert.equal(isSignalKnowledgeReady(), true);
    knowledge = [{ ...rule, conditions: [{ field: 'symbol', op: 'INVALID', value: 'USDJPY' }] }];
    await refreshSignalKnowledge(start + 300_001);
    assert.equal(isSignalKnowledgeReady(), false);
    assert.deepEqual(getSignalKnowledge(), [rule]);
  } finally { globalThis.fetch = orig; }
});
