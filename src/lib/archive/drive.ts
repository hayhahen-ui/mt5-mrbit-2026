import { bearer, forgetToken } from './auth';
import { mergeManifest, verifyBytes } from './model';
import type { ArchiveJob, ArchiveSummary, Dataset, Job, KaizenJob, KaizenSummary, Summary } from './model';

const FILES = 'https://www.googleapis.com/drive/v3/files';
const MEDIA = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,parents,mimeType,trashed,size,md5Checksum,appProperties,createdTime';
interface FileMeta {
  id: string; name: string; parents?: string[]; mimeType?: string; trashed?: boolean;
  size?: string; md5Checksum?: string; appProperties?: Record<string,string>; createdTime: string;
}
const wait = (ms: number) => new Promise<void>(ok => setTimeout(ok, ms));
export class DriveError extends Error {
  constructor(readonly status: number, readonly reason: string) {
    super(reason === 'storageQuotaExceeded' ? 'Drive đã hết dung lượng (storageQuotaExceeded).'
      : status === 401 ? 'Phiên Drive hết hạn. Bấm Kết nối rồi tiếp tục đợt đang dở.'
      : `Google Drive HTTP ${status}: ${reason}`);
  }
}
function failure(status: number, text: string, dataset: Dataset) {
  let reason = 'yêu cầu thất bại';
  try { const e = JSON.parse(text).error; reason = e.errors?.[0]?.reason || e.status || reason; } catch { /* không phải JSON */ }
  if (status === 401) forgetToken(dataset);
  return new DriveError(status, reason);
}
function validId(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('ID Drive không hợp lệ.');
  return id;
}
async function api(url: string, options: RequestInit = {}, dataset: Dataset = 'neural') {
  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + bearer(dataset));
  for (let i = 0; ; i++) {
    const r = await fetch(url, { ...options, headers });
    if (r.ok) return r;
    if (r.status >= 500 && i < 3 && (!options.method || options.method === 'PATCH')) {
      await wait(500 * 2 ** i); continue;
    }
    throw failure(r.status, await r.text(), dataset);
  }
}
const metadata = async (id: string, dataset: Dataset): Promise<FileMeta> => (await api(`${FILES}/${validId(id)}?fields=${FIELDS}`, {}, dataset)).json();
const json = (data: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
async function list(query: string, dataset: Dataset): Promise<FileMeta[]> {
  let token = '';
  const files: FileMeta[] = [];
  do {
    const p = new URLSearchParams({ q: query + ' and trashed = false', fields: `nextPageToken,incompleteSearch,files(${FIELDS})`, pageSize: '1000' });
    if (token) p.set('pageToken', token);
    const page = await (await api(FILES + '?' + p, {}, dataset)).json();
    if (page.incompleteSearch) throw new Error('Drive trả danh sách chưa đầy đủ.');
    files.push(...page.files); token = page.nextPageToken;
  } while (token);
  return files;
}
export async function resolveFolder(id: string, dataset: Dataset = 'neural'): Promise<string> {
  const name = dataset === 'kaizen' ? 'NexusPilot-Kaizen' : 'NexusPilot-Neural';
  if (id) {
    const f = await metadata(id, dataset);
    if (f.trashed || f.mimeType !== FOLDER || f.name !== name) throw new Error(`Cần thư mục ${name} còn hoạt động.`);
    return f.id;
  }
  const found = await list(`name = '${name}' and mimeType = '${FOLDER}'`, dataset);
  if (found.length > 1) throw new Error(`Có nhiều folder ${name}. Điền folder ID trong HELP.`);
  return found[0]?.id || (await (await api(FILES, json({ name, mimeType: FOLDER }), dataset)).json()).id;
}
export async function newFileId(dataset: Dataset = 'neural'): Promise<string> {
  const data = await (await api(FILES + '/generateIds?count=1&space=drive', {}, dataset)).json();
  return validId(data.ids[0]);
}

const datasetOf = (row: ArchiveSummary): Dataset => 'fromTs' in row ? 'kaizen' : 'neural';
function fileSummary(file: FileMeta, dataset: Dataset): ArchiveSummary {
  const p = file.appProperties;
  if (!p || p.format !== dataset + '-v1' || !Number.isInteger(Number(p.count)) || Number(p.count) <= 0 ||
      !['gzip', 'raw'].includes(p.encoding)) throw new Error('Metadata archive không hợp lệ.');
  verifyBytes({ size: Number(p.size), md5: p.md5 }, file);
  const common = { fileId: file.id, name: file.name, count: Number(p.count), size: Number(p.size),
    md5: p.md5, gzip: p.encoding === 'gzip', uploadedAt: file.createdTime };
  if (dataset === 'neural') return { ...common, fromAsOf: p.from, toAsOf: p.to };
  const fromTs = Number(p.from), toTs = Number(p.to);
  if (!p.from?.trim() || !p.to?.trim() || !Number.isFinite(fromTs) || !Number.isFinite(toTs) || fromTs > toTs || !common.gzip)
    throw new Error('Metadata Kaizen không hợp lệ.');
  return { ...common, format: 'kaizen-v1', fromTs, toTs };
}
function sameRange(a: ArchiveSummary, b: ArchiveSummary) {
  return 'fromTs' in a
    ? 'fromTs' in b && a.fromTs === b.fromTs && a.toTs === b.toTs
    : 'fromAsOf' in b && a.fromAsOf === b.fromAsOf && a.toAsOf === b.toAsOf;
}
export function verifiedFile(job: Job): Promise<Summary>;
export function verifiedFile(job: KaizenJob): Promise<KaizenSummary>;
export async function verifiedFile(job: ArchiveJob): Promise<ArchiveSummary> {
  const dataset = datasetOf(job);
  const file = await metadata(job.fileId, dataset);
  if (file.id !== job.fileId || file.trashed || !file.parents?.includes(job.folder) || file.appProperties?.batch !== job.batchId)
    throw new Error('File Drive đã chuyển, bị xóa hoặc thuộc đợt khác.');
  verifyBytes(job, file);
  const row = fileSummary(file, dataset);
  if (row.count !== job.count || row.name !== job.name || row.gzip !== job.gzip || !sameRange(row, job))
    throw new Error('Metadata Drive khác với đợt đã đóng gói.');
  return row;
}

function init(job: ArchiveJob, blob: Blob): Promise<string> {
  const dataset = datasetOf(job);
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', MEDIA + '?uploadType=resumable');
    x.setRequestHeader('Authorization', 'Bearer ' + bearer(dataset));
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-Upload-Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-Upload-Content-Length', String(blob.size));
    x.timeout = 60_000;
    x.onerror = x.ontimeout = () => reject(new DriveError(503, 'mạng gián đoạn'));
    x.onload = () => {
      if (x.status < 200 || x.status >= 300) { reject(failure(x.status, x.responseText, dataset)); return; }
      const location = x.getResponseHeader('Location');
      if (!location || !/^https:\/\/(?:[a-z0-9-]+\.)*googleapis\.com\//i.test(location)) {
        reject(new Error('Không đọc được Location của phiên upload.')); return;
      }
      resolve(location);
    };
    x.send(JSON.stringify({ id: job.fileId, name: job.name, parents: [job.folder], appProperties: {
      format: dataset + '-v1', batch: job.batchId, count: String(job.count),
      from: 'fromTs' in job ? String(job.fromTs) : job.fromAsOf, to: 'toTs' in job ? String(job.toTs) : job.toAsOf,
      encoding: job.gzip ? 'gzip' : 'raw', md5: job.md5, size: String(job.size),
    } }));
  });
}

const sessions = new Map<string,string>();
export const CHUNK = 8 * 1024 * 1024;
// 308 = số byte Drive đã nhận. Sau lỗi mạng phải hỏi lại offset trước khi gửi tiếp.
export async function resumable(job: ArchiveJob, blob: Blob, start = init, sleep = wait) {
  const dataset = datasetOf(job);
  let session = sessions.get(job.fileId), probe = !!session, offset = 0, retries = 0, restarts = 0;
  for (;;) {
    try {
      if (!session) { session = await start(job, blob); sessions.set(job.fileId, session); }
      const end = Math.min(offset + CHUNK, blob.size);
      const range = probe ? `bytes */${blob.size}` : `bytes ${offset}-${end - 1}/${blob.size}`;
      const r = await fetch(session, { method: 'PUT', headers: { Authorization: 'Bearer ' + bearer(dataset),
        'Content-Range': range }, body: probe ? new Blob([]) : blob.slice(offset, end) });
      if (r.ok) { sessions.delete(job.fileId); return; }
      if (r.status === 404 || r.status === 410) {
        sessions.delete(job.fileId);
        if (++restarts > 3) throw new Error('Phiên upload liên tục hết hạn.');
        session = undefined; offset = 0; probe = false; continue;
      }
      if (r.status !== 308) throw failure(r.status, await r.text(), dataset);
      const received = r.headers.get('Range');
      const match = received?.match(/^bytes=0-(\d+)$/);
      const next = match ? Number(match[1]) + 1 : 0;
      if ((received && !match) || next < 0 || next > blob.size) throw new Error('Offset Drive không hợp lệ.');
      if (next > offset) retries = 0;
      else if (++retries > 4) throw new Error('Drive chưa xác nhận thêm byte nào.');
      offset = next; probe = offset === blob.size;
    } catch (err) {
      if (!(err instanceof TypeError || (err instanceof DriveError && err.status >= 500)) || ++retries > 4) throw err;
      await sleep(500 * 2 ** (retries - 1)); probe = !!session;
    }
  }
}

const inFolder = (id: string) => `'${validId(id)}' in parents`;
const manifestName = (dataset: Dataset, device: string) =>
  dataset === 'kaizen' ? `manifest-kaizen-${device}.json` : `manifest-${device}.json`;
async function readManifest(id: string, dataset: Dataset): Promise<ArchiveSummary[]> {
  const entries = await (await api(`${FILES}/${validId(id)}?alt=media`, {}, dataset)).json();
  if (!Array.isArray(entries) || (dataset === 'kaizen' && entries.some(r =>
    r?.format !== 'kaizen-v1' || !Number.isFinite(r.fromTs) || !Number.isFinite(r.toTs))))
    throw new Error('Manifest Drive không hợp lệ.');
  return entries;
}

export async function publishManifest(folder: string, device: string, row: ArchiveSummary) {
  if (!/^[\w-]+$/.test(device) || device === 'dev-unknown') throw new Error('Chưa có deviceId ổn định.');
  const dataset = datasetOf(row);
  const name = manifestName(dataset, device);
  const files = await list(inFolder(folder) + ` and name = '${name}'`, dataset);
  const previous = await Promise.all(files.filter(f => Number(f.size) > 0).map(f => readManifest(f.id, dataset)));
  const rows = mergeManifest(...previous, [row]);
  const id = files[0]?.id || (await (await api(FILES, json({ name, parents: [folder], mimeType: 'application/json' }), dataset)).json()).id;
  await api(`${MEDIA}/${validId(id)}?uploadType=media`, { ...json(rows), method: 'PATCH' }, dataset);
  if (dataset === 'kaizen') {
    const saved = (await readManifest(id, dataset)).find(r => r.fileId === row.fileId);
    if (!saved || saved.size !== row.size || saved.md5 !== row.md5 || saved.count !== row.count ||
        saved.gzip !== row.gzip || saved.name !== row.name || !sameRange(saved, row))
      throw new Error('Manifest Kaizen chưa xác nhận đợt tải lên.');
  }
}

export function catalog(folder: string, dataset?: 'neural'): Promise<Summary[]>;
export function catalog(folder: string, dataset: 'kaizen'): Promise<KaizenSummary[]>;
export async function catalog(folder: string, dataset: Dataset = 'neural'): Promise<ArchiveSummary[]> {
  const files = await list(inFolder(folder), dataset);
  const pattern = dataset === 'kaizen' ? /^manifest-kaizen-[\w-]+\.json$/ : /^manifest-[\w-]+\.json$/;
  const manifests = files.filter(f => pattern.test(f.name) && Number(f.size) > 0);
  const sets = await Promise.all(manifests.map(f => readManifest(f.id, dataset)));
  const actual = files.filter(f => f.appProperties?.format === dataset + '-v1').map(f => fileSummary(f, dataset));
  const present = new Set(actual.map(f => f.fileId));
  return mergeManifest(...sets, actual).filter(row => present.has(row.fileId));
}

export async function download(row: ArchiveSummary, folder: string): Promise<Blob> {
  const dataset = datasetOf(row);
  const file = await metadata(row.fileId, dataset);
  if (file.trashed || !file.parents?.includes(folder)) throw new Error('File không còn trong folder archive.');
  if (dataset === 'kaizen' && (file.id !== row.fileId || !sameRange(fileSummary(file, dataset), row)))
    throw new Error('File Kaizen khác với manifest.');
  verifyBytes(row, file);
  return (await api(`${FILES}/${validId(row.fileId)}?alt=media`, {}, dataset)).blob();
}
