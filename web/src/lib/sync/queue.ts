import { archived } from './pack';
import { request, transaction } from '../idb';
import { config, FAILED, OUT, QUEUED, STATE, WRITES, type Row } from './model';

const listening = new WeakSet<IDBTransaction>();
const notify = (event: string) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(event));
};
export const storageFailed = () => { if (config.url) notify(FAILED); };

// Atomic with the native IDB write. A later edit to the same ID coalesces into one pending row.
export async function enqueue(tx: IDBTransaction, row: Row, historical = false) {
  if (!config.url) return;
  if (!listening.has(tx)) {
    listening.add(tx);
    tx.addEventListener('complete', () => notify(QUEUED));
    tx.addEventListener('abort', storageFailed);
  }
  const state = tx.objectStore(STATE), out = tx.objectStore(OUT), key = [row.kind, row.id];
  const prev = await request(state.get(key));
  if (historical && prev && prev.updated_at >= row.updated_at) return;
  if (!historical) row.updated_at = Math.max(row.updated_at, (prev?.updated_at ?? 0) + 1);
  // Large payloads already have a native IDB store. Retain a copy only until acknowledged.
  const { kind, id, updated_at } = row;
  const version = { kind, id, updated_at, rev: prev?.rev ?? 0 };
  await request(state.put(archived(kind) ? version : { ...version, data: row.data }));
  if (archived(kind)) {
    const pending = await request(out.get(key));
    // Never postpone a frequently updated ID. Old v5 entries have no queuedAt and are due now.
    await request(out.put({ ...row, queuedAt: pending ? pending.queuedAt ?? 0 : Date.now() }));
  } else await request(out.put(row));
}

// Narrow write-ahead marker bridges synchronous legacy writers and IDB commit, including reloads.
const PREFIX = 'nexuspilot-d1-pending:';
async function persist(row: Row, name: string, raw: string, marked = true) {
  await transaction(WRITES, 'readwrite', async tx => {
    const marker = localStorage.getItem(name);
    if (marked && marker !== raw) return; // already committed, or a newer edit is waiting
    const prev = await request(tx.objectStore(STATE).get([row.kind, row.id]));
    if (prev && prev.updated_at >= row.updated_at && JSON.stringify(prev.data) === JSON.stringify(row.data)) return;
    await enqueue(tx, row);
  });
  if (localStorage.getItem(name) === raw) localStorage.removeItem(name);
}
export function queueLocal(row: Row) {
  if (!config.url) return;
  const name = PREFIX + row.kind + ':' + row.id;
  const raw = JSON.stringify(row);
  let marked = true;
  try { localStorage.setItem(name, raw); } catch { marked = false; }
  void persist(row, name, raw, marked).catch(storageFailed);
}

export async function recoverWrites() {
  const names = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
  for (const name of names) {
    if (!name?.startsWith(PREFIX)) continue;
    const raw = localStorage.getItem(name);
    if (raw) await persist(JSON.parse(raw), name, raw);
  }
}
