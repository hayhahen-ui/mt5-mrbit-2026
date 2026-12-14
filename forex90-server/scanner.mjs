import { randomUUID } from 'node:crypto';
import { PriceHistory, evaluateSignal } from '../src/lib/signalEngine.ts';
import { assessSignalSafety } from '../src/lib/signalSafety.ts';
import { marketClosed } from '../src/lib/sessions.ts';
import { isFreshLiveQuote } from '../src/lib/quoteFreshness.ts';

const metals = ['XAU', 'XAG'];
const maxAge = 120_000;
export const intervalMs = 30_000;
const blockers = ['CLOSED_CANDLES_UNVERIFIED', 'CALENDAR_UNVERIFIED', 'KNOWLEDGE_UNVERIFIED',
  'SPREAD_UNVERIFIED', 'ENGINE_SETTINGS_UNVERIFIED', 'FOREX_FEED_UNCONFIGURED'];

export function config(env) {
  const mode = env.FOREX90_MODE ?? 'fixture';
  if (!['fixture','live'].includes(mode) ||
      (mode === 'live' && env.FOREX90_APPROVED_SOURCE !== 'gold-api-metals')) {
    throw Error('Invalid scanner mode or missing explicit provider approval');
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith('FOREX90_') &&
        !['FOREX90_MODE', 'FOREX90_WEB_DIR', 'FOREX90_APPROVED_SOURCE'].includes(key))
      throw Error('Unsupported scanner environment variable');
  }
  const port = env.PORT ?? '8080';
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw Error('Invalid PORT');
  return { mode, port: Number(port), webDir: env.FOREX90_WEB_DIR };
}

// Strict UTC/offset timestamp, no guessed local time or receipt fallback.
function sourceTime(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))
    return NaN;
  const date = value.slice(0,10);
  const midnight = Date.parse(date+'T00:00:00Z');
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0,10) !== date) return NaN;
  return Date.parse(value);
}

async function readMetal(metal, request, now) {
  const res = await request('https://api.gold-api.com/price/'+metal,
    { method:'GET', redirect:'error', signal:AbortSignal.timeout(10000), credentials:'omit' });
  if (!res.ok || !res.body) throw Error('provider failed');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of res.body) {
    bytes += chunk.byteLength;
    if (bytes > 16384) throw Error('oversize response');
    chunks.push(chunk);
  }
  const row = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (row?.symbol !== metal || (row.currency !== undefined && row.currency !== 'USD'))
    throw Error('provider symbol mismatch');
  return { symbol:metal+'USD', provider:'Gold-API', price:row.price,
    sourceAt:sourceTime(row.updatedAt), receivedAt:now() };
}

export function createScanner(env, { request = globalThis.fetch, now = Date.now } = {}) {
  const { mode } = config(env);
  const instanceId = randomUUID();
  const fixture = mode === 'fixture';
  const history = new PriceHistory();
  const seen = new Map();
  const pending = new Map();
  // Mirrors the metals jump thresholds from quoteGuard.ts, but keeps consensus
  // local to this scanner and expires it on a failed or skipped observation.
  function acceptsGap({ symbol, price, sourceAt }, baseline) {
    const watermark = seen.get(symbol);
    if (watermark !== undefined && sourceAt <= watermark) {
      pending.delete(symbol);
      return false;
    }
    seen.set(symbol,sourceAt); // Rejected jumps also advance replay protection.
    if (baseline && Math.abs(price - baseline.price) / baseline.price > 0.02) {
      const prior = pending.get(symbol);
      const matches = prior && sourceAt - prior.sourceAt < maxAge &&
        Math.abs(price - prior.price) / prior.price < 0.005;
      const count = matches ? prior.count + 1 : 1;
      if (count < 3) {
        pending.set(symbol, { price:matches ? prior.price : price, sourceAt, count });
        return false;
      }
    }
    pending.delete(symbol);
    return true;
  }
  const last = new Map();
  const previous = new Map();
  let sequence = 0, active, latest;

  function inspect(q, at, trace) {
    const { symbol, price, sourceAt, provider } = q;
    const live = { ...q, source:'LIVE', sourceName:provider };
    if (!isFreshLiveQuote(live, at, maxAge)) {
      pending.delete(symbol);
      trace.reasons.push('INVALID_OR_STALE_QUOTE');
      return;
    }
    const baseline = last.get(symbol);
    if (!fixture && !acceptsGap(q, baseline)) {
      trace.reasons.push('REPLAY_OR_GAP_REJECTED');
      return;
    }
    if (baseline && sourceAt - baseline.sourceAt >= maxAge) {
      history.seed(symbol, []);
      previous.delete(symbol);
    }
    last.set(symbol,q);
    history.push(symbol, price, sourceAt);
    trace.samples = history.get(symbol).length;
    if (!history.isReady(symbol)) trace.reasons.push('WARMUP');
    const asset = { ...q, digits:symbol === 'XAUUSD' ? 2 : 3, spread:NaN,
      dataSource:fixture ? 'OFFLINE' : 'LIVE' };
    // Audit-only evaluation. No browser persistence, account data or publication.
    const { signal, snapshot } = evaluateSignal({ previousSignal:previous.get(symbol),
      asset, price, dataSource:asset.dataSource, sourceName:provider, change24h:0,
      news:[], equity:0, riskPct:0 }, history, false, at);
    trace.evaluated = true;
    const marketOpen = !marketClosed(new Date(at));
    if (!marketOpen) trace.reasons.push('MARKET_CLOSED');
    if (signal) {
      previous.set(symbol,signal);
      const check = assessSignalSafety({ signal, snapshot, asset, marketOpen, now:at,
        news:[], calendarStatus:'unknown', knowledge:[], knowledgeReady:false });
      if (!check.allowed) trace.reasons.push('SAFETY_VETO');
    }
    return q;
  }

  async function poll() {
    sequence++;
    const reasons = fixture ? ['FIXTURE_ONLY', ...blockers] : [...blockers];
    const quotes = [], trace = [];
    try {
      const rows = await Promise.allSettled(metals.map((metal,i) => {
        if (!fixture) return readMetal(metal,request,now);
        const at = now();
        return { symbol:metal+'USD', provider:'FIXTURE', sourceAt:at, receivedAt:at,
          price:(i ? 30 : 2400) + sequence % 30 / 100 };
      }));
      const at = now();
      rows.forEach((row,i) => {
        const item = { symbol:metals[i]+'USD', reasons:[...reasons] };
        trace.push(item);
        if (row.status === 'rejected') {
          pending.delete(item.symbol);
          item.reasons.push('PROVIDER_ERROR');
          return;
        }
        const q = inspect(row.value,at,item);
        if (q) quotes.push(q);
      });
      if (quotes.length < metals.length) reasons.push('QUOTES_INCOMPLETE');
    } catch {
      pending.clear();
      reasons.push('SCAN_ERROR');
      quotes.length = trace.length = 0;
    }
    // Intentionally no ready path until every independent parity gate exists.
    latest = { version:1, instanceId, mode, sequence, generatedAt:now(), status:'blocked',
      reasons, quotes, signals:[], trace };
    return latest;
  }

  return {
    cycle() {
      active ??= poll().finally(() => { active = undefined; });
      return active;
    },
    snapshot() {
      if (!latest) return;
      const at = now();
      const age = at - latest.generatedAt;
      if (age < 0 || age > 45_000 ||
          latest.quotes.some(q => !isFreshLiveQuote({ ...q, source:'LIVE' },at,maxAge)))
        return { ...latest, quotes:[], signals:[], reasons:[...latest.reasons,'SNAPSHOT_STALE'] };
      return latest;
    }
  };
}
