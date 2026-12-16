import React, { useEffect, useState } from 'react';
import { NeuralArchiveSettings } from './NeuralArchiveSettings';
import { KaizenArchiveSettings } from './KaizenArchiveSettings';
import { KAIZEN_SUMMARY_KEY } from '../lib/kaizenArchive';
import { activity } from '../lib/archive/controller';
import { folderReady } from '../lib/archive/auth';
import { HardDrive, AlertTriangle, CloudUpload, Trash2, Database, ChevronDown } from 'lucide-react';
import {
  localStorageUsage, ghRemoteSizeCache, getGhPat, ghSyncNow, ghRefreshRemoteSize, ghSyncStatus, ghSyncStateError,
} from '../lib/ghSync';
import { clearJournal, getForexJournal, lastSnapAt } from '../lib/forexJournal';
import { kaizenStoreStats } from '../lib/kaizen';
import { neuralStoreStats, neuralCapacity, NEURAL_WARN_RECORDS, NEURAL_MAX_RECORDS } from '../lib/neural/repository';
import { storageQuota } from '../lib/idb';
import { marketKv } from '../lib/marketKv';

/**
 * Đồng hồ bộ nhớ 3 tầng:
 * - localStorage (~5MB): cache nóng + cấu hình — thanh % + báo đầy >85%.
 * - IndexedDB (hàng GB): nhật ký Kaizen/Neural đầy đủ — kho lạnh trên cùng máy.
 * - GitHub nhánh data: bản sao masterdata trên cloud.
 * Snapshot đã xác minh có thể xoay khi journal đầy.
 */
export const StorageMeter: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const [usage, setUsage] = useState(() => localStorageUsage());
  const [syncing, setSyncing] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [idb, setIdb] = useState<{ k: string; hot: number; cold: number; bytes: number }[]>([]);
  const [quota, setQuota] = useState<Awaited<ReturnType<typeof storageQuota>>>(null);
  const [market, setMarket] = useState<Awaited<ReturnType<typeof marketKv.stats>> | null>(null);
  const [, force] = useState(0);

  const refresh = () => {
    setUsage(localStorageUsage());
    Promise.all([kaizenStoreStats(), neuralStoreStats()])
      .then(([k, n]) => setIdb([
        { k: 'Kaizen', hot: k.hot, cold: k.cold, bytes: k.coldBytes },
        { k: 'Neural', hot: n.hot, cold: n.cold, bytes: n.coldBytes },
      ]))
      .catch(() => { /* IDB chưa sẵn sàng */ });
    marketKv.stats().then(setMarket).catch(() => setMarket(null));
    storageQuota().then(setQuota).catch(() => { /* noop */ });
  };

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 60000);
    window.addEventListener('neural-archive', refresh);
    window.addEventListener('kaizen-archive', refresh);
    window.addEventListener('storage', refreshArchive);
    function refreshArchive(e: StorageEvent) {
      if (e.key === 'nexuspilot-neural-archive-v1' || e.key === KAIZEN_SUMMARY_KEY) refresh();
    }
    return () => {
      clearInterval(id); window.removeEventListener('neural-archive', refresh);
      window.removeEventListener('kaizen-archive', refresh);
      window.removeEventListener('storage', refreshArchive);
    };
  }, []);

  const keyBreakdown = (): { k: string; bytes: number }[] => {
    const out: { k: string; bytes: number }[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const v = localStorage.getItem(k) || '';
        out.push({ k: k.replace('nexuspilot-', ''), bytes: (k.length + v.length) * 2 });
      }
    } catch { /* noop */ }
    return out.sort((a, b) => b.bytes - a.bytes).slice(0, 8);
  };

  const remote = ghRemoteSizeCache();
  const sync = ghSyncStatus();
  const checkpointError = ghSyncStateError();
  const neural = neuralCapacity();
  const warn = !folderReady() || !!activity.error;
  const neuralColor = neural.full ? 'text-red-300'
    : warn && neural.count !== null && neural.count >= NEURAL_WARN_RECORDS ? 'text-amber-300' : 'text-slate-400';
  const fmtTime = (at: number | string) => at ? new Date(at).toLocaleString('vi-VN') : 'chưa có';
  // navigator.storage.estimate() covers the origin. Never add localStorage to it.
  const nearQuota = quota && quota.quota > 0 && quota.usage / quota.quota > 0.85;
  const pct = usage.pct;
  const color = pct > 85 ? 'bg-red-500' : pct > 60 ? 'bg-amber-400' : 'bg-emerald-500';
  const textColor = pct > 85 ? 'text-red-300' : pct > 60 ? 'text-amber-200' : 'text-slate-400';
  const kb = (b: number) => (b / 1024).toFixed(1) + ' KB';
  const mb = (b: number) => (b / 1048576).toFixed(1) + ' MB';
  const fmtB = (b: number) => (b > 1048576 ? mb(b) : kb(b));

  const handleSyncThenClear = async () => {
    if (!getGhPat()) {
      alert('Chưa nhập GitHub PAT — vào HELP → ĐỒNG BỘ MASTERDATA để nhập trước.');
      return;
    }
    if (!confirm(`Đẩy ${getForexJournal().length} snapshot lên GitHub rồi XÓA kho local?`)) return;
    setSyncing(true);
    try {
      const r = await ghSyncNow();
      await ghRefreshRemoteSize().catch(() => null);
      if (!confirm(`Đã đẩy ${r.pushed} snapshot lên GitHub. Bấm OK để XÓA kho local giải phóng bộ nhớ.`)) return;
      const checkpoint = ghSyncStatus();
      const verified = new Set(checkpoint.verified);
      if (getForexJournal().some((s) => !verified.has(s.backupId ?? s.at))) {
        alert('Có snapshot chưa xác minh trên GitHub. Hãy đồng bộ lại trước khi xóa.');
        return;
      }
      clearJournal();
      refresh();
      onChanged?.();
      force((x) => x + 1);
    } catch (e) {
      alert('Đồng bộ thất bại: ' + (e instanceof Error ? e.message : 'lỗi mạng'));
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[11px] flex-wrap">
        <HardDrive size={12} className={textColor} />
        <span className={textColor}>localStorage</span>
        <div className="flex-1 h-2 rounded-full bg-slate-800 overflow-hidden min-w-[80px]">
          <div className={`h-full ${color} transition-all`} style={{ width: `${Math.max(2, pct)}%` }} />
        </div>
        <span className={`font-mono font-bold ${textColor}`}>{pct.toFixed(1)}%</span>
        <span className="font-mono text-slate-500">({kb(usage.bytes)}/~5MB</span>
        <button
          onClick={() => setShowKeys((v) => !v)}
          className="font-mono text-sky-400/80 hover:text-sky-300 flex items-center gap-0.5"
          title="Xem chi tiết từng kho"
        >
          chi tiết <ChevronDown size={10} className={showKeys ? 'rotate-180' : ''} />
        </button>
        <span className="font-mono text-slate-500">)</span>
      </div>

      <div className="space-y-1 text-[10px] font-mono text-slate-400">
        <div>Toàn trang · {quota?.quota ? fmtB(quota.usage) + ' / ' + fmtB(quota.quota) : 'chưa rõ hạn mức'}
          {' · '}IndexedDB {quota?.indexedDB != null ? fmtB(quota.indexedDB) : 'chưa rõ tổng dung lượng'}</div>
        <div>IndexedDB · 4 kho thị trường (ước tính theo JSON)</div>
        {market ? market.map(row => (
          <div key={row.name} className="flex justify-between gap-2">
            <span>{row.name} · {row.count} bản</span><span>{fmtB(row.bytes)}</span>
          </div>
        )) : <span>Chưa đọc được thống kê kho thị trường.</span>}
        <div>Snapshot cuối {fmtTime(lastSnapAt())} · Sync GitHub cuối {fmtTime(sync.lastOk)}
          {' · '}Đã sao lưu tới {fmtTime(sync.lastAt)}</div>
        {checkpointError && <div role="alert" className="text-red-300">{checkpointError}</div>}
        <div className={neuralColor}>Neural IndexedDB {neural.count?.toLocaleString('vi-VN') ?? 'chưa xác định'}
          {' / '}{NEURAL_MAX_RECORDS.toLocaleString('vi-VN')} bản
          {neural.full ? ' · Đã dừng ghi' : warn && neural.count !== null && neural.count >= NEURAL_WARN_RECORDS && ' · Gần chạm trần'}
        </div>
      </div>

      <NeuralArchiveSettings />
      <KaizenArchiveSettings />
      {showKeys && (
        <div className="rounded-lg bg-slate-900/60 border border-slate-800 p-2.5 space-y-1 text-[10px] font-mono">
          <div className="text-slate-400 font-bold mb-1">localStorage — cache nóng + cấu hình:</div>
          {keyBreakdown().map(({ k, bytes }) => (
            <div key={k} className="flex justify-between text-slate-500">
              <span className="truncate mr-2">{k}</span>
              <span className="shrink-0">{kb(bytes)}</span>
            </div>
          ))}
          <div className="text-slate-400 font-bold pt-1 flex items-center gap-1">
            <Database size={10} /> IndexedDB — kho lạnh trên máy:
          </div>
          {idb.map((r) => (
            <div key={r.k} className="flex justify-between text-slate-500">
              <span>{r.k}: {r.cold} bản lạnh + {r.hot} nóng</span>
              <span className="shrink-0">{fmtB(r.bytes)} (ước tính)</span>
            </div>
          ))}
          {remote && (
            <div className="flex justify-between text-slate-500">
              <span>GitHub nhánh data</span>
              <span className="shrink-0">{remote.files} file, {kb(remote.bytes)}</span>
            </div>
          )}
        </div>
      )}
      {!showKeys && idb.length > 0 && (
        <div className="flex items-center gap-1.5 text-[10px] font-mono text-slate-500">
          <Database size={10} />
          IndexedDB: {idb.map((r) => `${r.k} ${r.hot} nóng + ${r.cold} bản lạnh (${fmtB(r.bytes)}, ước tính)`).join(' · ')}
          {remote && <span>· GitHub: {remote.files} file, {kb(remote.bytes)}</span>}
        </div>
      )}

      {pct > 85 && <div role="alert" className="text-xs text-amber-300">
        localStorage gần đầy. Kiểm tra chi tiết các khóa trước khi dọn.
      </div>}
      {nearQuota && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/50 text-[11px] text-red-200">
          <AlertTriangle size={13} className="shrink-0" />
          <span>Gần đầy hạn mức trang. Có thể sao lưu snapshot Forex trước khi dọn.</span>
          <button
            onClick={handleSyncThenClear}
            disabled={syncing}
            className="ml-auto px-2.5 py-1 rounded bg-sky-500/15 border border-sky-500/40 text-sky-300 text-[10px] font-bold flex items-center gap-1 shrink-0 disabled:opacity-50"
          >
            <CloudUpload size={11} /> {syncing ? 'Đang đẩy…' : 'Đồng bộ & xóa local'}
          </button>
        </div>
      )}
      {nearQuota && (
        <button
          onClick={() => {
            if (confirm('XÓA TRỰC TIẾP kho snapshot local mà KHÔNG đẩy GitHub? Dữ liệu chưa đồng bộ sẽ MẤT.')) {
              clearJournal();
              refresh();
              onChanged?.();
            }
          }}
          className="px-2.5 py-1 rounded bg-red-500/10 border border-red-500/30 text-red-400/80 text-[10px] flex items-center gap-1"
        >
          <Trash2 size={10} /> Xóa local trực tiếp (mất dữ liệu chưa đồng bộ)
        </button>
      )}
    </div>
  );
};
