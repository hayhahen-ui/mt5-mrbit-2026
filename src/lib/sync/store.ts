import { archived, MAX_ROWS, PACK_MS, unpack, type Entry } from './pack';
import { marketKv } from '../marketKv';
import { KV, request, SHADOW_STORE, transaction } from '../idb';
import { invalidateColdCount, NEURAL_MAX_RECORDS, NEURAL_WARN_RECORDS } from '../neural/repository';
import { KEEP_LOCAL_SNAPS, MAX_SNAPS } from '../forexJournal';
import { enqueue, recoverWrites } from './queue';
import {
  CHANGED, checkWinner, config, historical, item, keys, LEGACY, META, OUT, single,
  singles, STATE, WRITES, type Row, type Single, type Winner,
} from './model';

const cold = { m5: SHADOW_STORE, kaizen: 'kaizen', neural: 'neural' };
// v5 keyPath is [kind, id]. The three archive kinds sort before paper/settings/snapshot.
const archiveRange = () => IDBKeyRange.upperBound(['paper'], true);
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
  await marketKv.hydrate();
  await marketKv.journal.flush();
  await recoverWrites();
  await transaction([META, LEGACY, KV], 'readwrite', async tx => {
    const m = tx.objectStore(META), backup = tx.objectStore(LEGACY);
    const bound = await request(m.get('url'));
    if (bound && bound !== config.url) throw new Error('URL đồng bộ đã đổi. Kiểm tra kho trước khi chuyển.');
    if (bound) return;
    for (const kind of ['snapshot','kaizen','neural','paper'] as const) {
      const original = kind === 'snapshot' ? await marketKv.journal.read(tx)
        : list(kind === 'paper' ? keys.ledger : keys[kind]);
      for (const data of original)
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
  return transaction([META, OUT, 'neural'], 'readonly', async tx => {
    const m = tx.objectStore(META);
    const job: Job | undefined = await request(m.get('job'));
    const last = await request(m.get('last')) ?? 0;
    const pack: Entry | undefined = await request(m.get('lastPack'));
    return { last, pack, limitNeural: !!await request(m.get('limitNeural')),
      nearLimit: await request(tx.objectStore('neural').count()) >= NEURAL_WARN_RECORDS,
      pending: await request(tx.objectStore(OUT).count()),
      archivePending: await request(tx.objectStore(OUT).count(archiveRange())),
      migrating: !!job && !job.done, migrated: !!job?.done, scanned: job?.scanned ?? 0 };
  });
}

// Read the base in the SAME transaction as the candidates. Even without Web Locks,
// a competing tab cannot advance the manifest and leave a stale snapshot with a fresh base.
export async function candidates(force: boolean) {
  return transaction([META, OUT], 'readonly', async tx => {
    const current: Entry | undefined = await request(tx.objectStore(META).get('lastPack'));
    const rows: (Row & { queuedAt?: number })[] =
      await request(tx.objectStore(OUT).getAll(archiveRange(), MAX_ROWS + 1));
    const due = rows.some(row => !row.queuedAt || row.queuedAt + PACK_MS <= Date.now());
    return { after: current?.rev ?? 0, rows: force || due || rows.length >= MAX_ROWS ? rows : [] };
  });
}

export async function nextBatch(): Promise<Row[]> {
  const rows: Row[] = await transaction([OUT], 'readonly', tx => request(tx.objectStore(OUT).getAll(IDBKeyRange.lowerBound(['paper']), 32)));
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
async function project(tx: IDBTransaction, rows: Winner[]) {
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
    const current = kind === 'snapshot' ? await marketKv.journal.read(tx) : list(key);
    const byId = new Map(current.map(r => [item(kind, r).id, r]));
    for (const row of incoming) byId.set(row.id, row.data);
    const ranked = Array.from(byId.values(), data => historical(kind, data))
      .sort((a, b) => a.updated_at - b.updated_at || a.id.localeCompare(b.id));
    const limit = kind === 'neural' ? 200 : kind === 'kaizen' ? 300 :
      kind === 'snapshot' ? MAX_SNAPS : ranked.length;
    // Preserve all snapshots in IDB. Leave room for new ones in the hot window.
    const keep = kind === 'snapshot' && ranked.length >= limit ? KEEP_LOCAL_SNAPS : limit;
    const windowRows = ranked.slice(-keep).map(r => r.data);
    if (kind === 'snapshot') await marketKv.journal.write(tx, windowRows);
    else localStorage.setItem(key, JSON.stringify(windowRows));
  }
}

// The cursor, acknowledged versions and native cache share one transaction.
// An ACK racing a newer local edit never deletes the new outbox entry.
export async function applyPage(rows: Winner[], next?: number, entry?: Entry) {
  rows.forEach(checkWinner);
  const updated: Winner[] = [];
  const stores = [...sources, META, ...WRITES];
  if (rows.some(row => row.kind === 'snapshot')) {
    await marketKv.hydrate();
    await marketKv.journal.flush();
    stores.push(KV);
  }
  await transaction(stores, 'readwrite', async tx => {
    const state = tx.objectStore(STATE), out = tx.objectStore(OUT), m = tx.objectStore(META);
    if (entry) {
      const current: Entry | undefined = await request(m.get('lastPack'));
      const high = current?.rev ?? 0;
      if (entry.rev <= high) return;
      if (entry.rev !== high + 1) throw new Error('Sai mốc manifest R2.');
    }
    const legacy = tx.objectStore(LEGACY);
    let neuralCount: number | undefined;
    for (const row of rows) {
      const { kind, id, updated_at, rev, data } = row, key = [kind, id];
      const prev = await request(state.get(key));
      const pending: Row | undefined = await request(out.get(key));
      if (pending && pending.updated_at > updated_at) continue;
      // D1 and R2 revisions are separate sequences. Only time is comparable.
      // Equal timestamps keep the first published value, as in the old SQL UPSERT.
      if (!pending && prev && (archived(kind) ? prev.updated_at >= updated_at : prev.rev >= rev)) continue;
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
        await request(state.put({ kind, id, updated_at, rev, pack: entry?.id }));
      } else await request(state.put(row));
      if (pending) await request(out.delete(key));
      updated.push(row);
    }
    if (entry) {
      await request(m.put(entry, 'lastPack'));
      if (updated.some(row => row.kind === 'neural')) await request(m.put(entry, ['cacheNeural', entry.rev]));
    }
    if (next !== undefined) await request(m.put(Math.max(next, await request(m.get('cursor')) ?? 0), 'cursor'));
    // Quota/read errors abort the transaction so this page can be replayed.
    await project(tx, updated);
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

// Opt-in only. The archive is immutable, but the local copy may have changed.
// Read and hash the R2 object again before touching any cached data.
export async function setCacheLimit(enabled: boolean) {
  await transaction([META], 'readwrite', tx => request(tx.objectStore(META).put(enabled, 'limitNeural')));
}

export async function trimVerified(entry: Entry, bytes: ArrayBuffer) {
  const rows = await unpack(bytes, entry);
  const removed = await transaction([META, 'neural', OUT, STATE], 'readwrite', async tx => {
    const m = tx.objectStore(META), store = tx.objectStore('neural');
    const marker = ['cacheNeural', entry.rev];
    if (!await request(m.get('limitNeural')) || (await request(m.get(marker)))?.id !== entry.id) return 0;
    const hot = new Set(list(keys.neural).map(r => item('neural', r).id));
    let count = 0;
    for (const row of rows) {
      if (row.kind !== 'neural' || hot.has(row.id)) continue;
      const key = ['neural', row.id];
      const state = await request(tx.objectStore(STATE).get(key));
      if (state?.pack !== entry.id || state.updated_at !== row.updated_at ||
          await request(tx.objectStore(OUT).getKey(key))) continue;
      const cached = await request(store.get(row.id));
      if (!cached || JSON.stringify(cached) !== JSON.stringify(row.data)) continue;
      await request(store.delete(row.id));
      count++;
    }
    await request(m.delete(marker));
    return count;
  });
  if (removed) await invalidateColdCount();
  return removed;
}

export async function trimCache(download: (entry: Entry) => Promise<ArrayBuffer>) {
  for (;;) {
    const entry: Entry | undefined = await transaction([META, 'neural'], 'readonly', async tx => {
      const m = tx.objectStore(META);
      if (!await request(m.get('limitNeural')) || await request(tx.objectStore('neural').count()) < NEURAL_WARN_RECORDS) return;
      const range = IDBKeyRange.bound(['cacheNeural', 0], ['cacheNeural', Number.MAX_SAFE_INTEGER]);
      return (await request(m.getAll(range, 1)))[0];
    });
    if (!entry) return;
    await trimVerified(entry, await download(entry));
  }
}
