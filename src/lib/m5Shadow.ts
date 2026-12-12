import type { Quote, Signal, SignalVerdict } from '../types';
import { feeRoundTripUsd, pipSizeOf, usdPerPipPerLot } from './account';
import { HEATMAP_SYMBOLS } from './priceHistory';
import { currentSession, ema, roc, rsi, sessionPoints, stdevPct } from './signalEngine';
import { getVerdict } from './scoring';
import { request, SHADOW_STORE, transaction } from './idb';
import type { TdCache } from './tdStore';
import type { TdCandle } from './twelvedata';

export const M5 = 300_000;
export const MIN_TICKS = 10; // 10/15 lần poll danh nghĩa, timestamp nhà cung cấp không trùng.
const MIN_BARS = 60;
const MAX_LAG = 60_000; // Mark đầu tiên trong [đích, đích + 60s], không dùng tick trước đích.
const isMetal = (s: string) => s === 'XAUUSD' || s === 'XAGUSD';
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

// Chưa xác minh quyền EUR/GBP của gói free. Không thêm credit hoặc thay TD_LIST.
// H/L là biên xấp xỉ vì cực trị hai cặp không nhất thiết xảy ra đồng thời.
export function deriveEURGBP(eur: TdCandle[], gbp: TdCandle[]): TdCandle[] {
  const denominators = new Map(gbp.filter(valid).map(b => [b.t, b]));
  return eur.filter(valid).flatMap(a => {
    const b = denominators.get(a.t);
    return b ? [{ t: a.t, o: a.o / b.o, c: a.c / b.c, h: a.h / b.l, l: a.l / b.h }] : [];
  });
}

function freshMetal(q: Quote | undefined, symbol: string, now: number): q is Quote {
  return !!q && isMetal(symbol) && q.symbol === symbol && q.source === 'LIVE' && q.sourceName === 'Gold-API'
    && Number.isFinite(q.price) && q.price > 0 && q.updatedAt > 0 && q.updatedAt <= now && now - q.updatedAt <= MAX_LAG;
}

// Chỉ XAG, giữ trong RAM của tab. Không ghép tick đến trễ vào nến đã đóng.
function silverTicks() {
  const bars: Bar[] = [];
  let last = 0;
  return {
    bars,
    accept(q: Quote | undefined, now: number) {
      if (!freshMetal(q, 'XAGUSD', now) || q.updatedAt <= last) return;
      const t = Math.floor(q.updatedAt / M5) * M5;
      if (t + M5 <= now) return;
      last = q.updatedAt;
      const p = q.price, b = bars[bars.length - 1];
      if (!b || b.t !== t) {
        bars.push({ t, o: p, h: p, l: p, c: p, n: 1 });
        if (bars.length > 289) bars.shift();
      } else {
        b.h = Math.max(b.h, p);
        b.l = Math.min(b.l, p);
        b.c = p;
        b.n = (b.n ?? 0) + 1;
      }
    },
  };
}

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
    missed15: false, missed30: false, due: closedAt + 15 * 60_000,
  };
}

// R giá có dấu như verifyStore. costR lưu riêng để trừ đúng một lần khi nghiên cứu.
// Không dùng updatedAt của tdOverride (đóng dấu lại giá cũ) hoặc tỷ giá DAILY.
function mark(row: ShadowRow, quotes: Quotes, now: number) {
  const q = quotes[row.symbol];
  let changed = false;
  for (const m of [15, 30] as const) {
    const field = m === 15 ? 'markR15' : 'markR30';
    const missed = m === 15 ? 'missed15' : 'missed30';
    const target = row.closedAt + m * 60_000;
    if (row[field] !== null || row[missed] || now < target) continue;
    if (row.dirShadow === 'FLAT' || !row.riskUsd1R || !isMetal(row.symbol) || now > target + MAX_LAG) {
      row[missed] = true;
    } else if (freshMetal(q, row.symbol, now) && q.updatedAt >= target) {
      row[field] = (row.dirShadow === 'BUY' ? 1 : -1) * (q.price - row.lastClose) / (1.5 * row.atrAbs);
      row.markedAt = q.updatedAt;
      row[m === 15 ? 'markedAt15' : 'markedAt30'] = q.updatedAt;
    } else break;
    changed = true;
    if (m === 15) row.due = row.closedAt + 30 * 60_000;
    else delete row.due;
  }
  return changed;
}

// Khóa chính xếp theo thời gian trước mã. Chấm, dedup và xoay trong một transaction
// để hai tab không ghi đè mark hoặc xóa nhầm khi quota làm transaction abort.
export async function persistM5(rows: ShadowRow[], quotes: Quotes, now: number, limit: number) {
  return transaction([SHADOW_STORE], 'readwrite', async tx => {
    const store = tx.objectStore(SHADOW_STORE);
    const pending: ShadowRow[] = await request(store.index('due').getAll(IDBKeyRange.upperBound(now)));
    for (const row of pending) if (mark(row, quotes, now)) await request(store.put(row));
    const saved: ShadowRow[] = [];
    let added = false;
    for (const row of rows) {
      const old = await request(store.get([row.candleT, row.symbol]));
      if (!old) { await request(store.add(row)); added = true; }
      saved.push(old ?? row);
    }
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
  const silver = silverTicks();
  let lastEvent = '';
  let view: ShadowStatus[] = [];

  // Gọi từ poll sẵn có. Chỉ đọc cache khi sang bucket M5 hoặc khi TD vừa seed.
  // Không backfill snapshot live/macro cho các nến đến muộn trong lô TD 30 phút.
  async function observe(quotes: Quotes, revision: number, read: () => TdCache | null,
    compare: (symbol: string, now: number) => Comparison) {
    const now = clock(), boundary = Math.floor(now / M5) * M5;
    silver.accept(quotes.XAGUSD, now);
    const event = boundary + '/' + revision;
    const rows: ShadowRow[] = [];
    let next = view;
    if (lastEvent !== event) {
      const cache = read();
      const td = (s: string) => {
        const cutoff = Math.min(now, cache?.utcAsOf?.[s] ?? 0);
        return (cache?.candles[s] ?? []).filter(b => valid(b) && b.t + M5 <= cutoff);
      };
      next = HEATMAP_SYMBOLS.map(symbol => {
        const source: Bar[] = symbol === 'XAGUSD' ? silver.bars.filter(b => b.t + M5 <= now)
          : symbol === 'EURGBP' ? deriveEURGBP(td('EURUSD'), td('GBPUSD')) : td(symbol);
        const latest = source[source.length - 1];
        const closedAt = latest ? latest.t + M5 : null;
        // Chỉ dùng đoạn liên tục. Gặp nến thiếu, không nén thời gian của ROC/RSI.
        let start = source.length;
        while (start > 0 && source.length - start < 288) {
          const b = source[start - 1];
          if ((b.n !== undefined && b.n < MIN_TICKS) || (source[start] && source[start].t - b.t !== M5)) break;
          start--;
        }
        const warmup = source.length - start;
        const emptySilver = symbol === 'XAGUSD' && closedAt !== boundary;
        const status: ShadowStatus = { symbol, closedAt, warmup, n: emptySilver ? 0 : latest?.n ?? null,
          stale: closedAt !== null && closedAt < boundary,
          missing: emptySilver || !latest || !warmup || (warmup < MIN_BARS && start > 0) };
        if (status.stale || status.missing || warmup < MIN_BARS) return status;
        const previous = view.find(s => s.symbol === symbol)?.row;
        if (previous?.closedAt === closedAt) status.row = previous;
        else {
          status.row = calculate(symbol, source.slice(start), now, compare(symbol, now));
          rows.push(status.row);
        }
        return status;
      });
    }
    // Luôn xử lý mốc đến hạn kể cả khi poll trống hoặc sau khi tab ngủ.
    const saved = await storage(rows, quotes, now, limit);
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
