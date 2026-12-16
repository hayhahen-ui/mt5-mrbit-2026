import { KV, request, transaction } from './idb';
import type { TdCache } from './tdStore';
import type { TdCandle } from './twelvedata';
import type { Hist } from './priceHistory';
import type { ForexSnap } from './forexJournal';
import { enqueue } from './sync/queue';
import { keys, withQueue, type Row } from './sync/model';

export const MARKET_CHANGED = 'market-kv-changed';
export const MARKET_ERROR = 'market-kv-error';
const notify = (event: string) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(event));
};
const object = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
const jsonBytes = (v: unknown) => v == null ? 0 : new TextEncoder().encode(JSON.stringify(v)).length;
const positive = (x: number) => Number.isFinite(x) && x > 0;
const candle = (b: TdCandle) => b && [b.t, b.o, b.h, b.l, b.c].every(positive)
  && b.l <= Math.min(b.o, b.c) && b.h >= Math.max(b.o, b.c);
const series = (v: any, valid: (x: any) => boolean) => object(v) &&
  Object.values(v).every(a => Array.isArray(a) && a.every(valid));
const points = (v: Record<string, unknown[]>) => Object.values(v).reduce((n, a) => n + a.length, 0);
type Silver = TdCandle & { n: number };
type Edit<T> = { apply: (base: T) => T; outbox?: (next: T) => Row };

// One queue per key. Replay pure edits against the current IDB value inside a
// readwrite transaction, never overwrite another tab with a stale RAM image.
function slot<T>(name: string, empty: T, valid: (v: any) => boolean, count: (v: T) => number,
  publish: (name: string) => void) {
  const legacy = name === 'forex-journal' ? keys.snapshot : 'nexuspilot-' + name + '-v1';
  const marker = ['migrated', name];
  const pending: Edit<T>[] = [];
  let ram: T, loaded = false, migrated = false, error = '';
  let tail = Promise.resolve();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let bytes: number | undefined;

  function checked(value: unknown): T {
    if (!valid(value)) throw new Error('Dữ liệu sai định dạng');
    return value as T;
  }
  function get(): T {
    if (!loaded) throw new Error('Đang nạp ' + name);
    return ram;
  }
  function install(value: T) {
    ram = pending.reduce((v, op) => op.apply(v), value);
    bytes = undefined;
    notify(MARKET_CHANGED);
  }
  async function read(tx: IDBTransaction): Promise<T> {
    const value = await request(tx.objectStore(KV).get(name));
    return value === undefined ? empty : checked(value);
  }

  async function migrate() {
    // The IDB lock covers the marker, import and read-back. No await outside
    // IDB requests inside the transaction. Only remove legacy AFTER commit.
    const raw = () => typeof localStorage === 'undefined' ? null : localStorage.getItem(legacy);
    let fallback: T | undefined;
    try {
      const result = await transaction([KV], 'readwrite', async tx => {
        const store = tx.objectStore(KV);
        const saved = await request(store.get(name));
        if (saved !== undefined) fallback = checked(saved);
        const text = raw();
        if (text === null) return { value: fallback ?? empty, text };
        const original = checked(JSON.parse(text));
        fallback ??= original;
        const verified = await request(store.get(marker));
        if (saved === undefined && !verified) {
          await request(store.put(original, name));
        }
        const copy = checked(await request(store.get(name)));
        if (count(original) !== count(copy) || JSON.stringify(original) !== JSON.stringify(copy))
          throw new Error('Bản sao khác dữ liệu gốc');
        if (raw() !== text) throw new Error('Tab khác vừa sửa dữ liệu gốc');
        if (!verified) await request(store.put(true, marker));
        return { value: copy, text };
      });
      // A second lock serializes cleanup even across tabs/processes. Check the
      // committed copy again before deleting, including after an interrupted boot.
      const value = result.text === null ? result.value : await transaction([KV], 'readwrite', async tx => {
        const copy = await read(tx);
        const latest = raw();
        if (latest === null) return copy;
        if (latest !== result.text || JSON.stringify(copy) !== JSON.stringify(result.value))
          throw new Error('Dữ liệu đã thay đổi trước khi dọn khóa cũ');
        localStorage.removeItem(legacy);
        return copy;
      });
      migrated = true;
      install(value);
    } catch (e) {
      if (!loaded) {
        try {
          const text = raw();
          ram = fallback ?? (text === null ? empty : checked(JSON.parse(text)));
        } catch { ram = fallback ?? empty; }
      }
      throw e;
    }
  }

  // Also used by D1 projection. Publish only on commit, never on a rolled-back cursor.
  async function write(tx: IDBTransaction, value: T, consumed = 0) {
    const store = tx.objectStore(KV);
    if (value === empty) await request(store.delete(name));
    else await request(store.put(checked(value), name));
    tx.addEventListener('complete', () => {
      pending.splice(0, consumed);
      install(value);
      publish(name);
    });
  }
  function flush(refresh = false) {
    const work = tail.then(async () => {
      if (!migrated) await migrate();
      else if (refresh && !pending.length) install(await transaction([KV], 'readonly', read));
      if (pending.length) {
        const batch = pending.slice();
        const stores = batch.some(op => op.outbox) ? withQueue([KV]) : [KV];
        await transaction(stores, 'readwrite', async tx => {
          let value: T = await read(tx);
          for (const op of batch) {
            const next = op.apply(value);
            if (op.outbox && next !== value) await enqueue(tx, op.outbox(next));
            value = next;
          }
          await write(tx, value, batch.length);
        });
      }
      clearTimeout(retry);
      retry = undefined;
      if (error) { error = ''; notify(MARKET_ERROR); }
    });
    tail = work.catch(e => {
      error = name + ' · ' + (e instanceof Error ? e.message : String(e));
      notify(MARKET_ERROR);
      if (!retry && typeof window !== 'undefined' && typeof document !== 'undefined') {
        retry = setTimeout(() => { retry = undefined; void flush(true); }, 15_000);
      }
    });
    return work;
  }
  function change(apply: Edit<T>['apply'], outbox?: (next: T) => Row): T {
    const before = get();
    const next = apply(before);
    if (next !== before) {
      ram = next;
      bytes = undefined;
      pending.push({ apply, outbox });
      notify(MARKET_CHANGED);
      void flush();
    }
    return ram;
  }
  return {
    name, get, change, read, write, flush,
    ready() { loaded = true; },
    get error() { return error; },
    get size() { return bytes ??= jsonBytes(get()); },
    async stats(tx: IDBTransaction) {
      const value = await read(tx);
      return { name, count: count(value), bytes: value === empty ? 0 : jsonBytes(value) };
    },
    clear(tx: IDBTransaction) { return write(tx, empty); },
  };
}

export function createMarketKv() {
  let channel: BroadcastChannel | undefined;
  const publish = (name: string) => channel?.postMessage(name);
  const td = slot<TdCache | null>('td-candles', null, v => object(v) && series(v.candles, candle)
    && (v.at === undefined || Number.isFinite(v.at)) && (v.utcAsOf === undefined ||
      (object(v.utcAsOf) && Object.values(v.utcAsOf).every(Number.isFinite))), v => v ? points(v.candles) : 0, publish);
  const silver = slot<Silver[]>('xag-bars', [], v => Array.isArray(v) &&
    v.every(b => candle(b) && Number.isInteger(b.n) && b.n > 0), v => v.length, publish);
  const journal = slot<ForexSnap[]>('forex-journal', [], v => Array.isArray(v) &&
    v.every(s => object(s) && positive(s.at) && (s.backupId == null || typeof s.backupId === 'string')
      && object(s.prices) && object(s.heat) && object(s.sentiment) && Array.isArray(s.newsTop)
      && (s.newsHigh === undefined || Number.isFinite(s.newsHigh))), v => v.length, publish);
  const prices = slot<Hist>('pricehist', {}, v => series(v, p => p && positive(p.t) && positive(p.p)), points, publish);
  const all = [td, silver, journal, prices];
  let boot: Promise<void> | undefined;
  // A failed load has installed its legacy fallback and scheduled retry.
  // Open all synchronous getters together, after the slowest store settles.
  const hydrate = () => boot ??= Promise.allSettled(all.map(s => s.flush())).then(() => {
    all.forEach(s => s.ready());
  });
  function listen() {
    const refresh = () => all.forEach(s => { void s.flush(true); });
    try {
      channel = new BroadcastChannel('nexuspilot-market-kv');
      channel.onmessage = e => { void all.find(s => s.name === e.data)?.flush(true); };
    } catch { /* BroadcastChannel unavailable, refresh on focus. */ }
    window.addEventListener('focus', refresh);
    return () => {
      channel?.close();
      channel = undefined;
      window.removeEventListener('focus', refresh);
    };
  }
  return {
    td, silver, journal, prices, hydrate, listen,
    errors: () => all.map(s => s.error).filter(Boolean).join(' · '),
    retry: () => all.forEach(s => { if (s.error) void s.flush(true); }),
    stats: () => transaction([KV], 'readonly', tx => Promise.all(all.map(s => s.stats(tx)))),
    async clear() {
      await hydrate();
      await Promise.all(all.map(s => s.flush()));
      await transaction([KV], 'readwrite', tx => Promise.all(all.map(s => s.clear(tx))));
    },
  };
}

export const marketKv = createMarketKv();
