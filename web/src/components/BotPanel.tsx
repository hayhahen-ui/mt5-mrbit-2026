import React, { useEffect, useState } from 'react';
import { Bot, Download, OctagonX, Trash2 } from 'lucide-react';
import { livePnlNetUsd } from '../lib/account';
import { marketClosed } from '../lib/sessions';
import {
  BOT_CFG_EVENT,
  PAPER_STORAGE_ERROR,
  paperStorageFailed,
  BOT_STOP_KEY,
  BOT_SYMBOLS,
  applyBotPatch,
  armBot,
  botConfigHash,
  isBotStopped,
  loadBotConfig,
  pauseBot,
  stopBot,
  type BotConfig,
  type BotSymbol,
} from '../lib/botConfig';
import {
  BOT_PAPER_EVENT,
  BOT_PAPER_KEY,
  MAX_BOT_LEDGER,
  clearClosedPaperTrades,
  closePaperPositionManual,
  freshPaperQuote,
  loadPaperState,
  paperTradesCsv,
  requestPaperStopFlatten,
  savePaperState,
  type BotPaperState,
  type PaperTickFeed,
} from '../lib/paperBot';

export interface BotPanelProps {
  openPositions?: number;
  todayPnlUsd?: number;
  paperState?: BotPaperState;
  paperLeader?: boolean;
  paperFeeds?: Partial<Record<BotSymbol, PaperTickFeed>>;
  onEmergencyStop?: () => BotConfig | undefined;
}

// Tab BOT (Wave 3, 23/12/2026): tự mở/đóng paper khi tín hiệu ACTIVE trên sổ paper riêng.
export const BotPanel: React.FC<BotPanelProps> = ({
  paperState: externalState,
  paperLeader = false,
  paperFeeds,
  onEmergencyStop,
}) => {
  const [cfg, setCfg] = useState<BotConfig>(() => loadBotConfig());
  const [draft, setDraft] = useState<BotConfig>(cfg);
  const [stopped, setStopped] = useState<boolean>(() => isBotStopped());
  const [localPaper, setLocalPaper] = useState<BotPaperState>(() => loadPaperState());
  const [pPage, setPPage] = useState(0);
  const [ledgerError, setLedgerError] = useState(() => paperStorageFailed());

  const paper = externalState ?? localPaper;

  useEffect(() => {
    const syncAll = () => {
      const latest = loadBotConfig();
      setCfg(latest);
      setDraft(latest);
      setStopped(isBotStopped());
      setLocalPaper(loadPaperState());
    };
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === BOT_STOP_KEY || e.key === BOT_PAPER_KEY || e.key === 'mrbit-bot-config-v1') {
        syncAll();
      }
    };
    const onError = () => {
      setLedgerError(true);
      syncAll();
    };
    window.addEventListener(PAPER_STORAGE_ERROR, onError);
    window.addEventListener(BOT_CFG_EVENT, syncAll);
    window.addEventListener(BOT_PAPER_EVENT, syncAll);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PAPER_STORAGE_ERROR, onError);
      window.removeEventListener(BOT_CFG_EVENT, syncAll);
      window.removeEventListener(BOT_PAPER_EVENT, syncAll);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const syncUi = (next: BotConfig) => {
    setCfg(next);
    setDraft(next);
    setStopped(isBotStopped());
  };

  const handleToggleArm = () => {
    const latest = loadBotConfig();
    syncUi(latest.enabled ? pauseBot() : armBot(latest.version));
  };

  const handleStop = () => {
    const nextCfg = onEmergencyStop?.() ?? (() => {
      const c = stopBot();
      const cur = loadPaperState();
      const flagged = requestPaperStopFlatten(cur);
      if (flagged !== cur) savePaperState(flagged);
      return c;
    })();
    syncUi(nextCfg);
    setLocalPaper(loadPaperState());
  };

  const handleApplyDraft = () => {
    syncUi(applyBotPatch(draft, cfg.version));
  };

  const handleManualClosePaper = (signalId: string, sym: BotSymbol) => {
    const q = paperFeeds?.[sym]?.quote;
    const cur = loadPaperState();
    const next = closePaperPositionManual(cur, signalId, q);
    if (next !== cur) {
      setLocalPaper(savePaperState(next));
    }
  };

  const handleExportCsv = () => {
    if (paper.closed.length === 0) return;
    const url = URL.createObjectURL(new Blob(['\ufeff', paperTradesCsv(paper.closed)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `MRBIT-bot-paper-v${cfg.version}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleClearPaperClosed = () => {
    if (paper.closed.length === 0) return;
    if (!window.confirm('Xóa lịch sử đã đóng của sổ Bot Paper riêng? (Giữ nguyên vị thế đang mở và khóa idempotency nến hiện hành). Hãy xuất CSV trước nếu cần lưu.')) return;
    const cur = loadPaperState();
    const next = clearClosedPaperTrades(cur);
    setLocalPaper(savePaperState(next));
    setPPage(0);
  };

  const todayStr = new Date().toDateString();
  const paperTodayPnl = Number(
    paper.closed
      .filter((t) => new Date(t.closedAt).toDateString() === todayStr)
      .reduce((acc, t) => acc + t.netPnlUsd, 0)
      .toFixed(2)
  );
  const paperTotalPnl = Number(paper.closed.reduce((acc, t) => acc + t.netPnlUsd, 0).toFixed(2));
  const decided = paper.closed.filter((t) => t.outcome === 'TP' || t.outcome === 'SL');
  const wins = decided.filter((t) => t.outcome === 'TP').length;
  const winRate = decided.length > 0 ? ((wins / decided.length) * 100).toFixed(1) : '—';
  const ledgerFull = paper.open.length + paper.closed.length >= MAX_BOT_LEDGER;

  const num = (label: string, key: 'minScore' | 'minRr' | 'lot' | 'softTpUsd' | 'softSlUsd' | 'cooldownMin', step: string) => (
    <label className="text-[11px] text-slate-400 flex flex-col gap-1">{label}
      <input
        type="number"
        step={step}
        value={draft[key]}
        onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })}
        className="bg-[#0b0f19] border border-[#1e2b48] rounded-lg px-2 py-1 text-slate-200 font-mono"
      />
    </label>
  );

  const now = Date.now();
  const pageCount = Math.max(1, Math.ceil(paper.closed.length / 25));
  const safePage = Math.min(pPage, pageCount - 1);
  const closedSlice = [...paper.closed].reverse().slice(safePage * 25, safePage * 25 + 25);

  return (
    <div className="glass-panel p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-200 flex-wrap">
          <Bot size={16} className="text-emerald-400" /> BOT TỰ ĐỘNG — SỔ PAPER RIÊNG
          <span className={`px-2 py-0.5 rounded text-[11px] font-mono ${
            cfg.enabled ? 'bg-emerald-500/20 text-emerald-300' : stopped ? 'bg-rose-500/20 text-rose-300' : 'bg-slate-500/20 text-slate-400'
          }`}>
            {cfg.enabled ? 'ĐANG BẬT (paper)' : stopped ? 'ĐÃ DỪNG (STOP)' : 'NGỪNG MỞ MỚI'}
          </span>
          <span className={`px-2 py-0.5 rounded text-[10px] font-mono border ${
            paperLeader ? 'border-sky-500/50 text-sky-300 bg-sky-950/40' : 'border-slate-700 text-slate-400 bg-[#0b0f19]'
          }`}>
            {paperLeader ? 'EXECUTOR DUY NHẤT' : 'TAB PHỤ (CHỈ ĐỌC)'}
          </span>
        </div>
        <div className="flex gap-2">
          <button
            onClick={handleToggleArm}
            disabled={!cfg.enabled && (paper.pendingStopFlatten || ledgerError)}
            className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border border-emerald-500/60 text-emerald-300"
          >
            {cfg.enabled ? 'Ngừng mở mới' : 'Bật bot paper'}
          </button>
          <button
            onClick={handleStop}
            className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border border-rose-500/60 text-rose-300 flex items-center gap-1"
          >
            <OctagonX size={13} /> STOP
          </button>
        </div>
      </div>

      {ledgerError && <div role="alert" className="text-xs text-rose-300">
        Lỗi lưu hoặc đọc sổ PAPER. Kiểm tra dung lượng, sao lưu và tải lại trước khi bật bot.
      </div>}
      {cfg.enabled && BOT_SYMBOLS.filter(sym => cfg.symbols.includes(sym)).map(sym => {
        const q = paperFeeds?.[sym]?.quote;
        if (freshPaperQuote(q, sym, now) && !marketClosed(new Date(now))) return null;
        return <div role="status" key={sym} className="text-xs text-amber-300">
          {sym} · {marketClosed(new Date(now)) ? 'Đóng cửa' : q ? 'STALE' : 'Chờ dữ liệu'} · Tạm dừng khớp paper
        </div>;
      })}
      {paper.pendingStopFlatten && (
        <div role="alert" className="text-[11px] font-mono text-amber-300 bg-amber-950/50 border border-amber-700/60 rounded-lg px-3 py-2">
          Đang chờ báo giá LIVE tươi (&lt;60s) để đóng phẳng vị thế paper sau lệnh STOP (không chốt bằng giá OFFLINE/cũ).
        </div>
      )}
      {ledgerFull && (
        <div role="alert" className="text-[11px] font-mono text-rose-300 bg-rose-950/50 border border-rose-700/60 rounded-lg px-3 py-2">
          Sổ paper riêng đã chạm trần loss-safe ({MAX_BOT_LEDGER} bản ghi). Bot tạm dừng mở mới — hãy Xuất CSV trước khi xóa lịch sử cũ.
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-6 gap-3 text-[11px] font-mono bg-[#0b0f19] p-3 rounded-xl border border-[#1e2b48]">
        <div>Paper đang mở: <b className="text-slate-200">{paper.open.length}</b></div>
        <div>PnL paper hôm nay: <b className={paperTodayPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{paperTodayPnl >= 0 ? '+' : ''}{paperTodayPnl.toFixed(2)}$</b></div>
        <div>Tổng NET paper: <b className={paperTotalPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{paperTotalPnl >= 0 ? '+' : ''}{paperTotalPnl.toFixed(2)}$</b></div>
        <div>WR paper: <b className="text-slate-200">{winRate === '—' ? '—' : `${winRate}%`}</b> ({paper.closed.length} lệnh)</div>
        <div>Config <b className="text-sky-300">v{cfg.version}</b></div>
        <div className="truncate" title={botConfigHash(cfg)}>hash {botConfigHash(cfg)}</div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        {num('Điểm tối thiểu (≥65)', 'minScore', '1')}
        {num('RR net tối thiểu (≥1.6)', 'minRr', '0.1')}
        {num('Lot (0.01–0.10)', 'lot', '0.01')}
        {num('Chốt mềm +$ (0=tắt)', 'softTpUsd', '0.5')}
        {num('Cắt mềm −$ (0=tắt)', 'softSlUsd', '0.5')}
        {num('Cooldown (phút)', 'cooldownMin', '1')}
      </div>

      <div className="flex items-center gap-4 flex-wrap text-[11px] text-slate-400">
        {BOT_SYMBOLS.map((s) => (
          <label key={s} className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={draft.symbols.includes(s)}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  symbols: e.target.checked ? [...draft.symbols, s] : draft.symbols.filter((x) => x !== s),
                })
              }
            /> {s}
          </label>
        ))}
        <label className="flex items-center gap-1 text-slate-300" title="Cổng cứng ACTIVE: bắt buộc không tin HIGH">
          <input type="checkbox" checked disabled /> Chặn tin HIGH (cứng)
        </label>
        <label className="flex items-center gap-1 text-slate-300" title="Cổng cứng ACTIVE: bắt buộc không FOMO > 0.5×ATR">
          <input type="checkbox" checked disabled /> Chặn FOMO (cứng)
        </label>
        <button
          onClick={handleApplyDraft}
          className="px-3 py-1.5 rounded-lg text-[11px] font-mono font-bold border border-sky-500/60 text-sky-300"
        >
          Apply cấu hình (tăng version, chỉ áp lệnh mới)
        </button>
      </div>

      {/* Vị thế paper đang mở (sổ riêng) */}
      {paper.open.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-[#1e2b48]">
          <div className="text-[11px] font-mono font-bold text-emerald-300">VỊ THẾ BOT PAPER ĐANG MỞ ({paper.open.length})</div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono text-left">
              <thead>
                <tr className="text-slate-400 border-b border-[#1e2b48]">
                  <th className="py-1 pr-2">Signal ID</th>
                  <th className="pr-2">Mã</th>
                  <th className="pr-2">Chiều</th>
                  <th className="pr-2">Lot</th>
                  <th className="pr-2">Vào</th>
                  <th className="pr-2">SL / TP1</th>
                  <th className="pr-2">Điểm · RR net</th>
                  <th className="pr-2">Cfg</th>
                  <th className="pr-2 text-right">NET thả nổi</th>
                  <th className="text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {paper.open.map((p) => {
                  const q = paperFeeds?.[p.symbol]?.quote;
                  const fresh = !marketClosed(new Date(now)) && freshPaperQuote(q, p.symbol, now, p.openedAt);
                  const floatNet = fresh && q
                    ? livePnlNetUsd(p.symbol, p.direction, p.entryPrice, q.price, p.lot, 'standard')
                    : null;
                  return (
                    <tr key={p.signalId} className="border-b border-[#1e2b48]/60">
                      <td className="py-1.5 pr-2 text-slate-400">{p.signalId}</td>
                      <td className="pr-2 font-bold text-slate-200">{p.symbol}</td>
                      <td className={`pr-2 font-bold ${p.direction === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>{p.direction}</td>
                      <td className="pr-2">{p.lot}</td>
                      <td className="pr-2">{p.entryPrice}</td>
                      <td className="pr-2 text-slate-400">{p.sl} / {p.tp}</td>
                      <td className="pr-2 text-slate-300">{p.scoreSnapshot.finalScore} · {p.rrSnapshot.rrLiveNet.toFixed(2)}R</td>
                      <td className="pr-2 text-sky-300">v{p.configVersion}</td>
                      <td className={`pr-2 text-right font-bold ${floatNet === null ? 'text-slate-500' : floatNet >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {floatNet === null ? 'đợi LIVE' : `${floatNet >= 0 ? '+' : ''}${floatNet.toFixed(2)}$`}
                      </td>
                      <td className="text-right">
                        <button
                          disabled={!fresh}
                          onClick={() => handleManualClosePaper(p.signalId, p.symbol)}
                          title={fresh ? 'Đóng vị thế paper theo giá LIVE hiện tại' : 'Cần báo giá LIVE tươi (<60s) để đóng'}
                          className="px-2 py-0.5 rounded border border-slate-600 text-[10px] text-slate-300 disabled:opacity-40"
                        >
                          Đóng paper
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Lịch sử sổ paper riêng (phân trang <= 25 dòng) */}
      <div className="space-y-2 pt-2 border-t border-[#1e2b48]">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="text-[11px] font-mono font-bold text-slate-300">
            SỔ BOT PAPER RIÊNG — ĐÃ ĐÓNG ({paper.closed.length}/{MAX_BOT_LEDGER}) · tách biệt sổ 1-Click
          </div>
          <div className="flex items-center gap-2">
            <button
              disabled={paper.closed.length === 0}
              onClick={handleExportCsv}
              className="px-2.5 py-1 rounded-lg bg-sky-500/20 border border-sky-500/50 text-sky-300 text-[11px] font-mono font-bold flex items-center gap-1 disabled:opacity-40"
            >
              <Download size={12} /> Xuất CSV paper
            </button>
            <button
              disabled={paper.closed.length === 0}
              onClick={handleClearPaperClosed}
              className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-300 text-[11px] font-mono font-bold flex items-center gap-1 disabled:opacity-40"
            >
              <Trash2 size={12} /> Xóa lịch sử paper
            </button>
          </div>
        </div>

        {closedSlice.length === 0 ? (
          <div className="text-[11px] text-slate-500 bg-[#0b0f19] p-3 rounded-lg border border-[#1e2b48]">
            Chưa có lệnh bot paper nào đóng sổ. Khi bật bot và có tín hiệu ACTIVE (score ≥ 65, RR net Standard ≥ 1,6, không FOMO/tin HIGH), lệnh tự mở/đóng sẽ ghi riêng tại đây.
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] font-mono text-left">
                <thead>
                  <tr className="text-slate-400 border-b border-[#1e2b48]">
                    <th className="py-1 pr-2">Đóng lúc</th>
                    <th className="pr-2">Signal ID</th>
                    <th className="pr-2">Mã</th>
                    <th className="pr-2">Chiều</th>
                    <th className="pr-2">Vào → Thoát</th>
                    <th className="pr-2">Lý do</th>
                    <th className="pr-2">Điểm · Cfg</th>
                    <th className="pr-2 text-right">Net R</th>
                    <th className="text-right">NET ($)</th>
                  </tr>
                </thead>
                <tbody>
                  {closedSlice.map((t) => (
                    <tr key={t.signalId} className="border-b border-[#1e2b48]/50">
                      <td className="py-1 pr-2 text-slate-400 whitespace-nowrap">{new Date(t.closedAt).toLocaleString('vi-VN')}</td>
                      <td className="pr-2 text-slate-500">{t.signalId}</td>
                      <td className="pr-2 font-bold text-slate-200">{t.symbol}</td>
                      <td className={`pr-2 font-bold ${t.direction === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>{t.direction}</td>
                      <td className="pr-2">{t.entryPrice} → {t.exitPrice}</td>
                      <td className={`pr-2 font-bold ${t.outcome === 'TP' ? 'text-emerald-400' : t.outcome === 'SL' ? 'text-rose-400' : 'text-amber-300'}`}>
                        {t.closeReason}
                      </td>
                      <td className="pr-2 text-slate-400">{t.scoreSnapshot.finalScore} · v{t.configVersion}</td>
                      <td className={`pr-2 text-right ${t.netR >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {t.netR >= 0 ? '+' : ''}{t.netR.toFixed(2)}R
                      </td>
                      <td className={`text-right font-bold ${t.netPnlUsd >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {t.netPnlUsd >= 0 ? '+' : ''}{t.netPnlUsd.toFixed(2)}$
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pageCount > 1 && (
              <div className="flex items-center gap-2 text-[11px] font-mono">
                <button disabled={safePage === 0} onClick={() => setPPage(safePage - 1)} className="px-2 py-0.5 border border-[#1e2b48] rounded disabled:opacity-40">Trang trước</button>
                <span className="text-slate-400">Trang {safePage + 1}/{pageCount} · 25 lệnh/trang</span>
                <button disabled={safePage + 1 >= pageCount} onClick={() => setPPage(safePage + 1)} className="px-2 py-0.5 border border-[#1e2b48] rounded disabled:opacity-40">Trang sau</button>
              </div>
            )}
          </>
        )}
      </div>

      <p className="text-[11px] text-slate-500">
        Vòng khép: tín hiệu ACTIVE (score ≥ 65, RR net sau phí Standard ≥ 1,6, không FOMO/tin HIGH) → 1 executor duy nhất mở paper theo khóa idempotency <code className="text-slate-400">sig-&lt;mã&gt;-&lt;barM15&gt;</code> → tự đóng TP/SL/mềm → ghi sổ paper riêng kèm config version/hash để Kaizen đối chiếu cohort. Đóng tab là bot dừng, không bắn bù tín hiệu cũ.
      </p>
    </div>
  );
};
