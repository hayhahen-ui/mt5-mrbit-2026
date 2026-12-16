import assert from 'node:assert/strict';
import test from 'node:test';
import { candleCountdown, M15_SECONDS } from '../src/lib/candleCountdown.ts';

const vn = (time: string) => Date.parse('2026-12-16T' + time + '+07:00');

test('M15 dài 900 giây, bắt đầu lại ở cả bốn mốc giờ VN', () => {
  assert.equal(M15_SECONDS, 900);
  for (const minute of ['00', '15', '30', '45']) {
    const now = vn('09:' + minute + ':00');
    const c = candleCountdown(now);
    assert.equal(c.mmss, '15:00');
    assert.equal(c.remainingSec, 900);
    assert.equal(c.progress, 0);
    assert.equal(c.closesAt, now + 900_000);
  }
});

test('Giữa nến hiển thị 07:30, thanh tiến độ đạt một nửa', () => {
  const c = candleCountdown(vn('09:22:30'));
  assert.equal(c.mmss, '07:30');
  assert.equal(c.progress, 0.5);
  assert.equal(c.closesAt, vn('09:30:00'));
});

test('Chỉ cảnh báo dưới 60 giây, không hiện 00:00 trước khi đóng', () => {
  const end = vn('10:00:00');
  assert.equal(candleCountdown(end - 60_000).urgent, false);
  assert.equal(candleCountdown(end - 59_000).urgent, true);
  const last = candleCountdown(end - 1);
  assert.equal(last.mmss, '00:01');
  assert.ok(last.progress > 0.999 && last.progress < 1);
  assert.equal(last.closesAt, end);
  assert.equal(candleCountdown(end).mmss, '15:00');
});

test('Sau khi tab ngủ qua nhiều nến, tính lại đúng mốc qua nửa đêm VN', () => {
  const start = vn('23:14:58');
  assert.equal(candleCountdown(start).mmss, '00:02');
  const resumed = candleCountdown(start + 40 * 60_000);
  assert.equal(resumed.mmss, '05:02');
  assert.equal(resumed.closesAt, Date.parse('2026-12-17T00:00:00+07:00'));
});
