import { CHANGED } from '../lib/sync/model';
import { useEffect, useState } from 'react';
import { idbCount, SHADOW_STORE } from '../lib/idb';
import { exportM5Shadow } from '../lib/m5ShadowExport';
import type { Signal } from '../types';
import { liveScore, M5, MIN_TICKS, type ShadowStatus } from '../lib/m5Shadow';

export function ShadowPanel({ rows, error, signals }: { rows: ShadowStatus[]; error: boolean; signals: Record<string, Signal> }) {
  const [now, setNow] = useState(Date.now);
  const [count, setCount] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const update = (e: Event) => {
      if ((e as CustomEvent).detail.kinds.includes('m5')) setRevision(n => n + 1);
    };
    window.addEventListener(CHANGED, update);
    return () => window.removeEventListener(CHANGED, update);
  }, []);
  const [countError, setCountError] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Mảng rows đổi khi đọc xong sự kiện M5/seed, không đếm lại theo đồng hồ UI.
  useEffect(() => {
    let active = true;
    idbCount(SHADOW_STORE).then(n => {
      if (active) { setCount(n); setCountError(false); }
    }).catch(() => {
      if (active) { setCount(null); setCountError(true); }
    });
    return () => { active = false; };
  }, [rows, revision]);

  async function download() {
    if (exporting) return;
    setExporting(true);
    setExportError(false);
    try {
      const result = await exportM5Shadow();
      setCount(result.count);
      setCountError(false);
      const link = document.createElement('a');
      const url = URL.createObjectURL(result.blob);
      try {
        link.href = url;
        link.download = result.filename;
        document.body.appendChild(link);
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <section className="glass-panel p-3 mt-3 text-xs text-slate-300">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-bold text-sky-300">M5 SHADOW · Không tham gia quyết định giao dịch</h3>
        <span className="tabular-nums">{count === null ? '—' : count.toLocaleString('vi-VN')} bản ghi</span>
        <button type="button" disabled={exporting} onClick={download}
          className="rounded border border-sky-700 px-2 py-1 text-sky-300 hover:bg-sky-950 disabled:opacity-50">
          {exporting ? 'Đang xuất…' : 'Tải JSONL'}
        </button>
      </div>
      {countError && <p role="alert" className="text-rose-300">Không đếm được bản ghi M5 trong IndexedDB.</p>}
      {exportError && <p role="alert" className="text-rose-300">Không tải được log M5. Hãy thử lại hoặc kiểm tra IndexedDB và quyền tải tệp.</p>}
      <p className="mt-1 text-slate-400">So sánh khi thấy nến đóng. Khi thiếu điểm shadow, cột Live hiện điểm hiện tại. TD cập nhật 30 phút, stale sau 5 phút.
        XAG cần ≥{MIN_TICKS} mẫu/nến. ≈ H/L xấp xỉ. Cần 60 nến liên tiếp. Chấm R theo nến đóng, chờ tối đa 24 giờ sau từng mốc.</p>
      {error && <p role="alert" className="text-rose-300">Lỗi đọc hoặc ghi shadow. Kiểm tra IndexedDB và dung lượng trống.</p>}
      <div className="overflow-x-auto mt-2">
        <table className="w-full whitespace-nowrap text-right tabular-nums">
          <thead className="text-slate-400"><tr>
            <th className="text-left">Mã</th><th>M5</th><th>Tuổi</th><th>Live</th>
            <th>Shadow</th><th>Cost/R</th><th>Trạng thái</th>
          </tr></thead>
          <tbody>{rows.map(s => {
            const age = s.closedAt === null ? null : Math.max(0, now - s.closedAt);
            const stale = s.stale || (age !== null && age >= M5);
            const flags = [s.missing && 'missing', stale && 'stale', s.warmup < 60 && 'warmup'].filter(Boolean);
            const row = stale ? undefined : s.row;
            return <tr key={s.symbol} className="border-t border-slate-800">
              <th className="py-1 text-left">{s.symbol}{['XAGUSD','EURGBP'].includes(s.symbol) && ' ≈'}</th>
              <td>{s.warmup}</td><td>{age === null ? '—' : Math.floor(age / 1000) + 's'}</td>
              <td>{(row ? row.scoreLive : liveScore(signals[s.symbol])) ?? '—'}</td><td>{row?.scoreShadow ?? '—'}</td>
              <td>{row?.costR?.toFixed(3) ?? '—'}</td>
              <td className={flags.length ? 'text-amber-300' : 'text-emerald-300'}>
                {s.n !== null && 'n=' + s.n + ' · '}{flags.join(' · ') || 'OK'}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div>
    </section>
  );
}
