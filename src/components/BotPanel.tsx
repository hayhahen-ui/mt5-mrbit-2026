import React, { useState } from 'react';
import { Bot, OctagonX } from 'lucide-react';
import { BotConfig, loadBotConfig, saveBotConfig, botConfigHash } from '../lib/botConfig';

// Tab BOT (Wave 1-2, 23/12/2026): trạng thái + cấu hình version hóa.
// Bot mặc định OFF, chỉ PAPER; executor độc lập + Exness demo là Wave 3-4 sau shadow.
export const BotPanel: React.FC<{ openPositions: number; todayPnlUsd: number }> = ({ openPositions, todayPnlUsd }) => {
  const [cfg, setCfg] = useState<BotConfig>(() => loadBotConfig());
  const [draft, setDraft] = useState<BotConfig>(cfg);
  const apply = (patch: Partial<BotConfig>) => { const n = saveBotConfig({ ...cfg, ...patch }); setCfg(n); setDraft(n); };
  const num = (label: string, key: 'minScore'|'minRr'|'lot'|'softTpUsd'|'softSlUsd'|'cooldownMin', step: string) => (
    <label className="text-[11px] text-slate-400 flex flex-col gap-1">{label}
      <input type="number" step={step} value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })}
        className="bg-[#0b0f19] border border-[#1e2b48] rounded-lg px-2 py-1 text-slate-200 font-mono" />
    </label>
  );
  return (
    <div className="glass-panel p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-200">
          <Bot size={16} className="text-emerald-400" /> BOT TỰ ĐỘNG — PAPER
          <span className={`px-2 py-0.5 rounded text-[11px] font-mono ${cfg.enabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-500/20 text-slate-400'}`}>
            {cfg.enabled ? 'ĐANG BẬT (paper)' : 'ĐANG TẮT'}
          </span>
        </div>
        <div className="flex gap-2">
          <button onClick={() => apply({ enabled: !cfg.enabled })}
            className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border border-emerald-500/60 text-emerald-300">
            {cfg.enabled ? 'Ngừng mở mới' : 'Bật bot paper'}
          </button>
          <button onClick={() => apply({ enabled: false })}
            className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border border-rose-500/60 text-rose-300 flex items-center gap-1">
            <OctagonX size={13} /> STOP
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-[11px] font-mono">
        <div>Vị thế mở: <b className="text-slate-200">{openPositions}</b></div>
        <div>PnL sổ hôm nay: <b className={todayPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{todayPnlUsd >= 0 ? '+' : ''}{todayPnlUsd.toFixed(2)}$</b></div>
        <div>Config v{cfg.version}</div>
        <div className="truncate" title={botConfigHash(cfg)}>hash {botConfigHash(cfg)}</div>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {num('Điểm tối thiểu (≥65)', 'minScore', '1')}
        {num('RR tối thiểu (≥1.6)', 'minRr', '0.1')}
        {num('Lot', 'lot', '0.01')}
        {num('Chốt mềm +$', 'softTpUsd', '0.5')}
        {num('Cắt mềm −$', 'softSlUsd', '0.5')}
        {num('Cooldown (phút)', 'cooldownMin', '1')}
      </div>
      <div className="flex items-center gap-4 flex-wrap text-[11px] text-slate-400">
        {['XAUUSD', 'XAGUSD'].map((s) => (
          <label key={s} className="flex items-center gap-1">
            <input type="checkbox" checked={draft.symbols.includes(s)}
              onChange={(e) => setDraft({ ...draft, symbols: e.target.checked ? [...draft.symbols, s] : draft.symbols.filter((x) => x !== s) })} /> {s}
          </label>
        ))}
        <label className="flex items-center gap-1"><input type="checkbox" checked={draft.blockNewsHigh} onChange={(e) => setDraft({ ...draft, blockNewsHigh: e.target.checked })} /> Chặn tin HIGH</label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={draft.blockFomo} onChange={(e) => setDraft({ ...draft, blockFomo: e.target.checked })} /> Chặn FOMO</label>
        <button onClick={() => apply(draft)} className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border border-sky-500/60 text-sky-300">
          Apply cấu hình (tăng version, chỉ áp lệnh mới)
        </button>
      </div>
      <p className="text-[11px] text-slate-500">
        Vòng khép: tín hiệu ACTIVE → bot kiểm cổng cấu hình → mở paper → ghi journal kèm config version/snapshot điểm →
        tổng hợp phân tích → Kaizen đề xuất (anh duyệt mới áp). Exness demo tự động chỉ bật sau shadow nghiệm thu; đóng tab là bot paper dừng, không bắn bù tín hiệu cũ.
      </p>
    </div>
  );
};
