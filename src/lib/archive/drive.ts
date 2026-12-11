import { bearer, forgetToken } from './auth';
import { mergeManifest, verifyBytes } from './model';
import type { Job, Summary } from './model';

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
function failure(status: number, text: string) {
  let reason = 'yêu cầu thất bại';
  try { const e = JSON.parse(text).error; reason = e.errors?.[0]?.reason || e.status || reason; } catch { /* không phải JSON */ }
  if (status === 401) forgetToken();
  return new DriveError(status, reason);
}
function validId(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('ID Drive không hợp lệ.');
  return id;
}
async function api(url: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + bearer());
  for (let i = 0; ; i++) {
    const r = await fetch(url, { ...options, headers });
    if (r.ok) return r;
    if (r.status >= 500 && i < 3 && (!options.method || options.method === 'PATCH')) {
      await wait(500 * 2 ** i); continue;
    }
    throw failure(r.status, await r.text());
  }
}
const metadata = async (id: string): Promise<FileMeta> => (await api(`${FILES}/${validId(id)}?fields=${FIELDS}`)).json();
const json = (data: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
async function list(query: string): Promise<FileMeta[]> {
  let token = '';
  const files: FileMeta[] = [];
  do {
    const p = new URLSearchParams({ q: query + ' and trashed = false', fields: `nextPageToken,incompleteSearch,files(${FIELDS})`, pageSize: '1000' });
    if (token) p.set('pageToken', token);
    const page = await (await api(FILES + '?' + p)).json();
    if (page.incompleteSearch) throw new Error('Drive trả danh sách chưa đầy đủ.');
    files.push(...page.files); token = page.nextPageToken;
  } while (token);
  return files;
}
export async function resolveFolder(id: string): Promise<string> {
  if (id) {
    const f = await metadata(id);
    if (f.trashed || f.mimeType !== FOLDER || f.name !== 'NexusPilot-Neural') throw new Error('Cần thư mục NexusPilot-Neural còn hoạt động.');
    return f.id;
  }
  const found = await list(`name = 'NexusPilot-Neural' and mimeType = '${FOLDER}'`);
  if (found.length > 1) throw new Error('Có nhiều folder NexusPilot-Neural. Điền folder ID trong HELP.');
  return found[0]?.id || (await (await api(FILES, json({ name: 'NexusPilot-Neural', mimeType: FOLDER }))).json()).id;
}
export async function newFileId(): Promise<string> {
  const data = await (await api(FILES + '/generateIds?count=1&space=drive')).json();
  return validId(data.ids[0]);
}

function fileSummary(file: FileMeta): Summary {
  const p = file.appProperties;
  if (!p || p.format !== 'neural-v1' || !Number.isInteger(Number(p.count)) || Number(p.count) <= 0 ||
      !['gzip', 'raw'].includes(p.encoding)) throw new Error('Metadata archive không hợp lệ.');
  verifyBytes({ size: Number(p.size), md5: p.md5 }, file);
  return { fileId: file.id, name: file.name, fromAsOf: p.from, toAsOf: p.to,
    count: Number(p.count), size: Number(p.size), md5: p.md5, gzip: p.encoding === 'gzip', uploadedAt: file.createdTime };
}
export async function verifiedFile(job: Job): Promise<Summary> {
  const file = await metadata(job.fileId);
  if (file.trashed || !file.parents?.includes(job.folder) || file.appProperties?.batch !== job.batchId)
    throw new Error('File Drive đã chuyển, bị xóa hoặc thuộc đợt khác.');
  verifyBytes(job, file);
  const row = fileSummary(file);
  if (row.count !== job.count || row.name !== job.name || row.gzip !== job.gzip ||
      row.fromAsOf !== job.fromAsOf || row.toAsOf !== job.toAsOf)
    throw new Error('Metadata Drive khác với đợt đã đóng gói.');
  return row;
}

function init(job: Job, blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', MEDIA + '?uploadType=resumable');
    x.setRequestHeader('Authorization', 'Bearer ' + bearer());
    x.setRequestHeader('Content-Type', 'application/json');
    x.setRequestHeader('X-Upload-Content-Type', 'application/octet-stream');
    x.setRequestHeader('X-Upload-Content-Length', String(blob.size));
    x.timeout = 60_000;
    x.onerror = x.ontimeout = () => reject(new DriveError(503, 'mạng gián đoạn'));
    x.onload = () => {
      if (x.status < 200 || x.status >= 300) { reject(failure(x.status, x.responseText)); return; }
      const location = x.getResponseHeader('Location');
      if (!location || !/^https:\/\/(?:[a-z0-9-]+\.)*googleapis\.com\//i.test(location)) {
        reject(new Error('Không đọc được Location của phiên upload.')); return;
      }
      resolve(location);
    };
    x.send(JSON.stringify({ id: job.fileId, name: job.name, parents: [job.folder], appProperties: {
      format: 'neural-v1', batch: job.batchId, from: job.fromAsOf, to: job.toAsOf, count: String(job.count),
      encoding: job.gzip ? 'gzip' : 'raw', md5: job.md5, size: String(job.size),
    } }));
  });
}

const sessions = new Map<string,string>();
export const CHUNK = 8 * 1024 * 1024;
// 308 = số byte Drive đã nhận. Sau lỗi mạng phải hỏi lại offset trước khi gửi tiếp.
export async function resumable(job: Job, blob: Blob, start = init, sleep = wait) {
  let session = sessions.get(job.fileId), probe = !!session, offset = 0, retries = 0, restarts = 0;
  for (;;) {
    try {
      if (!session) { session = await start(job, blob); sessions.set(job.fileId, session); }
      const end = Math.min(offset + CHUNK, blob.size);
      const range = probe ? `bytes */${blob.size}` : `bytes ${offset}-${end - 1}/${blob.size}`;
      const r = await fetch(session, { method: 'PUT', headers: { Authorization: 'Bearer ' + bearer(),
        'Content-Range': range }, body: probe ? new Blob([]) : blob.slice(offset, end) });
      if (r.ok) { sessions.delete(job.fileId); return; }
      if (r.status === 404 || r.status === 410) {
        sessions.delete(job.fileId);
        if (++restarts > 3) throw new Error('Phiên upload liên tục hết hạn.');
        session = undefined; offset = 0; probe = false; continue;
      }
      if (r.status !== 308) throw failure(r.status, await r.text());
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
export async function publishManifest(folder: string, device: string, row: Summary) {
  if (!/^[\w-]+$/.test(device) || device === 'dev-unknown') throw new Error('Chưa có deviceId ổn định.');
  const name = `manifest-${device}.json`;
  const files = await list(inFolder(folder) + ` and name = '${name}'`);
  const previous = await Promise.all(files.filter(f => Number(f.size) > 0).map(async f =>
    (await api(`${FILES}/${validId(f.id)}?alt=media`)).json() as Promise<Summary[]>));
  const rows = mergeManifest(...previous, [row]);
  const id = files[0]?.id || (await (await api(FILES, json({ name, parents: [folder], mimeType: 'application/json' }))).json()).id;
  await api(`${MEDIA}/${validId(id)}?uploadType=media`, { ...json(rows), method: 'PATCH' });
}

export async function catalog(folder: string) {
  const files = await list(inFolder(folder));
  const manifests = files.filter(f => /^manifest-[\w-]+\.json$/.test(f.name) && Number(f.size) > 0);
  const sets = await Promise.all(manifests.map(async f => (await api(`${FILES}/${validId(f.id)}?alt=media`)).json() as Promise<Summary[]>));
  const actual = files.filter(f => f.appProperties?.format === 'neural-v1').map(fileSummary);
  const present = new Set(actual.map(f => f.fileId));
  return mergeManifest(...sets, actual).filter(row => present.has(row.fileId));
}

export async function download(row: Summary, folder: string): Promise<Blob> {
  const file = await metadata(row.fileId);
  if (file.trashed || !file.parents?.includes(folder)) throw new Error('File không còn trong folder archive.');
  verifyBytes(row, file);
  return (await api(`${FILES}/${validId(row.fileId)}?alt=media`)).blob();
}
