/**
 * Historical snapshot diagnostic, not a fill simulator. Use the first observation
 * per UTC M15 bucket. No interpolation, future features or inferred broker quotes.
 */
import { execFileSync } from 'node:child_process';
import { mock } from 'node:test';
import { INITIAL_ASSETS } from '../../src/data/mockData.ts';
import { PriceHistory, evaluateSignal, entryGate, MIN_RR } from '../../src/lib/signalEngine.ts';
import { marketClosed } from '../../src/lib/sessions.ts';
import type { ForexSnap } from '../../src/lib/forexJournal.ts';
import type { Signal } from '../../src/types.ts';

const M15 = 900_000;
const cutoff = Date.parse('2026-12-01T00:00:00Z');
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const ref = git('rev-parse', '--verify', '--end-of-options', (process.argv[2] || 'origin/data') + '^{commit}');
const paths = git('ls-tree', '-r', '--name-only', ref, 'forex').split('\n');
const snapshots: ForexSnap[] = paths.filter(path => path.endsWith('.jsonl'))
  .flatMap(path => git('show', ref + ':' + path).split('\n').filter(Boolean).map(line => JSON.parse(line)))
  .sort((a, b) => a.at - b.at);
if (!snapshots.length || snapshots.some(s => !Number.isSafeInteger(s.at) || s.at <= 0 || !s.prices)) {
  throw new Error('Invalid snapshot input');
}

type Stats = { bars: number; repeated: number; ready: number; directed: number; score65: number;
  gated: number; matched: number; positive: number; aligned: number; alignedPositive: number;
  costCovered: number; absBps: number; newsCountPositive: number };
const rows = new Map<string, Stats>();
function stats(key: string) {
  if (!rows.has(key)) rows.set(key, { bars: 0, repeated: 0, ready: 0, directed: 0, score65: 0, gated: 0,
    matched: 0, positive: 0, aligned: 0, alignedPositive: 0, costCovered: 0, absBps: 0, newsCountPositive: 0 });
  return rows.get(key)!;
}

for (const asset of INITIAL_ASSETS) {
  const { symbol } = asset;
  const bars: ForexSnap[] = [];
  for (const s of snapshots) {
    if (!Number.isFinite(s.prices[symbol]) || s.prices[symbol] <= 0 || marketClosed(new Date(s.at))) continue;
    const last = bars.at(-1);
    if (last && Math.floor(last.at / M15) === Math.floor(s.at / M15)) {
      stats(symbol).repeated++;
      continue;
    }
    bars.push(s);
  }
  if (!bars.length) {
    stats(symbol);
    continue;
  }
  let history = new PriceHistory();
  let previousSignal: Signal | undefined;
  mock.timers.enable({ apis: ['Date'], now: bars[0].at });
  try {
    for (const [i, s] of bars.entries()) {
      mock.timers.setTime(s.at);
      // A missing session or a long outage must not warm up the next run.
      if (i && s.at - bars[i - 1].at > 4 * M15) {
        history = new PriceHistory();
        previousSignal = undefined;
      }
      const price = s.prices[symbol];
      history.push(symbol, price);
      const { signal, snapshot } = evaluateSignal({
        asset, previousSignal, price, change24h: 0, dataSource: 'LIVE', sourceName: 'snapshot',
        news: [], equity: 10000, riskPct: 1,
      }, history, false);
      previousSignal = signal ?? undefined;
      const period = s.at < cutoff ? 'IS' : 'OOS';
      const groups = [stats(symbol), stats(period)];
      if (symbol === 'USDJPY') {
        const asia = /Tokyo|Sydney/.test(snapshot.session) ? 'Tokyo/Sydney' : 'other';
        groups.push(stats('USDJPY ' + period + ' ' + asia));
      }
      for (const group of groups) {
        group.bars++;
        if (s.newsHigh > 0) group.newsCountPositive++;
        if (!signal) continue;
        group.ready++;
        if (signal.direction === 'FLAT') continue;
        group.directed++;
        const gate = entryGate(signal, price, MIN_RR);
        if ((signal.baseScore ?? 0) >= 65) {
          group.score65++;
          if (gate.valid && !gate.fomo && !gate.reasons.length) group.gated++;
        }
        // Independent shadow comparison on ALL directed observations. The stored
        // heatmap is a trailing change, not a certified closed H1 candle.
        const sign = signal.direction === 'BUY' ? 1 : -1;
        const heat = s.heat?.[symbol];
        const aligned = sign * (heat?.[15] ?? 0) > 0 && sign * (heat?.[60] ?? 0) > 0;
        const next = bars[i + 1];
        if (!next || next.at - s.at < M15 || next.at - s.at > 2 * M15 ||
            (s.at < cutoff && next.at >= cutoff - M15)) continue;
        const move = sign * (next.prices[symbol] - price);
        group.matched++;
        group.absBps += Math.abs(move) / price * 10000;
        if (move > 0) group.positive++;
        if (move > gate.cost) group.costCovered++;
        if (aligned) {
          group.aligned++;
          if (move > 0) group.alignedPositive++;
        }
      }
    }
  } finally { mock.timers.reset(); }
}

console.log(JSON.stringify({ ref, snapshots: snapshots.length, first: new Date(snapshots[0].at),
  last: new Date(snapshots.at(-1)!.at), cutoff: new Date(cutoff) }));
for (const [key, { absBps, ...group }] of rows) {
  console.log(JSON.stringify({ key, ...group,
    meanAbsBps: group.matched ? +(absBps / group.matched).toFixed(2) : null }));
}
