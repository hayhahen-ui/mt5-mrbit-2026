import { Md5, blobMd5 } from './md5';
import type { NeuralRecord } from '../neural/contracts';

export const THRESHOLD = 150_000;
export const BATCH = 50_000;
export const SUMMARY_KEY = 'nexuspilot-neural-archive-v1';
export const batchSize = (cold: number, manual: boolean) => manual || cold >= THRESHOLD ? Math.min(cold, BATCH) : 0;
export type Row = NeuralRecord & { id: string };
export type Dataset = 'neural' | 'kaizen';
interface FileSummary {
  fileId: string; name: string; count: number; size: number; md5: string;
  gzip: boolean; uploadedAt: string;
}
export interface Summary extends FileSummary { fromAsOf: string; toAsOf: string }
export interface KaizenSummary extends FileSummary { format: 'kaizen-v1'; fromTs: number; toTs: number }
export type ArchiveSummary = Summary | KaizenSummary;
interface JobState {
  id: 'active'; batchId: string; epoch: string; folder: string; client: string;
  status: 'pending' | 'uploading' | 'archived' | 'deleted';
}
export type Job = Summary & JobState;
export type KaizenJob = KaizenSummary & JobState;
export type ArchiveJob = Job | KaizenJob;
export interface Payload { id: 'payload'; ids: string[]; hashes: string[]; blob: Blob }
export const mergeManifest = <T extends FileSummary>(...sets: T[][]): T[] =>
  Array.from(new Map(sets.flat().map(row => [row.fileId, row])).values())
    .sort((a, b) => a.uploadedAt.localeCompare(b.uploadedAt) || a.fileId.localeCompare(b.fileId));

export function readSummary(): Summary[] {
  if (typeof localStorage === 'undefined') return [];
  const rows = JSON.parse(localStorage.getItem(SUMMARY_KEY) ?? '[]');
  if (!Array.isArray(rows) || rows.some(row => !row?.fileId || !Number.isSafeInteger(row.count) || row.count <= 0))
    throw new Error('Tóm tắt archive cục bộ không hợp lệ.');
  return rows;
}

export function verifyBytes(expected: { size: number; md5: string }, actual: { size?: string | number; md5Checksum?: string }) {
  if (!expected.size || !/^[0-9a-f]{32}$/.test(expected.md5) ||
      expected.size !== Number(actual.size) || expected.md5 !== actual.md5Checksum?.toLowerCase()) {
    throw new Error('Size hoặc MD5 không khớp. Giữ nguyên dữ liệu cục bộ.');
  }
}

const encoder = new TextEncoder();
export function rowHash(bytes: Uint8Array): string { return new Md5().update(bytes).hex(); }
export function jsonLine(row: unknown) { return encoder.encode(JSON.stringify(row) + '\n'); }

export async function pack(rows: AsyncIterable<Row>, gzip = typeof CompressionStream === 'function') {
  const ids: string[] = [], hashes: string[] = [];
  let fromAsOf = '', toAsOf = '';
  const iterator = rows[Symbol.asyncIterator]();
  const lines = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      const { done, value } = await iterator.next();
      if (done) { controller.close(); return; }
      const row: Row = value;
      const asOf = row.snapshot.asOf;
      if (!row.id || row.id !== row.snapshot.setupId || !Number.isFinite(Date.parse(asOf)) || asOf < toAsOf)
        throw new Error('ID hoặc thời điểm Neural đã thay đổi. Hãy đóng gói lại.');
      const bytes = jsonLine(row);
      ids.push(row.id); hashes.push(rowHash(bytes));
      if (!fromAsOf) fromAsOf = asOf;
      toAsOf = asOf;
      controller.enqueue(bytes);
    },
  });
  const blob = await new Response(gzip ? lines.pipeThrough(new CompressionStream('gzip')) : lines).blob();
  if (!ids.length) throw new Error('Kho lạnh chưa có bản để đóng gói.');
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const name = `neural-${day}-${fromAsOf}-${toAsOf}.jsonl${gzip ? '.gz' : ''}`;
  return { payload: { id: 'payload' as const, ids, hashes, blob },
    info: { fromAsOf, toAsOf, name, gzip, count: ids.length, size: blob.size, md5: await blobMd5(blob) } };
}
