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
export function saveBotConfig(c: BotConfig): BotConfig {
  const next = { ...c, mode: 'PAPER' as const,
    minScore: Math.max(65, c.minScore), minRr: Math.max(1.6, c.minRr),
    version: (c.version || 1) + 1, updatedAt: Date.now() };
  localStorage.setItem(BOT_KEY, JSON.stringify(next));
  return next;
}
export const botConfigHash = (c: BotConfig) =>
  [c.version, c.minScore, c.minRr, c.symbols.join(','), c.lot, c.softTpUsd, c.softSlUsd, c.cooldownMin].join('|');
export const idempotencyKey = (mode: string, symbol: string, barTs: number, side: string) =>
  `${mode}:${symbol}:M15:${barTs}:${side}`;
