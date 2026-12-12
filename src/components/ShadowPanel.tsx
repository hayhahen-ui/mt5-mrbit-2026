import { useEffect, useState } from 'react';
import type { Signal } from '../types';
import { liveScore, M5, MIN_TICKS, type ShadowStatus } from '../lib/m5Shadow';

export function ShadowPanel({ rows, error, signals }: { rows: ShadowStatus[]; error: boolean; signals: Record<string, Signal> }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <section className="glass-panel p-3 mt-3 text-xs text-slate-300">
      <h3 className="font-bold text-sky-300">M5 SHADOW · Không tham gia quyết định giao dịch</h3>
      <p className="mt-1 text-slate-400">So sánh khi thấy nến đóng. Khi thiếu điểm shadow, cột Live hiện điểm hiện tại. TD cập nhật 30 phút, stale sau 5 phút.
        ≈ H/L xấp xỉ. XAG cần ≥{MIN_TICKS} mẫu/nến. Cần 60 nến liên tiếp.</p>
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
