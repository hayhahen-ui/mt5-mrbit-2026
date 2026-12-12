import assert from 'node:assert/strict';
import test from 'node:test';
import { closedMessage, evalSessions, marketClosed, marketStatus } from '../src/lib/sessions.ts';
import { currentSession, sessionPoints } from '../src/lib/signalEngine.ts';

const vn = (time: string) => new Date(time + '+07:00');
const score = (at: Date) => sessionPoints(currentSession(at)).points;

test('Thứ Bảy không có phiên mở, điểm phiên 0', () => {
  for (const at of [vn('2026-12-12T10:00'), vn('2026-12-12T21:00')]) {
    assert.ok(marketClosed(at));
    assert.equal(score(at), 0);
    assert.ok(evalSessions(at).every(s => !s.isOpen));
  }
});

test('Mùa đông mở lại thứ Hai 05:00 VN, mùa hè 04:00 VN', () => {
  const winter = marketStatus(new Date('2026-01-09T22:00Z'));
  assert.ok(!winter.open);
  assert.equal(winter.nextOpen.getTime(), vn('2026-01-12T05:00').getTime());
  assert.ok(closedMessage(winter.nextOpen).includes('05:00'));
  const summer = marketStatus(new Date('2026-07-03T21:00Z'));
  assert.ok(!summer.open);
  assert.equal(summer.nextOpen.getTime(), vn('2026-07-06T04:00').getTime());
  assert.equal(marketClosed(vn('2026-01-12T05:00')), false);
});

test('Ngày thường Tokyo 3 điểm, London 5 điểm', () => {
  assert.equal(score(vn('2026-07-07T09:30')), 3);
  assert.equal(score(vn('2026-07-07T17:00')), 5);
});

test('Khung giờ VN từng phiên mùa đông', () => {
  const ranges = evalSessions(vn('2026-01-12T09:00')).map(s => s.hoursVN);
  assert.deepEqual(ranges, ['05:00–13:00', '07:00–16:00', '15:00–00:00 (+1)', '20:00–05:00 (+1)']);
});
