import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createForex90Replay } from '../tools/forex90-shadow-replay';

const fixturePath = new URL('../tools/fixtures/forex90-shadow-session.jsonl', import.meta.url);
const text = readFileSync(fixturePath, 'utf8');
const fixture = text.trim().split('\n').map(line => JSON.parse(line));
const first = fixture[0];
const last = fixture[19];
const ingestReady = () => {
  const ingest = createForex90Replay();
  fixture.slice(0, 19).forEach(ingest);
  return ingest;
};
const next = (row: typeof last, offset: number, fields = {}) => ({
  ...row, sourceAt: row.sourceAt + offset, receivedAt: row.receivedAt + offset, at: row.at + offset, ...fields,
});
const activeRule = {
  id: 'fixture-1', rule: 'Fixture block XAUUSD', conditions: [{ field: 'symbol', op: 'eq', value: 'XAUUSD' }],
  confidence: 'cao', sampleSize: 50, label: 'FACT', effect: 'block', source: 'fixture',
  createdAt: first.sourceAt, updatedAt: first.sourceAt, active: true,
};

test('Giữ giờ nguồn/nhận/đánh giá, qua warmup bằng engine thật, chạy lại ra kết quả giống hệt', () => {
  const replay = () => fixture.map(createForex90Replay());
  const log = replay();
  assert.deepEqual(log, replay());
  assert.equal(log[18].status, 'warming');
  assert.equal(log[19].mode, 'shadow-replay');
  assert.equal(log[19].status, 'eligible-local-rules');
  assert.equal(log[19].direction, 'BUY');
  assert.ok(log[19].rr! >= 1.6);
  assert.equal(log[19].id, `XAUUSD:${last.sourceAt}`);
  assert.equal(log[19].sourceAt, last.sourceAt);
  assert.equal(log[19].receivedAt, last.receivedAt);
  assert.equal(log[19].at, last.at);
  assert.equal(log[20].id, log[19].id);
  assert.equal(log[20].status, 'skipped');
  assert.equal(log[21].status, 'blocked-feed');
});

test('Dấu thời gian nguồn không tiến không thêm mẫu, watermark tách theo mã', () => {
  const ingest = createForex90Replay();
  const row = next(first, 1000);
  ingest(row);
  assert.equal(ingest({ ...row, symbol: 'EURUSD' }).status, 'warming');
  assert.deepEqual(ingest({ ...row, price: row.price + 1 }).reasons, ['Trùng giờ nguồn']);
  assert.deepEqual(ingest({ ...row, sourceAt: row.sourceAt - 1 }).reasons, ['Giờ nguồn lùi']);
});

test('Nguồn DAILY, giờ nguồn thiếu, hoặc giờ nguồn sau giờ nhận đều không vào lịch sử', () => {
  const ingest = createForex90Replay();
  assert.equal(ingest({ ...first, source: 'DAILY' }).status, 'blocked-feed');
  assert.equal(ingest({ ...first, sourceAt: null }).status, 'blocked-feed');
  assert.equal(ingest({ ...first, sourceAt: first.receivedAt + 1 }).status, 'blocked-feed');
  assert.equal(ingest(first).status, 'warming');
});

test('Tin HIGH đúng đồng tiền và thời điểm, lịch fallback và lịch quá hạn đều chặn', () => {
  const event = { eventAt: last.at + 5 * 60_000, impact: 'HIGH', currency: 'USD' };
  const high = ingestReady()({ ...last, news: [event] });
  assert.equal(high.status, 'blocked');
  assert.ok(high.reasons.some(reason => reason.includes('USD')));
  const fallback = ingestReady()({ ...last, calendarStatus: 'fallback', news: [event] });
  assert.equal(fallback.status, 'blocked');
  assert.ok(fallback.reasons.some(reason => reason.includes('lịch tin')));
  const stale = ingestReady()({ ...last, calendarReadAt: last.at - 31 * 60_000 });
  assert.equal(stale.status, 'blocked');
  assert.equal(stale.calendarStatus, 'stale');
});

test('Thiếu snapshot luật là chưa sẵn sàng; luật real-like áp dụng; luật tương lai bị từ chối', () => {
  const unknown = ingestReady()({ ...last, knowledge: undefined });
  assert.equal(unknown.status, 'blocked');
  assert.equal(unknown.knowledgeReady, false);
  const blocked = ingestReady()({ ...last, knowledge: [activeRule] });
  assert.equal(blocked.status, 'blocked');
  assert.ok(blocked.reasons.includes(activeRule.rule));
  assert.throws(() => ingestReady()({ ...last, knowledge: [{ ...activeRule, updatedAt: last.at + 1 }] }), /tương lai/);
});

test('Cuối tuần bị chặn và input sai thứ tự/giờ nhận bị từ chối', () => {
  const shift = Date.parse('2026-12-19T09:00:00Z') - first.sourceAt;
  const ingest = createForex90Replay();
  const log = fixture.slice(0, 20).map(row => ingest(next(row, shift, { calendarReadAt: row.calendarReadAt + shift })));
  assert.equal(log[19].status, 'blocked');
  assert.ok(log[19].reasons.includes('Thị trường đóng cửa'));
  assert.throws(() => ingest(first), /thứ tự/);
  assert.throws(() => createForex90Replay()({ ...first, receivedAt: first.at + 1 }), /không hợp lệ/);
});

test('CLI đọc stdin, ghi đúng số dòng và lỗi không in nội dung JSON ban đầu', () => {
  const args = ['--loader', './ts-resolve-loader.mjs', 'tools/forex90-shadow-replay.ts'];
  const options = { cwd: new URL('..', import.meta.url), encoding: 'utf8' as const };
  const log = spawnSync(process.execPath, args, { ...options, input: text });
  assert.equal(log.status, 0, log.stderr);
  assert.equal(log.stdout.trim().split('\n').length, fixture.length);
  const bad = spawnSync(process.execPath, args, { ...options, input: '{secretFixtureLine' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Dòng 1/);
  assert.doesNotMatch(bad.stderr, /secretFixtureLine/);
});

test('Replay rejects malformed active predicates and stale weekly coverage', () => {
  const old = { ...last, news: last.news.map((n: any) => ({ ...n, eventAt: n.eventAt - 7 * 86400000 })) };
  assert.equal(ingestReady()(old).status, 'blocked');
  assert.throws(() => ingestReady()({ ...last, knowledge: [{ ...activeRule,
    conditions: [{ field: 'score', op: 'gte', value: '80' }] }] }), /luật/);
});
