// Cấu hình bot paper — version hóa để Kaizen so theo cohort (GPT/Gemini/Grok 23/12/2026).
// Mặc định OFF, chỉ PAPER. Sàn cứng score>=65, RR>=1.6 không hạ được qua UI.
export type BotConfig = {
  enabled: boolean; mode: 'PAPER'; minScore: number; minRr: number;
  symbols: string[]; lot: number; softTpUsd: number; softSlUsd: number;
  cooldownMin: number; blockNewsHigh: boolean; blockFomo: boolean;
  version: number; updatedAt: number;
};
export const BOT_KEY = 'mrbit-bot-config-v1';
export const defaultBotConfig = (): BotConfig => ({
  enabled: false, mode: 'PAPER', minScore: 65, minRr: 1.6,
  symbols: ['XAUUSD', 'XAGUSD'], lot: 0.01, softTpUsd: 5, softSlUsd: 2,
  cooldownMin: 15, blockNewsHigh: true, blockFomo: true, version: 1, updatedAt: 0,
});
export function loadBotConfig(): BotConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(BOT_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return defaultBotConfig();
    const c = { ...defaultBotConfig(), ...raw, mode: 'PAPER' as const };
    c.minScore = Math.max(65, Math.min(100, Number(c.minScore) || 65));
    c.minRr = Math.max(1.6, Number(c.minRr) || 1.6);
    c.lot = Math.max(0.01, Math.min(0.1, Number(c.lot) || 0.01));
    return c;
  } catch { return defaultBotConfig(); }
}
export const BOT_STOP_KEY = 'mrbit-bot-stop-v1';
export function saveBotConfig(c: BotConfig): BotConfig {
  const stored = loadBotConfig();
  // STOP thắng tuyệt đối: tab cũ Apply không bật lại được sau STOP (NT1 GPT 23/12).
  const stopped = localStorage.getItem(BOT_STOP_KEY) === '1';
  if (!c.enabled) localStorage.setItem(BOT_STOP_KEY, '1');
  else if (stopped && c.version <= stored.version) c = { ...c, enabled: false };
  else localStorage.removeItem(BOT_STOP_KEY);
  const fin = (n: number, floor: number) => Number.isFinite(n) ? Math.max(floor, n) : floor;
  const next = { ...c, mode: 'PAPER' as const,
    minScore: fin(c.minScore, 65), minRr: fin(c.minRr, 1.6),
    lot: Number.isFinite(c.lot) ? Math.max(0.01, Math.min(0.1, c.lot)) : 0.01,
    version: Math.max(stored.version, c.version || 1) + 1, updatedAt: Date.now() };
  localStorage.setItem(BOT_KEY, JSON.stringify(next));
  return next;
}
export const botConfigHash = (c: BotConfig) =>
  [c.version, c.minScore, c.minRr, c.symbols.join(','), c.lot, c.softTpUsd, c.softSlUsd, c.cooldownMin, c.blockNewsHigh, c.blockFomo].join('|');
export const idempotencyKey = (mode: string, symbol: string, barTs: number, side: string) =>
  `${mode}:${symbol}:M15:${barTs}:${side}`;
