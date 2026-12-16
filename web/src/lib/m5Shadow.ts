import { item as syncItem, withQueue } from './sync/model';
import { enqueue } from './sync/queue';
import type { Quote, Signal, SignalVerdict } from '../types';
import { feeRoundTripUsd, pipSizeOf, usdPerPipPerLot } from './account';
import { HEATMAP_SYMBOLS } from './priceHistory';
import { currentSession, ema, roc, rsi, sessionPoints, stdevPct } from './signalEngine';
import { getVerdict } from './scoring';
import { request, SHADOW_STORE, transaction } from './idb';
import { crossBars, type TdCache } from './tdStore';
import type { TdCandle } from './twelvedata';

export const M5 = 300_000;
// Nến bạc mỏng có thể làm lệch giá đóng, atrAbs và R. H/L vẫn chỉ là xấp xỉ.
export const MIN_TICKS = 4;
const MIN_BARS = 60;
const XAG_KEY = 'nexuspilot-xag-bars-v1';
const DAY = 24 * 60 * 60_000;
type Closes = Record<string, Map<number, number>>;
type Bar = TdCandle & { n?: number };
type Direction = Signal['direction'];
type Quotes = Record<string, Quote>;
export interface Comparison {
  dirLive: Direction | null;
  baseLive: number | null;
  scoreLive: number | null;
  histLenLive: number;
  histSpanSecLive: number | null;
  minSinceTdSeed: number | null;
  macroScore: number | null;
  macroCoverage: number;
}

export interface ShadowRow extends Comparison {
  v: 1;
  symbol: string;
  candleT: number;
  closedAt: number;
  observedAt: number;
  src: 'TD' | 'EURUSD/GBPUSD' | 'Gold-API';
  n: number | null;
  hlApprox: boolean;
  freshSec: number;
  warmup: number;
  lastClose: number;
  ema20: number;
  roc10: number;
  rsiC14: number;
  rsiW14: number;
  atrP: number;
  atrAbs: number;
  clv: number | null;
  dirShadow: Direction;
  baseShadow: number;
  macroAdj: number;
  scoreShadow: number;
  verdictShadow: SignalVerdict;
  feeUsd: number;
  riskUsd1R: number;
  costR: number | null;
  netRR: number | null;
  markSrc: 'candle' | 'live';
  markCandleT: number | null;
  markR15: number | null;
  markR30: number | null;
  markedAt: number | null;
  markedAt15: number | null;
  markedAt30: number | null;
  missed15: boolean;
  missed30: boolean;
  due?: number;
}

export function liveScore(signal: Signal | undefined) {
  return signal?.baseScore == null ? null : Math.max(0, Math.min(100, signal.baseScore + (signal.macroAdj ?? 0)));
}

export interface ShadowStatus {
  symbol: string;
  warmup: number;
  closedAt: number | null;
  n: number | null;
  stale: boolean;
  missing: boolean;
  row?: ShadowRow;
}

export function wilder14(values: number[]): number {
  let gain = 0, loss = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const up = Math.max(d, 0), down = Math.max(-d, 0);
    if (i <= 14) { gain += up / 14; loss += down / 14; }
    else { gain = (13 * gain + up) / 14; loss = (13 * loss + down) / 14; }
  }
  return values.length <= 14 || gain + loss === 0 ? 50 : 100 * gain / (gain + loss);
}

function valid(b: Bar) {
  return b.t > 0 && b.t % M5 === 0 && [b.o, b.h, b.l, b.c].every(x => Number.isFinite(x) && x > 0)
    && b.l <= Math.min(b.c, b.o) && b.h >= Math.max(b.c, b.o);
}

// observe chỉ chuyển vào nến đã đóng tại thời điểm đọc TD của từng mã.
export function deriveEURGBP(eur: TdCandle[], gbp: TdCandle[]): TdCandle[] {
  return crossBars(eur.filter(valid), gbp.filter(valid));
}

function loadSilver(now: number): Bar[] {
  try {
    const data = JSON.parse(localStorage.getItem(XAG_KEY) ?? '[]');
    return data.filter((b: Bar) => b && valid(b) && b.t + M5 <= now &&
      Number.isInteger(b.n) && (b.n ?? 0) > 0).slice(-288);
  } catch { return []; }
}

export function readSilverBars(now: number): readonly TdCandle[] {
  return loadSilver(now).filter(b => (b.n ?? 0) >= MIN_TICKS);
}

// Nến đang chạy chỉ ở RAM. Chốt trước khi xét tick mới, kể cả khi poll trống.
function silverTicks(now: number) {
  let bars = loadSilver(now);
  let boundary = Math.floor(now / M5);
  let current: Bar | undefined;
  let last = 0;
  return {
    get bars() { return bars; },
    accept(q: Quote | undefined, now: number) {
      if (Math.floor(now / M5) > boundary) {
        boundary = Math.floor(now / M5);
        const merged = new Map<number, Bar>();
        // Nhiều tab có thể quan sát cùng nến. Không cộng trùng mẫu.
        for (const b of [...bars, ...loadSilver(now), ...(current ? [current] : [])]) {
          if ((merged.get(b.t)?.n ?? 0) < (b.n ?? 0)) merged.set(b.t, b);
        }
        bars = [...merged.values()].sort((a, b) => a.t - b.t).slice(-288);
        if (current) {
          current = undefined;
          try { localStorage.setItem(XAG_KEY, JSON.stringify(bars)); } catch { /* giữ RAM */ }
        }
      }
      if (!q || q.symbol !== 'XAGUSD' || q.source !== 'LIVE' || q.sourceName !== 'Gold-API' ||
          !Number.isFinite(q.price) || q.price <= 0 || !(q.updatedAt > last && q.updatedAt <= now) ||
          now - q.updatedAt > 60_000) return;
      const t = Math.floor(q.updatedAt / M5) * M5;
      if (t + M5 <= now) return;
      last = q.updatedAt;
      const p = q.price, b = current;
      if (!b) {
        current = { t, o: p, h: p, l: p, c: p, n: 1 };
      } else {
        b.h = Math.max(b.h, p);
        b.l = Math.min(b.l, p);
        b.c = p;
        b.n = (b.n ?? 0) + 1;
      }
    },
  };
}

const historical: Comparison = {
  dirLive: null, scoreLive: null, baseLive: null, histLenLive: 0, histSpanSecLive: null,
  minSinceTdSeed: null, macroScore: null, macroCoverage: 0,
};

function calculate(symbol: string, bars: Bar[], now: number, live: Comparison): ShadowRow {
  const b = bars[bars.length - 1], closedAt = b.t + M5;
  const closes = bars.map(x => x.c);
  const ema20 = ema(closes, 20), roc10 = roc(closes, 10);
  const dirShadow = b.c > ema20 && roc10 > 0 ? 'BUY' : b.c < ema20 && roc10 < 0 ? 'SELL' : 'FLAT';
  // Làm tròn từng factor như live. RSI và CLV chỉ để quan sát.
  const points = (k: number) => Math.round(Math.min(20, 10 + Math.abs(roc10) * k));
  const session = sessionPoints(currentSession(new Date(closedAt))).points;
  const baseShadow = Math.round((points(12) + points(10) + session) / 45 * 100);
  const alignment = live.macroCoverage >= 70 && live.macroScore !== null
    ? live.macroScore * (dirShadow === 'BUY' ? 1 : dirShadow === 'SELL' ? -1 : 0) : 0;
  const macroAdj = alignment >= 20 ? Math.min(8, Math.round(alignment / 12))
    : alignment <= -20 ? -Math.min(12, Math.round(-alignment / 8)) : 0;
  const scoreShadow = Math.max(0, Math.min(100, baseShadow + macroAdj));
  // Tránh sai số cộng số thực tạo rủi ro khác 0 cho chuỗi giá phẳng.
  const atrP = closes.slice(-20).every(c => c === b.c) ? 0 : stdevPct(closes, 20);
  // Stdev% → khoảng giá theo close. Không áp sàn SL live hay lấy ATR của setup cũ.
  const atrAbs = b.c * atrP / 100;
  const riskUsd1R = 1.5 * atrAbs / pipSizeOf(symbol) * usdPerPipPerLot(symbol, b.c);
  const feeUsd = feeRoundTripUsd(symbol, 1, undefined, b.c);
  const costR = riskUsd1R > 0 ? feeUsd / riskUsd1R : null;
  const netRR = costR === null ? null : (5 / 3 - costR) / (1 + costR);
  return {
    ...live, v: 1, symbol, candleT: b.t, closedAt, observedAt: now,
    src: symbol === 'XAGUSD' ? 'Gold-API' : symbol === 'EURGBP' ? 'EURUSD/GBPUSD' : 'TD',
    n: b.n ?? null, hlApprox: symbol === 'XAGUSD' || symbol === 'EURGBP',
    freshSec: (now - closedAt) / 1000, warmup: closes.length, lastClose: b.c,
    ema20, roc10, rsiC14: rsi(closes), rsiW14: wilder14(closes), atrP, atrAbs,
    clv: b.h > b.l ? (2 * b.c - b.h - b.l) / (b.h - b.l) : null,
    dirShadow, baseShadow, macroAdj, scoreShadow, verdictShadow: getVerdict(scoreShadow),
    feeUsd, riskUsd1R, costR, netRR, markR15: null, markR30: null, markedAt: null, markedAt15: null, markedAt30: null,
    markSrc: 'candle', markCandleT: null,
    missed15: false, missed30: false, due: closedAt + 15 * 60_000,
  };
}

// R giá có dấu như verifyStore. costR lưu riêng để trừ đúng một lần khi nghiên cứu.
// Hai mốc độc lập. markCandleT là t của lần chấm thành công gần nhất.
function mark(row: ShadowRow, closes: Closes, now: number) {
  const prices = closes[row.symbol];
  let changed = false;
  for (const m of [15, 30] as const) {
    const field = m === 15 ? 'markR15' : 'markR30';
    const missed = m === 15 ? 'missed15' : 'missed30';
    const target = row.closedAt + m * 60_000;
    if (row[field] !== null || row[missed] || now < target) continue;
    const t = prices?.has(target - M5) ? target - M5 : target;
    const close = prices?.get(t);
    if (row.dirShadow === 'FLAT' || !row.atrAbs || !row.riskUsd1R) {
      row[missed] = true;
    } else if (close !== undefined && t + M5 <= now) {
      row[field] = (row.dirShadow === 'BUY' ? 1 : -1) * (close - row.lastClose) / (1.5 * row.atrAbs);
      row.markSrc = 'candle';
      row.markCandleT = t;
      row.markedAt = row[m === 15 ? 'markedAt15' : 'markedAt30'] = now;
    } else if (now > target + DAY) {
      row[missed] = true;
    } else continue;
    changed = true;
  }
  if (row.markR15 === null && !row.missed15) row.due = row.closedAt + 3 * M5;
  else if (row.markR30 === null && !row.missed30) row.due = row.closedAt + 6 * M5;
  else delete row.due;
  return changed;
}

type Candidate = Pick<ShadowRow, 'symbol' | 'candleT'> & { build(): ShadowRow };

// Khóa chính xếp theo thời gian trước mã. Chấm, dedup và xoay trong một transaction
// để hai tab không ghi đè mark hoặc xóa nhầm khi quota làm transaction abort.
export async function persistM5(rows: ShadowRow[], closes: Closes, now: number, limit: number,
  history: Candidate[] = []) {
  return transaction(withQueue([SHADOW_STORE]), 'readwrite', async tx => {
    const store = tx.objectStore(SHADOW_STORE);
    const pending: ShadowRow[] = await request(store.index('due').getAll(IDBKeyRange.upperBound(now)));
    await Promise.all(pending.filter(row => mark(row, closes, now)).map(async row => {
      await request(store.put(row));
      await enqueue(tx, syncItem('m5', row));
    }));
    let added = false;
    const save = async (item: ShadowRow | Candidate): Promise<ShadowRow> => {
      const old = await request(store.get([item.candleT, item.symbol]));
      if (old) return old;
      // Chỉ tính lịch sử còn thiếu. Chấm luôn nếu cùng lô đã có giá đích.
      const row = 'build' in item ? item.build() : item;
      mark(row, closes, now);
      await request(store.add(row));
      await enqueue(tx, syncItem('m5', row));
      added = true;
      return row;
    };
    const saved: ShadowRow[] = [];
    for (const row of rows) saved.push(await save(row));
    await Promise.all(history.map(save));
    if (added) {
      const excess = (await request(store.count())) - limit;
      if (excess > 0) {
        const keys = await request(store.getAllKeys(undefined, excess));
        await request(store.delete(IDBKeyRange.upperBound(keys[keys.length - 1])));
      }
    }
    return saved;
  });
}

export function createM5Shadow(storage = persistM5, clock = Date.now, limit = 100_000) {
  const silver = silverTicks(clock());
  let lastEvent = '';
  let view: ShadowStatus[] = [];
  let closes: Closes = {};

  // Gọi từ poll sẵn có. Chỉ đọc cache khi sang bucket M5 hoặc khi TD vừa seed.
  // Không backfill snapshot live/macro cho các nến đến muộn trong lô TD 30 phút.
  async function observe(quotes: Quotes, revision: number, read: () => TdCache | null,
    compare: (symbol: string, now: number) => Comparison) {
    const now = clock(), boundary = Math.floor(now / M5) * M5;
    silver.accept(quotes.XAGUSD, now);
    const event = boundary + '/' + revision;
    const rows: ShadowRow[] = [];
    const history: Candidate[] = [];
    let next = view;
    if (lastEvent !== event) {
      closes = {};
      const cache = read();
      const td = (s: string) => {
        const cutoff = Math.min(now, cache?.utcAsOf?.[s] ?? 0);
        const bars = (cache?.candles[s] ?? []).filter(b => valid(b) && b.t + M5 <= cutoff);
        return [...new Map(bars.map(b => [b.t, b])).values()].sort((a, b) => a.t - b.t);
      };
      next = HEATMAP_SYMBOLS.map(symbol => {
        const source: Bar[] = symbol === 'XAGUSD' ? silver.bars
          : symbol === 'EURGBP' ? deriveEURGBP(td('EURUSD'), td('GBPUSD')) : td(symbol);
        const latest = source[source.length - 1];
        const closedAt = latest ? latest.t + M5 : null;
        const prices = closes[symbol] = new Map<number, number>();
        let warmup = 0;
        for (let i = 0; i < source.length; i++) {
          const b = source[i];
          if (symbol === 'XAGUSD' && (b.n ?? 0) < MIN_TICKS) { warmup = 0; continue; }
          prices.set(b.t, b.c);
          if (source[i - 1]?.t !== b.t - M5) warmup = 0;
          warmup = Math.min(288, warmup + 1);
          if (warmup < MIN_BARS || i < source.length - 288) continue;
          if (b === latest && closedAt === boundary) continue;
          const start = i + 1 - warmup;
          history.push({ symbol, candleT: b.t,
            build: () => calculate(symbol, source.slice(start, i + 1), now, historical) });
        }
        const emptySilver = symbol === 'XAGUSD' && closedAt !== boundary;
        const status: ShadowStatus = { symbol, closedAt, warmup, n: emptySilver ? 0 : latest?.n ?? null,
          stale: closedAt !== null && closedAt < boundary,
          missing: emptySilver || !latest || !warmup || (warmup < MIN_BARS && warmup < source.length) };
        if (status.stale || status.missing || warmup < MIN_BARS) return status;
        const previous = view.find(s => s.symbol === symbol)?.row;
        status.row = previous?.closedAt === closedAt ? previous
          : calculate(symbol, source.slice(-warmup), now, compare(symbol, now));
        rows.push(status.row);
        return status;
      });
    }
    const saved = await storage(rows, closes, now, limit, history);
    for (const row of saved) {
      const status = next.find(s => s.symbol === row.symbol);
      if (status) status.row = row;
    }
    lastEvent = event;
    view = next;
    return view;
  }
  return { observe };
}
