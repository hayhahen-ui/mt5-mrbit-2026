import { item, withQueue } from '../sync/model';
import { enqueue, storageFailed } from '../sync/queue';
import { NeuralRecord } from './contracts';
import { db, neuralClearGeneration, idbCount, idbGetAll, idbClear, idbSizeEstimate } from '../idb';
import { readSummary } from '../archive/model';

/**
 * neural/repository.ts — 2 tầng lưu trữ (như Kaizen):
 * - NÓNG (localStorage, đồng bộ): 200 bản gần nhất.
 * - LẠNH (IndexedDB): lịch sử chưa xoay. Phần đã xoay được đọc từ archive Drive.
 * - Dedup theo dedupKey: sự kiện gửi lại không tạo bản ghi trùng.
 * - Snapshot bất biến: deep-copy khi ghi.
 */

const KEY = 'nexuspilot-neural-v1';
const HOT = 200;
const MIGRATED_KEY = 'nexuspilot-neural-migrated-v1';

export const NEURAL_MAX_RECORDS = 200_000;
export const NEURAL_WARN_RECORDS = 160_000;
let coldCount: number | null = null;
let pendingWrites = 0;

let counting: Promise<void> | undefined;

function refreshCount(): Promise<void> {
  if (!counting) {
    counting = idbCount('neural').then((n) => { coldCount = n; })
      .catch(() => { /* Chưa biết số lượng. Lần sau thử lại. */ })
      .finally(() => { counting = undefined; });
  }
  return counting;
}

export async function invalidateColdCount(): Promise<void> {
  coldCount = null;
  await counting;
  await refreshCount();
}

export function neuralCapacity() {
  return { count: coldCount, full: coldCount !== null && coldCount >= NEURAL_MAX_RECORDS };
}

type StoredRecord = NeuralRecord & { id: string };
const toStored = (rec: NeuralRecord): StoredRecord =>
  ({ ...JSON.parse(JSON.stringify(rec)), id: rec.snapshot.setupId } as StoredRecord);

async function writeCold(record: StoredRecord, publish = false): Promise<boolean> {
  const generation = neuralClearGeneration();
  pendingWrites++;
  try {
    if (coldCount === null) await refreshCount();
    if (coldCount === null) return false;
    const connection = await db();
    if (generation !== neuralClearGeneration()) return false;
    return await new Promise<boolean>((resolve, reject) => {
      const tx = connection.transaction(withQueue(['neural']), 'readwrite');
      const store = tx.objectStore('neural');
      const count = store.count();
      let added = 0;
      let written = false;
      count.onsuccess = () => {
        if (count.result >= NEURAL_MAX_RECORDS) return;
        const key = store.getKey(record.id);
        key.onsuccess = () => {
          added = key.result === undefined ? 1 : 0;
          store.put(record);
          if (publish) void enqueue(tx, item('neural', record)).catch(() => {
            try { tx.abort(); } catch { /* already aborted */ }
          });
          written = true;
        };
      };
      tx.oncomplete = () => { coldCount = count.result + added; resolve(written); };
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    pendingWrites--;
  }
}

export function loadNeuralRecords(): NeuralRecord[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveHot(records: NeuralRecord[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(records));
    return true;
  } catch {
    return false;
  }
}

/** Caller chọn rõ phạm vi nếu từng xoay kho. Truyền archivedRows(...) để ghép một đợt Drive. */
export async function loadNeuralRecordsAll(archive?: AsyncIterable<NeuralRecord> | 'local'): Promise<NeuralRecord[]> {
  if (archive === undefined && readSummary().length)
    throw new Error('Lịch sử có đợt trên Drive. Chọn đợt archive hoặc phạm vi local.');
  const hot = loadNeuralRecords();
  let cold: NeuralRecord[] = [];
  try {
    cold = await idbGetAll<NeuralRecord>('neural');
  } catch { /* IDB chưa sẵn sàng */ }
  const seen = new Set(hot.map((r) => r.snapshot.setupId));
  const local = [...cold.filter(r => r && !seen.has(r.snapshot.setupId)), ...hot];
  if (archive && archive !== 'local') {
    for (const r of local) seen.add(r.snapshot.setupId);
    for await (const r of archive) {
      if (!seen.has(r.snapshot.setupId)) { seen.add(r.snapshot.setupId); local.push(r); }
    }
  }
  return local;
}

/** Di trú 1 lần: chuyển bản ghi cũ xuống IndexedDB. */
export async function migrateNeuralToIdb(): Promise<number> {
  try {
    if (localStorage.getItem(MIGRATED_KEY) === '1') return 0;
  } catch { /* noop */ }
  const all = loadNeuralRecords();
  if (all.length <= HOT) {
    try { localStorage.setItem(MIGRATED_KEY, '1'); } catch { /* noop */ }
    return 0;
  }
  const cold = all.slice(0, all.length - HOT);
  const movedIds = new Set<string>();
  for (const r of cold) {
    try {
      if (!await writeCold(toStored(r))) break;
      movedIds.add(r.snapshot.setupId);
    } catch { break; }
  }
  if (!movedIds.size) return 0;
  const remaining = loadNeuralRecords().filter((r) => !movedIds.has(r.snapshot.setupId));
  if (!saveHot(remaining)) return 0;
  if (remaining.length <= HOT) {
    try { localStorage.setItem(MIGRATED_KEY, '1'); } catch { /* noop */ }
  }
  return movedIds.size;
}

export function clearNeuralRecords(): void {
  try {
    localStorage.removeItem(KEY);
  } catch { /* noop */ }
  idbClear('neural').then(invalidateColdCount).catch(() => { /* noop */ });
}

/**
 * Ghi bản ghi; trả về false nếu dedupKey đã tồn tại (T07).
 * Deep-copy snapshot để đảm bảo bất biến (T04).
 */
export function saveNeuralRecord(rec: NeuralRecord): boolean {
  if (coldCount === null) void refreshCount();
  if (coldCount !== null && coldCount + pendingWrites >= NEURAL_MAX_RECORDS) {
    if (coldCount >= NEURAL_MAX_RECORDS) void refreshCount(); // Có thể user đã reset ở tab khác.
    return false;
  }
  const all = loadNeuralRecords();
  if (all.some((r) => r.snapshot.dedupKey === rec.snapshot.dedupKey)) return false;
  const frozen: NeuralRecord = JSON.parse(JSON.stringify(rec));
  // Giữ các bản cũ còn chờ di trú.
  const hot = all.length > HOT ? all : all.slice(1 - HOT);
  saveHot([...hot, frozen]);
  void writeCold(toStored(frozen), true).then(ok => { if (!ok) storageFailed(); }).catch(storageFailed);
  return true;
}

/** Truy vấn có giới hạn mới nhất trước (cache nóng). */
export function queryNeuralRecords(limit = 50): NeuralRecord[] {
  return loadNeuralRecords().slice(-limit).reverse();
}

export function countNeuralRecords(): number {
  return loadNeuralRecords().length;
}

/** Thống kê kho cho đồng hồ bộ nhớ. */
export async function neuralStoreStats(): Promise<{ hot: number; cold: number; coldBytes: number }> {
  await refreshCount();
  const est = await idbSizeEstimate('neural').catch(() => ({ count: 0, bytes: 0 }));
  return { hot: loadNeuralRecords().length, cold: est.count, coldBytes: est.bytes };
}
