/**
 * api/_supa.js — Helper dùng chung cho API positions (nấc 2: Naive auto-operation).
 * File bắt đầu bằng _ nên Vercel KHÔNG route trực tiếp.
 *
 * Env cần (Vercel): SUPABASE_URL, SUPABASE_SERVICE_KEY, NAIVE_AGENT_KEY
 * Thiếu SUPABASE_* → mọi endpoint positions trả 503 "chưa cấu hình" (app chạy local-only).
 *
 * Công thức P&L/margin/pip là MIRROR của src/lib/account.ts + src/lib/positions.ts
 * (đã audit 27/27 pass ngày 13/10). Sửa công thức ở lib thì đồng bộ file này.
 */

export function env() {
  return {
    url: process.env.SUPABASE_URL || '',
    key: process.env.SUPABASE_SERVICE_KEY || '',
    agentKey: process.env.NAIVE_AGENT_KEY || '',
  };
}

export function configured() {
  const { url, key } = env();
  return !!(url && key);
}

export function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

/** Kiểm tra Bearer key của agent. Browser (created_by=browser) không cần key. */
export function agentAuth(req) {
  const { agentKey } = env();
  if (!agentKey) return false;
  const h = req.headers.authorization || '';
  return h === `Bearer ${agentKey}`;
}

async function rest(path, { method = 'GET', body, params } = {}) {
  const { url, key } = env();
  const qs = params ? '?' + new URLSearchParams(params).toString() : '';
  const r = await fetch(`${url}/rest/v1${path}${qs}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text().catch(() => '');
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* noop */ }
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${String(text).slice(0, 200)}`);
  return data;
}

export const q = (path, params) => rest(path, { method: 'GET', params });
export const ins = (path, body) => rest(path, { method: 'POST', body });
export const upd = (path, body, params) => rest(path, { method: 'PATCH', body, params });

// ── Công thức (mirror src/lib/account.ts, src/lib/positions.ts) ──
const LEVERAGE = 100;
const XAG_OZ_PER_LOT = 5000;
const FOREX = ['EURUSD','GBPUSD','USDJPY','AUDUSD','NZDUSD','USDCAD','USDCHF','EURJPY','GBPJPY','EURGBP'];
// Mô hình phí Wave 1 (11/12/2026): server không có localStorage preset nên
// dùng hằng số Standard STP — khớp FEE_MODELS.standard trong account.ts.
// XAUUSD spread ≈ $0.41/oz (số đo công khai Vantage 10/11–09/12/2026),
// forex spread 1.2 pip, commission 0. Swap chưa tính phía server (thiếu
// mốc mở/đóng trong payload) — client là nơi ghi sổ NET đầy đủ.
export const TRADABLE_SYMBOLS = new Set(['XAUUSD', 'XAGUSD', ...FOREX]);

// XAG 5.000 oz/lot. Ước lượng spread $0.021/oz, commission và swap bằng 0.
const FEE = { xagSpreadUsdPerOz: 0.021, xauSpreadUsdPerOz: 0.41, forexSpreadPips: 1.2, commissionPerLotRt: 0 };
export function feeRoundTripUsd(symbol, lot) {
  let spread = 0;
  if (symbol === 'XAUUSD') spread = FEE.xauSpreadUsdPerOz * 100 * lot;
  else if (symbol === 'XAGUSD') spread = FEE.xagSpreadUsdPerOz * XAG_OZ_PER_LOT * lot;
  else if (FOREX.includes(symbol)) spread = FEE.forexSpreadPips * lot * usdPerPipPerLot(symbol);
  const commission = FOREX.includes(symbol) || symbol === 'XAUUSD' ? FEE.commissionPerLotRt * lot : 0;
  return Number((spread + commission).toFixed(2));
}
export function pipSizeOf(symbol) {
  if (symbol === 'XAGUSD' || symbol.includes('JPY')) return 0.01;
  if (FOREX.includes(symbol)) return 0.0001;
  return 0.1;
}
export function feePriceDistance(symbol) {
  if (symbol === 'XAUUSD') return FEE.xauSpreadUsdPerOz + FEE.commissionPerLotRt / 100;
  if (symbol === 'XAGUSD') return FEE.xagSpreadUsdPerOz;
  if (FOREX.includes(symbol)) return FEE.forexSpreadPips * pipSizeOf(symbol);
  return Number.NaN;
}
export function usdPerPipPerLot(symbol, price) {
  if (symbol.includes('JPY')) return price && price > 0 ? 1000 / price : 6.3;
  if (symbol === 'XAGUSD') return 50;
  if (FOREX.includes(symbol)) return 10;
  return 0.1;
}
/** P&L NET (gross − phí khứ hồi) — mirror entryPnlNetUsd phía client. */
export function pnlUsd({ symbol, direction, lot, entryPrice, exitPrice }) {
  const diff = direction === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
  if (symbol === 'XAGUSD') {
    const gross = Number((diff * XAG_OZ_PER_LOT * lot).toFixed(2));
    return Number((gross - feeRoundTripUsd(symbol, lot)).toFixed(2));
  }
  const gross = symbol === 'XAUUSD'
    ? diff * 100 * lot
    : (diff / pipSizeOf(symbol)) * lot * usdPerPipPerLot(symbol, exitPrice);
  return Number((gross - feeRoundTripUsd(symbol, lot)).toFixed(2));
}
export function marginOf({ symbol, lot, entryPrice }) {
  if (symbol === 'XAGUSD') return (lot * XAG_OZ_PER_LOT * entryPrice) / LEVERAGE;
  if (symbol === 'XAUUSD') return (lot * 100 * entryPrice) / LEVERAGE;
  if (symbol === 'BTCUSD' || symbol === 'ETHUSD') return (lot * entryPrice) / LEVERAGE;
  if (symbol === 'US30') return (lot * entryPrice) / LEVERAGE;
  if (symbol.startsWith('USD')) return (lot * 100000) / LEVERAGE;
  return (lot * 100000 * entryPrice) / LEVERAGE;
}

export function logAction({ agent, action, position_id, params, result }) {
  return ins('/agent_actions', [{ agent, action, position_id: position_id || null, params: params || null, result: String(result || '').slice(0, 500) }]).catch(() => null);
}
