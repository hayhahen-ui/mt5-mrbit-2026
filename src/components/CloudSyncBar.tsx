import { useEffect, useSyncExternalStore } from 'react';
import { Cloud, CloudOff, RefreshCw } from 'lucide-react';
import { config } from '../lib/sync/model';
import { connect, getStatus, run, subscribe, unlock } from '../lib/sync/client';

export function CloudSyncBar() {
  const s = useSyncExternalStore(subscribe, getStatus);
  useEffect(connect, []);
  const stamp = s.last ? new Date(s.last).toLocaleString('vi-VN') : 'chưa có';
  const action = 'rounded border border-slate-600 px-2 py-1 hover:bg-slate-800 disabled:opacity-50';
  const Icon = s.offline || s.error ? CloudOff : Cloud;
  return (
    <section aria-label="Đồng bộ Cockpit" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-slate-800 bg-slate-950 px-4 py-2 text-xs text-slate-300">
      <span className="flex items-center gap-2 font-semibold text-sky-300"><Icon size={16} /> Cockpit · D1</span>
      {!config.url ? <span>Chưa cấu hình đồng bộ · chỉ lưu trên máy</span> : <>
        <span role="status" className={s.error ? 'text-rose-300' : s.pending || s.offline ? 'text-amber-300' : 'text-emerald-300'}>
          {s.offline ? 'Ngoại tuyến' : s.busy ? 'Đang đồng bộ' : s.error || (!s.unlocked ? 'Cần khóa' : s.pending ? 'Đang chờ' : s.last ? 'Đã đồng bộ' : 'Chưa đồng bộ')}
          {' · '}{s.pending} bản chờ
        </span>
        <span>Lần thành công gần nhất {stamp}</span>
        {!s.unlocked ? <form className="flex gap-2" onSubmit={event => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem('sync') as HTMLInputElement;
          void unlock(field.value);
          field.value = '';
        }}>
          <input aria-label="Khóa đồng bộ" name="sync" type="password" autoComplete="off" required
            placeholder="Khóa chỉ dùng trong tab" className="rounded bg-slate-800 px-2 py-1" />
          <button className={action} disabled={s.busy}>Kết nối</button>
        </form> :
        <button className={action + ' flex items-center gap-1'} disabled={s.busy || s.offline} onClick={() => void run()}>
          <RefreshCw size={12} className={s.busy ? 'animate-spin' : ''} /> Đồng bộ ngay
        </button>}
        {s.migrated ? <span>Đã gộp dữ liệu cũ</span> : s.migrating ?
          <span>Đang gộp · đã duyệt {s.scanned.toLocaleString('vi-VN')} dòng</span> :
          <button className={action + ' ml-auto text-sky-200'} disabled={s.busy || !s.unlocked} onClick={() => {
            if (window.confirm('Gộp dữ liệu cũ của trình duyệt này lên D1 một lần? Bao gồm snapshot, M5, Neural, Kaizen, vốn ảo, sổ đã đóng và cài đặt. Giữ dữ liệu cục bộ.')) void run(true);
          }}>Gộp dữ liệu cũ lên D1</button>}
      </>}
    </section>
  );
}
