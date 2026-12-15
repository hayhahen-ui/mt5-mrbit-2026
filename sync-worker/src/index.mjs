// One private dataset. No trading decisions, credentials or client clocks in the read cursor.
const KINDS = ['snapshot', 'm5', 'neural', 'kaizen', 'paper', 'settings'];
const MAX_BODY = 256 * 1024;
const MAX_ROW = 32 * 1024;
const MAX_BATCH = 32;
const PAGE = 50;
const encoder = new TextEncoder();
const fields = 'kind, id, updated_at, rev, payload';
const upsert = `INSERT INTO sync_records(kind,id,updated_at,payload) VALUES(?,?,?,?)
  ON CONFLICT(kind,id) DO UPDATE SET
  updated_at=excluded.updated_at, payload=excluded.payload, rev=excluded.rev
  WHERE excluded.updated_at > sync_records.updated_at`;

class Invalid extends Error {
  constructor(status = 400) { super(); this.status = status; }
}

function numberParam(params, key, fallback) {
  const raw = params.get(key);
  if (raw === null) return fallback;
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(+raw)) throw new Invalid();
  return +raw;
}

async function body(req) {
  if (req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new Invalid(415);
  if (!req.body) throw new Invalid();
  if (Number(req.headers.get('Content-Length')) > MAX_BODY) throw new Invalid(413);
  const reader = req.body.getReader(), decoder = new TextDecoder();
  let size = 0, json = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { void reader.cancel(); throw new Invalid(413); }
    json += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(json + decoder.decode()); } catch { throw new Invalid(); }
}

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const positive = n => Number.isSafeInteger(n) && n > 0;
const only = (x, keys) => Object.keys(x).every(k => keys.includes(k));
function valid(kind, id, x) {
  if (!object(x)) return false;
  switch (kind) {
    case 'snapshot':
      return positive(x.at) && id === (x.backupId ?? String(x.at)) && object(x.prices)
        && object(x.heat) && object(x.sentiment) && Array.isArray(x.newsTop);
    case 'm5':
      return positive(x.candleT) && /^[A-Z]{6}$/.test(x.symbol) && id === x.candleT + ':' + x.symbol
        && positive(x.closedAt) && positive(x.observedAt);
    case 'neural':
      return x.id === id && x.snapshot?.setupId === id && object(x.snapshot.features?.missing)
        && typeof x.snapshot.dedupKey === 'string' && object(x.assessment);
    case 'kaizen':
      return x.id === id && positive(x.ts) && typeof x.snapshot?.session === 'string' && Array.isArray(x.factors);
    case 'paper':
      if (id === 'capital') return only(x, ['startBalance']) && Number.isFinite(x.startBalance)
        && x.startBalance > 0 && x.startBalance <= 100000000;
      return typeof x.id === 'string' && id === 'entry:' + x.id && typeof x.symbol === 'string'
        && typeof x.closeTime === 'string' && typeof x.openTime === 'string'
        && Number.isFinite(x.lot) && Number.isFinite(x.entryPrice) && Number.isFinite(x.exitPrice);
    case 'settings':
      // Wire IDs never become arbitrary localStorage keys.
      if (id === 'fees') return only(x, ['value']) && ['standard','raw'].includes(x.value);
      if (id === 'mode') return only(x, ['value']) && ['off','shadow'].includes(x.value);
      if (id === 'engines') {
        const keys = ['SMC','TREND','MEAN_REV'];
        return only(x, keys) && keys.every(k => typeof x[k] === 'boolean');
      }
      return id === 'auto' && only(x, ['mode','tp','sl','timeStopMin','tpUsd','slUsd'])
        && ['AUTO','MANUAL'].includes(x.mode) && typeof x.tp === 'boolean' && typeof x.sl === 'boolean'
        && ['timeStopMin','tpUsd','slUsd'].every(k => x[k] == null || Number.isFinite(x[k]));
    default: return false;
  }
}

function decode({ payload, ...row }) { return { ...row, data: JSON.parse(payload) }; }

async function write(req, db, kind) {
  const rows = (await body(req))?.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_BATCH) throw new Invalid();
  const ids = new Set();
  const operations = rows.map(row => {
    const { id, updated_at, data } = row ?? {};
    if (typeof id !== 'string' || !id.trim() || id.length > 240 || /[\x00-\x1f]/.test(id)
      || ids.has(id) || !positive(updated_at) || updated_at > Date.now() + 300000 || !valid(kind, id, data))
      throw new Invalid();
    ids.add(id);
    const payload = JSON.stringify(data);
    if (encoder.encode(payload).length > MAX_ROW) throw new Invalid(413);
    return db.prepare(upsert).bind(kind, id, updated_at, payload);
  });
  // D1 batch is transactional. Return the actual winners, including ties and lost conflicts.
  operations.push(db.prepare(`SELECT ${fields} FROM sync_records WHERE kind=? AND id IN (${rows.map(() => '?').join(',')})`)
    .bind(kind, ...ids));
  const replies = await db.batch(operations);
  if (replies.some(r => !r.success) || replies.at(-1).results.length !== ids.size) throw new Error();
  return { rows: replies.at(-1).results.map(decode) };
}

async function read(url, db, kind) {
  const params = url.searchParams;
  const after = numberParam(params, 'after', 0), since = numberParam(params, 'since', 0);
  const limit = numberParam(params, 'limit', PAGE);
  if (!limit || limit > PAGE) throw new Invalid();
  const all = kind === 'changes';
  const result = await db.prepare(`SELECT ${fields} FROM sync_records
    WHERE rev > ? AND updated_at > ? ${all ? '' : 'AND kind = ?'} ORDER BY rev LIMIT ?`)
    .bind(after, since, ...(all ? [] : [kind]), limit + 1).all();
  if (!result.success) throw new Error();
  const rows = result.results.slice(0, limit).map(decode);
  return { rows, next: rows.at(-1)?.rev ?? after, more: result.results.length > limit };
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin');
    const headers = new Headers({ Vary: 'Origin', 'Cache-Control': 'no-store' });
    const fail = status => Response.json({ error: status }, { status, headers });
    if (!origin || origin !== env.COCKPIT_ORIGIN || !/^https?:\/\/[^/\s*]+$/.test(origin)) return fail(403);
    headers.set('Access-Control-Allow-Origin', origin);
    const url = new URL(req.url);
    const kind = /^\/v1\/([a-z0-9]+)$/.exec(url.pathname)?.[1];
    if (!KINDS.includes(kind) && kind !== 'changes') return fail(404);
    const methods = kind === 'changes' ? ['GET'] : ['GET', 'POST'];
    if (req.method === 'OPTIONS') {
      const names = req.headers.get('Access-Control-Request-Headers')?.toLowerCase().split(',') ?? [];
      if (!methods.includes(req.headers.get('Access-Control-Request-Method'))
        || names.some(x => !['content-type','x-sync-key'].includes(x.trim()))) return fail(403);
      headers.set('Access-Control-Allow-Methods', methods.join(', '));
      headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Sync-Key');
      headers.set('Access-Control-Max-Age', '3600');
      headers.set('Vary', 'Origin, Access-Control-Request-Method, Access-Control-Request-Headers');
      return new Response(null, { status: 204, headers });
    }
    if (!env.SYNC_KEY?.trim()) return fail(503);
    const supplied = encoder.encode(req.headers.get('X-Sync-Key') ?? '');
    const expected = encoder.encode(env.SYNC_KEY);
    if (supplied.length !== expected.length || !(crypto.subtle.timingSafeEqual
      ? crypto.subtle.timingSafeEqual(supplied, expected)
      : supplied.every((b, i) => b === expected[i]))) return fail(401);
    if (!methods.includes(req.method)) return fail(405);
    try {
      const payload = req.method === 'POST' ? await write(req, env.DB, kind) : await read(url, env.DB, kind);
      return Response.json(payload, { headers });
    } catch (e) {
      return fail(e instanceof Invalid ? e.status : 503);
    }
  },
};
