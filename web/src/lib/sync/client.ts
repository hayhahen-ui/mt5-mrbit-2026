import { CHANGED, config, FAILED, QUEUED, type Winner } from './model';
import { applyPage, markSuccess, meta, nextBatch, prepare, progress, stagePage, startMigration } from './store';

type Status = Awaited<ReturnType<typeof progress>> & {
  busy: boolean; offline: boolean; error: string; unlocked: boolean;
};
let status: Status = { busy: false, pending: 0, last: 0, offline: false, error: '',
  migrating: false, migrated: false, scanned: 0, unlocked: !!config.key };
const subscribers = new Set<() => void>();
export function subscribe(fn: () => void) { subscribers.add(fn); return () => { subscribers.delete(fn); }; }
export const getStatus = () => status;
function update(change: Partial<Status>) {
  status = { ...status, ...change };
  subscribers.forEach(fn => fn());
}

async function call(path: string, body?: string) {
  if (!/^https:\/\/[^/?#@\s]+$/.test(config.url) &&
      !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(config.url)) throw new Error('Kiểm tra VITE_SYNC_URL.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(config.url + '/v1/' + path, {
      method: body ? 'POST' : 'GET', credentials: 'omit', redirect: 'error', signal: controller.signal,
      headers: { 'X-Sync-Key': config.key, ...(body && { 'Content-Type': 'application/json' }) }, body,
    });
    if (!response.ok) {
      if (response.status === 401) { config.key = ''; update({ unlocked: false }); }
      throw new Error('Đồng bộ HTTP ' + response.status + (response.status === 401 ? ' · Kiểm tra khóa.' : ''));
    }
    const data = await response.json();
    if (!Array.isArray(data?.rows)) throw new Error('Phản hồi đồng bộ không hợp lệ.');
    return data;
  } finally { clearTimeout(timer); }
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

export async function syncOnce() {
  await prepare();
  update(await progress());
  if (!config.key || navigator.onLine === false) return;
  await pull();
  let pushed = false;
  for (;;) {
    const batch = await nextBatch();
    if (!batch.length) {
      if (!await stagePage()) break;
    } else {
      const { rows } = await call(batch[0].kind, JSON.stringify({ rows: batch }));
      if (rows.length !== batch.length || batch.some(b => !rows.some((r: Winner) =>
        r?.kind === b.kind && r.id === b.id && r.updated_at >= b.updated_at))) {
        throw new Error('Máy chủ chưa xác nhận đủ lô. Giữ hàng đợi.');
      }
      await applyPage(rows);
      pushed = true;
    }
    update(await progress());
  }
  if (pushed) await pull();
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
export function run(migrate = false): Promise<void> {
  if (!config.url) return Promise.resolve();
  if (running) return running;
  update({ busy: true, error: '', offline: navigator.onLine === false, unlocked: !!config.key });
  const work = async () => {
    if (migrate) await startMigration();
    await syncOnce();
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
      if (subscribers.size && !status.offline && config.key && (failures || status.pending))
        schedule(failures ? Math.min(300000, 5000 * 2 ** Math.min(failures - 1, 6)) : 1500);
    });
  return running;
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
  const online = () => { void run(); };
  const offline = () => update({ offline: true });
  const queued = () => {
    if (!running && retry === undefined) schedule(1500);
    if (!running) void progress().then(update).catch(storageFailure);
  };
  window.addEventListener(QUEUED, queued);
  window.addEventListener(FAILED, storageFailure);
  window.addEventListener('online', online);
  window.addEventListener('offline', offline);
  document.addEventListener('visibilitychange', refresh);
  const poll = setInterval(() => { if (retry === undefined && config.key) refresh(); }, 60000);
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
