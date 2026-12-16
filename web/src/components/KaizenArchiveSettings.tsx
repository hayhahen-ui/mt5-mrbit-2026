import { useEffect, useState } from 'react';
import { config, connect, folderReady, forgetToken, loadGis, saveConfig } from '../lib/archive/auth';
import { packKaizenInWorker } from '../lib/archive/controller';
import type { KaizenJob, KaizenSummary } from '../lib/archive/model';
import { idbCount } from '../lib/idb';
import {
  KAIZEN_BATCH, KAIZEN_WARN, currentKaizenJob, freezeKaizen, kaizenSummaries, listKaizenArchives,
  prepareKaizenFolder, restoreKaizen, uploadKaizen,
} from '../lib/kaizenArchive';

const button = 'rounded border border-slate-700 px-2 py-1 text-sky-300 disabled:opacity-50';
const fmt = (n: number) => n.toLocaleString('vi-VN');

export function KaizenArchiveSettings({ settings = false }: { settings?: boolean }) {
  const [client, setClient] = useState(() => config('kaizen').client || config().client);
  const [folder, setFolder] = useState(() => config('kaizen').folder);
  const [gis, setGis] = useState(false);
  const [state, setState] = useState<{ count?: number; job?: KaizenJob }>({});
  const [rows, setRows] = useState<KaizenSummary[]>([]);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    let alive = true;
    const fail = (e: unknown) => { if (alive) setError(String(e)); };
    const refresh = () => {
      Promise.all([idbCount('kaizen'), currentKaizenJob()])
        .then(([count, job]) => { if (alive) setState({ count, job }); }).catch(fail);
    };
    if (settings) loadGis().then(() => { if (alive) setGis(true); }).catch(fail);
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener('kaizen-archive', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      alive = false; clearInterval(timer);
      window.removeEventListener('kaizen-archive', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [settings]);

  async function run(action: () => Promise<string>) {
    setBusy(true); setError(''); setMessage('');
    try { setMessage(await action()); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const online = folderReady('kaizen');
  const { count, job } = state;
  const pending = job && job.status !== 'deleted';
  const chosen = rows.find(row => row.fileId === selected);
  let last = 'chưa có';
  try {
    const rows = kaizenSummaries();
    if (rows.length) last = new Date(rows[rows.length - 1].uploadedAt).toLocaleString('vi-VN');
  } catch { last = 'lỗi tóm tắt, đọc lại manifest trong HELP'; }

  return (
    <section aria-label="Archive Kaizen Google Drive" className="glass-panel p-3 space-y-2 text-xs text-slate-300">
      <h3 className="font-bold text-slate-100">Sao lưu lạnh Kaizen · Google Drive (tùy chọn)</h3>
      <p className={(count ?? 0) >= KAIZEN_WARN ? 'text-amber-300' : ''}>
        Kho lạnh {count === undefined ? '…' : fmt(count)} bản · Ngưỡng cảnh báo {fmt(KAIZEN_WARN)} · Lần tải cuối {last}
      </p>
      <p>Thủ công, tối đa {fmt(KAIZEN_BATCH)} bản mỗi đợt. Giữ 300 bản nóng và các bản đang chờ kết quả của vị thế mở.
        Chỉ dọn bản lạnh còn khớp sau khi xác minh tệp và manifest.</p>
      {settings && <>
        <p>Để trống Folder ID lần đầu để tìm hoặc tạo NexusPilot-Kaizen. Dùng lại đúng OAuth client khi kết nối lại.</p>
        <label className="block">OAuth Client ID Kaizen <input className="bg-slate-900 p-1 w-full"
          value={client} disabled={online || busy} onChange={e => setClient(e.target.value)} /></label>
        <label className="block">Folder ID Kaizen <input className="bg-slate-900 p-1 w-full"
          value={folder} disabled={online || busy} onChange={e => setFolder(e.target.value)} /></label>
        {online ? <button className={button} disabled={busy} onClick={() => {
          forgetToken('kaizen'); setRows([]); setSelected(''); setMessage('');
        }}>Đóng phiên Kaizen trên tab này</button>
        : <button className={button} disabled={!gis || !client.trim() || busy} onClick={() => run(async () => {
          setRows([]); setSelected('');
          saveConfig({ client: client.trim(), folder: folder.trim() }, 'kaizen');
          await connect(client.trim(), 'kaizen');
          await prepareKaizenFolder();
          setFolder(config('kaizen').folder);
          return 'Đã kết nối NexusPilot-Kaizen.';
        })}>Kết nối Drive cho Kaizen</button>}
      </>}
      {!settings && <p>{online ? 'Đã kết nối NexusPilot-Kaizen.' : 'Vào HELP để kết nối Drive cho Kaizen.'}</p>}
      {pending && <p className="break-all">Đang chờ · {job.name} · {fmt(job.count)} bản</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || !online || !!pending} onClick={() => run(async () =>
          'Đã đóng gói ' + fmt(await freezeKaizen(packKaizenInWorker)) + ' bản.')}>Đóng gói Kaizen</button>
        <button className={button} disabled={busy || !online || !pending} onClick={() => run(async () => {
          const result = await uploadKaizen();
          return 'Đã xác minh ' + fmt(result.count) + ' bản, đã dọn ' + fmt(result.removed) + ' bản lạnh.';
        })}>Tải lên / tiếp tục</button>
        {settings && <button className={button} disabled={busy || !online} onClick={() => run(async () => {
          const list = await listKaizenArchives();
          setRows(list); setSelected('');
          return 'Tìm thấy ' + fmt(list.length) + ' đợt.';
        })}>Đọc manifest Kaizen</button>}
      </div>
      {settings && online && rows.length > 0 && <div className="flex flex-wrap gap-2">
        <select className="max-w-full bg-slate-900" aria-label="Chọn đợt Kaizen" value={selected}
          disabled={busy} onChange={e => setSelected(e.target.value)}>
          <option value="">Chọn đợt Kaizen</option>
          {rows.map(r => <option key={r.fileId} value={r.fileId}>{r.name} · {fmt(r.count)} bản · {r.fileId.slice(-6)}</option>)}
        </select>
        <button className={button} disabled={busy || !chosen} onClick={() => chosen && run(async () =>
          'Đã thêm ' + fmt(await restoreKaizen(chosen)) + ' bản vào kho lạnh.')}>Khôi phục Kaizen</button>
      </div>}
      {busy && <p role="status">Đang xử lý Kaizen…</p>}
      {message && <p role="status" className="text-emerald-300">{message}</p>}
      {error && <p role="alert" className="text-red-300">{error}</p>}
    </section>
  );
}
