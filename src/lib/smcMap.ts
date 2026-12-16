import type { JournalEntry } from '../types';
import { pipSizeOf } from './account';
import type { TdCandle } from './twelvedata';

export const M15 = 900_000;
export const MIN_M15 = 32;
export const SWING_N = 2;
export const MAX_OB_PER_SIDE = 3;
export const FVG_MIN_PIPS = 2;
export const EQ_MIN_BARS = 5;
export const EQ_MAX_PIPS = 2;
export const POC_BINS = 24;

export type Bar15 = TdCandle & { incomplete: boolean };
type Zone = {
  kind: 'OB' | 'FVG'; bull: boolean; lo: number; hi: number;
  from: number; formed: number; to: number; mitigatedAt: number | null;
};
type Level = { kind: 'EQH' | 'EQL'; from: number; to: number; price: number };

export function aggregateM15(input: readonly TdCandle[], asOf: number): Bar15[] {
  const step = M15 / 3;
  const unique = new Map<number, TdCandle>();
  for (const b of input) {
    if (!b || !Number.isFinite(b.t) || b.t % step || b.t + step > asOf ||
        ![b.o, b.h, b.l, b.c].every(p => Number.isFinite(p) && p > 0) ||
        b.l > Math.min(b.o, b.c) || b.h < Math.max(b.o, b.c)) continue;
    unique.set(b.t, b);
  }
  const groups = new Map<number, TdCandle[]>();
  for (const b of [...unique.values()].sort((a, b) => a.t - b.t)) {
    const t = b.t - b.t % M15;
    if (t + M15 <= asOf) groups.set(t, [...(groups.get(t) ?? []), b]);
  }
  return Array.from(groups, ([t, g]) => ({
    t, o: g[0].o, h: Math.max(...g.map(b => b.h)), l: Math.min(...g.map(b => b.l)),
    c: g[g.length - 1].c, incomplete: g.length !== 3,
  }));
}

export function pocProxy(bars: readonly Bar15[]): number | null {
  const full = bars.filter(b => !b.incomplete);
  const min = Math.min(...full.map(b => b.l)), max = Math.max(...full.map(b => b.h));
  if (max <= min) return null;
  const size = (max - min) / POC_BINS;
  const weights = Array<number>(POC_BINS).fill(0);
  const bin = (price: number) => {
    const k = (price - min) / size;
    // Bù sai số trừ hai giá forex rất gần nhau tại ranh giới bin.
    return Math.abs(k - Math.round(k)) * size <= 4 * Number.EPSILON * max ? Math.round(k) : k;
  };
  for (const b of full) {
    if (b.h === b.l) continue;
    // Chỉ tính bin có phần giao dương với [low, high].
    const first = Math.min(POC_BINS - 1, Math.floor(bin(b.l)));
    const last = Math.max(first, Math.ceil(bin(b.h)) - 1);
    const share = (b.h - b.l) / (last - first + 1);
    for (let k = first; k <= last; k++) weights[k] += share;
  }
  const peak = Math.max(...weights);
  return peak > 0 ? min + (weights.indexOf(peak) + 0.5) * size : null;
}

export function structure(bars: readonly Bar15[], symbol: string) {
  const pip = pipSizeOf(symbol);
  const pivots: { i: number; high: boolean }[] = [];
  const levels: Level[] = [];
  const zones: Zone[] = [];
  for (const bull of [true, false]) {
    const blocks: Zone[] = [];
    // Đổi dấu đáy để dùng chung phép so sánh strict cho hai phía.
    const extreme = (b: Bar15) => bull ? b.h : -b.l;
    for (let start = 0; start < bars.length;) {
      if (bars[start].incomplete) { start++; continue; }
      let end = start;
      while (end + 1 < bars.length && !bars[end + 1].incomplete &&
          bars[end + 1].t === bars[end].t + M15) end++;

      // Không kéo dài vùng hoặc suy diễn phá cấu trúc qua khoảng thiếu dữ liệu.
      const add = (kind: Zone['kind'], from: number, formed: number, lo: number, hi: number) => {
        let mitigatedAt: number | null = null;
        for (let j = formed + 1; j <= end; j++) {
          const b = bars[j];
          if (kind === 'OB' && (bull ? b.c < lo : b.c > hi)) return;
          const hit = kind === 'OB' ? b.l <= hi && b.h >= lo : bull ? b.l <= lo : b.h >= hi;
          if (hit && mitigatedAt === null) mitigatedAt = j;
        }
        const zone = { kind, bull, lo, hi, from, formed, to: mitigatedAt ?? end, mitigatedAt };
        if (kind === 'OB') blocks.push(zone);
        else zones.push(zone);
      };

      let swing = -1, opposite = -1;
      const prior: number[] = [];
      for (let i = start; i <= end; i++) {
        const b = bars[i], p = i - SWING_N;
        const eps = Number.EPSILON * b.h * 8;
        // Pivot chỉ được xác nhận sau khi đủ N nến bên phải.
        if (p - SWING_N >= start && bars.slice(p - SWING_N, i + 1)
          .every((other, k) => k === SWING_N || extreme(bars[p]) > extreme(other))) {
          swing = p;
          pivots.push({ i: p, high: bull });
          for (let k = prior.length - 1; k >= 0; k--) {
            const q = prior[k];
            if (p - q < EQ_MIN_BARS || Math.abs(extreme(bars[p]) - extreme(bars[q])) > EQ_MAX_PIPS * pip + eps) continue;
            const limit = Math.min(extreme(bars[q]), extreme(bars[p]));
            if (bars.slice(q + 1, p).some(other => extreme(other) > limit)) continue;
            levels.push({ kind: bull ? 'EQH' : 'EQL', from: q, to: p,
              price: Math.abs((extreme(bars[q]) + extreme(bars[p])) / 2) });
            break;
          }
          prior.push(p);
        }
        if (swing >= 0 && (bull ? b.c : -b.c) > extreme(bars[swing])) {
          if (opposite >= 0) add('OB', opposite, i, bars[opposite].l, bars[opposite].h);
          swing = opposite = -1;
        }
        if (bull ? b.c < b.o : b.c > b.o) opposite = i;
        if (i >= start + 2) {
          const a = bars[i - 2], lo = bull ? a.h : b.h, hi = bull ? b.l : a.l;
          if (hi - lo + eps >= FVG_MIN_PIPS * pip) add('FVG', i - 2, i, lo, hi);
        }
      }
      start = end + 1;
    }
    zones.push(...blocks.slice(-MAX_OB_PER_SIDE));
  }
  return { pivots, levels, zones, poc: pocProxy(bars) };
}

type Trade = Pick<JournalEntry, 'symbol' | 'openTime' | 'closeTime' | 'entryPrice' | 'stopLoss' | 'takeProfit'>;

export function latestTrade(journal: readonly Trade[], symbol: string, from: number, to: number) {
  let latest: Trade | undefined;
  for (const e of journal) {
    if (e.symbol !== symbol || ![e.entryPrice, e.stopLoss, e.takeProfit].every(p => Number.isFinite(p) && p > 0)) continue;
    const open = Date.parse(e.openTime), close = Date.parse(e.closeTime);
    if (open >= from && open < to && close >= open && close <= to &&
        (!latest || close > Date.parse(latest.closeTime))) latest = e;
  }
  return latest;
}
