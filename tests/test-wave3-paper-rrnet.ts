/**
 * test-wave3-paper-rrnet.ts — Bộ Property Test tất định kiểm chứng 10 Bất Biến (I-1 .. I-10)
 * cho Wave 3 Bot Paper (sổ paper riêng, एक executor, STOP thắng, idempotency theo signalId)
 * và cổng RR net sau phí Standard.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  feePriceDistance,
  feeRoundTripUsd,
  livePnlUsd,
  saveFeePreset,
  usdPerPipPerLot,
  pipSizeOf,
} from '../src/lib/account.ts';
import { entryGate } from '../src/lib/signalEngine.ts';
import { buildObservation } from '../src/lib/signalFeed.ts';
import { validSignal } from '../api-server/handlers/signals.js';
import {
  BOT_STOP_KEY,
  applyBotPatch,
  armBot,
  botConfigHash,
  canonicalSignalId,
  isBotStopped,
  loadBotConfig,
  m15BarTime,
  pauseBot,
  saveBotConfig,
  stopBot,
  type KvStore,
} from '../src/lib/botConfig.ts';
import {
  BOT_PAPER_KEY,
  MAX_BOT_LEDGER,
  clearClosedPaperTrades,
  closePaperPositionManual,
  emptyPaperState,
  loadPaperState,
  paperTradesCsv,
  savePaperState,
  signalFinalScore,
  startPaperBotExecutor,
  stepPaperBot,
} from '../src/lib/paperBot.ts';

function createStore(): KvStore & { dump: () => Map<string, string> } {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
    removeItem: (k: string) => { m.delete(k); },
    dump: () => new Map(m),
  };
}

function makeRng(seed = 0x20261223) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}

const ALL_SYMBOLS = [
  'XAUUSD', 'XAGUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD',
  'NZDUSD', 'USDCAD', 'USDCHF', 'EURJPY', 'GBPJPY', 'EURGBP',
] as const;

test('I-1: RR net bất biến theo lot, nhỏ hơn chặt RR gross, đúng ngưỡng ATR >= 26*cost và fail-closed mã lạ', () => {
  const rand = makeRng(0x11112026);
  const mem = createStore();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mem });
  // Đổi preset hiển thị sang 'raw' KHÔNG được làm lỏng cổng entryGate (cố định phí Standard)
  saveFeePreset('raw');

  for (let i = 0; i < 3000; i++) {
    const sym = ALL_SYMBOLS[i % ALL_SYMBOLS.length];
    const base =
      sym === 'XAUUSD' ? 2400 + rand() * 1800
      : sym === 'XAGUSD' ? 25 + rand() * 25
      : sym.includes('JPY') ? 135 + rand() * 55
      : 0.55 + rand() * 0.85;
    const direction = rand() >= 0.5 ? 'BUY' : 'SELL';
    const side = direction === 'BUY' ? 1 : -1;
    const atr = base * (0.0008 + rand() * 0.025);
    const sl = base - side * 1.5 * atr;
    const tp1 = base + side * (1.7 + rand() * 2.2) * atr;

    const g = entryGate({ symbol: sym, direction, entryPrice: base, stopLoss: sl, tp1, atrAtEntry: atr }, base);
    assert.equal(g.valid, true);
    assert.ok(g.cost > 0);
    assert.ok(g.rr < g.rrGross, `RR net (${g.rr}) phải < RR gross (${g.rrGross})`);

    // Kiểm chứng bất biến tỷ lệ lot với giá trị hợp đồng lý thuyết (không chịu lỗi làm tròn cent ở lot 0.01)
    const unitVal = sym === 'XAUUSD' ? 100 : sym === 'XAGUSD' ? 5000 : usdPerPipPerLot(sym, base) / pipSizeOf(sym);
    for (const lot of [0.01, 0.07, 1.0, 3.5]) {
      const grossWin = Math.abs(tp1 - base) * unitVal * lot;
      const grossRisk = Math.abs(base - sl) * unitVal * lot;
      const exactFee = g.cost * unitVal * lot;
      const rrFromUsd = (grossWin - exactFee) / (grossRisk + exactFee);
      assert.ok(Math.abs(rrFromUsd - g.rr) < 1e-11);
    }

    if (g.reasons.length === 0) {
      assert.ok(g.rr >= 1.6 - 1e-12 && g.rrTp1 >= 1.6 - 1e-12);
      assert.ok(g.rrGross > 1.6);
    }
  }

  // Định lý ATR >= 26 * cost cho kế hoạch chuẩn TP1 = 2.5*ATR, SL = 1.5*ATR
  for (const sym of ['XAUUSD', 'XAGUSD', 'EURUSD', 'USDJPY'] as const) {
    const px = sym === 'XAUUSD' ? 2650 : sym === 'XAGUSD' ? 40 : sym === 'USDJPY' ? 155 : 1.1;
    const c = feePriceDistance(sym, 'standard', px);
    const atrPass = 26.01 * c;
    const atrFail = 25.99 * c;
    assert.deepEqual(
      entryGate({ symbol: sym, direction: 'BUY', entryPrice: px, stopLoss: px - 1.5 * atrPass, tp1: px + 2.5 * atrPass, atrAtEntry: atrPass }, px).reasons,
      []
    );
    assert.ok(
      entryGate({ symbol: sym, direction: 'BUY', entryPrice: px, stopLoss: px - 1.5 * atrFail, tp1: px + 2.5 * atrFail, atrAtEntry: atrFail }, px).reasons.length > 0
    );
  }

  // Fail-closed cho mã không hợp lệ hoặc thiếu
  for (const badSym of ['', 'BTCUSD', 'US30', 'UNKNOWN']) {
    const g = entryGate({ symbol: badSym, direction: 'BUY', entryPrice: 100, stopLoss: 90, tp1: 140, atrAtEntry: 5 }, 100);
    assert.equal(g.valid, false);
    assert.ok(g.reasons.length > 0);
  }
});

test('I-2: Bảo toàn tuyệt đối wire contract SQL Bridge MR2 trên vùng chênh [RR gross >= 1.6, RR net < 1.6]', () => {
  const bar = Date.parse('2026-12-23T09:00:00Z');
  // Kế hoạch có RR gross = 5/3 = 1.6667 >= 1.6 nhưng RR net Vantage Standard = (5-0.41)/(3+0.41) = 1.346 < 1.6
  const sample = {
    quote: { symbol: 'XAUUSD', price: 2650, updatedAt: bar + 5000, sourceName: 'Gold-API', source: 'LIVE' as const, change24h: 0 },
    signal: {
      id: 'sig-XAUUSD-1', symbol: 'XAUUSD', timeframe: 'M15', direction: 'BUY' as const,
      engine: 'SMC' as const, engineName: 'SMC', entryPrice: 2650, stopLoss: 2647,
      tp1: 2655, tp2: 2656, tp3: 2659, atrAtEntry: 2, baseScore: 67, macroAdj: 0,
      quality: 'Q4' as const, pipsSL: 30, pipsTP1: 50, pipsTP2: 60, pipsTP3: 90,
      suggestedLot: 0.01, rationale: 'fixture', isHeadsUp: false, timestamp: 'now',
      scoreBreakdown: [
        { id: 'xu_huong', label: 'EMA', points: 13, maxPoints: 20, passed: true, detail: '' },
        { id: 'dong_luong', label: 'ROC', points: 12, maxPoints: 20, passed: true, detail: '' },
        { id: 'phien', label: 'Session', points: 5, maxPoints: 5, passed: true, detail: '' },
      ],
    },
    raw: { ema20: 2648, roc10: 0.3, historyReady: true, rsi14: 58, session: 'London' },
  };
  // Cổng nhánh chính chặn vì RR net < 1.6
  assert.ok(entryGate(sample.signal, 2650).reasons.some((r) => r.includes('RR net')));
  // Nhưng wire MR2 vẫn hợp lệ tuyệt đối theo validSignal (không nổ HTTP 400 schema)
  const obs = buildObservation('XAUUSD', sample, 0.2, bar + 5000);
  assert.equal(obs.status, 'ACTIVE');
  assert.equal(obs.rrPlanned, 5 / 3);
  assert.equal(obs.rrLive, 5 / 3);
  assert.ok(validSignal({ ...obs, revision: bar + 5000 }));
});

test('I-3: Máy trạng thái botConfig — STOP thắng mọi tab cũ stale nhưng không khóa chết nút Bật bot paper (CE-1)', () => {
  const rand = makeRng(0x33332026);
  for (let trial = 0; trial < 2000; trial++) {
    const st = createStore();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: st });

    const v1 = loadBotConfig(st);
    assert.equal(v1.enabled, false);

    // Bật lần 1 (kiểm cả armBot lẫn saveBotConfig legacy)
    const armed = trial % 2 === 0 ? armBot(v1.version, st) : saveBotConfig({ ...v1, enabled: true }, st);
    assert.equal(armed.enabled, true);
    const staleTab = { ...armed };

    // Bấm STOP
    const stopped = trial % 3 === 0 ? saveBotConfig({ ...armed, enabled: false }, st) : stopBot(st);
    assert.equal(stopped.enabled, false);
    assert.equal(isBotStopped(st), true);

    // Tab cũ stale cố Apply hoặc Bật lại với giá trị rác NaN/Infinity/âm -> PHẢI BỊ CHẶN
    const badMinScore = rand() < 0.3 ? Number.NaN : Math.floor(rand() * 120 - 20);
    const badMinRr = rand() < 0.3 ? Number.NEGATIVE_INFINITY : rand() * 3;
    const badLot = rand() < 0.3 ? Number.POSITIVE_INFINITY : rand() * 2 - 0.5;

    const afterStalePatch = applyBotPatch({ enabled: true, minScore: badMinScore, minRr: badMinRr, lot: badLot }, staleTab.version, st);
    assert.equal(afterStalePatch.enabled, false);
    assert.ok(afterStalePatch.minScore >= 65 && afterStalePatch.minScore <= 100);
    assert.ok(afterStalePatch.minRr >= 1.6);
    assert.ok(afterStalePatch.lot >= 0.01 && afterStalePatch.lot <= 0.1);

    assert.equal(armBot(staleTab.version, st).enabled, false);
    assert.equal(saveBotConfig({ ...staleTab, enabled: true }, st).enabled, false);

    // Sửa tay JSON localStorage thành enabled:true khi BOT_STOP_KEY='1' vẫn bị loadBotConfig chặn
    st.setItem('mrbit-bot-config-v1', JSON.stringify({ ...afterStalePatch, enabled: true }));
    assert.equal(loadBotConfig(st).enabled, false);

    // Tab đã đồng bộ version mới bấm Bật bot paper -> PHẢI BẬT LẠI ĐƯỢC (triệt tiêu CE-1)
    const synced = loadBotConfig(st);
    const reArmed = trial % 2 === 0 ? armBot(synced.version, st) : saveBotConfig({ ...synced, enabled: true }, st);
    assert.equal(reArmed.enabled, true);
    assert.equal(isBotStopped(st), false);

    // Ngừng mở mới (pauseBot) không khóa BOT_STOP_KEY
    const paused = pauseBot(st);
    assert.equal(paused.enabled, false);
    assert.equal(isBotStopped(st), false);
    assert.ok(botConfigHash(paused) !== botConfigHash({ ...paused, blockFomo: false }));
  }
});

test('I-4: Idempotency tuyệt đối theo signalId qua đóng sớm, F5 reload, flicker hướng và xóa lịch sử cũ', () => {
  const st = createStore();
  let cfg = armBot(loadBotConfig(st).version, st);
  cfg = applyBotPatch({ cooldownMin: 0, softTpUsd: 0, softSlUsd: 0 }, cfg.version, st);

  const bar = Date.parse('2026-12-23T10:00:00Z'); // Thứ Tư (thị trường mở)
  const makeFeed = (price: number, dir: 'BUY' | 'SELL' | 'FLAT' = 'BUY', at = bar + 10_000) => ({
    XAUUSD: {
      warmupReady: true,
      newsBlocked: false,
      quote: { symbol: 'XAUUSD', price, source: 'LIVE' as const, updatedAt: at },
      signal: {
        symbol: 'XAUUSD', direction: dir, engine: 'TREND' as const,
        entryPrice: 2650, stopLoss: 2629, tp1: 2685, atrAtEntry: 14,
        baseScore: 78, macroAdj: 0, isHeadsUp: false,
      },
    },
  });

  // 1. Mở lệnh đầu tiên trong nến M15
  let s = stepPaperBot(emptyPaperState(), cfg, false, true, makeFeed(2650, 'BUY', bar + 5_000), bar + 5_000);
  assert.equal(s.open.length, 1);
  assert.equal(s.open[0].signalId, canonicalSignalId('XAUUSD', bar));
  savePaperState(s, st);

  // 2. Chạm TP1 đóng sớm ngay giây thứ 25 của cùng cây nến M15
  s = stepPaperBot(s, cfg, false, true, makeFeed(2686, 'BUY', bar + 25_000), bar + 25_000);
  assert.equal(s.open.length, 0);
  assert.equal(s.closed.length, 1);
  savePaperState(s, st);

  // 3. F5 reload từ kho + tín hiệu nhấp nháy FLAT -> BUY -> SELL trong cùng nến M15 => KHÔNG mở lần 2
  let reloaded = loadPaperState(st);
  reloaded = stepPaperBot(reloaded, cfg, false, true, makeFeed(2650, 'FLAT', bar + 45_000), bar + 45_000);
  reloaded = stepPaperBot(reloaded, cfg, false, true, makeFeed(2650, 'BUY', bar + 65_000), bar + 65_000);
  reloaded = stepPaperBot(reloaded, cfg, false, true, {
    XAUUSD: {
      warmupReady: true,
      quote: { symbol: 'XAUUSD', price: 2650, source: 'LIVE', updatedAt: bar + 85_000 },
      signal: {
        symbol: 'XAUUSD', direction: 'SELL', engine: 'TREND',
        entryPrice: 2650, stopLoss: 2671, tp1: 2615, atrAtEntry: 14, baseScore: 82,
      },
    },
  }, bar + 85_000);
  assert.equal(reloaded.open.length, 0);
  assert.equal(reloaded.closed.length, 1);

  // 4. Kể cả user bấm Xóa lịch sử paper ngay trong nến M15 đó, seenIds vẫn chặn bắn lại nến cũ
  const cleared = clearClosedPaperTrades(reloaded);
  const afterClear = stepPaperBot(cleared, cfg, false, true, makeFeed(2650, 'BUY', bar + 100_000), bar + 100_000);
  assert.equal(afterClear.open.length, 0);

  // 5. Sang cây nến M15 kế tiếp (+900s) -> mở bình thường
  const nextBar = bar + 900_000;
  const nextBarState = stepPaperBot(afterClear, cfg, false, true, makeFeed(2650, 'BUY', nextBar + 5_000), nextBar + 5_000);
  assert.equal(nextBarState.open.length, 1);
  assert.equal(nextBarState.open[0].signalId, canonicalSignalId('XAUUSD', nextBar));
});

test('I-5: Một Executor duy nhất — 3 tab cạnh tranh lease, failover khi tab chết và STOP từ tab phụ xả phẳng leader', () => {
  const st = createStore();
  let now = Date.parse('2026-12-23T11:00:00Z');
  let cfg = armBot(loadBotConfig(st).version, st);
  savePaperState(emptyPaperState(), st);

  let livePrice = 2650;
  const getFeeds = () => ({
    XAUUSD: {
      warmupReady: true,
      quote: { symbol: 'XAUUSD', price: livePrice, source: 'LIVE' as const, updatedAt: now },
      signal: {
        symbol: 'XAUUSD', direction: 'BUY' as const, engine: 'SMC' as const,
        entryPrice: 2650, stopLoss: 2629, tp1: 2685, atrAtEntry: 14, baseScore: 75,
      },
    },
  });

  const e1 = startPaperBotExecutor({ getFeeds, store: st, clock: () => now, useWebLocks: false, tabId: 'tab-1' });
  const e2 = startPaperBotExecutor({ getFeeds, store: st, clock: () => now, useWebLocks: false, tabId: 'tab-2' });
  const e3 = startPaperBotExecutor({ getFeeds, store: st, clock: () => now, useWebLocks: false, tabId: 'tab-3' });

  try {
    assert.equal([e1, e2, e3].filter((e) => e.isLeader()).length, 1);
    e1.tick(); e2.tick(); e3.tick();
    assert.equal(loadPaperState(st).open.length, 1);

    // Tab phụ (e3) bấm STOP khẩn cấp -> tab leader (e1) tự nhận cờ pendingStopFlatten và đóng phẳng ngay trên giá LIVE tươi
    livePrice = 2651.2;
    now += 5_000;
    e3.emergencyStop();
    e1.tick();
    const afterStop = loadPaperState(st);
    assert.equal(afterStop.open.length, 0);
    assert.equal(afterStop.closed.length, 1);
    assert.equal(afterStop.closed[0].closeReason, 'BOT_STOP');
    assert.equal(isBotStopped(st), true);

    // Giả lập tab-1 treo quá 12s TTL lease -> đúng 1 tab kế tiếp tiếp quản leader
    e1.stop();
    now += 15_000;
    e2.tick(); e3.tick();
    assert.equal([e2, e3].filter((e) => e.isLeader()).length, 1);
    void cfg;
  } finally {
    e1.stop(); e2.stop(); e3.stop();
  }
});

test('I-6 & I-7: Fuzzer 20.000 bước — 10 cổng ACTIVE fail-closed, điểm chuẩn hóa CE-2 và bất biến configVersion lệnh mở', () => {
  const st = createStore();
  let cfg = armBot(loadBotConfig(st).version, st);
  cfg = applyBotPatch({ cooldownMin: 0, softTpUsd: 0, softSlUsd: 0 }, cfg.version, st);

  // CE-2: signal thiếu baseScore dù có scoreBreakdown thô = 45 vẫn phải trả null (fail-closed)
  assert.equal(signalFinalScore({ baseScore: undefined }), null);
  assert.equal(signalFinalScore({ baseScore: Number.NaN }), null);
  assert.equal(signalFinalScore({ baseScore: 62, macroAdj: 5 }), 67);

  let state = emptyPaperState();
  const seenCache = new Set<string>();
  const openedSignals = new Set<string>();
  let now = Date.parse('2026-12-23T12:00:00Z');

  for (let step = 0; step < 20_000; step++) {
    now += 20_000;
    const marketOpen = step % 31 !== 0;
    const stopped = step % 29 === 0;
    const warmupReady = step % 23 !== 0;
    const stale = step % 17 === 0;
    const newsBlocked = step % 13 === 0;
    const knowledgeBlocked = step % 19 === 0;
    const baseScore = step % 7 === 0 ? 60 : 74;
    const px = 2650 + Math.sin(step / 6) * 38;
    const dir = Math.cos(step / 17) >= 0 ? 'BUY' : 'SELL';
    const side = dir === 'BUY' ? 1 : -1;
    const atr = step % 9 === 0 ? 4 : 14; // atr=4 (<10.66) bị cổng RR net chặn; atr=14 đạt RR net >= 1.6
    const fomoShift = step % 11 === 0 ? side * atr * 0.65 : 0;

    if (step % 50 === 0) {
      cfg = applyBotPatch({ softTpUsd: step % 100 === 0 ? 9 : 0 }, cfg.version, st);
    }
    const openCfgBefore = new Map(state.open.map((p) => [p.signalId, { v: p.configVersion, h: p.configHash, tp: p.softTpUsd }]));

    const next = stepPaperBot(
      state,
      cfg,
      stopped,
      marketOpen,
      {
        XAUUSD: {
          warmupReady,
          newsBlocked,
          knowledgeBlocked,
          quote: {
            symbol: 'XAUUSD',
            price: Number((px + fomoShift).toFixed(2)),
            source: stale ? 'OFFLINE' : 'LIVE',
            updatedAt: stale ? now - 75_000 : now,
          },
          signal: {
            symbol: 'XAUUSD',
            direction: dir,
            engine: 'TREND',
            entryPrice: Number(px.toFixed(2)),
            stopLoss: Number((px - side * 1.5 * atr).toFixed(2)),
            tp1: Number((px + side * 2.5 * atr).toFixed(2)),
            atrAtEntry: atr,
            baseScore,
            macroAdj: 0,
            isHeadsUp: newsBlocked,
          },
        },
      },
      now,
      seenCache
    );

    if (stopped || !marketOpen) {
      assert.ok(next.open.length <= state.open.length);
    }
    assert.ok(next.open.length <= 1);
    for (const p of next.open) {
      const prevSnap = openCfgBefore.get(p.signalId);
      if (prevSnap) {
        assert.equal(p.configVersion, prevSnap.v);
        assert.equal(p.configHash, prevSnap.h);
        assert.equal(p.softTpUsd, prevSnap.tp);
      } else {
        assert.equal(openedSignals.has(p.signalId), false, `Trùng mở signalId ${p.signalId}`);
        openedSignals.add(p.signalId);
        assert.ok(marketOpen && !stopped && warmupReady && !stale && !newsBlocked && !knowledgeBlocked);
        assert.ok(baseScore >= 65 && atr === 14 && fomoShift === 0);
        assert.ok(p.rrSnapshot.rrPlannedNet >= 1.6 && p.rrSnapshot.rrLiveNet >= 1.6);
      }
    }
    state = next;
  }
  assert.ok(openedSignals.size > 100);
});

test('I-8, I-9 & I-10: Sàn chống tự sát usdCutFloor, khớp gap bi quan, cô lập sổ 1-Click, chờ LIVE khi STOP offline và trần loss-safe 2000', () => {
  const st = createStore();
  // Ghi sẵn dữ liệu sổ 1-Click nhánh chính để kiểm chứng không bị đụng dù chỉ 1 byte
  st.setItem('nexuspilot-positions-v1', '[{"id":"MAIN-POS-1"}]');
  st.setItem('nexuspilot-journal-v1', '[{"id":"MAIN-J-1"}]');

  let cfg = armBot(loadBotConfig(st).version, st);
  cfg = applyBotPatch({ symbols: ['XAGUSD', 'XAUUSD'], lot: 0.01, softSlUsd: 2, softTpUsd: 5, cooldownMin: 0 }, cfg.version, st);
  const bar = Date.parse('2026-12-23T15:00:00Z');

  // 1. Mở XAGUSD 0.01 lot (phí Standard = $1.05 -> sàn usdCutFloor = $2.10 > softSlUsd $2.00)
  let s = stepPaperBot(emptyPaperState(), cfg, false, true, {
    XAGUSD: {
      warmupReady: true,
      quote: { symbol: 'XAGUSD', price: 40.000, source: 'LIVE', updatedAt: bar + 1000 },
      signal: {
        symbol: 'XAGUSD', direction: 'BUY', engine: 'SMC',
        entryPrice: 40.000, stopLoss: 38.500, tp1: 42.500, atrAtEntry: 1.0, baseScore: 80,
      },
    },
  }, bar + 1000);
  assert.equal(s.open.length, 1);

  // Lỗ gross -$2.05 (vượt -$2.00 cấu hình nhưng CHƯA chạm sàn -$2.10) => KHÔNG được tự sát
  s = stepPaperBot(s, cfg, false, true, {
    XAGUSD: { quote: { symbol: 'XAGUSD', price: 39.959, source: 'LIVE', updatedAt: bar + 5000 } },
  }, bar + 5000);
  assert.equal(s.open.length, 1);
  assert.equal(livePnlUsd('XAGUSD', 'BUY', 40, 39.959, 0.01), -2.05);

  // Lỗ gross -$2.15 (vượt sàn -$2.10) => SOFT_SL kích hoạt đúng, sổ ghi NET = -2.15 - 1.05 = -$3.20
  s = stepPaperBot(s, cfg, false, true, {
    XAGUSD: { quote: { symbol: 'XAGUSD', price: 39.957, source: 'LIVE', updatedAt: bar + 9000 } },
  }, bar + 9000);
  assert.equal(s.open.length, 0);
  assert.equal(s.closed[0].closeReason, 'SOFT_SL');
  assert.equal(s.closed[0].netPnlUsd, -3.2);

  // 2. Khớp gap bi quan trên XAUUSD (tắt soft $/0) + giữ qua 2 đêm tính swap -$0.24 + STOP khi OFFLINE
  cfg = applyBotPatch({ softSlUsd: 0, softTpUsd: 0 }, cfg.version, st);
  s = stepPaperBot(s, cfg, false, true, {
    XAUUSD: {
      warmupReady: true,
      quote: { symbol: 'XAUUSD', price: 2650, source: 'LIVE', updatedAt: bar + 10_000 },
      signal: {
        symbol: 'XAUUSD', direction: 'BUY', engine: 'TREND',
        entryPrice: 2650, stopLoss: 2629, tp1: 2685, atrAtEntry: 14, baseScore: 85,
      },
    },
  }, bar + 10_000);
  assert.equal(s.open.length, 1);

  // Mất mạng OFFLINE với giá giả 1900 -> KHÔNG được đóng nhầm kể cả khi đang STOP + pendingStopFlatten
  s = { ...s, pendingStopFlatten: true };
  s = stepPaperBot(s, cfg, true, true, {
    XAUUSD: { quote: { symbol: 'XAUUSD', price: 1900, source: 'OFFLINE', updatedAt: bar + 20_000 } },
  }, bar + 20_000);
  assert.equal(s.open.length, 1);

  // Bỏ STOP, sau 2 đêm giá nhảy gap xuống 2620 (< SL 2629) -> khớp HARD_SL tại giá thật 2620 (không phải 2629)
  const twoDaysLater = bar + 10_000 + 2 * 86_400_000;
  s = stepPaperBot({ ...s, pendingStopFlatten: false }, cfg, false, true, {
    XAUUSD: { quote: { symbol: 'XAUUSD', price: 2620, source: 'LIVE', updatedAt: twoDaysLater } },
  }, twoDaysLater);
  assert.equal(s.open.length, 0);
  const gapSlTrade = s.closed[1];
  assert.equal(gapSlTrade.closeReason, 'HARD_SL');
  assert.equal(gapSlTrade.exitPrice, 2620);
  assert.equal(gapSlTrade.nights, 2);
  assert.equal(gapSlTrade.swapUsd, -0.24); // -12 * 0.01 * 2
  assert.equal(gapSlTrade.netPnlUsd, Number((-30 - feeRoundTripUsd('XAUUSD', 0.01, 'standard') - 0.24).toFixed(2)));

  // Mở ở nến tiếp theo và nhảy gap dương lên 2700 (> TP 2685) -> khớp HARD_TP tại đúng 2685 (không tặng 15$ ảo)
  const bar2 = m15BarTime(twoDaysLater) + 900_000;
  s = stepPaperBot(s, cfg, false, true, {
    XAUUSD: {
      warmupReady: true,
      quote: { symbol: 'XAUUSD', price: 2650, source: 'LIVE', updatedAt: bar2 + 1000 },
      signal: {
        symbol: 'XAUUSD', direction: 'BUY', engine: 'TREND',
        entryPrice: 2650, stopLoss: 2629, tp1: 2685, atrAtEntry: 14, baseScore: 85,
      },
    },
  }, bar2 + 1000);
  // Đóng tay khi giá OFFLINE bị chặn, giá LIVE tươi cho phép
  assert.equal(closePaperPositionManual(s, s.open[0].signalId, { symbol: 'XAUUSD', price: 2655, source: 'OFFLINE', updatedAt: bar2 + 2000 }, bar2 + 2000).open.length, 1);
  s = stepPaperBot(s, cfg, false, true, {
    XAUUSD: { quote: { symbol: 'XAUUSD', price: 2700, source: 'LIVE', updatedAt: bar2 + 3000 } },
  }, bar2 + 3000);
  assert.equal(s.closed.at(-1)!.exitPrice, 2685);
  assert.equal(s.closed.at(-1)!.closeReason, 'HARD_TP');
  assert.ok(paperTradesCsv(s.closed).includes(gapSlTrade.signalId));

  // 3. Trần loss-safe MAX_BOT_LEDGER = 2000: không mất bản ghi cũ, chặn mở mới
  const fullClosed = Array.from({ length: MAX_BOT_LEDGER }, (_, idx) => ({
    ...gapSlTrade,
    id: `BPOS-sig-XAUUSD-${idx}`,
    signalId: `sig-XAUUSD-${idx}`,
  }));
  const fullState = { ...emptyPaperState(), closed: fullClosed };
  const bar3 = bar2 + 900_000;
  const afterFull = stepPaperBot(fullState, cfg, false, true, {
    XAUUSD: {
      warmupReady: true,
      quote: { symbol: 'XAUUSD', price: 2650, source: 'LIVE', updatedAt: bar3 + 1000 },
      signal: {
        symbol: 'XAUUSD', direction: 'BUY', engine: 'TREND',
        entryPrice: 2650, stopLoss: 2629, tp1: 2685, atrAtEntry: 14, baseScore: 90,
      },
    },
  }, bar3 + 1000);
  assert.equal(afterFull.open.length, 0);
  assert.equal(afterFull.closed.length, MAX_BOT_LEDGER);
  assert.equal(afterFull.closed[0].signalId, 'sig-XAUUSD-0');

  // 4. Sổ 1-Click nhánh chính giữ nguyên tuyệt đối từng ký tự
  savePaperState(s, st);
  assert.equal(st.getItem('nexuspilot-positions-v1'), '[{"id":"MAIN-POS-1"}]');
  assert.equal(st.getItem('nexuspilot-journal-v1'), '[{"id":"MAIN-J-1"}]');
  assert.ok(st.getItem(BOT_PAPER_KEY)?.includes('HARD_TP'));
});
