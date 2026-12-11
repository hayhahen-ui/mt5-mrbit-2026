import type { Quote, Signal } from '../types';
import { maxScore, totalScore } from './scoring';

export const VERIFY_KEY = 'nexuspilot-verify-v1';
const MIN = 60_000;
const WINDOW = 2 * MIN;
const COOLDOWN = 4 * 60 * MIN;
export const METALS = ['XAUUSD', 'XAGUSD'] as const;
type Metal = typeof METALS[number];
type Sample = { ts: number; price: number };
type Samples = Record<Metal, Sample[]>;
type Flag = 'missed_15m' | 'missed_30m' | 'missed_background_15m' | 'missed_background_30m' | 'unsettled_30m';
type VerifySignal = Pick<Signal, 'id' | 'symbol' | 'direction' | 'engine' | 'entryPrice' | 'stopLoss' | 'tp1' | 'scoreBreakdown' | 'isHeadsUp'>;

export interface VerifyRecord {
  signalId: string;
  setupKey: string;
  symbol: Metal;
  direction: 'BUY' | 'SELL';
  entry: number;
  sl: number;
  tp1: number;
  ts: number;
  score: number;
  blockedNews: boolean;
  markR15: number | null;
  markR30: number | null;
  settledR: number | null;
  settledAt: number | null;
  flags: Flag[];
}

interface Ledger {
  records: VerifyRecord[];
  samples: Samples;
}

const empty = (): Ledger => ({ records: [], samples: { XAUUSD: [], XAGUSD: [] } });
const isMetal = (sym: string): sym is Metal => sym === 'XAUUSD' || sym === 'XAGUSD';
export function freshVerifyQuote(q: Quote | undefined, now: number): q is Quote {
  return !!q && isMetal(q.symbol) && q.source === 'LIVE' && Number.isFinite(q.price) && q.price > 0 &&
    Number.isFinite(q.updatedAt) && q.updatedAt > 0 && q.updatedAt <= now && now - q.updatedAt <= WINDOW;
}

function missed(row: VerifyRecord, minutes: 15 | 30) {
  return row.flags.includes(`missed_${minutes}m`) || row.flags.includes(`missed_background_${minutes}m`);
}

function complete(row: VerifyRecord) {
  return (row.markR15 !== null || missed(row, 15)) && (row.markR30 !== null || missed(row, 30)) &&
    (row.settledR !== null || row.flags.includes('unsettled_30m'));
}

function signedR(row: VerifyRecord, price: number) {
  return (row.direction === 'BUY' ? price - row.entry : row.entry - price) / Math.abs(row.entry - row.sl);
}

// Samples are ordered by source time. Equal distance selects the earlier sample.
function grade(row: VerifyRecord, samples: Sample[], now: number, wasHidden: (ts: number) => boolean) {
  let changed = false;
  for (const minutes of [15, 30] as const) {
    const field = minutes === 15 ? 'markR15' : 'markR30';
    const target = row.ts + minutes * MIN;
    if (row[field] !== null || missed(row, minutes) || now <= target + WINDOW) continue;
    let best: Sample | undefined;
    for (const s of samples) {
      const distance = Math.abs(s.ts - target);
      if (distance <= WINDOW && (!best || distance < Math.abs(best.ts - target))) best = s;
    }
    if (best) row[field] = signedR(row, best.price);
    else row.flags.push(wasHidden(target) ? `missed_background_${minutes}m` : `missed_${minutes}m`);
    changed = true;
  }

  const end = row.ts + 30 * MIN;
  for (const s of samples) {
    if (s.ts < row.ts || s.ts > end) continue;
    if (row.settledAt !== null && s.ts >= row.settledAt) break;
    const stop = row.direction === 'BUY' ? s.price <= row.sl : s.price >= row.sl;
    const take = row.direction === 'BUY' ? s.price >= row.tp1 : s.price <= row.tp1;
    if (!stop && !take) continue;
    row.settledR = signedR(row, stop ? row.sl : row.tp1);
    row.settledAt = s.ts;
    row.flags = row.flags.filter(f => f !== 'unsettled_30m');
    changed = true;
    break;
  }
  if (now > end && row.settledR === null && !row.flags.includes('unsettled_30m')) {
    row.flags.push('unsettled_30m');
    changed = true;
  }
  return changed;
}

export function verifyStats(records: VerifyRecord[]) {
  const groups = METALS.flatMap(symbol => [65, 80].map(min => ({ symbol, min, wins: 0, total: 0 })));
  let graded = 0, missedMarks = 0, missedBackground = 0;
  for (const r of records) {
    if (complete(r)) graded++;
    missedMarks += r.flags.filter(f => f === 'missed_15m' || f === 'missed_30m').length;
    missedBackground += r.flags.filter(f => f.startsWith('missed_background_')).length;
    if (r.markR30 === null) continue;
    const g = groups.find(g => g.symbol === r.symbol && g.min === (r.score >= 80 ? 80 : 65))!;
    g.total++;
    if (r.markR30 > 0) g.wins++;
  }
  return { pending: records.length - graded, graded, missedMarks, missedBackground, groups };
}

export function verifyCsv(records: VerifyRecord[]) {
  const columns = ['signalId', 'setupKey', 'symbol', 'direction', 'entry', 'sl', 'tp1', 'ts', 'score',
    'blockedNews', 'markR15', 'markR30', 'settledR', 'settledAt', 'flags'] as const;
  const rows = records.map(r => columns.map(k => {
    const value = k === 'flags' ? r.flags.join('|') : r[k];
    return '"' + String(value ?? '').replace(/"/g, '""') + '"';
  }).join(','));
  return [columns.join(','), ...rows].join('\r\n');
}

export function createVerifyStore(storage: Pick<Storage, 'getItem' | 'setItem'>, clock = Date.now, limit = 5000) {
  function read(): Ledger {
    const raw = storage.getItem(VERIFY_KEY);
    return raw === null ? empty() : JSON.parse(raw);
  }
  function save(db: Ledger) {
    storage.setItem(VERIFY_KEY, JSON.stringify(db));
  }
  function recordVerify(signal: VerifySignal, ts = clock()) {
    const { id, symbol, direction, engine, entryPrice: entry, stopLoss: sl, tp1 } = signal;
    if (!id || !isMetal(symbol) || direction === 'FLAT') return false;
    const score = Math.round(100 * totalScore(signal.scoreBreakdown) / maxScore(signal.scoreBreakdown));
    if (!Number.isFinite(score) || score < 65 || ![entry, sl, tp1].every(p => Number.isFinite(p) && p > 0)) return false;
    if (!(direction === 'BUY' ? sl < entry && entry < tp1 : tp1 < entry && entry < sl)) return false;
    const setupKey = [symbol, direction, engine, entry, sl].join('|');
    const db = read();
    if (db.records.some(r => r.signalId === id || (r.setupKey === setupKey && ts - r.ts < COOLDOWN))) return false;
    if (db.records.length >= limit) {
      let oldest = -1;
      db.records.forEach((r, i) => {
        if (complete(r) && (oldest < 0 || r.ts < db.records[oldest].ts)) oldest = i;
      });
      if (oldest < 0) return false;
      db.records.splice(oldest, 1);
    }
    const row: VerifyRecord = { signalId: id, setupKey, symbol, direction, entry, sl, tp1, ts, score,
      blockedNews: signal.isHeadsUp, markR15: null, markR30: null, settledR: null, settledAt: null, flags: [] };
    grade(row, db.samples[symbol], ts, () => false);
    db.records.push(row);
    save(db);
    return true;
  }
  function verifyOnQuote(quotes: Record<string, Quote>, wasHidden = (_ts: number) => false, now = clock()) {
    const db = read();
    let changed = false;
    for (const symbol of METALS) {
      const q = quotes[symbol];
      if (!freshVerifyQuote(q, now) || q.symbol !== symbol) continue;
      const series = db.samples[symbol];
      if (series.some(s => s.ts === q.updatedAt)) continue;
      series.push({ ts: q.updatedAt, price: q.price });
      series.sort((a, b) => a.ts - b.ts);
      changed = true;
    }
    let rowsChanged = false;
    for (const r of db.records) {
      if (!complete(r) && grade(r, db.samples[r.symbol], now, wasHidden)) rowsChanged = true;
    }
    // Grade before pruning, including on the first heartbeat after a frozen tab or reload.
    for (const symbol of METALS) {
      const series = db.samples[symbol];
      if (series.length && series[0].ts < now - 32 * MIN) {
        db.samples[symbol] = series.filter(s => s.ts >= now - 32 * MIN);
        changed = true;
      }
    }
    if (changed || rowsChanged) save(db);
    return rowsChanged;
  }
  function snapshot() {
    const { records } = read();
    return { records, full: records.length >= limit && records.every(r => !complete(r)) };
  }
  return { recordVerify, verifyOnQuote, snapshot };
}

type Store = ReturnType<typeof createVerifyStore>;
const EVENT = 'nexuspilot-verify-change';
let storageError = false;
function notify() { window.dispatchEvent(new Event(EVENT)); }

function write(action: (store: Store) => boolean) {
  const update = () => {
    try {
      const changed = action(createVerifyStore(window.localStorage));
      const recovered = storageError;
      storageError = false;
      if (changed || recovered) notify();
    } catch {
      if (!storageError) { storageError = true; notify(); }
    }
  };
  // Serialize read/modify/write across cockpit tabs where Web Locks are available.
  if (navigator.locks) void navigator.locks.request(VERIFY_KEY, update).catch(() => {
    storageError = true; notify();
  });
  else queueMicrotask(update);
}

export function recordVerify(signal: VerifySignal) {
  const ts = Date.now();
  write(s => s.recordVerify(signal, ts));
}

let hiddenSince: number | null = null;
let hiddenPeriods: { start: number; end: number }[] = [];
const VISIBILITY_KEY = VERIFY_KEY + '-visibility';
let visibilityLoaded = false;
export function noteVerifyVisibility(hidden: boolean) {
  const now = Date.now();
  if (!visibilityLoaded) {
    visibilityLoaded = true;
    try {
      const saved = JSON.parse(sessionStorage.getItem(VISIBILITY_KEY) || 'null');
      if (saved && Array.isArray(saved.periods)) {
        hiddenSince = Number.isFinite(saved.since) ? saved.since : null;
        hiddenPeriods = saved.periods;
      }
    } catch { /* Visibility history can still be tracked in memory. */ }
  }
  if (hidden && hiddenSince === null) hiddenSince = now;
  if (!hidden && hiddenSince !== null) {
    hiddenPeriods.push({ start: hiddenSince, end: now });
    hiddenSince = null;
  }
  verifyOnQuote({});
  try {
    sessionStorage.setItem(VISIBILITY_KEY, JSON.stringify({ since: hiddenSince, periods: hiddenPeriods }));
  } catch { /* Sample storage is independent of this tab's visibility history. */ }
}
export function verifyOnQuote(quotes: Record<string, Quote>) {
  const now = Date.now();
  // Keep the interval containing a deadline even if the tab wakes several hours later.
  const periods = hiddenPeriods;
  const since = hiddenSince;
  write(s => s.verifyOnQuote(quotes, ts =>
    (since !== null && ts >= since) || periods.some(p => p.start <= ts && ts < p.end), now));
  hiddenPeriods = periods.filter(p => p.end >= now - 32 * MIN);
}

export function verifySnapshot() {
  try { return { ...createVerifyStore(window.localStorage).snapshot(), storageError }; }
  catch { return { records: [], full: false, storageError: true }; }
}
export function subscribeVerify(listener: () => void) {
  const onStorage = (e: StorageEvent) => { if (e.key === VERIFY_KEY || e.key === null) listener(); };
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}
