import { useState } from 'react';
import { feedConfig, METALS, setFeedConfig, type FeedStatus } from '../lib/signalFeed';

function cost(value: string) {
  const text = value.trim().replace(',', '.');
  if (!text) return null;
  if (!/^\d+(\.\d+)?$/.test(text)) throw new Error('Phí phải là số không âm.');
  return Number(text);
}

export function SignalFeedSettings({ status }: { status: FeedStatus }) {
  const [key, setKey] = useState('');
  const [fees, setFees] = useState(() => {
    const config = feedConfig();
    return { XAUUSD: String(config?.costs.XAUUSD ?? ''), XAGUSD: String(config?.costs.XAGUSD ?? '') };
  });
  const [message, setMessage] = useState('');
  function save(clear: boolean) {
    try {
      setFeedConfig(clear ? null : {
        writeKey: key.trim() || feedConfig()?.writeKey || '',
        costs: { XAUUSD: cost(fees.XAUUSD), XAGUSD: cost(fees.XAGUSD) },
      });
      setKey('');
      setMessage(clear ? 'Đã xóa cấu hình trên máy.' : 'Đã lưu. Kiểm tra ACK bên dưới.');
    } catch (e) {
      setMessage(e instanceof Error && !(e instanceof DOMException) ? e.message : 'Không lưu được trên máy.');
    }
  }
  const active = !!feedConfig();
  return (
    <details className="glass-panel p-4 text-xs text-slate-300">
      <summary className="cursor-pointer font-semibold">MT5 SignalViewer · Chỉ hiển thị · {active ? 'Đã cấu hình' : 'Tắt'}</summary>
      <p className="my-3">Chỉ nhập khóa ghi của Bridge trên máy tin cậy. Lưu dạng rõ trong localStorage.
        Không nhập khóa Exness. Để trống phí nếu chưa đo, RR net sẽ hiện N/A.</p>
      <div className="grid gap-3 md:grid-cols-3">
        <label>Khóa ghi
          <input className="block w-full rounded bg-slate-900 p-2" type="password" autoComplete="off"
            placeholder={active ? 'Giữ khóa đã lưu' : 'Nhập khóa Bridge'} value={key}
            onChange={e => setKey(e.target.value)} />
        </label>
        {METALS.map(s => <label key={s}>{s} · phí Exness khứ hồi USD/oz
          <input className="block w-full rounded bg-slate-900 p-2" inputMode="decimal" value={fees[s]}
            onChange={e => setFees({ ...fees, [s]: e.target.value })} />
        </label>)}
      </div>
      <div className="my-3 flex flex-wrap gap-4">
        <button className="text-cyan-300" type="button" onClick={() => save(false)}>Lưu và phát</button>
        <button className="text-rose-300" type="button" onClick={() => save(true)}>Tắt và xóa khóa</button>
        <span role="status">{message}</span>
      </div>
      {active && METALS.map(s => <span key={s} className="mr-4">{s} · {status[s] || 'Chờ tab phát'}</span>)}
    </details>
  );
}
