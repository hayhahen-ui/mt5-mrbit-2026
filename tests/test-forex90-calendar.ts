import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchEconomicCalendar, getNewsHealth, isCalendarSnapshotVerified, isNewsInWindow,
  newsNearSymbol, testNewsSource,
} from '../src/lib/news.ts';
import { checkNewsFilter } from '../src/lib/scoring.ts';
import { currenciesForSymbol, highNewsCountForSymbol } from '../src/lib/symbolNews.ts';

const minute = 60_000;
const eventDate = '2026-12-14T14:00:00+07:00';
const eventAt = Date.parse(eventDate);
const originalNow = Date.now;
const originalFetch = globalThis.fetch;
let now = eventAt - 35 * minute;
let calls = 0;
let payload: unknown = null;
let fail = true;

test.before(() => {
  Date.now = () => now;
  globalThis.fetch = async () => {
    calls += 1;
    if (fail) throw new Error('test source offline');
    return new Response(JSON.stringify(payload), { status: 200 });
  };
});
test.after(() => {
  Date.now = originalNow;
  globalThis.fetch = originalFetch;
});
const row = (title: string, country = 'USD', date = eventDate) => ({
  country, impact: 'High', date, title, forecast: '-', previous: '-',
});

test('outage without a real snapshot is visible; illustrative rows never block', async () => {
  assert.equal(getNewsHealth().status, 'unknown');
  const demo = await fetchEconomicCalendar();
  assert.equal(calls, 2); // proxy and direct upstream
  assert.equal(getNewsHealth().status, 'fallback');
  assert.equal(getNewsHealth().lastSuccessAt, null);
  assert.ok(demo.length > 0 && demo.every(r => r.calendarSource === 'fallback' && !r.inWindow));
  assert.equal(isCalendarSnapshotVerified(demo), false);
  assert.equal(isNewsInWindow({ ...demo[0], eventAt: now, inWindow: true }), false);
  assert.match(checkNewsFilter('XAUUSD', demo).reason, /Chưa xác minh/);
  await fetchEconomicCalendar();
  assert.equal(calls, 2); // normal reads back off after a failure
});

test('offset epoch, currency filtering, and inclusive boundaries use current time', async () => {
  fail = false;
  payload = [row('US HIGH'), row('GBP HIGH', 'GBP')];
  assert.equal(await testNewsSource(), true);
  const calendar = await fetchEconomicCalendar();
  assert.equal(calls, 3); // test refresh succeeded and actual cache is reused
  assert.equal(isCalendarSnapshotVerified(calendar), true);
  assert.equal(calendar[0].eventAt, eventAt);
  assert.equal(calendar[0].inWindow, false); // version read at T-35
  assert.equal(checkNewsFilter('XAUUSD', calendar, eventAt - 30 * minute - 1).blocked, false);
  assert.equal(checkNewsFilter('XAUUSD', calendar, eventAt - 30 * minute).blocked, true);
  assert.equal(checkNewsFilter('XAUUSD', calendar, eventAt + 30 * minute).blocked, true);
  assert.equal(checkNewsFilter('XAUUSD', calendar, eventAt + 30 * minute + 1).blocked, false);
  assert.equal(highNewsCountForSymbol(calendar, 'XAUUSD', eventAt), 1);
  assert.equal(highNewsCountForSymbol(calendar, 'GBPUSD', eventAt), 2);
  assert.equal(highNewsCountForSymbol(calendar, 'EURJPY', eventAt), 0);
  assert.equal(newsNearSymbol('XAUUSD', calendar, currenciesForSymbol, 60, eventAt - 60 * minute).length, 1);
  assert.equal(newsNearSymbol('XAUUSD', calendar, currenciesForSymbol, 60, eventAt + 60 * minute + 1).length, 0);
  now = eventAt - 30 * minute;
  const refreshedView = await fetchEconomicCalendar();
  assert.equal(calls, 3);
  assert.equal(refreshedView[0].inWindow, true);
});

test('overdue reads expire; concurrent refresh shares one fetch and invalidates the older view', async () => {
  now = eventAt - 20 * minute; // precisely 15 minutes since the successful read
  assert.equal(getNewsHealth().status, 'live');
  assert.equal(getNewsHealth(eventAt - 5 * minute).status, 'stale');
  assert.equal(getNewsHealth(eventAt - 35 * minute - 1).status, 'stale');
  const olderView = await fetchEconomicCalendar();
  assert.equal(calls, 4);
  now = eventAt - 5 * minute;
  payload = [row('Revised time')];
  const [newView, concurrent] = await Promise.all([fetchEconomicCalendar(), fetchEconomicCalendar()]);
  assert.equal(calls, 5);
  assert.deepEqual(newView, concurrent);
  assert.equal(newView[0].title, 'Revised time');
  assert.equal(isCalendarSnapshotVerified(olderView), false);
  assert.equal(isCalendarSnapshotVerified(newView), true);
});

test('unverifiable HIGH time degrades state and retains known last-good event window', async () => {
  now = eventAt;
  payload = [row('No offset', 'USD', '2026-12-14T14:00:00'), row('Proper time')];
  assert.equal(await testNewsSource(), false);
  const stale = await fetchEconomicCalendar();
  assert.equal(calls, 7);
  assert.equal(getNewsHealth().status, 'stale');
  assert.match(getNewsHealth().error ?? '', /HIGH/);
  assert.equal(getNewsHealth().lastSuccessAt, eventAt - 5 * minute);
  assert.equal(stale[0].calendarSource, 'stale');
  assert.equal(stale[0].title, 'Revised time');
  assert.equal(isCalendarSnapshotVerified(stale), false);
  assert.equal(checkNewsFilter('XAUUSD', stale).blocked, true);
});

test('prior-week payload cannot be re-stamped live; current-week upstream recovers', async () => {
  now = eventAt;
  const old = [row('Last week', 'USD', '2026-12-10T11:00:00-05:00')];
  let direct = old;
  let source = 'github-cache age=96h';
  globalThis.fetch = async url => String(url).includes('faireconomy.media')
    ? new Response(JSON.stringify(direct))
    : new Response(JSON.stringify(old), { headers: { 'X-FF-Source': source } });
  const previous = await fetchEconomicCalendar(true);
  assert.equal(getNewsHealth().status, 'stale');
  assert.equal(isCalendarSnapshotVerified(previous), false);
  assert.match(getNewsHealth().error ?? '', /tuần hiện tại/);
  direct = [row('Current week')];
  const current = await fetchEconomicCalendar(true);
  assert.equal(isCalendarSnapshotVerified(current), true);
  assert.equal(current[0].title, 'Current week');
  source = 'github-cache age=168h';
  globalThis.fetch = async url => String(url).includes('faireconomy.media')
    ? new Response('offline', { status: 503 })
    : new Response(JSON.stringify(direct), { headers: { 'X-FF-Source': source } });
  assert.equal(isCalendarSnapshotVerified(await fetchEconomicCalendar(true)), false);
});

test('week coverage expires at Sunday midnight New York even within read TTL', async () => {
  now = Date.parse('2026-12-20T04:59:00Z');
  globalThis.fetch = async () => new Response(JSON.stringify([row('Friday', 'USD', '2026-12-18T12:00:00Z')]));
  const events = await fetchEconomicCalendar(true);
  assert.equal(isCalendarSnapshotVerified(events), true);
  assert.equal(isCalendarSnapshotVerified(events, now + minute), false);
});
