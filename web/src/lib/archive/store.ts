import { db, idbDeleteKeys, neuralClearGeneration, request, transaction } from '../idb';
import { invalidateColdCount, NEURAL_MAX_RECORDS } from '../neural/repository';
import { jsonLine, rowHash } from './model';
import type { Job, Payload, Row } from './model';

const STORE = 'neuralArchive';
export function archiveGet<T>(id: string): Promise<T | undefined> {
  return transaction([STORE], 'readonly', tx => request(tx.objectStore(STORE).get(id)));
}
export async function epoch() { return (await archiveGet<{value: string}>('epoch'))?.value ?? ''; }

async function checkEpoch(tx: IDBTransaction, expected: string) {
  const marker = await request(tx.objectStore(STORE).get('epoch'));
  if ((marker?.value ?? '') !== expected) throw new Error('Kho đã được xóa trong lúc xoay. Đã dừng.');
}

export async function oldestKeys(store: string, index: string, limit: number): Promise<string[]> {
  if (!limit) return [];
  const connection = await db();
  return new Promise((resolve, reject) => {
    const tx = connection.transaction(store);
    const ids: string[] = [];
    const cursor = tx.objectStore(store).index(index).openKeyCursor();
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c) return;
      if (typeof c.primaryKey !== 'string') { tx.abort(); return; }
      ids.push(c.primaryKey);
      if (ids.length < limit) c.continue();
    };
    tx.oncomplete = () => resolve(ids);
    tx.onabort = () => reject(tx.error ?? new Error('Không đọc được danh sách ID.'));
  });
}

export async function* readRows(store: string, keys: string[]): AsyncGenerator<Row> {
  for (let i = 0; i < keys.length; i += 256) {
    const rows = await transaction([store], 'readonly', tx =>
      Promise.all(keys.slice(i, i + 256).map(key => request<Row>(tx.objectStore(store).get(key)))));
    for (const row of rows) {
      if (!row) throw new Error('Bản Neural đã thay đổi trong lúc đóng gói.');
      yield row;
    }
  }
}

// Web Lock tuần tự hóa các đợt. Epoch trong cùng transaction chặn cả reset ở tab khác.
export function checkpoint(job: Job, payload?: Payload) {
  return transaction([STORE], 'readwrite', async tx => {
    await checkEpoch(tx, job.epoch);
    const store = tx.objectStore(STORE);
    const prev: Job | undefined = await request(store.get('active'));
    if (payload) {
      if (prev && prev.status !== 'deleted') throw new Error('Còn một đợt chưa hoàn tất.');
      await request(store.put(payload));
    } else {
      if (prev?.batchId !== job.batchId) throw new Error('Đợt đang xoay đã đổi.');
      const next = { pending: 'uploading', uploading: 'archived', archived: 'deleted', deleted: 'deleted' };
      if (job.status !== prev.status && job.status !== next[prev.status]) throw new Error('Sai thứ tự checkpoint.');
      if (job.status === 'deleted') await request(store.delete('payload'));
    }
    await request(store.put(job));
  });
}

export async function deleteVerified(job: Job, payload: Payload) {
  if (job.status !== 'archived' || payload.ids.length !== job.count || payload.hashes.length !== job.count)
    throw new Error('Đợt chưa đủ bằng chứng xóa.');
  const generation = neuralClearGeneration();
  try {
    for (let i = 0; i < job.count; i += 1000) {
      await idbDeleteKeys<Row>('neural', payload.ids.slice(i, i + 1000), async tx => {
        if (generation !== neuralClearGeneration()) throw new Error('Kho vừa được xóa.');
        await checkEpoch(tx, job.epoch);
        const active: Job | undefined = await request(tx.objectStore(STORE).get('active'));
        if (active?.batchId !== job.batchId || active.status !== 'archived') throw new Error('Checkpoint đã đổi.');
      }, (row, j) => rowHash(jsonLine(row)) === payload.hashes[i + j]);
    }
    await checkpoint({ ...job, status: 'deleted' });
  } finally { await invalidateColdCount(); }
}

export function restoreRows(rows: Row[], expectedEpoch: string) {
  return transaction([STORE, 'neural'], 'readwrite', async tx => {
    await checkEpoch(tx, expectedEpoch);
    const store = tx.objectStore('neural');
    let count = await request(store.count()), added = 0;
    for (const row of rows) {
      if (await request(store.getKey(row.id)) !== undefined) continue;
      if (count >= NEURAL_MAX_RECORDS) throw new Error('Kho Neural đã đầy. Có thể tiếp tục khôi phục sau khi xoay.');
      await request(store.add(row));
      count++; added++;
    }
    return added;
  });
}
