/**
 * idb.ts — Kho IndexedDB cho dữ liệu lớn (dung lượng hàng GB, thay vì 5MB của localStorage).
 * Dùng cho nhật ký Kaizen + Neural (append nhiều, bản ghi nặng).
 * localStorage giữ cache nóng (đồng bộ) cho phân tích realtime; IDB giữ kho lạnh trên máy.
 * Luật dữ liệu: chỉ xoay Neural và Kaizen sau khi xác minh bản lưu trên Drive.
 */

import { LEGACY, META, OUT, STATE } from './sync/model';

const DB_NAME = 'nexuspilot-v1';
const DB_VERSION = 6;
export const KV = 'kv';
export type JobStore = 'neuralArchive' | 'kaizenArchive';
export const SHADOW_STORE = 'm5ShadowLog';
export let upgradeBlocked = false;
let clearGeneration = 0;
export const neuralClearGeneration = () => clearGeneration;

function blocked(value: boolean) {
  upgradeBlocked = value;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('idb-upgrade'));
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Trình duyệt không hỗ trợ IndexedDB.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
      for (const name of [OUT, STATE, LEGACY]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: ['kind', 'id'] });
      }
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
      if (!db.objectStoreNames.contains(SHADOW_STORE)) {
        const log = db.createObjectStore(SHADOW_STORE, { keyPath: ['candleT', 'symbol'] });
        log.createIndex('due', 'due'); // Chỉ các mốc chưa chấm, không quét lại 100k dòng.
      }
      // keyPath 'id': dùng id sẵn có của bản ghi (KZ-.../NN-...) để put() upsert được
      if (!db.objectStoreNames.contains('kaizen')) {
        db.createObjectStore('kaizen', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('kaizenArchive')) db.createObjectStore('kaizenArchive', { keyPath: 'id' });
      const neural = db.objectStoreNames.contains('neural')
        ? req.transaction!.objectStore('neural') : db.createObjectStore('neural', { keyPath: 'id' });
      if (!neural.indexNames.contains('snapshot.asOf')) neural.createIndex('snapshot.asOf', 'snapshot.asOf');
      if (!db.objectStoreNames.contains('neuralArchive')) db.createObjectStore('neuralArchive', { keyPath: 'id' });
    };
    req.onblocked = () => blocked(true);
    req.onsuccess = () => {
      blocked(false);
      const connection = req.result;
      connection.onversionchange = () => { connection.close(); dbPromise = null; };
      connection.onclose = () => { dbPromise = null; };
      resolve(connection);
    };
    req.onerror = () => reject(req.error || new Error('Không mở được IndexedDB.'));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;
export function db(): Promise<IDBDatabase> {
  if (!dbPromise) dbPromise = openDb().catch(e => { blocked(false); dbPromise = null; throw e; });
  return dbPromise;
}

export function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Chỉ chờ IDBRequest trong callback; báo thành công sau khi transaction commit.
export async function transaction<T>(stores: string[], mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const connection = await db();
  const tx = connection.transaction(stores, mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('Giao dịch IDB bị hủy.'));
  });
  try {
    const [value] = await Promise.all([work(tx), done]);
    return value;
  } catch (err) {
    try { tx.abort(); } catch { /* đã đóng */ }
    throw err;
  }
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return transaction([store], mode, t => request(fn(t.objectStore(store))));
}

export function idbDeleteKeys<T>(store: string, keys: string[], guard: (tx: IDBTransaction) => Promise<void>,
  matches: (value: T, index: number) => boolean, jobs: JobStore = 'neuralArchive',
  within?: IDBTransaction): Promise<void> {
  if (keys.length > 2000) throw new Error('Lô xóa vượt 2.000 khóa.');
  const remove = async (tx: IDBTransaction) => {
    await guard(tx);
    const records = tx.objectStore(store);
    await Promise.all(keys.map(async (key, index) => {
      const row = await request(records.get(key));
      if (row !== undefined && matches(row, index)) await request(records.delete(key));
    }));
  };
  return within ? remove(within) : transaction([store, jobs], 'readwrite', remove);
}

/** Thêm 1 bản ghi (append-only). */
export function idbAdd(store: 'kaizen' | 'neural', record: any): Promise<IDBValidKey> {
  return tx(store, 'readwrite', (s) => s.add(record));
}

/** Upsert theo id (dùng khi gắn outcome vào bản ghi cũ). */
export function idbPut(store: 'kaizen' | 'neural', record: any): Promise<IDBValidKey> {
  return tx(store, 'readwrite', (s) => s.put(record));
}

/** Đọc toàn bộ (dùng cho phân tích sâu). */
export function idbGetAll<T = any>(store: 'kaizen' | 'neural'): Promise<T[]> {
  return tx(store, 'readonly', (s) => s.getAll());
}

/** Đếm số bản ghi. */
export function idbCount(store: 'kaizen' | 'neural' | typeof SHADOW_STORE): Promise<number> {
  return tx(store, 'readonly', (s) => s.count());
}

/** Xóa toàn bộ store — CHỈ gọi khi user bấm tay. */
export function idbClear(store: 'kaizen' | 'neural'): Promise<void> {
  if (store === 'neural') clearGeneration++;
  const jobStore: JobStore = store === 'neural' ? 'neuralArchive' : 'kaizenArchive';
  return transaction([store, jobStore], 'readwrite', async tx => {
    const jobs = tx.objectStore(jobStore);
    await request(tx.objectStore(store).clear());
    await request(jobs.clear());
    await request(jobs.put({ id: 'epoch', value: crypto.randomUUID() }));
  });
}

/**
 * Ước tính dung lượng 1 store (byte) bằng cách đo mẫu 20 bản ghi đầu.
 * IndexedDB không cho đọc size trực tiếp nên dùng ước tính.
 */
export async function idbSizeEstimate(store: 'kaizen' | 'neural'): Promise<{ count: number; bytes: number }> {
  const count = await idbCount(store).catch(() => 0);
  if (count === 0) return { count: 0, bytes: 0 };
  try {
    const sample: any[] = await tx(store, 'readonly', (s) => s.getAll(null as any, 20));
    const sampleBytes = sample.reduce((a, r) => a + JSON.stringify(r).length * 2, 0);
    const avg = sample.length ? sampleBytes / sample.length : 0;
    return { count, bytes: Math.round(avg * count) };
  } catch {
    return { count, bytes: 0 };
  }
}

/** Dung lượng ước tính trình duyệt cấp cho origin này (navigator.storage). */
export async function storageQuota(): Promise<{ quota: number; usage: number; indexedDB?: number } | null> {
  try {
    if (!navigator.storage?.estimate) return null;
    const e = await navigator.storage.estimate();
    const details = (e as StorageEstimate & { usageDetails?: { indexedDB?: number } }).usageDetails;
    return { quota: e.quota || 0, usage: e.usage || 0, indexedDB: details?.indexedDB };
  } catch {
    return null;
  }
}
