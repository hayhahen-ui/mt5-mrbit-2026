// Cấu hình bot paper — version hóa để Kaizen so theo cohort (GPT/Gemini/Grok 23/12/2026).
// Mặc định OFF, chỉ PAPER. Sàn cứng score>=65, RR net>=1.6, chặn FOMO/tin HIGH không hạ qua UI.
export type BotSymbol = 'XAUUSD' | 'XAGUSD';
export const BOT_SYMBOLS: readonly BotSymbol[] = ['XAUUSD', 'XAGUSD'];

export type BotConfig = {
  enabled: boolean; mode: 'PAPER'; minScore: number; minRr: number;
  symbols: BotSymbol[]; lot: number; softTpUsd: number; softSlUsd: number;
  cooldownMin: number; blockNewsHigh: boolean; blockFomo: boolean;
  version: number; updatedAt: number;
};

export const BOT_KEY = 'mrbit-bot-config-v1';
export const BOT_STOP_KEY = 'mrbit-bot-stop-v1';
export const BOT_CFG_EVENT = 'mrbit-bot-config-changed';
export const M15_MS = 900_000;

export type KvStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
// A quota failure must not leave this executor running against an older enabled config, even after reload: persist a STOP tombstone + disabled config.
const storageStops = new WeakSet<KvStore>();
export const PAPER_STORAGE_ERROR = 'mrbit-paper-storage-error';

export function failPaperStorage(store: KvStore | null, event: string) {
  if (store) { storageStops.add(store); try { store.setItem(BOT_STOP_KEY, '1'); } catch { /* quota */ } try { store.setItem(BOT_KEY, '{"enabled":false,"mode":"PAPER","version":1}'); } catch { /* STOP tombstone above still applies after reload */ } }
  console.error({ mode: 'PAPER', event });
  globalThis.dispatchEvent?.(new Event(PAPER_STORAGE_ERROR));
}

export function paperStorageFailed(store: KvStore | null = defaultStore()) {
  return !store || storageStops.has(store);
}
const defaultStore = (): KvStore | null => {
  try { return globalThis.localStorage ?? null; } catch { return null; }
};

export const defaultBotConfig = (): BotConfig => ({
  enabled: false, mode: 'PAPER', minScore: 65, minRr: 1.6,
  symbols: ['XAUUSD', 'XAGUSD'], lot: 0.01, softTpUsd: 5, softSlUsd: 2,
  cooldownMin: 15, blockNewsHigh: true, blockFomo: true, version: 1, updatedAt: 0,
});

const clamp = (n: number, lo: number, hi: number, fb: number) =>
  Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;

/** Kiểm tra chốt chặn khẩn cấp STOP (lỗi đọc storage => fail-closed coi như đang STOP). */
export function isBotStopped(store: KvStore | null = defaultStore()): boolean {
  try { return !store || storageStops.has(store) || store.getItem(BOT_STOP_KEY) === '1'; } catch { return true; }
}

export function sanitizeBotConfig(raw: Partial<BotConfig>): BotConfig {
  const syms = Array.isArray(raw.symbols)
    ? [...new Set(raw.symbols.filter((s): s is BotSymbol => s === 'XAUUSD' || s === 'XAGUSD'))]
    : (['XAUUSD', 'XAGUSD'] as BotSymbol[]);
  return {
    enabled: raw.enabled === true && raw.mode === 'PAPER',
    mode: 'PAPER',
    minScore: Math.round(clamp(Number(raw.minScore), 65, 100, 65)),
    minRr: Number(clamp(Number(raw.minRr), 1.6, 10, 1.6).toFixed(2)),
    symbols: syms,
    lot: Number(clamp(Number(raw.lot), 0.01, 0.1, 0.01).toFixed(2)),
    softTpUsd: Number(clamp(Number(raw.softTpUsd), 0, 1000, 5).toFixed(2)),
    softSlUsd: Number(clamp(Number(raw.softSlUsd), 0, 1000, 2).toFixed(2)),
    cooldownMin: Math.round(clamp(Number(raw.cooldownMin), 0, 1440, 15)),
    blockNewsHigh: true,
    blockFomo: true,
    version: Math.max(1, Math.trunc(clamp(Number(raw.version), 1, 1e9, 1))),
    updatedAt: Math.trunc(clamp(Number(raw.updatedAt), 0, 1e15, 0)),
  };
}

export function loadBotConfig(store: KvStore | null = defaultStore()): BotConfig {
  if (!store) return defaultBotConfig();
  try {
    const raw = JSON.parse(store.getItem(BOT_KEY) || 'null');
    const c = raw && typeof raw === 'object' ? sanitizeBotConfig(raw) : defaultBotConfig();
    return isBotStopped(store) ? { ...c, enabled: false } : c;
  } catch { return defaultBotConfig(); }
}

function commitConfig(next: BotConfig, store: KvStore | null): BotConfig {
  if (!store) return { ...next, enabled: false };
  try {
    store.setItem(BOT_KEY, JSON.stringify(next));
  } catch {
    failPaperStorage(store, 'CONFIG_WRITE_FAILED');
    return { ...next, enabled: false };
  }
  try { globalThis.dispatchEvent?.(new Event(BOT_CFG_EVENT)); } catch { /* Node */ }
  return next;
}

/** STOP thắng tuyệt đối: chốt BOT_STOP_KEY trước khi đọc JSON, chặn mọi tab cũ tự bật lại. */
export function stopBot(store: KvStore | null = defaultStore(), now = Date.now()): BotConfig {
  try { store?.setItem(BOT_STOP_KEY, '1'); } catch { failPaperStorage(store, 'STOP_WRITE_FAILED'); }
  const stored = loadBotConfig(store);
  return commitConfig({ ...stored, enabled: false, version: stored.version + 1, updatedAt: now }, store);
}

/** Ngừng mở lệnh mới (không khóa chốt khẩn cấp, vẫn tự đóng TP/SL vị thế đang mở). */
export function pauseBot(store: KvStore | null = defaultStore(), now = Date.now()): BotConfig {
  const stored = loadBotConfig(store);
  return commitConfig({ ...stored, enabled: false, version: stored.version + 1, updatedAt: now }, store);
}

/** Bật bot paper có kiểm tra CAS: tab cũ stale (expectedVersion !== stored.version) bị từ chối. */
export function armBot(expectedVersion: number, store: KvStore | null = defaultStore(), now = Date.now()): BotConfig {
  if (!store) return defaultBotConfig();
  const stored = loadBotConfig(store);
  if (expectedVersion !== stored.version || paperStorageFailed(store)) return stored;
  try { store.removeItem(BOT_STOP_KEY); } catch { return stored; }
  return commitConfig({ ...stored, enabled: true, version: stored.version + 1, updatedAt: now }, store);
}

/** Apply tham số cấu hình mới: tăng version cho lệnh mới, KHÔNG bao giờ tự bật bot hay xóa STOP. */
export function applyBotPatch(
  patch: Partial<BotConfig>,
  baseVersion: number,
  store: KvStore | null = defaultStore(),
  now = Date.now()
): BotConfig {
  const stored = loadBotConfig(store);
  const clean = sanitizeBotConfig({ ...stored, ...patch });
  const keepEnabled = !isBotStopped(store) && baseVersion === stored.version && stored.enabled &&
    (patch.mode === undefined || patch.mode === 'PAPER');
  return commitConfig({ ...clean, enabled: keepEnabled, version: stored.version + 1, updatedAt: now }, store);
}

/** Wrapper tương thích ngược: STOP thắng tab cũ nhưng vẫn cho bật lại khi version đồng bộ. */
export function saveBotConfig(c: BotConfig, store: KvStore | null = defaultStore()): BotConfig {
  if (!c.enabled || c.mode !== 'PAPER' || paperStorageFailed(store)) return stopBot(store);
  const stored = loadBotConfig(store);
  const stopped = isBotStopped(store);
  if (stopped && c.version < stored.version) return applyBotPatch(c, c.version, store);
  if (!stored.enabled && c.version === stored.version) {
    try { store?.removeItem(BOT_STOP_KEY); } catch { return stored; }
    const clean = sanitizeBotConfig(c);
    return commitConfig({ ...clean, enabled: true, version: stored.version + 1, updatedAt: Date.now() }, store);
  }
  return applyBotPatch(c, c.version, store);
}

export const botConfigHash = (c: BotConfig) =>
  [c.version, c.minScore, c.minRr, c.symbols.join(','), c.lot, c.softTpUsd, c.softSlUsd, c.cooldownMin, c.blockNewsHigh, c.blockFomo].join('|');

export const m15BarTime = (tsMs: number) => Math.floor(tsMs / M15_MS) * M15_MS;
export const canonicalSignalId = (symbol: BotSymbol, barTime: number) => `sig-${symbol}-${barTime}`;
export const idempotencyKey = (mode: string, symbol: string, barTs: number, side: string) =>
  `${mode}:${symbol}:M15:${barTs}:${side}`;
