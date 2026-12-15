import { request, SHADOW_STORE, transaction } from '../idb';
import { invalidateColdCount, NEURAL_MAX_RECORDS } from '../neural/repository';
import { KEEP_LOCAL_SNAPS, MAX_SNAPS } from '../forexJournal';
import { enqueue, recoverWrites } from './queue';
import {
  CHANGED, checkWinner, config, historical, item, keys, LEGACY, META, OUT, single,
  singles, STATE, WRITES, type Row, type Single, type Winner,
} from './model';

const cold = { m5: SHADOW_STORE, kaizen: 'kaizen', neural: 'neural' };
const sources = [LEGACY, ...Object.values(cold)];
type Job = { index: number; after?: IDBValidKey; scanned: number; done?: boolean };
export const meta = <T,>(key: string): Promise<T | undefined> =>
  transaction([META], 'readonly', tx => request(tx.objectStore(META).get(key)));

function list(key: string): any[] {
  const entries = JSON.parse(localStorage.getItem(key) ?? '[]');
  if (!Array.isArray(entries)) throw new Error('Cache cục bộ sai định dạng. Đã dừng đồng bộ.');
  return entries;
}

// Save the original hot data locally *before* any remote winner can replace it.
// This does not grant permission to upload historical records.
export async function prepare() {
  await recoverWrites();
  await transaction([META, LEGACY], 'readwrite', async tx => {
    const m = tx.objectStore(META), backup = tx.objectStore(LEGACY);
    const bound = await request(m.get('url'));
    if (bound && bound !== config.url) throw new Error('URL đồng bộ đã đổi. Kiểm tra kho trước khi chuyển.');
    if (bound) return;
    for (const kind of ['snapshot','kaizen','neural','paper'] as const) {
      for (const data of list(kind === 'paper' ? keys.ledger : keys[kind]))
        await request(backup.put(historical(kind, data)));
    }
    for (const id of singles) {
      const value = localStorage.getItem(keys[id]);
      if (value !== null) await request(backup.put(single(id,
        id === 'fees' || id === 'mode' ? value : JSON.parse(value), 1)));
    }
    await request(m.put(config.url, 'url'));
  });
}

export async function startMigration() {
  await transaction([META], 'readwrite', async tx => {
    const m = tx.objectStore(META);
    if (!await request(m.get('job'))) await request(m.put({ index: 0, scanned: 0 }, 'job'));
  });
}

// Produce one bounded page only when the previous page has drained. Both checkpoint
// and queue commit together. A refresh, 429 or offline event cannot lose the page.
export async function stagePage(): Promise<boolean> {
  return transaction([...sources, META, ...WRITES], 'readwrite', async tx => {
    const m = tx.objectStore(META);
    const job: Job | undefined = await request(m.get('job'));
    if (!job || job.done) return false;
    const name = sources[job.index];
    if (!name) {
      if (await request(tx.objectStore(OUT).count())) return true;
      await request(m.put({ ...job, done: true }, 'job'));
      return false;
    }
    const store = tx.objectStore(name);
    const range = job.after === undefined ? undefined : IDBKeyRange.lowerBound(job.after, true);
    const rows = await request(store.getAll(range, 96));
    const ids = await request(store.getAllKeys(range, 96));
    for (const value of rows) {
      const row = name === LEGACY ? value : historical(name === SHADOW_STORE ? 'm5' :
        name === 'neural' ? 'neural' : 'kaizen', value);
      // A cold row already tracked in STATE came from D1 or a normal local write.
      if (name !== LEGACY && await request(tx.objectStore(STATE).getKey([row.kind, row.id]))) continue;
      await enqueue(tx, row, true);
    }
    job.scanned += rows.length;
    if (rows.length === 96) job.after = ids[ids.length - 1];
    else { job.index++; delete job.after; }
    await request(m.put(job, 'job'));
    return true;
  });
}

export async function progress() {
  return transaction([META, OUT], 'readonly', async tx => {
    const m = tx.objectStore(META);
    const job: Job | undefined = await request(m.get('job'));
    const last = await request(m.get('last')) ?? 0;
    return { last, pending: await request(tx.objectStore(OUT).count()),
      migrating: !!job && !job.done, migrated: !!job?.done, scanned: job?.scanned ?? 0 };
  });
}

export async function nextBatch(): Promise<Row[]> {
  const rows: Row[] = await transaction([OUT], 'readonly', tx => request(tx.objectStore(OUT).getAll(undefined, 32)));
  const result: Row[] = [];
  let bytes = 0;
  for (const row of rows) {
    bytes += new TextEncoder().encode(JSON.stringify(row)).length + 1;
    if (row.kind !== rows[0].kind || (bytes > 250 * 1024 && result.length)) break;
    result.push(row);
  }
  return result;
}

// Project the winners back into the legacy synchronous readers without calling their writers.
function project(rows: Winner[]) {
  for (const row of rows) {
    if (row.kind === 'settings' || (row.kind === 'paper' && row.id === 'capital')) {
      const id = row.id as Single;
      localStorage.setItem(keys[id], id === 'fees' || id === 'mode' ? row.data.value : JSON.stringify(row.data));
    }
  }
  for (const kind of ['snapshot','kaizen','neural','paper'] as const) {
    const incoming = rows.filter(r => r.kind === kind && !(kind === 'paper' && r.id === 'capital'));
    if (!incoming.length) continue;
    const key = kind === 'paper' ? keys.ledger : keys[kind];
    const byId = new Map(list(key).map(r => [item(kind, r).id, r]));
    for (const row of incoming) byId.set(row.id, row.data);
    const ranked = Array.from(byId.values(), data => historical(kind, data))
      .sort((a, b) => a.updated_at - b.updated_at || a.id.localeCompare(b.id));
    const limit = kind === 'neural' ? 200 : kind === 'kaizen' ? 300 :
      kind === 'snapshot' ? MAX_SNAPS : ranked.length;
    // Preserve all snapshots in IDB. Leave room for new ones in the localStorage window.
    const keep = kind === 'snapshot' && ranked.length >= limit ? KEEP_LOCAL_SNAPS : limit;
    localStorage.setItem(key, JSON.stringify(ranked.slice(-keep).map(r => r.data)));
  }
}

// The cursor, acknowledged versions and native cache share one transaction.
// An ACK racing a newer local edit never deletes the new outbox entry.
export async function applyPage(rows: Winner[], next?: number) {
  rows.forEach(checkWinner);
  const updated: Winner[] = [];
  await transaction([...sources, META, ...WRITES], 'readwrite', async tx => {
    const state = tx.objectStore(STATE), out = tx.objectStore(OUT), m = tx.objectStore(META);
    const legacy = tx.objectStore(LEGACY);
    let neuralCount: number | undefined;
    for (const row of rows) {
      const { kind, id, updated_at, rev, data } = row, key = [kind, id];
      const prev = await request(state.get(key));
      const pending: Row | undefined = await request(out.get(key));
      if (pending && pending.updated_at > updated_at) continue;
      if (!pending && prev?.rev >= rev) continue;
      if (kind === 'm5' || kind === 'neural' || kind === 'kaizen') {
        const store = tx.objectStore(cold[kind]);
        const old = await request(store.get(kind === 'm5' ? [data.candleT, data.symbol] : id));
        if (!prev && old) {
          const original = historical(kind, old);
          const saved = await request(legacy.get(key));
          if (!saved || saved.updated_at < original.updated_at) await request(legacy.put(original));
        }
        if (kind === 'neural' && !old) {
          neuralCount ??= await request(store.count());
          if (neuralCount++ >= NEURAL_MAX_RECORDS) throw new Error('Kho Neural đầy. Hãy xoay kho đã sao lưu.');
        }
        await request(store.put(data));
        await request(state.put({ kind, id, updated_at, rev }));
      } else await request(state.put(row));
      if (pending) await request(out.delete(key));
      updated.push(row);
    }
    if (next !== undefined) await request(m.put(Math.max(next, await request(m.get('cursor')) ?? 0), 'cursor'));
    // Quota/read errors abort the transaction so this page can be replayed.
    project(updated);
  });
  if (updated.some(r => r.kind === 'neural')) await invalidateColdCount();
  if (updated.length && typeof window !== 'undefined') {
    const kinds = Array.from(new Set(updated.map(r => r.kind)));
    window.dispatchEvent(new CustomEvent(CHANGED, { detail: { local: true, kinds } }));
    if (kinds.includes('settings')) window.dispatchEvent(new Event('fee-preset-changed'));
  }
}

export async function markSuccess() {
  await transaction([OUT, META], 'readwrite', async tx => {
    if (!await request(tx.objectStore(OUT).count())) await request(tx.objectStore(META).put(Date.now(), 'last'));
  });
}
