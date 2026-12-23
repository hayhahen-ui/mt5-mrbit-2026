import { configured, q } from '../../api/_supa.js';
import { validSignal } from './signals.js';

const SYMBOLS = ['XAUUSD', 'XAGUSD'];
const M15_MS = 900_000;

// Mapper thuần: payload MR2 -> SymbolSnapshot module report.
// Thiếu trường bắt buộc (scoreComponents/session/rsi14) => null (fail-closed 503 ở handler),
// tuyệt đối không bịa fomo/newsBlocked=false, RSI=50 hay điểm thành phần.
export function mapSymbol(p, now) {
  if (!validSignal(p)) return null;
  if (p.status === 'CLOSED' || p.status === 'NO_DATA' || p.direction === 'FLAT') return null;
  if (typeof p.fomo !== 'boolean' || typeof p.newsHigh !== 'boolean') return null;
  if (!Number.isFinite(p.atrProxy) || p.atrProxy <= 0) return null;
  if (p.barTime !== Math.floor(now / M15_MS) * M15_MS) return null; // hết hạn nến M15
  // MR2 chưa có scoreBreakdown/session/rsi14 đáng tin cậy: fail-closed.
  if (!p.report?.scoreComponents || !p.report.session || !Number.isFinite(p.report.rsi14)) return null;
  return {
    symbol: p.symbol,
    timeframe: 'M15',
    direction: p.direction,
    currentPrice: p.price,
    atr: p.atrProxy,
    entry: p.entry, sl: p.sl, tp1: p.tp1, tp2: p.tp2,
    scoreComponents: p.report.scoreComponents,
    session: p.report.session,
    rsi14: p.report.rsi14,
    fomo: p.fomo,
    newsBlocked: p.newsHigh,
    updatedAt: new Date(p.quoteAt).toISOString(),
    finalScore: p.finalScore,
    baseScore: p.baseScore,
  };
}

export function createCockpitReportHandler(db = { ready: configured, read: q }, env = process.env, clock = Date.now) {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const fail = (status, error) => res.status(status).json({ ok: false, error });
    if (env.COCKPIT_SHADOW_ENABLED !== 'true') return fail(404, 'disabled');
    const origin = req.headers.origin;
    if (origin) {
      if (origin !== (env.REPORT_ORIGIN || '')) return fail(403, 'origin');
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'X-Cockpit-Client');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    if (req.method !== 'GET') return fail(405, 'method');
    if (req.headers['x-cockpit-client'] !== 'shadow-1') return fail(406, 'profile');
    if (!db.ready()) return fail(503, 'configuration');
    try {
      const rows = await db.read('/signals_current', { select: 'payload', order: 'symbol.asc' });
      const now = clock();
      const symbols = {};
      for (const sym of SYMBOLS) {
        const row = rows.find(r => r.payload?.symbol === sym);
        const mapped = row ? mapSymbol(row.payload, now) : null;
        if (!mapped) return fail(503, 'missing_' + sym.toLowerCase());
        symbols[sym] = mapped;
      }
      res.setHeader('X-Cockpit-History', 'UNAVAILABLE');
      return res.json({
        schemaVersion: '1.0',
        generatedAt: new Date(now).toISOString(),
        isSample: false,
        accountMode: 'PAPER',
        sourceLabel: 'MR2 shadow read-only',
        symbols,
        history: [],
      });
    } catch { return fail(503, 'storage'); }
  };
}

export default createCockpitReportHandler();
