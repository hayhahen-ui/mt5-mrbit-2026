import { checkWinner, type Row } from './model';

export const PACK_MS = 10 * 60_000;
export const MAX_ROWS = 256;
export const MAX_RAW = 768 * 1024;
export type Entry = {
  id: string; rev: number; count: number; first_at: number; last_at: number;
  bytes: number; raw_bytes: number; created_at: number;
};
export const archived = (kind: string) => ['kaizen', 'm5', 'neural'].includes(kind);
const enc = new TextEncoder();
const identity = (r: Row) => r.kind + ':' + r.id;
const invalid = (): never => { throw new Error('Sai nội dung hoặc SHA-256 gói R2. Giữ hàng đợi.'); };

async function digest(raw: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', raw);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}

// Strip local metadata. Never depend on locale, order of insertion or gzip headers.
function serialize({ kind, id, updated_at, data }: Row) {
  return JSON.stringify({ kind, id, updated_at, data }, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
}

export async function makePack(input: Row[]) {
  if (!input.length) invalid();
  const rows = [...input].sort((a, b) => identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : 0);
  const parts: string[] = [];
  let length = 2;
  for (const row of rows) {
    if (parts.length === MAX_ROWS) break;
    if (!archived(row.kind) || (parts.length && identity(row) === identity(rows[parts.length - 1]))) invalid();
    const line = serialize(row);
    length += enc.encode(line).length + (parts.length ? 1 : 0);
    if (length > MAX_RAW) break;
    parts.push(line);
  }
  if (!parts.length) throw new Error('Sai kích thước bản ghi R2. Giữ hàng đợi.');
  const raw = enc.encode('[' + parts.join(',') + ']');
  const blob = new Blob([raw]);
  const body = await new Response(blob.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  return { body, id: await digest(raw), count: parts.length };
}

export function checkEntry(e: Entry) {
  if (!e || !/^[a-f0-9]{64}$/.test(e.id) ||
      ![e.rev, e.count, e.bytes, e.raw_bytes, e.created_at, e.first_at, e.last_at].every(x => Number.isSafeInteger(x) && x > 0)
      || e.count > MAX_ROWS || e.bytes > MAX_RAW + 4096 || e.raw_bytes > MAX_RAW || e.first_at > e.last_at) invalid();
}

export async function unpack(bytes: ArrayBuffer, entry: Entry) {
  checkEntry(entry);
  if (bytes.byteLength !== entry.bytes) invalid();
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const reader = stream.getReader(), raw = new Uint8Array(entry.raw_bytes);
    let offset = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (offset + value.length > raw.length) { void reader.cancel().catch(() => {}); invalid(); }
      raw.set(value, offset);
      offset += value.length;
    }
    if (offset !== raw.length || await digest(raw) !== entry.id) invalid();
    const rows: Row[] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (!Array.isArray(rows) || rows.length !== entry.count) invalid();
    let previous = '';
    for (const row of rows) {
      if (!archived(row.kind) || previous >= identity(row)) invalid();
      checkWinner({ ...row, rev: entry.rev });
      previous = identity(row);
    }
    const times = rows.map(r => r.updated_at);
    if (Math.min(...times) !== entry.first_at || Math.max(...times) !== entry.last_at) invalid();
    return rows.map(row => ({ ...row, rev: entry.rev }));
  } catch { return invalid(); }
}
