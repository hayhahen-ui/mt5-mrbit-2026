import { checkEntry, makePack, MAX_ROWS, unpack, type Entry } from './pack';
import { CHANGED, config, FAILED, QUEUED, type Winner } from './model';
import { applyPage, candidates, markSuccess, meta, nextBatch, prepare, progress, setCacheLimit, stagePage, startMigration, trimCache } from './store';

type Status = Awaited<ReturnType<typeof progress>> & {
  busy: boolean; offline: boolean; error: string; unlocked: boolean;
};
let status: Status = { busy: false, limitNeural: false, nearLimit: false, pending: 0, pack: undefined, archivePending: 0, last: 0, offline: false, error: '',
  migrating: false, migrated: false, scanned: 0, unlocked: !!config.key };
const subscribers = new Set<() => void>();
export function subscribe(fn: () => void) { subscribers.add(fn); return () => { subscribers.delete(fn); }; }
export const getStatus = () => status;
function update(change: Partial<Status>) {
  status = { ...status, ...change };
  subscribers.forEach(fn => fn());
}

const reasons: Record<string, string> = {
  D1_QUOTA: 'Hết hạn mức D1 hoặc bị giới hạn tốc độ. Giữ hàng đợi.',
  R2_QUOTA: 'Hết hạn mức R2 hoặc bị giới hạn tốc độ. Giữ hàng đợi.',
  D1_ERROR: 'Lỗi D1. Kiểm tra migration và log Worker.',
  R2_ERROR: 'Lỗi R2. Kiểm tra bucket và log Worker.',
  CONFIG: 'Worker thiếu cấu hình khóa.',
  PULL_FIRST: 'Máy khác đang ghi gói. Sẽ tải lại manifest.',
  BAD_ROW: 'Bản ghi trong gói không hợp lệ. Giữ hàng đợi.',
};

class SyncError extends Error {
  constructor(status: number, readonly code: string) {
    const detail = reasons[code] ?? (status === 401 ? 'Kiểm tra khóa.' : status === 429
      ? 'Giới hạn tốc độ hoặc quota. Giữ hàng đợi.' : 'Giữ hàng đợi.');
    super('Đồng bộ HTTP ' + status + ' · ' + detail);
  }
}

async function call(path: string, body?: string | ArrayBuffer, binary = false) {
  if (!/^https:\/\/[^/?#@\s]+$/.test(config.url) &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(config.url)) throw new Error('Kiểm tra VITE_SYNC_URL.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(config.url + '/v1/' + path, {
      method: body ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', signal: controller.signal,
      headers: { 'X-Sync-Key': config.key,
        ...(body && { 'Content-Type': typeof body === 'string' ? 'application/json' : 'application/gzip' }) }, body,
    });
    if (!response.ok) {
      if (response.status === 401) { config.key = ''; update({ unlocked: false }); }
      const details = await response.json().catch(() => null);
      throw new SyncError(response.status, details?.code);
    }
    if (binary) return await response.arrayBuffer();
    const data = await response.json();
    if (!Array.isArray(data?.rows)) throw new Error('Phản hồi đồng bộ không hợp lệ.');
    return data;
  } finally { clearTimeout(timer); }
}

async function download(entry: Entry): Promise<ArrayBuffer> {
  checkEntry(entry);
  return call('packs?id=' + entry.id, undefined, true);
}

async function pullPacks() {
  let after = (await meta<Entry>('lastPack'))?.rev ?? 0;
  for (;;) {
    const { rows, next, more } = await call('manifest?after=' + after);
    if (next !== after + rows.length || typeof more !== 'boolean' || (more && !rows.length))
      throw new Error('Sai mốc manifest R2.');
    for (const entry of rows as Entry[]) {
      checkEntry(entry);
      if (entry.rev !== after + 1) throw new Error('Sai thứ tự gói R2.');
      if (status.nearLimit && status.limitNeural) await trimCache(download);
      const bytes = await download(entry);
      const winners = await unpack(bytes, entry);
      await applyPage(winners, undefined, entry);
      after = entry.rev;
      update(await progress());
    }
    if (!more) return after;
  }
}

async function pushPacks(force: boolean) {
  for (;;) {
    const { after, rows } = await candidates(force);
    if (!rows.length) return;
    const pack = await makePack(rows);
    try {
      const reply = await call('packs?after=' + after + '&id=' + pack.id, pack.body);
      const entry: Entry = reply.rows[0];
      checkEntry(entry);
      if (reply.rows.length !== 1 || entry.id !== pack.id || entry.count !== pack.count || entry.rev !== after + 1)
        throw new Error('Máy chủ chưa xác nhận đúng gói R2.');
      // No ACK-only deletion. Read the published manifest and verify the object first.
      if (await pullPacks() < entry.rev) throw new Error('Máy chủ chưa công bố gói R2.');
    } catch (e) {
      if (e instanceof SyncError && e.code === 'PULL_FIRST' && await pullPacks() > after) continue;
      throw e;
    }
  }
}

async function pull() {
  let after = (await meta<number>('cursor')) ?? 0;
  for (;;) {
    const { rows, next, more } = await call('changes?after=' + after);
    let high = after;
    for (const row of rows as Winner[]) {
      if (!Number.isSafeInteger(row?.rev) || row.rev <= high) throw new Error('Sai thứ tự dữ liệu.');
      high = row.rev;
    }
    if (next !== high || typeof more !== 'boolean' || (more && !rows.length))
      throw new Error('Sai mốc đồng bộ.');
    if (rows.length) await applyPage(rows, next);
    if (!more) return;
    after = next;
  }
}

// Manual sync flushes the tail too. Background polls never flush a partial fresh pack.
export async function syncOnce(force = true) {
  await prepare();
  update(await progress());
  if (!config.key || navigator.onLine === false) return;
  await pull();
  let pushed = false, checked = false;
  for (;;) {
    const batch = await nextBatch();
    if (batch.length) {
      const { rows } = await call(batch[0].kind, JSON.stringify({ rows: batch }));
      if (rows.length !== batch.length || batch.some(b => !rows.some((r: Winner) =>
        r?.kind === b.kind && r.id === b.id && r.updated_at >= b.updated_at))) {
        throw new Error('Máy chủ chưa xác nhận đủ lô. Giữ hàng đợi.');
      }
      await applyPage(rows);
      pushed = true;
    } else {
      if (!checked) { await pullPacks(); checked = true; }
      await pushPacks(force || status.migrating);
      if (!await stagePage()) break;
    }
    update(await progress());
  }
  if (pushed) await pull();
  if (status.nearLimit && status.limitNeural) await trimCache(download);
  await markSuccess();
  update(await progress());
}

let running: Promise<void> | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
const storageError = 'Không ghi được kho đồng bộ. Kiểm tra dung lượng và quyền lưu.';
const storageFailure = () => update({ error: storageError });
function schedule(ms: number) {
  if (retry !== undefined) clearTimeout(retry);
  retry = setTimeout(() => { retry = undefined; void run(); }, ms);
}
export function run(migrate = false, force = false): Promise<void> {
  if (!config.url) return Promise.resolve();
  if (running) return running;
  update({ busy: true, error: '', offline: navigator.onLine === false, unlocked: !!config.key });
  const work = async () => {
    if (migrate) await startMigration();
    await syncOnce(force || migrate);
    failures = 0;
  };
  running = (async () => {
    if (navigator.locks) await navigator.locks.request('mrbit-cockpit-d1', work);
    else await work();
  })()
    .catch((e: unknown) => {
      failures++;
      update({ error: e instanceof DOMException && e.name === 'AbortError' ? 'Worker quá hạn phản hồi. Sẽ thử lại.' :
        e instanceof DOMException ? storageError :
        e instanceof Error && e.message.startsWith('Đồng bộ HTTP') ? e.message :
        e instanceof TypeError ? 'Không kết nối được Worker. Kiểm tra mạng và CORS.' :
        e instanceof Error && /^(URL |Kho |Sai |Kiểm tra |Máy chủ |Cache |Phản hồi )/.test(e.message)
          ? e.message : 'Đồng bộ chưa hoàn tất. Giữ hàng đợi để thử lại.' });
    }).finally(async () => {
      try { update(await progress()); } catch { storageFailure(); }
      running = null;
      update({ busy: false, offline: navigator.onLine === false });
      if (subscribers.size && !status.offline && config.key) {
        if (failures) schedule(Math.min(300000, 5000 * 2 ** Math.min(failures - 1, 6)));
        else if (status.pending > status.archivePending) schedule(1500);
      }
    });
  return running;
}

export async function changeCacheLimit(enabled: boolean) {
  try {
    await setCacheLimit(enabled);
    update(await progress());
    await run();
  } catch { storageFailure(); }
}

export function unlock(key: string) {
  config.key = key.trim();
  return run();
}

export function connect() {
  if (!config.url) return;
  // A sibling tab may advance the shared cursor. Notify its mounted readers, too.
  const peer = typeof BroadcastChannel === 'function' ? new BroadcastChannel('cockpit-d1') : null;
  const publish = (e: Event) => {
    if (e instanceof CustomEvent && e.detail?.local) peer?.postMessage(e.detail.kinds);
  };
  if (peer) peer.onmessage = ({ data }) => {
    if (!Array.isArray(data)) return;
    window.dispatchEvent(new CustomEvent(CHANGED, { detail: { kinds: data } }));
    void progress().then(update).catch(storageFailure);
  };
  window.addEventListener(CHANGED, publish);
  const refresh = () => { if (!document.hidden) void run(); };
  const online = () => { void run(false, true); };
  const offline = () => update({ offline: true });
  const queued = () => {
    void progress().then(p => {
      update(p);
      if (!running && retry === undefined && config.key && !status.offline &&
          (p.pending > p.archivePending || p.archivePending >= MAX_ROWS)) schedule(1500);
    }).catch(storageFailure);
  };
  window.addEventListener(QUEUED, queued);
  window.addEventListener(FAILED, storageFailure);
  window.addEventListener('online', online);
  window.addEventListener('offline', offline);
  document.addEventListener('visibilitychange', refresh);
  const poll = setInterval(() => { if (retry === undefined && config.key && (!document.hidden || status.pending)) void run(); }, 60000);
  void run();
  return () => {
    peer?.close();
    window.removeEventListener(CHANGED, publish);
    window.removeEventListener(QUEUED, queued);
    window.removeEventListener(FAILED, storageFailure);
    window.removeEventListener('online', online);
    window.removeEventListener('offline', offline);
    document.removeEventListener('visibilitychange', refresh);
    clearInterval(poll);
    clearTimeout(retry);
    retry = undefined;
  };
}
