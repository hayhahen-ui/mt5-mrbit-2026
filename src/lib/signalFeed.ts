import type { Quote, Signal } from '../types';
import type { RawFeatureInputs } from './neural/features';
import { entryGate, MIN_RR } from './signalEngine';
import { marketClosed } from './sessions';
import { POSITIONS_API_URL } from './apiHealth';

export const METALS = ['XAUUSD', 'XAGUSD'] as const;
export type Metal = typeof METALS[number];
export type Sample = {
  quote: Quote;
  signal: Signal | null;
  raw: Pick<RawFeatureInputs, 'ema20' | 'roc10' | 'historyReady' | 'rsi14' | 'session'>;
};
export type Samples = Partial<Record<Metal, Sample>>;
export type Config = { writeKey: string; costs: Record<Metal, number | null> };
const LOCAL_KEY = 'mrbit-signal-feed-local-v1';
const CHANGED = 'mrbit-feed-settings';
const HEARTBEAT = 20_000;
const TTL = 60_000;
export const M15_MS = 900_000;
const barOf = (now: number) => Math.floor(now / M15_MS) * M15_MS;
// Broad, disjoint USD/oz sanity bands. Never infer a symbol or rescale a quote.
function inBand(symbol: Metal, n: number) {
  return Number.isFinite(n) && (symbol === 'XAUUSD' ? n >= 500 && n <= 20_000 : n >= 5 && n <= 300);
}
export type Report = { v: 1; scoreComponents: { ema20: number; roc10: number; session: number }; session: string; rsi14: number };
type Plan = {
  symbol: Metal; barTime: number; fee: number | null; ema20: number; roc10: number; report?: Report;
  signal: Pick<Signal, 'symbol' | 'direction' | 'engine' | 'baseScore' | 'macroAdj' |
    'entryPrice' | 'stopLoss' | 'tp1' | 'tp2' | 'tp3' | 'atrAtEntry'>;
};
const planKey = (symbol: Metal) => 'mrbit-signal-plan-v2-' + symbol;

function freezePlan(symbol: Metal, barTime: number, sample: Sample, fee: number | null): Plan {
  const { direction, engine, baseScore, macroAdj, entryPrice, stopLoss, tp1, tp2, tp3, atrAtEntry } = sample.signal!;
  const f = (id: string) => sample.signal!.scoreBreakdown?.find(x => x.id === id)?.points ?? 0;
  const scoreComponents = { ema20: f('xu_huong'), roc10: f('dong_luong'), session: f('phien') };
  const hasReport = typeof sample.raw.session === 'string' && sample.raw.session.length > 0 && sample.raw.session.length <= 40
    && Number.isFinite(sample.raw.rsi14) && sample.raw.rsi14 >= 0 && sample.raw.rsi14 <= 100
    && baseScore != null && Math.round((scoreComponents.ema20 + scoreComponents.roc10 + scoreComponents.session) / 45 * 100) === baseScore;
  const report: Report | undefined = hasReport
    ? { v: 1, scoreComponents, session: sample.raw.session, rsi14: sample.raw.rsi14 }
    : undefined;
  return { symbol, barTime, fee, ema20: sample.raw.ema20, roc10: sample.raw.roc10, ...(report ? { report } : {}),
    signal: { symbol, direction, engine, baseScore, macroAdj, entryPrice, stopLoss, tp1, tp2, tp3, atrAtEntry } };
}

const validCost = (n: unknown) => n === null || (typeof n === 'number' && Number.isFinite(n) && n >= 0);
function valid(c: Config) {
  return typeof c?.writeKey === 'string' && /^[A-Za-z0-9._~-]{32,256}$/.test(c.writeKey)
    && METALS.every(s => validCost(c.costs?.[s]));
}

// Intentionally outside settings sync, exports and build-time configuration.
export function feedConfig(): Config | null {
  try {
    const config = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
    return valid(config) ? config : null;
  } catch { return null; }
}
export function setFeedConfig(config: Config | null) {
  if (config && !valid(config)) throw new Error('Khóa 32–256 ký tự an toàn và phí không âm.');
  if (config) localStorage.setItem(LOCAL_KEY, JSON.stringify(config));
  else localStorage.removeItem(LOCAL_KEY);
  window.dispatchEvent(new Event(CHANGED));
}

type Reason = 'MARKET_CLOSED' | 'NO_DATA' | 'FLAT' | 'SCORE_LOW' | 'NEWS_HIGH' | 'FOMO' | 'RR_LOW' | 'INVALID_PLAN';
const positive = (n: number) => Number.isFinite(n) && n > 0;
export function buildObservation(symbol: Metal, sample: Sample | undefined,
  feeUsdPerOz: number | null, now: number, lock?: Plan) {
  const barTime = barOf(now);
  const plan = lock?.symbol === symbol && lock.barTime === barTime ? lock : undefined;
  if (plan) feeUsdPerOz = plan.fee;
  const closed = marketClosed(new Date(now));
  const common = {
    schemaVersion: 2, symbol, barTime, signalId: 'sig-' + symbol + '-' + barTime,
    timeframe: 'M15', basis: 'tick-poll', cadenceSec: 20,
    marketClosed: closed, generatedAt: now, expiresAt: now + TTL,
    feeBasis: 'EXNESS_RT_USD_OZ', feeUsdPerOz, newsHigh: false,
  };
  const empty = {
    ...common, status: closed ? 'CLOSED' : 'NO_DATA',
    direction: 'FLAT', engine: null, quoteSource: null, quoteAt: null, price: null,
    baseScore: null, macroAdj: null, finalScore: null, ema20: null, roc10: null, atrProxy: null,
    entry: null, sl: null, tp1: null, tp2: null, tp3: null,
    rrPlanned: null, rrLive: null, rrNet: null, fomo: false,
    blockedReasons: [closed ? 'MARKET_CLOSED' : 'NO_DATA'] as Reason[],
  };
  if (closed || !sample) return empty;
  const { quote: q, signal: live, raw } = sample;
  const s = plan?.signal ?? live;
  const { ema20, roc10 } = plan ?? raw;
  // A timer at :00/:15/:30/:45 must not lock the previous bar's last tick.
  if (!live || live.symbol !== symbol || !s || s.symbol !== symbol || q.symbol !== symbol ||
      q.source !== 'LIVE' || q.sourceName !== 'Gold-API' || !inBand(symbol, q.price) ||
      !Number.isSafeInteger(q.updatedAt) || q.updatedAt < barTime || q.updatedAt > now ||
      now - q.updatedAt >= TTL || !raw.historyReady || !inBand(symbol, ema20) ||
      !Number.isFinite(roc10) || s.baseScore == null) return empty;
  const macroAdj = s.macroAdj ?? 0;
  const finalScore = Math.max(0, Math.min(100, s.baseScore + macroAdj));
  const observed = {
    ...empty, quoteAt: q.updatedAt, quoteSource: q.sourceName, price: q.price,
    expiresAt: q.updatedAt + TTL, ema20, roc10,
    engine: s.engine, baseScore: s.baseScore, macroAdj, finalScore,
  };
  // FLAT before the first directional plan does not consume the bar.
  if (s.direction === 'FLAT') return { ...observed, status: 'FLAT', blockedReasons: ['FLAT'] as Reason[] };
  const { entryPrice: entry, stopLoss: sl, tp1, tp2, tp3, atrAtEntry: atr } = s;
  const sign = s.direction === 'BUY' ? 1 : -1;
  const prices = [sl, entry, tp1, tp2, tp3];
  if (!atr || !positive(atr) || !prices.every((n, i) => inBand(symbol, n) &&
      (!i || (n - prices[i - 1]) * sign > 0))) return empty;
  const gate = entryGate(s, q.price);
  const risk = sign * (q.price - sl), reward = sign * (tp1 - q.price);
  const plannedRisk = sign * (entry - sl), plannedReward = sign * (tp1 - entry);
  const eps = 4 * Number.EPSILON * Math.max(Math.abs(q.price), Math.abs(tp1), Math.abs(sl));
  const lowRrGross = !gate.valid || gate.rrGross < MIN_RR || plannedReward + eps < MIN_RR * plannedRisk || reward + eps < MIN_RR * risk;
  const blockedReasons: Reason[] = [];
  if (finalScore < 65) blockedReasons.push('SCORE_LOW');
  if (live.isHeadsUp) blockedReasons.push('NEWS_HIGH');
  if (gate.fomo) blockedReasons.push('FOMO');
  if (!gate.valid) blockedReasons.push('INVALID_PLAN');
  else if (lowRrGross) blockedReasons.push('RR_LOW');
  // Gold-API is a reference price. Charge the configured Exness round trip once,
  // in USD/oz. Never assume Vantage fees, an executable fill or zero cost.
  const rrNet = gate.valid && feeUsdPerOz !== null
    ? (reward - feeUsdPerOz) / (risk + feeUsdPerOz) : null;
  return {
    ...observed, newsHigh: !!live.isHeadsUp, direction: s.direction, atrProxy: atr, entry, sl, tp1, tp2, tp3,
    status: blockedReasons.length ? 'BLOCKED' : 'ACTIVE', rrPlanned: gate.rrPlannedGross,
    ...(plan?.report ? { report: plan.report } : {}),
    rrLive: gate.valid ? gate.rrGross : null, rrNet, fomo: gate.fomo, blockedReasons,
  };
}
export type Observation = ReturnType<typeof buildObservation> & { revision: number };

function materialKey(row: ReturnType<typeof buildObservation>) {
  const { generatedAt, expiresAt, quoteAt, price, ema20, roc10, rrLive, rrNet, ...plan } = row;
  return JSON.stringify(plan);
}

async function post(row: Observation, key: string) {
  const response = await fetch(POSITIONS_API_URL + '/api/v1/signals', {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(row), credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  // Only a confirmed MR2 write is an ACK. In particular 202 is still pending.
  if (response.status !== 200) throw new Error('HTTP ' + response.status);
  const ack = await response.json();
  if (ack?.ok !== true || ack.signalId !== row.signalId || ack.revision !== row.revision ||
      !['event', 'heartbeat', 'duplicate'].includes(ack.result))
    throw new Error('ACK');
}

export type FeedStatus = Partial<Record<Metal, string>>;
export function createPublisher(send = post, clock = Date.now, config = feedConfig,
  report: (s: FeedStatus) => void = () => {}, storage?: Pick<Storage, 'getItem' | 'setItem'>) {
  type Work = { row: Observation; material: string };
  type Channel = { barTime?: number; plan?: Plan; ack?: Work; pending?: Work; busy?: boolean; dirty?: boolean; rev: number };
  const channels: Record<Metal, Channel> = { XAUUSD: { rev: 0 }, XAGUSD: { rev: 0 } };
  let latest: Samples = {}, key = '', status: FeedStatus = {};
  async function flush(symbol: Metal, settings: Config) {
    const c = channels[symbol];
    if (c.busy) { c.dirty = true; return; }
    const now = clock();
    const barTime = barOf(now);
    if (c.barTime !== barTime) {
      c.barTime = barTime;
      c.plan = undefined;
      // Recover after reload / Web Lock handover. SQL arbitrates concurrent writers.
      try {
        const saved = JSON.parse(storage?.getItem(planKey(symbol)) ?? 'null');
        if (saved?.symbol === symbol && saved.barTime === barTime && saved.signal?.symbol === symbol
            && ['BUY', 'SELL'].includes(saved.signal.direction) && validCost(saved.fee)) c.plan = saved;
      } catch { /* cache unavailable, still enforce the in-memory lock */ }
    }
    const sample = latest[symbol];
    let fresh = buildObservation(symbol, sample, settings.costs[symbol], now, c.plan);
    if (!c.plan && sample && (fresh.status === 'ACTIVE' || fresh.status === 'BLOCKED')) {
      // Lock before I/O, including a lost ACK. NO_DATA never releases a lock.
      c.plan = freezePlan(symbol, barTime, sample, settings.costs[symbol]);
      try { storage?.setItem(planKey(symbol), JSON.stringify(c.plan)); } catch { /* RAM + SQL */ }
      fresh = buildObservation(symbol, sample, settings.costs[symbol], now, c.plan);
    }
    const material = materialKey(fresh);
    if (!c.pending && c.ack?.material === material && now - c.ack.row.generatedAt < HEARTBEAT) return;
    // Retry a lost ACK with the identical id + revision. A newer plan supersedes
    // unsent work, particularly NO_DATA or the start of a new bar.
    if (!c.pending || c.pending.material !== material || c.pending.row.expiresAt <= now
        || now - c.pending.row.generatedAt >= HEARTBEAT) {
      c.rev = Math.max(now, c.rev + 1);
      c.pending = { material, row: { ...fresh, revision: c.rev } };
    }
    const job = c.pending;
    c.busy = true;
    try {
      await send(job.row, settings.writeKey);
      if (job === c.pending) {
        c.ack = job;
        c.pending = undefined;
        status[symbol] = 'ACK tín hiệu ' + job.row.status + ' · ' + new Date(clock()).toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
      }
    } catch (e) {
      if (job === c.pending) {
        const msg = e instanceof Error && /^HTTP \d{3}$/.test(e.message) ? e.message : 'Chưa xác nhận';
        status[symbol] = msg + ' · chưa có ACK tín hiệu · sẽ thử lại';
        if (msg === 'HTTP 409') c.pending = undefined;
      }
    } finally {
      c.busy = false;
      report({ ...status });
      if (c.dirty) { c.dirty = false; await pump(undefined, symbol); }
    }
  }
  async function pump(samples?: Samples, only?: Metal) {
    if (samples) latest = samples;
    const settings = config();
    if ((settings?.writeKey ?? '') !== key) {
      key = settings?.writeKey ?? '';
      for (const c of Object.values(channels)) c.ack = c.pending = undefined;
      status = {};
      report(status);
    }
    if (settings) await Promise.all((only ? [only] : METALS).map(s => flush(s, settings)));
  }
  return pump;
}

export function startFeed(samples: () => Samples, report: (s: FeedStatus) => void) {
  let stopped = false;
  let storage: Storage | undefined;
  try { storage = window.localStorage; } catch { /* disabled by browser */ }
  const pump = createPublisher(post, Date.now, () => stopped ? null : feedConfig(),
    s => { if (!stopped) report(s); }, storage);
  let leader = false;
  let release: (() => void) | undefined;
  const update = () => {
    if (!stopped && leader) void pump(samples()).catch(() => { /* isolate observer failures */ });
  };
  // Only one tab per browser profile writes the feed. Closing it transfers the lock.
  if (navigator.locks) {
    void navigator.locks.request('mrbit-feed-writer', async () => {
      if (stopped) return;
      leader = true;
      update();
      await new Promise<void>(resolve => { release = resolve; });
    }).catch(() => { if (!stopped) report({ XAUUSD: 'Lỗi khóa tab', XAGUSD: 'Lỗi khóa tab' }); });
  } else leader = true;
  const onStorage = (e: StorageEvent) => { if (e.key === LOCAL_KEY || e.key === null) update(); };
  window.addEventListener(CHANGED, update);
  window.addEventListener('storage', onStorage);
  const timer = window.setInterval(update, 5000);
  update();
  return { update, stop() {
    stopped = true;
    release?.();
    window.clearInterval(timer);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGED, update);
  } };
}
