import React, { useState, useSyncExternalStore } from 'react';
import { feeRoundTripUsd, loadFeePreset, saveFeePreset, swapUsd } from '../lib/account';
import type { FeePreset } from '../lib/account';

const presetChanged = 'fee-preset-changed';

function subscribe(onChange: () => void) {
  window.addEventListener(presetChanged, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(presetChanged, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function useFeePreset(): FeePreset {
  return useSyncExternalStore(subscribe, loadFeePreset, loadFeePreset);
}

export const FeePresetSettings: React.FC = () => {
  const preset = useFeePreset();
  const [saveFailed, setSaveFailed] = useState(false);

  function changePreset(value: FeePreset) {
    saveFeePreset(value);
    setSaveFailed(loadFeePreset() !== value);
    window.dispatchEvent(new Event(presetChanged));
  }

  return (
    <section aria-labelledby="fee-heading" className="glass-panel p-4 space-y-3 text-xs text-slate-300">
      <h2 id="fee-heading" className="font-bold text-sm text-slate-100">PHÍ GIAO DỊCH MÔ PHỎNG</h2>
      <label className="flex items-center gap-3">
        Preset tài khoản
        <select value={preset} onChange={(e) => changePreset(e.target.value === 'raw' ? 'raw' : 'standard')}
          className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-slate-100">
          <option value="standard">Standard (mặc định)</option>
          <option value="raw">Raw</option>
        </select>
      </label>
      {saveFailed && <p role="alert" className="text-amber-300">Không lưu được preset trên trình duyệt này.</p>}
      <table className="w-full text-right tabular-nums">
        <caption className="text-left pb-2">Ước tính bằng USD cho 1 lot</caption>
        <thead className="text-slate-400">
          <tr><th scope="col" className="text-left">Mã</th><th scope="col">Phí khứ hồi</th><th scope="col">Swap BUY/đêm</th><th scope="col">Swap SELL/đêm</th></tr>
        </thead>
        <tbody>
          {['XAUUSD', 'XAGUSD', 'EURUSD'].map((symbol) => (
            <tr key={symbol}>
              <th scope="row" className="text-left">{symbol}</th>
              <td>{feeRoundTripUsd(symbol, 1, preset).toFixed(2)}</td>
              <td>{swapUsd(symbol, 'BUY', 1, 1, preset).toFixed(2)}</td>
              <td>{swapUsd(symbol, 'SELL', 1, 1, preset).toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Phí XAGUSD giống nhau ở cả hai preset. Swap là ước lượng chưa đối chiếu với terminal MT5. Giá trị 0 là mức tạm tính cho phần chưa đo.</p>
      <p>Từ Wave 1.2, sổ lưu phí khứ hồi và swap khi đóng lệnh. Đổi preset sau đó không làm thay đổi NET của lệnh đã chốt phí.</p>
      <p>Vị thế đang mở dùng preset hiện tại cho NET thả nổi và sàn ngưỡng cắt theo USD. Ngưỡng cắt vẫn so với P&amp;L gộp.</p>
      <p>Sổ trên máy chỉ tính lại NET theo preset cho lệnh trước Wave 1.2 hoặc bản ghi thiếu hay hỏng dữ liệu phí. Số NET đã gửi lên máy chủ vẫn giữ nguyên.</p>
    </section>
  );
};
