import { createHash, timingSafeEqual } from 'node:crypto';
import { configured, ins, q } from '../../api/_supa.js';

const ROOT = '/api/v1/signals';
const SYMBOLS = ['XAUUSD', 'XAGUSD'];
const TTL = 60_000;
const M15_MS = 900_000;
const barOf = ms => Math.floor(ms / M15_MS) * M15_MS;
const expired = (p, now) => p.expiresAt <= now || p.barTime !== barOf(now);
const inBand = (sym, n) => Number.isFinite(n) &&
  (sym === 'XAUUSD' ? n >= 500 && n <= 20_000 : n >= 5 && n <= 300);
const FIELDS = new Set((
  'schemaVersion barTime newsHigh symbol timeframe basis cadenceSec marketClosed generatedAt expiresAt feeBasis feeUsdPerOz ' +
  'signalId revision status direction engine quoteSource quoteAt price baseScore macroAdj finalScore ema20 roc10 ' +
  'atrProxy entry sl tp1 tp2 tp3 rrPlanned rrLive rrNet fomo blockedReasons report'
).split(' '));
const PLAN = ['atrProxy', 'entry', 'sl', 'tp1', 'tp2', 'tp3', 'rrPlanned', 'rrLive', 'rrNet'];
const QUOTE = ['price', 'ema20', 'roc10', 'baseScore', 'macroAdj', 'finalScore', 'engine', 'quoteAt', 'quoteSource'];
const positive = n => Number.isFinite(n) && n > 0;
const pct = n => Number.isInteger(n) && n >= 0 && n <= 100;
const near = (n, expected) => Number.isFinite(n) && Math.abs(n - expected) <= 1e-8 * Math.max(1, Math.abs(expected));
const digest = s => createHash('sha256').update(s).digest();
const secret = s => typeof s === 'string' && /^[A-Za-z0-9._~-]{32,256}$/.test(s);

// Strict allowlist: no free text, credentials, lot, account data or commands.
export function validSignal(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)
      || Object.keys(p).length < FIELDS.size - 1 || Object.keys(p).length > FIELDS.size || !Object.keys(p).every(k => FIELDS.has(k))
      || !SYMBOLS.includes(p.symbol) || p.schemaVersion !== 2 || p.timeframe !== 'M15'
      || p.basis !== 'tick-poll' || p.cadenceSec !== 20 || p.feeBasis !== 'EXNESS_RT_USD_OZ'
      || (p.feeUsdPerOz !== null && !(Number.isFinite(p.feeUsdPerOz) && p.feeUsdPerOz >= 0))
      || typeof p.fomo !== 'boolean' || p.marketClosed !== (p.status === 'CLOSED')
      || !Number.isSafeInteger(p.generatedAt) || !Number.isSafeInteger(p.expiresAt)
      || !Number.isSafeInteger(p.barTime) || p.barTime <= 0 || p.barTime !== barOf(p.generatedAt)
      || p.signalId !== 'sig-' + p.symbol + '-' + p.barTime || typeof p.newsHigh !== 'boolean'
      || !Number.isSafeInteger(p.revision) || p.revision <= 0 || p.revision > p.generatedAt + 5000
      || !Array.isArray(p.blockedReasons)) return false;
  if (p.report !== undefined) {
    const r = p.report, c = r?.scoreComponents;
    if (!r || typeof r !== 'object' || Object.keys(r).length !== 4 || r.v !== 1
        || !c || Object.keys(c).length !== 3
        || !Number.isInteger(c.ema20) || c.ema20 < 0 || c.ema20 > 20
        || !Number.isInteger(c.roc10) || c.roc10 < 0 || c.roc10 > 20
        || !Number.isInteger(c.session) || c.session < 0 || c.session > 5
        || typeof r.session !== 'string' || !r.session || r.session.length > 40
        || !Number.isFinite(r.rsi14) || r.rsi14 < 0 || r.rsi14 > 100
        || p.baseScore === null || Math.round((c.ema20 + c.roc10 + c.session) / 45 * 100) !== p.baseScore)
      return false;
  }
  const missing = p.status === 'CLOSED' || p.status === 'NO_DATA';
  const reasons = p.blockedReasons;
  if (missing || p.status === 'FLAT') {
    if (p.direction !== 'FLAT' || p.newsHigh || p.fomo
        || !PLAN.every(k => p[k] === null) || reasons.length !== 1
        || reasons[0] !== (p.marketClosed ? 'MARKET_CLOSED' : p.status)) return false;
    if (missing) return QUOTE.every(k => p[k] === null) && p.expiresAt === p.generatedAt + TTL;
  }
  if (!Number.isSafeInteger(p.quoteAt) || p.quoteAt < p.barTime || p.quoteAt > p.generatedAt || p.quoteAt + TTL !== p.expiresAt
      || p.expiresAt <= p.generatedAt || p.quoteSource !== 'Gold-API'
      || !inBand(p.symbol, p.price) || !inBand(p.symbol, p.ema20) || !Number.isFinite(p.roc10)
      || !['SMC', 'TREND', 'MEAN_REV'].includes(p.engine)
      || !pct(p.baseScore) || !pct(p.finalScore) || !Number.isInteger(p.macroAdj)
      || p.macroAdj < -12 || p.macroAdj > 8
      || p.finalScore !== Math.max(0, Math.min(100, p.baseScore + p.macroAdj))) return false;
  if (p.status === 'FLAT') return true;
  if (!['BUY', 'SELL'].includes(p.direction)
      || !positive(p.atrProxy)) return false;
  const side = p.direction === 'BUY' ? 1 : -1;
  if (![p.sl, p.entry, p.tp1, p.tp2, p.tp3].every((n, i, a) => inBand(p.symbol, n) && (!i || (n - a[i-1]) * side > 0)))
    return false;
  const risk = side * (p.price - p.sl), reward = side * (p.tp1 - p.price);
  const plannedRisk = side * (p.entry - p.sl), plannedReward = side * (p.tp1 - p.entry);
  const valid = risk > 0 && reward > 0;
  const eps = 4 * Number.EPSILON * Math.max(Math.abs(p.price), Math.abs(p.tp1), Math.abs(p.sl));
  if (!near(p.rrPlanned, plannedReward / plannedRisk)
      || (valid ? !near(p.rrLive, reward / risk) : p.rrLive !== null)
      || p.fomo !== (side * (p.price - p.entry) > p.atrProxy * 0.5 + eps)) return false;
  const fee = p.feeUsdPerOz;
  if (valid && fee !== null ? !near(p.rrNet, (reward - fee) / (risk + fee)) : p.rrNet !== null) return false;
  const expected = [];
  if (p.finalScore < 65) expected.push('SCORE_LOW');
  if (p.newsHigh) expected.push('NEWS_HIGH');
  if (p.fomo) expected.push('FOMO');
  if (!valid) expected.push('INVALID_PLAN');
  else if (reward / risk < 1.6 || p.rrLive < 1.6 || plannedReward + eps < 1.6 * plannedRisk || reward + eps < 1.6 * risk) expected.push('RR_LOW');
  return p.status === (expected.length ? 'BLOCKED' : 'ACTIVE')
    && reasons.length === expected.length && expected.every((code, i) => reasons[i] === code);
}

// Fixed ASCII projection for MQL5. JSON remains the default on the same endpoint.
export function viewerLine(p, now) {
  const number = n => n === null ? '-' : n.toFixed(8);
  return ['MR2', p.symbol, now, p.revision, p.expiresAt, p.status, p.direction,
    p.finalScore ?? '-', ...[p.entry, p.sl, p.tp1, p.tp2, p.tp3, p.rrPlanned, p.rrLive, p.rrNet].map(number),
    p.fomo ? 1 : 0, p.blockedReasons.join(',') || '-', p.barTime, p.signalId,
    number(p.price), number(p.atrProxy), p.newsHigh ? 1 : 0, 'END'].join('|');
}

const store = {
  ready: configured,
  publish: p => ins('/rpc/publish_signal_v2', { p }),
  read: q,
};

// Per-process minute windows, separate anonymous and authenticated budgets.
// Never trust client-supplied forwarding headers. Also limit each credential globally.
function limiter() {
  let until = 0;
  const counts = new Map();
  return (name, max, now) => {
    if (now >= until) { counts.clear(); until = now + 60_000; }
    if (counts.size >= 2048 && !counts.has(name)) return false;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts.get(name) <= max;
  };
}

export function createSignalsHandler(db = store, env = process.env, clock = Date.now) {
  const allow = limiter();
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const fail = (status, error) => res.status(status).json({ ok: false, error });
    const now = clock();
    const origin = req.headers.origin;
    if (origin) {
      if (origin !== (env.SIGNAL_ORIGIN || 'https://mt5-mrbit-2026-v2.onrender.com')) return fail(403, 'origin');
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    const path = req.path.slice(ROOT.length);
    const write = path === '';
    if (!write && !['/latest', '/events', '/health'].includes(path)) return fail(404, 'path');
    const limited = () => { res.setHeader('Retry-After', '60'); return fail(429, 'limit'); };
    if (!allow('ip:' + req.socket?.remoteAddress, 300, now)) return limited();
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== (write ? 'POST' : 'GET')) return fail(405, 'method');
    const { SIGNAL_WRITE_KEY: key, SIGNAL_READ_TOKEN: token } = env;
    if (!secret(key) || !secret(token) || timingSafeEqual(digest(key), digest(token))) return fail(503, 'configuration');
    const expected = 'Bearer ' + (write ? key : token);
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), digest(expected))) return fail(401, 'unauthorized');
    if (!allow(write ? 'write' : 'read', write ? 60 : 120, now)) return limited();
    if (!db.ready()) return fail(503, 'configuration');
    try {
      const params = req.query ?? {};
      const keys = write || path === '/health' ? [] : path === '/events' ? ['after', 'limit', 'symbol'] : ['symbol', 'format'];
      if (Object.keys(params).some(k => !keys.includes(k) || typeof params[k] !== 'string')) return fail(400, 'query');
      if (write) {
        const p = req.body;
        if (!validSignal(p)) return fail(400, 'schema');
        if (p.generatedAt > now + 5000 || expired(p, now)) return fail(409, 'clock');
        const result = await db.publish(p);
        if (result === 'invalid') return fail(400, 'schema');
        if (result === 'conflict' || result === 'stale') return fail(409, result);
        if (!['duplicate', 'event', 'heartbeat'].includes(result)) return fail(502, 'ack');
        return res.status(200).json({ ok: true, signalId: p.signalId, revision: p.revision, result });
      }
      const { symbol, format } = params;
      if (symbol !== undefined && !SYMBOLS.includes(symbol)) return fail(400, 'symbol');
      const filter = symbol ? { symbol: 'eq.' + symbol } : {};
      if (path === '/events') {
        const { after = '0', limit = '100' } = params;
        if (!/^\d{1,16}$/.test(after) || !Number.isSafeInteger(Number(after))
            || !/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 200) return fail(400, 'cursor');
        const rows = await db.read('/signal_events', {
          ...filter, select: 'id,payload,received_at', order: 'id.asc', id: 'gt.' + after, limit,
        });
        return res.json({ ok: true, events: rows, next: rows.at(-1)?.id ?? Number(after) });
      }
      if (path === '/health') {
        const rows = await db.read('/feed_heartbeat', { select: 'symbol,received_at,expires_at' });
        const serverAt = clock();
        const feeds = SYMBOLS.map(s => {
          const r = rows.find(r => r.symbol === s);
          return { symbol: s, receivedAt: r?.received_at ?? null, expiresAt: r?.expires_at ?? null,
            stale: !r || r.expires_at <= serverAt || serverAt - r.received_at >= TTL };
        });
        return res.json({ ok: true, serverAt, feeds });
      }
      if (format !== undefined && (format !== 'viewer' || !symbol)) return fail(400, 'format');
      // Keep historical events intact. Never project a pre-migration plan as MR2.
      const rows = (await db.read('/signals_current', { ...filter, select: 'payload', order: 'symbol.asc' }))
        .filter(r => r.payload?.schemaVersion !== 1);
      const serverAt = clock();
      if (rows.some(r => !validSignal(r.payload))) return fail(502, 'invalid_data');
      if (format === 'viewer') {
        if (rows.length !== 1 || rows[0].payload.symbol !== symbol) return fail(404, 'missing');
        if (expired(rows[0].payload, serverAt)) return fail(410, 'stale');
        return res.type('text/plain').send(viewerLine(rows[0].payload, serverAt));
      }
      return res.json({ ok: true, serverAt, signals: rows.map(({ payload }) =>
        (expired(payload, serverAt) ? { ...payload, status: 'STALE', stale: true }
          : { ...payload, stale: false })) });
    } catch { return fail(502, 'storage'); }
  };
}

export default createSignalsHandler();
