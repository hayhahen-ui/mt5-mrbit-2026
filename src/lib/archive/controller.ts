import { config as sync } from '../sync/model';
import { idbCount } from '../idb';
import type { packKaizen, Protection } from '../kaizenArchive';
import { getDeviceId } from '../groupSync';
import { invalidateColdCount } from '../neural/repository';
import { bearer, changed, config, folderReady, saveConfig, setConfirmedFolder } from './auth';
import { catalog, DriveError, newFileId, publishManifest, resolveFolder, resumable, verifiedFile } from './drive';
import { batchSize, mergeManifest, readSummary, SUMMARY_KEY } from './model';
import type { Job, pack, Payload, Row, Summary } from './model';
import { archivedRows } from './restore';
import { archiveGet, checkpoint, deleteVerified, epoch, restoreRows } from './store';

export const activity = { busy: false, error: '', quota: false, message: '' };
const lockName = 'nexuspilot-neural-archive';
async function locked(action: () => Promise<void>, auto = false) {
  if (activity.busy) return;
  if (auto && activity.error) return;
  activity.busy = true;
  try {
    if (!navigator.locks) throw new Error('Trình duyệt thiếu Web Locks. Dừng xoay kho.');
    await navigator.locks.request(lockName, { ifAvailable: true }, async lock => {
      if (!lock) {
        if (auto) return;
        throw new Error('Tab khác đang xoay kho Neural.');
      }
      activity.error = ''; activity.quota = false; changed();
      bearer();
      await action();
    });
  } catch (e) {
    activity.error = e instanceof Error ? e.message : String(e);
    activity.quota = e instanceof DriveError && e.reason === 'storageQuotaExceeded';
  } finally { activity.busy = false; changed(); }
}
function inWorker(limit: number): ReturnType<typeof pack>;
function inWorker(refs: Protection): ReturnType<typeof packKaizen>;
function inWorker(input: number | Protection): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pack.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = e => { worker.terminate(); e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.result); };
    worker.onerror = e => { worker.terminate(); reject(new Error(e.message)); };
    worker.postMessage(typeof input === 'number'
      ? { dataset: 'neural', limit: input } : { dataset: 'kaizen', refs: input });
  });
}

export const packKaizenInWorker: typeof packKaizen = refs => inWorker(refs);

export const currentJob = () => archiveGet<Job>('active');
export function freeze(manual: boolean) {
  if (sync.url && !manual) return Promise.resolve(); // R2 active: Drive is manual cold backup only.
  return locked(async () => {
    const active = await currentJob();
    if (active && active.status !== 'deleted') { activity.message = 'Có đợt đang chờ. Bấm Tải lên / tiếp tục.'; return; }
    const generation = await epoch();
    const limit = batchSize(await idbCount('neural'), manual);
    if (!limit) { if (manual) activity.message = 'Kho lạnh trống.'; return; }
    const { folder, client } = config();
    if (!folderReady()) throw new Error('Chưa xác định folder Drive. Kết nối trong HELP.');
    activity.message = 'Đang đóng gói trong Worker…'; changed();
    const { payload, info } = await inWorker(limit);
    await checkpoint({ ...info, id: 'active', epoch: generation, client, folder, status: 'pending',
      batchId: crypto.randomUUID(), fileId: '', uploadedAt: '' }, payload);
    activity.message = 'Đã đóng gói. Bấm Tải lên / tiếp tục.';
  }, !manual);
}
export async function prepareFolder() {
  return locked(async () => {
    const cfg = config();
    const folder = await resolveFolder(cfg.folder);
    setConfirmedFolder(folder);
    saveConfig({ ...cfg, folder });
    activity.message = 'Đã kết nối Google Drive.';
  });
}

export function upload() {
  return locked(async () => {
    let job = await currentJob();
    if (!job || job.status === 'deleted') throw new Error('Chưa có đợt chờ tải lên.');
    const cfg = config();
    if (cfg.client !== job.client || cfg.folder !== job.folder) throw new Error('Kết nối lại đúng OAuth client và folder của đợt.');
    const payload = await archiveGet<Payload>('payload');
    if (!payload || payload.blob.size !== job.size) throw new Error('Thiếu gói đã đóng băng. Giữ nguyên kho.');
    if (job.status === 'pending') {
      job = { ...job, fileId: await newFileId(), status: 'uploading' };
      await checkpoint(job);
    }
    activity.message = 'Đang kiểm tra file trên Drive…'; changed();
    let row: Summary;
    try { row = await verifiedFile(job); }
    catch (err) {
      if (job.status !== 'uploading' || !(err instanceof DriveError && err.status === 404)) throw err;
      activity.message = 'Đang tải lên Drive…'; changed();
      try { await resumable(job, payload.blob); }
      catch (e) { if (!(e instanceof DriveError && e.status === 409)) throw e; }
      row = await verifiedFile(job);
    }
    await publishManifest(job.folder, getDeviceId(), row);
    localStorage.setItem(SUMMARY_KEY, JSON.stringify(mergeManifest(readSummary(), [row])));
    job = { ...job, uploadedAt: row.uploadedAt, status: 'archived' };
    // Xác minh lại đúng đối tượng sau khi lưu manifest, cả khi tiếp tục sau crash.
    await verifiedFile(job);
    await checkpoint(job);
    activity.message = 'Đã xác minh. Đang dọn bản trùng khớp theo lô…'; changed();
    await deleteVerified(job, payload);
    activity.message = `Đã archive ${row.count.toLocaleString('vi-VN')} bản.`;
  });
}

export function listArchives(onList: (rows: Summary[]) => void) {
  return locked(async () => {
    const rows = await catalog(config().folder);
    onList(rows);
    // Listing vẫn cho phép đọc/khôi phục khi cache hỏng hoặc localStorage đầy.
    let cached: Summary[] = [];
    try { cached = readSummary(); } catch { /* tái lập từ folder đang mở */ }
    localStorage.setItem(SUMMARY_KEY, JSON.stringify(mergeManifest(cached, rows)));
    activity.message = `Drive có ${rows.length} đợt.`;
  });
}
export function restore(entry: Summary) {
  return locked(async () => {
    const generation = await epoch();
    let page: Row[] = [], added = 0;
    try {
      for await (const row of archivedRows(entry, config().folder)) {
        page.push(row);
        if (page.length === 1000) { added += await restoreRows(page, generation); page = []; }
      }
      if (page.length) added += await restoreRows(page, generation);
      activity.message = `Đã khôi phục ${added} bản mới từ ${entry.name}.`;
    } finally { await invalidateColdCount(); }
  });
}

// Chạy khi cockpit mở, kể cả ngoài tab CTX. Không mở popup hay tự xin token.
export function monitorArchives() {
  const tick = () => { if (folderReady() && !activity.busy && !activity.error) void freeze(false); };
  const timer = window.setInterval(tick, 60_000);
  return () => window.clearInterval(timer);
}
