import { historical, withQueue } from './sync/model';
import { enqueue } from './sync/queue';
import type { KaizenRecord } from '../types';
import { idbDeleteKeys, request, transaction } from './idb';
import { KAIZEN_KEY } from './kaizen';
import { POSITIONS_KEY, positionKaizenIds } from './positions';
import { getDeviceId } from './groupSync';
import { bearer, changed, config, folderReady, saveConfig, setConfirmedFolder } from './archive/auth';
import { catalog, download, DriveError, newFileId, publishManifest, resolveFolder, resumable, verifiedFile } from './archive/drive';
import { blobMd5 } from './archive/md5';
import { jsonLine, mergeManifest, rowHash } from './archive/model';
import type { KaizenJob, KaizenSummary, Payload } from './archive/model';
import { decodeLines } from './archive/restore';
import { archiveGet, checkpoint, checkEpoch, epoch } from './archive/store';

const DATA = 'kaizen';
const JOBS = 'kaizenArchive';
export const KAIZEN_WARN = 15_000; // Chỉ để hiển thị. Không có lịch đóng gói tự động.
export const KAIZEN_BATCH = 10_000;
export const KAIZEN_SUMMARY_KEY = 'nexuspilot-kaizen-archive-v1';
export const currentKaizenJob = () => archiveGet<KaizenJob>('active', JOBS);
export interface Protection { hot: Set<string>; open: Set<string> }

// Không coi localStorage bị chặn hoặc dữ liệu hỏng là danh sách trống.
function records(key: string): Record<string, unknown>[] {
  const rows = JSON.parse(localStorage.getItem(key) ?? '[]');
  if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== 'object' || Array.isArray(r)))
    throw new Error('Không đọc được cache nóng hoặc vị thế mở. Giữ nguyên dữ liệu.');
  return rows;
}
function hotIds() {
  return new Set(records(KAIZEN_KEY).map(r => {
    if (typeof r.id !== 'string' || !r.id) throw new Error('Thiếu ID trong cache nóng Kaizen.');
    return r.id;
  }));
}
export function protection(): Protection {
  const open = new Set(positionKaizenIds());
  for (const p of records(POSITIONS_KEY)) {
    if (p.kaizenId == null) continue;
    if (typeof p.kaizenId !== 'string') throw new Error('ID Kaizen của vị thế mở không hợp lệ.');
    open.add(p.kaizenId);
  }
  return { hot: hotIds(), open };
}
function valid(row: KaizenRecord) {
  return typeof row?.id === 'string' && !!row.id.trim() && Number.isFinite(row.ts);
}
function eligible(row: KaizenRecord, refs: Protection) {
  return valid(row) && !refs.hot.has(row.id) && (row.outcome !== undefined || !refs.open.has(row.id));
}

// Worker nhận Set từ tab. Chỉ duyệt khóa chính, không giả định thứ tự ID trùng thứ tự ts.
export async function packKaizen(refs: Protection) {
  if (typeof CompressionStream !== 'function') throw new Error('Cần trình duyệt hỗ trợ gzip để đóng gói Kaizen.');
  const ids: string[] = [], hashes: string[] = [], lines: BlobPart[] = [];
  let fromTs = Infinity, toTs = -Infinity;
  await transaction([DATA], 'readonly', async tx => {
    const scan = tx.objectStore(DATA).openCursor();
    for (let c = await request(scan); c; c = await request(scan)) {
      const row: KaizenRecord = c.value;
      if (!valid(row)) throw new Error('Bản Kaizen thiếu ID hoặc ts không hữu hạn.');
      if (eligible(row, refs)) {
        const bytes = jsonLine(row);
        ids.push(row.id); hashes.push(rowHash(bytes)); lines.push(bytes);
        fromTs = Math.min(fromTs, row.ts); toTs = Math.max(toTs, row.ts);
        if (ids.length === KAIZEN_BATCH) break;
      }
      c.continue();
    }
  });
  if (!ids.length) throw new Error('Chưa có bản lạnh Kaizen đủ điều kiện.');
  const blob = await new Response(new Blob(lines).stream().pipeThrough(new CompressionStream('gzip'))).blob();
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const name = `kaizen-${day}-${fromTs}-${toTs}.jsonl.gz`;
  const payload: Payload = { id: 'payload', ids, hashes, blob };
  return { payload, info: { format: 'kaizen-v1' as const, fromTs, toTs, name, gzip: true,
    count: ids.length, size: blob.size, md5: await blobMd5(blob) } };
}

function isSummary(row: KaizenSummary) {
  return row?.format === 'kaizen-v1' && row.gzip === true && Number.isFinite(row.fromTs) &&
    Number.isFinite(row.toTs) && row.fromTs <= row.toTs && Number.isSafeInteger(row.count) &&
    row.count > 0 && row.count <= KAIZEN_BATCH;
}
export function kaizenSummaries(): KaizenSummary[] {
  const rows = JSON.parse(localStorage.getItem(KAIZEN_SUMMARY_KEY) ?? '[]');
  if (!Array.isArray(rows) || rows.some(r => !isSummary(r) || !r.fileId || !r.uploadedAt))
    throw new Error('Tóm tắt Kaizen không hợp lệ. Đọc lại manifest từ Drive.');
  return rows;
}

async function locked<T>(action: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('Cần trình duyệt hỗ trợ Web Locks.');
  return navigator.locks.request('nexuspilot-kaizen-archive', { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('Một tab khác đang xử lý archive Kaizen.');
    bearer(DATA);
    if (!folderReady(DATA)) throw new Error('Hãy xác nhận thư mục NexusPilot-Kaizen.');
    try { return await action(); }
    finally { changed(DATA); }
  });
}
export async function prepareKaizenFolder() {
  const cfg = config(DATA);
  const folder = await resolveFolder(cfg.folder, DATA);
  saveConfig({ ...cfg, folder }, DATA);
  setConfirmedFolder(folder, DATA);
  changed(DATA);
}
export function freezeKaizen(run: typeof packKaizen) {
  return locked(async () => {
    const generation = await epoch(JOBS);
    const active = await currentKaizenJob();
    if (active && active.status !== 'deleted') throw new Error('Còn đợt Kaizen chờ tải lên.');
    const { client, folder } = config(DATA);
    const { payload, info } = await run(protection());
    await checkpoint({ ...info, id: 'active', client, folder, epoch: generation, batchId: crypto.randomUUID(),
      status: 'pending', uploadedAt: '', fileId: '' }, payload);
    return info.count;
  });
}

// Kiểm tra cả nội dung JSONL trước khi ghi IDB. Không dùng schema hoặc giới hạn Neural.
async function readBatch(blob: Blob, info: KaizenSummary) {
  if (!isSummary(info)) throw new Error('Metadata Kaizen không hợp lệ.');
  const rows: KaizenRecord[] = [];
  let first = Infinity, last = -Infinity;
  for await (const row of decodeLines<KaizenRecord>(blob, info)) {
    if (!valid(row) || rows.length >= info.count) throw new Error('Dữ liệu Kaizen không hợp lệ.');
    first = Math.min(first, row.ts); last = Math.max(last, row.ts);
    rows.push(row);
  }
  if (first !== info.fromTs || last !== info.toTs) throw new Error('Khoảng ts không khớp manifest Kaizen.');
  return rows;
}

// Toàn bộ thao tác dọn và cập nhật checkpoint chung một transaction, lỗi sẽ rollback.
// Kiểm tra lại vị thế, cache nóng và hash sau khi người dùng chờ tải lên.
async function cleanVerified(job: KaizenJob, payload: Payload) {
  return transaction([DATA, JOBS], 'readwrite', async tx => {
    const jobs = tx.objectStore(JOBS);
    let removed = 0;
    for (let i = 0; i < job.count; i += 1000) {
      const refs = protection();
      await idbDeleteKeys<KaizenRecord>(DATA, payload.ids.slice(i, i + 1000), async current => {
        await checkEpoch(current, job.epoch, JOBS);
        const active: KaizenJob | undefined = await request(jobs.get('active'));
        if (active?.batchId !== job.batchId || active.status !== 'archived' || active.fileId !== job.fileId ||
            active.md5 !== job.md5) throw new Error('Checkpoint Kaizen đã đổi.');
      }, (row, j) => {
        if (!eligible(row, refs) || rowHash(jsonLine(row)) !== payload.hashes[i + j]) return false;
        removed++;
        return true;
      }, JOBS, tx);
    }
    await request(jobs.delete('payload'));
    await request(jobs.put({ ...job, status: 'deleted' }));
    return removed;
  });
}

export function uploadKaizen() {
  return locked(async () => {
    let job = await currentKaizenJob();
    if (!job || job.status === 'deleted') throw new Error('Chưa có đợt Kaizen chờ tải lên.');
    const cfg = config(DATA);
    if (cfg.folder !== job.folder || cfg.client !== job.client) throw new Error('Kết nối lại đúng client và thư mục của đợt Kaizen.');
    const payload = await archiveGet<Payload>('payload', JOBS);
    if (!payload || payload.ids.length !== job.count || payload.hashes.length !== job.count)
      throw new Error('Gói Kaizen chưa đầy đủ.');
    // Liên kết danh sách khóa xóa với chính bytes sẽ tải lên, kể cả sau reload.
    const packed = await readBatch(payload.blob, job);
    if (packed.some((row, i) => row.id !== payload.ids[i] || rowHash(jsonLine(row)) !== payload.hashes[i]))
      throw new Error('ID hoặc hash không khớp gói Kaizen.');
    if (job.status === 'pending') {
      job = { ...job, status: 'uploading', fileId: await newFileId(DATA) };
      await checkpoint(job);
    }
    let row: KaizenSummary;
    try { row = await verifiedFile(job); }
    catch (err) {
      if (job.status !== 'uploading' || !(err instanceof DriveError && err.status === 404)) throw err;
      try { await resumable(job, payload.blob); }
      catch (e) { if (!(e instanceof DriveError && e.status === 409)) throw e; }
      row = await verifiedFile(job);
    }
    await publishManifest(job.folder, getDeviceId(), row);
    localStorage.setItem(KAIZEN_SUMMARY_KEY, JSON.stringify(mergeManifest(kaizenSummaries(), [row])));
    await verifiedFile(job);
    job = { ...job, status: 'archived', uploadedAt: row.uploadedAt };
    await checkpoint(job);
    return { count: job.count, removed: await cleanVerified(job, payload) };
  });
}

export function listKaizenArchives() {
  return locked(async () => {
    const rows = await catalog(config(DATA).folder, DATA);
    if (rows.some(row => !isSummary(row))) throw new Error('Metadata Kaizen không hợp lệ.');
    try { localStorage.setItem(KAIZEN_SUMMARY_KEY, JSON.stringify(rows)); } catch { /* vẫn đọc được Drive */ }
    return rows;
  });
}

export function restoreKaizen(info: KaizenSummary) {
  return locked(async () => {
    const generation = await epoch(JOBS);
    if (!isSummary(info)) throw new Error('Sai định dạng archive Kaizen.');
    const rows = await readBatch(await download(info, config(DATA).folder), info);
    return transaction(withQueue([DATA, JOBS]), 'readwrite', async tx => {
      await checkEpoch(tx, generation, JOBS);
      const cold = tx.objectStore(DATA);
      const seen = new Set<string>();
      let added = 0;
      for (let i = 0; i < rows.length; i += 1000) {
        const hot = hotIds();
        await Promise.all(rows.slice(i, i + 1000).map(async row => {
          if (hot.has(row.id) || seen.has(row.id)) return;
          seen.add(row.id);
          if (await request(cold.getKey(row.id)) !== undefined) return;
          await request(cold.add(row));
          await enqueue(tx, historical('kaizen', row), true);
          added++;
        }));
      }
      return added;
    });
  });
}
