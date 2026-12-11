/**
 * serverSync.ts — Dual-write vị thế lên kho server (nấc 2: Naive auto-operation).
 *
 * - Mọi lệnh mở/đóng/sửa ở trình duyệt được đẩy lên /api/positions* (fire-and-forget).
 * - Nếu server chưa cấu hình Supabase (503) → im lặng, app chạy local-only như cũ.
 * - Id đã đẩy được lưu localStorage để không đẩy trùng sau F5.
 */
import { POSITIONS_API_URL } from './apiHealth';
import type { Position } from '../types';

/**
 * Base URL cho API positions nấc 2.
 * - Production: VITE_POSITIONS_API_URL → Render Web Service (mt5-mrbit-2026-api)
 * - Fallback: POSITIONS_API_URL (Render) khi chưa cấu hình — 26/10/2026: fallback
 *   cũ về API_BASE (Vercel) là sai vì Vercel không phục vụ /api/positions (404),
 *   khiến dual-write vị thế lặng lẽ rớt hết trong production.
 */
const POS_BASE = (import.meta as any).env?.VITE_POSITIONS_API_URL || POSITIONS_API_URL;
const posUrl = (path: string) => `${POS_BASE}${path}`;

const PUSHED_KEY = 'nexuspilot-synced-positions-v1';
const UNAVAIL_KEY = 'nexuspilot-server-unavail-until';

let retryAfter = 0;

function getPushed(): Set<string> {
  try {
    const raw = localStorage.getItem(PUSHED_KEY);
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}
function markPushed(id: string) {
  try {
    const s = getPushed();
    s.add(id);
    // Giữ tối đa 500 id gần nhất
    const arr = [...s].slice(-500);
    localStorage.setItem(PUSHED_KEY, JSON.stringify(arr));
  } catch { /* noop */ }
}
function markUnavailable() {
  retryAfter = Date.now() + 5 * 60_000;
  try {
    localStorage.setItem(UNAVAIL_KEY, String(retryAfter));
  } catch { /* noop */ }
}
function isMarkedUnavailable(): boolean {
  if (Date.now() < retryAfter) return true;
  try {
    return Date.now() < Number(localStorage.getItem(UNAVAIL_KEY) || 0);
  } catch {
    return false;
  }
}

async function post(path: string, body: unknown, requireAck = false): Promise<boolean> {
  if (isMarkedUnavailable()) return false;
  try {
    const r = await fetch(posUrl(path), {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (r.status === 503) {
      markUnavailable(); // server chưa cấu hình → đừng spam
      return false;
    }
    // Lệnh đã đóng trên server: bản sửa còn chờ đã hết hiệu lực.
    if (path === '/api/position-update' && r.status === 409) return true;
    return r.ok && (!requireAck || (await r.json()).ok === true);
  } catch {
    return false;
  }
}

/** Đẩy các vị thế mới mở lên server (bỏ qua những id đã đẩy). */
export function pushOpenedPositions(positions: Position[], deviceId: string): void {
  const pushed = getPushed();
  const fresh = positions.filter((p) => !pushed.has(p.id));
  if (fresh.length === 0) return;
  for (const p of fresh) {
    post('/api/positions', {
      id: p.id,
      symbol: p.symbol,
      type: p.type,
      lot: p.lot,
      entryPrice: p.entryPrice,
      sl: p.sl,
      tp: p.tp,
      tier: p.tier,
      autoClose: p.autoClose || {},
      manualRiskOverride: p.manualRiskOverride,
      deviceId,
      kaizenId: p.kaizenId || undefined,
      created_by: 'browser',
    }).then((ok) => { if (ok) markPushed(p.id); });
  }
}

type Update = { sl?: number; autoClose?: unknown };
type Command = { id: string; patch: Update } | { id: string; outcome: string; exitPrice: number; note: string };
const QUEUE = 'nexuspilot-position-outbox-v1:';
// Mỗi ý định có khóa riêng: ACK chậm không thể xóa thay đổi mới hơn từ tab khác.
const memory = new Map<string, string>();
let serial = 0;

function pending(): [string, Command][] {
  const records = new Map(memory);
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(QUEUE)) continue;
      const raw = localStorage.getItem(key);
      if (raw) records.set(key, raw);
    }
  } catch { /* Tiếp tục gửi các mục trong RAM khi trình duyệt chặn storage. */ }
  const result: [string, Command][] = [];
  for (const key of [...records.keys()].sort()) {
    try {
      const cmd = JSON.parse(records.get(key)!);
      if (cmd && typeof cmd.id === 'string' && (cmd.patch || cmd.outcome)) result.push([key, cmd]);
    } catch { console.warn('Mục đồng bộ hỏng được giữ lại để kiểm tra.', key); }
  }
  return result;
}

function enqueue(command: Command): void {
  const key = QUEUE + Date.now() + ':' + String(++serial).padStart(12, '0') + ':' + Math.random().toString(36).slice(2);
  const raw = JSON.stringify(command);
  try { localStorage.setItem(key, raw); }
  catch {
    memory.set(key, raw);
    console.warn('Không lưu được hàng đợi đồng bộ. Giữ tab mở để gửi lại.');
  }
  void flush();
}

async function sendPending(): Promise<void> {
  const batches = new Map<string, { keys: string[]; patch: Update; close?: Extract<Command, { outcome: string }> }>();
  for (const [key, cmd] of pending()) {
    const batch = batches.get(cmd.id) ?? { keys: [] as string[], patch: {}, close: undefined };
    batch.keys.push(key);
    if ('patch' in cmd) Object.assign(batch.patch, cmd.patch);
    else batch.close ??= cmd;
    batches.set(cmd.id, batch);
  }
  for (const [id, batch] of batches) {
    const base = { id, created_by: 'browser' };
    let ok = true;
    if (Object.keys(batch.patch).length) {
      ok = await post('/api/position-update', { ...base, ...batch.patch }, true);
    }
    if (batch.close) {
      ok = await post('/api/position-close', { ...base, ...batch.close }, true);
      if (ok) markPushed(id);
    }
    if (ok) for (const key of batch.keys) {
      memory.delete(key);
      try { localStorage.removeItem(key); } catch { /* Gửi lại theo id ở nhịp sau. */ }
    }
  }
}

let sending: Promise<void> | undefined;
let dirty = false;
function flush(): Promise<void> {
  dirty = true;
  if (!sending) {
    const drain = async () => {
      do {
        dirty = false;
        await sendPending();
      } while (dirty);
    };
    const locks = globalThis.navigator?.locks;
    sending = (async () => {
      if (locks) await locks.request(QUEUE, drain);
      else await drain();
    })()
      .catch((e) => { console.warn('Chưa gửi được hàng đợi vị thế.', e); })
      .finally(() => { sending = undefined; if (dirty) void flush(); });
  }
  return sending;
}

export function pushClosedPosition(id: string, outcome: string, exitPrice: number, note = ''): void {
  enqueue({ id, outcome, exitPrice, note });
}

export function pushUpdatedPosition(id: string, patch: Update): void {
  enqueue({ id, patch });
}

/** Đẩy trạng thái tài khoản (để agent-brief có equity/margin tươi). */
export function pushAccountState(s: {
  startBalance: number; realizedPnl: number; equity: number;
  floatingPnl: number; openCount: number; usedMargin: number;
}): void {
  post('/api/account-state', s);
}

/** Kiểm tra server có sẵn không (dùng cho UI badge). */
export async function checkServerAvailable(): Promise<boolean> {
  if (isMarkedUnavailable()) return false;
  try {
    const r = await fetch(posUrl('/api/positions?status=open&limit=1'), { signal: AbortSignal.timeout(15_000) });
    if (r.status === 503) markUnavailable();
    return r.ok;
  } catch { return false; }
}

export async function retryPendingPositions(): Promise<void> {
  if (pending().length && await checkServerAvailable()) await flush();
}
