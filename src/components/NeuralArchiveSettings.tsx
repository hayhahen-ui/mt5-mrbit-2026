import React, { useEffect, useState } from 'react';
import { config, connect, connected, disconnect, folderReady, loadGis, saveConfig } from '../lib/archive/auth';
import { activity, currentJob, freeze, listArchives, prepareFolder, restore, upload } from '../lib/archive/controller';
import { readSummary } from '../lib/archive/model';
import type { Job, Summary } from '../lib/archive/model';

export function NeuralArchiveSettings({ settings = false }: { settings?: boolean }) {
  const [client, setClient] = useState(() => config().client);
  const [folder, setFolder] = useState(() => config().folder);
  const [ready, setReady] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [error, setError] = useState('');
  const [job, setJob] = useState<Job>();
  const [rows, setRows] = useState<Summary[]>([]);
  const [selected, setSelected] = useState('');
  const [, redraw] = useState(0);
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      redraw(n => n + 1);
      currentJob().then(j => { if (alive) setJob(j); }).catch(e => { if (alive) setError(String(e)); });
    };
    if (settings) loadGis().then(() => { if (alive) setReady(true); }).catch(e => { if (alive) setError(String(e)); });
    refresh();
    window.addEventListener('neural-archive', refresh);
    window.addEventListener('storage', refresh);
    const timer = window.setInterval(refresh, 60_000);
    return () => {
      alive = false; clearInterval(timer);
      window.removeEventListener('neural-archive', refresh); window.removeEventListener('storage', refresh);
    };
  }, [settings]);

  const online = connected(), busy = activity.busy || authorizing;
  let summaries: Summary[] = [], summaryError = '';
  try { summaries = readSummary(); }
  catch { summaryError = 'Không đọc được tóm tắt local. Kiểm tra manifest trên Drive.'; }
  const pending = job && job.status !== 'deleted';
  const chosen = rows.find(r => r.fileId === selected);
  const button = 'rounded border border-slate-700 px-2 py-1 text-sky-300 disabled:opacity-50';
  async function authorize() {
    setError(''); setAuthorizing(true); setRows([]); setSelected('');
    try {
      saveConfig({ client: client.trim(), folder: folder.trim() });
      await connect(client.trim());
      await prepareFolder();
      setFolder(config().folder);
      if (!activity.error && !pending) await freeze(false);
    } catch (e) { setError(String(e)); }
    finally { setAuthorizing(false); }
  }
  return (
    <section aria-label="Archive Neural Google Drive" className="glass-panel p-3 space-y-2 text-xs text-slate-300">
      <h3 className="font-bold text-slate-100">Sao lưu lạnh Neural · Google Drive (tùy chọn)</h3>
      <p>Drive {online ? 'đã kết nối' : 'chưa kết nối'} · Đã lưu {summaries.length} đợt,{' '}
        {summaries.reduce((n, r) => n + r.count, 0).toLocaleString('vi-VN')} bản · Lần tải cuối{' '}
        {summaries.length ? new Date(summaries[summaries.length - 1].uploadedAt).toLocaleString('vi-VN') : 'chưa có'}</p>
      {settings && <>
        <p className="text-amber-300"><strong>Cảnh báo:</strong> Xóa hoặc tạo lại OAuth client sẽ làm thư mục archive cũ vô hình với ứng dụng.</p>
        <p>Dùng OAuth client loại Web, khai báo origin cockpit. Folder ID để trống lần đầu để tìm hoặc tạo NexusPilot-Neural.
          Phiên Google có hạn khoảng một giờ. Khi hết hạn, kết nối lại rồi tiếp tục đợt đã đóng gói.</p>
        <label className="block">OAuth Client ID <input value={client} disabled={online || busy}
          onChange={e => setClient(e.target.value)} className="bg-slate-900 p-1 w-full" /></label>
        <label className="block">Folder ID <input value={folder} disabled={online || busy}
          onChange={e => setFolder(e.target.value)} className="bg-slate-900 p-1 w-full" /></label>
        {online ? <button className={button} disabled={busy} onClick={() => {
          setRows([]); setSelected(''); void disconnect().catch(e => setError(String(e)));
        }}>Ngắt kết nối và thu hồi quyền</button>
        : <button className={button} disabled={!ready || !client.trim() || busy} onClick={authorize}>Kết nối Google Drive</button>}
      </>}
      {!online && !settings && <p>Vào HELP để kết nối Drive.</p>}
      {pending && <p>Đợt {job.status} · {job.name} · {job.count.toLocaleString('vi-VN')} bản</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={!folderReady() || busy || !!pending} onClick={() => void freeze(true)}>Đóng gói bản cũ nhất</button>
        <button className={button} disabled={!online || busy || !pending} onClick={() => void upload()}>Tải lên / tiếp tục</button>
        {settings && <button className={button} disabled={!online || busy}
          onClick={() => void listArchives(list => { setRows(list); setSelected(''); })}>Đọc manifest từ Drive</button>}
      </div>
      {settings && rows.length > 0 && <div className="flex flex-wrap gap-2">
        <select aria-label="Chọn đợt khôi phục" className="bg-slate-900" value={selected} onChange={e => setSelected(e.target.value)}>
          <option value="">Chọn một đợt</option>
          {rows.map(r => <option key={r.fileId} value={r.fileId}>{r.name} · {r.count} bản · {r.fileId.slice(-6)}</option>)}
        </select>
        <button className={button} disabled={!online || busy || !chosen} onClick={() => chosen && void restore(chosen)}>Khôi phục đợt đã chọn</button>
      </div>}
      {(error || activity.error || summaryError) ? <p role="alert" className="text-red-300">{error || activity.error || summaryError}</p>
        : <p role="status">{activity.message}</p>}
    </section>
  );
}
