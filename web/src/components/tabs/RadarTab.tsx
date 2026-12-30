import React, { useState, useMemo, useEffect } from 'react';
import { Asset, DataSource, Signal, MarketSnapshot } from '../../types';
import { Radar, ArrowUpRight, ArrowDownRight, ArrowUpDown, ChevronDown, ScanSearch, ShieldCheck, ShieldX, ShieldAlert } from 'lucide-react';
import { totalScore, maxScore } from '../../lib/scoring';
import { useDirectionScores, RESEARCH_SYMBOLS } from '../../lib/research/useDirectionScores';
import { directionBadge } from '../../lib/research/directionScore';
import { entryGate } from '../../lib/signalEngine';
import { quoteLabel } from '../../lib/quoteGuard';
import { gateSignal, GateResult } from '../../lib/signalGate';
import { KnowledgeEntry, loadKnowledge } from '../../lib/knowledge';
import { fetchKnowledgeServer } from '../../lib/kaizenServer';

interface RadarTabProps {
  assets: Asset[];
  signals: Record<string, Signal>;
  snapshots: Record<string, MarketSnapshot>;
  selectedAsset: Asset;
  onSelectAsset: (asset: Asset) => void;
}

type SortKey = 'quality' | 'change' | 'spread';
type CatFilter = 'ALL' | Asset['category'];

const QUALITY_RANK: Record<string, number> = { Q5: 5, Q4: 4, Q3: 3, Q2: 2, Q1: 1 };
const CATEGORIES: CatFilter[] = ['ALL', 'Forex', 'Metals'];

const SOURCE_META: Record<DataSource, { label: string; cls: string }> = {
  LIVE: { label: 'LIVE', cls: 'bg-emerald-950 text-emerald-400 border-emerald-800' },
  DAILY: { label: 'DAILY', cls: 'bg-sky-950 text-sky-400 border-sky-800' },
  SIM: { label: 'SIM', cls: 'bg-amber-950 text-amber-400 border-amber-800' },
  OFFLINE: { label: 'OFFLINE', cls: 'bg-[#17223b] text-slate-500 border-[#243356]' },
};

function timeAgo(ts?: number): string {
  if (!ts) return '—';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 5) return 'vừa xong';
  if (s < 60) return `${s}s trước`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}p trước`;
  return `${Math.floor(m / 60)}h trước`;
}

export const RadarTab: React.FC<RadarTabProps> = ({ assets, signals, snapshots, selectedAsset, onSelectAsset }) => {
  const [sortKey, setSortKey] = useState<SortKey>('quality');
  const [catFilter, setCatFilter] = useState<CatFilter>('ALL');
  /** Mã đang mở chi tiết quét */
  const [expanded, setExpanded] = useState<string | null>(null);

  const visible = useMemo(() => {
    const filtered = catFilter === 'ALL' ? [...assets] : assets.filter((a) => a.category === catFilter);
    filtered.sort((a, b) => {
      if (sortKey === 'quality') return (QUALITY_RANK[b.quality] || 0) - (QUALITY_RANK[a.quality] || 0);
      if (sortKey === 'change') return Math.abs(b.change24h) - Math.abs(a.change24h);
      return a.spread - b.spread;
    });
    return filtered;
  }, [assets, sortKey, catFilter]);

  const signalCount = assets.filter((a) => signals[a.symbol] && a.signalDir !== 'FLAT').length;
  const { scores: dirScores, fredLoaded } = useDirectionScores(signals);

  /** Cổng RADAR (Phase C): tải kho kiến thức 1 lần, chấm từng tín hiệu */
  const [knowledge, setKnowledge] = useState<KnowledgeEntry[]>(() => loadKnowledge());
  useEffect(() => {
    fetchKnowledgeServer().then((remote) => { if (remote) setKnowledge(remote); }).catch(() => {});
  }, []);
  const vnHour = useMemo(() => {
    try {
      return Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh', hour: 'numeric', hour12: false }));
    } catch { return new Date().getHours(); }
  }, []);
  const gateOf = (asset: Asset, sig?: Signal): GateResult | null => {
    if (asset.signalDir !== 'BUY' && asset.signalDir !== 'SELL') return null;
    const snap = snapshots[asset.symbol];
    return gateSignal(
      {
        symbol: asset.symbol,
        direction: asset.signalDir,
        verdict: sig?.verdict,
        session: snap?.session,
        newsHigh: (snap?.newsNear?.length || 0) > 0,
        hour: vnHour,
      },
      knowledge
    );
  };

  return (
    <div className="space-y-4">
      <div className="glass-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Radar size={18} className="text-sky-400" />
            <span className="font-bold text-sm text-slate-100">RADAR QUÉT ĐA CẶP THỜI GIAN THỰC (MULTI-ASSET SCANNER)</span>
          </div>
          <span className="text-xs text-slate-400 font-mono">
            {signalCount}/{assets.length} mã có tín hiệu · Bấm thẻ để chuyển Cockpit · nút Chi tiết để xem từng tiêu chí quét
          </span>
        </div>

        {/* Bộ lọc + Sắp xếp */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1.5">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                onClick={() => setCatFilter(c)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold font-mono transition-colors border ${
                  catFilter === c
                    ? 'bg-sky-500/20 text-sky-400 border-sky-500/40'
                    : 'bg-[#0b0f19] text-slate-400 border-[#1e2b48] hover:text-white'
                }`}
              >
                {c === 'ALL' ? 'TẤT CẢ' : c.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 ml-auto">
            <ArrowUpDown size={13} className="text-slate-400" />
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="bg-[#0b0f19] text-slate-200 text-[11px] font-mono px-2 py-1.5 rounded-lg border border-[#1e2b48] focus:outline-none focus:border-sky-500 cursor-pointer"
            >
              <option value="quality">Sắp xếp: Chất lượng tín hiệu</option>
              <option value="change">Sắp xếp: Biến động 24h</option>
              <option value="spread">Sắp xếp: Spread thấp nhất</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {visible.map((asset) => {
            const isSelected = selectedAsset.symbol === asset.symbol;
            const isPositive = asset.change24h >= 0;
            const hasSignal = !!signals[asset.symbol] && asset.signalDir !== 'FLAT';
            const stale = quoteLabel(asset, Date.now()) === 'STALE';
            const src = stale ? { label: 'STALE', cls: SOURCE_META.SIM.cls } : SOURCE_META[asset.dataSource || 'OFFLINE'];
            const warming = (asset.warmup || '0/20') !== '20/20';
            const sig = signals[asset.symbol];
            const isOpen = expanded === asset.symbol;
            const pending = !sig && warming ? snapshots[asset.symbol]?.pendingFactors : undefined;
            const factors = sig?.scoreBreakdown || pending || [];
            const sc = sig ? totalScore(sig.scoreBreakdown) : 0;
            const scMax = sig ? maxScore(sig.scoreBreakdown) : 0;
            const entry = hasSignal && sig ? entryGate(sig, asset.price) : null;
            const knowledgeGate = hasSignal ? gateOf(asset, sig) : null;
            const gate = knowledgeGate && entry?.reasons.length
              ? { ...knowledgeGate, pass: false, blocked: true, reasons: [...knowledgeGate.reasons, ...entry.reasons] }
              : knowledgeGate;

            return (
              <div
                key={asset.symbol}
                onClick={() => onSelectAsset(asset)}
                className={`p-4 rounded-xl cursor-pointer transition-all border ${
                  isSelected
                    ? 'bg-sky-950/40 border-sky-500 shadow-lg shadow-sky-950'
                    : 'bg-[#0b0f19] border-[#1e2b48] hover:border-slate-600 hover:bg-[#12192b]'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <div className="font-mono font-bold text-sm text-slate-100 flex items-center gap-1.5">
                      <span>#{asset.symbol}</span>
                      {hasSignal && (
                        <span className="w-2 h-2 rounded-full bg-emerald-400 radar-pulse"></span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400">{asset.name}</div>
                  </div>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#17223b] text-slate-400">
                    {asset.category}
                  </span>
                </div>

                {/* Nguồn dữ liệu + thời gian cập nhật */}
                <div className="flex items-center gap-1.5 mb-1">
                  <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded border font-bold ${src.cls}`}>
                    {src.label}
                  </span>
                  <span className="text-[9px] text-slate-500 font-mono" title={asset.sourceName}>
                    {asset.sourceName || '—'} · {timeAgo(asset.updatedAt)}
                  </span>
                  {warming && (
                    <span className="text-[9px] text-amber-400/80 font-mono" title="Đang thu thập mẫu giá cho engine">
                      ⏳{asset.warmup}
                    </span>
                  )}
                </div>

                <div className="flex items-baseline justify-between font-mono my-2">
                  <span className="text-base font-bold text-slate-100">
                    {asset.price.toFixed(asset.digits)}
                  </span>
                  <span className={`text-xs font-semibold flex items-center ${isPositive ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {isPositive ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}
                    {isPositive ? '+' : ''}{asset.change24h}%
                  </span>
                </div>

                {/* Điểm định hướng vĩ mô (Blueprint §9.2) — chỉ 4 mã nghiên cứu */}
                {RESEARCH_SYMBOLS.includes(asset.symbol) && (
                  <div className="flex items-center justify-between text-[10px] pt-1.5 font-mono">
                    <span className="text-slate-500" title="Điểm định hướng từ yếu tố vĩ mô (FRED) + cấu trúc giá">Vĩ mô:</span>
                    {dirScores[asset.symbol] ? (
                      <span className={`font-bold px-1.5 py-0.5 rounded ${
                        dirScores[asset.symbol].bias === 'TĂNG' ? 'bg-emerald-950 text-emerald-400'
                        : dirScores[asset.symbol].bias === 'GIẢM' ? 'bg-rose-950 text-rose-400'
                        : 'bg-[#17223b] text-slate-400'
                      }`} title={`Bao phủ ${dirScores[asset.symbol].coveragePct}% — xem tab NGHIÊN CỨU`}>
                        {directionBadge(dirScores[asset.symbol])}
                      </span>
                    ) : (
                      <span className="text-slate-600">{fredLoaded ? '—' : '⏳'}</span>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-between text-[11px] pt-2 border-t border-[#1e2b48] font-mono">
                  <span className="text-slate-400">Spread: {asset.spread} p</span>
                  <div className="flex items-center gap-1.5">
                    {hasSignal ? (
                      <span className={`font-bold px-1.5 py-0.5 rounded text-[10px] ${
                        asset.signalDir === 'BUY' ? 'bg-emerald-950 text-emerald-400' : 'bg-rose-950 text-rose-400'
                      }`}>
                        {asset.signalDir} ({asset.quality})
                      </span>
                    ) : (
                      <span className="text-slate-400">Đang quét...</span>
                    )}
                    {/* Cổng RADAR — lọc nhiễu bằng kho kiến thức */}
                    {entry && <span className="text-[10px] rounded bg-slate-800 px-2 py-1">
                      RR TP1 {entry.rr.toFixed(2)}{entry.reasons.length > 0 && ` · ${entry.reasons.join(' · ')}`}
                    </span>}
                    {gate && (
                      <span
                        title={gate.blocked ? gate.reasons.join(' | ') : gate.warnings.length ? gate.warnings.join(' | ') : 'Qua cổng kiểm duyệt'}
                        className={`flex items-center gap-1 font-bold px-1.5 py-0.5 rounded text-[10px] border ${
                          gate.blocked
                            ? 'bg-rose-950 text-rose-300 border-rose-800'
                            : gate.warnings.length
                              ? 'bg-amber-950 text-amber-300 border-amber-800'
                              : 'bg-emerald-950/50 text-emerald-500 border-emerald-900'
                        }`}
                      >
                        {gate.blocked ? <ShieldX size={11} /> : gate.warnings.length ? <ShieldAlert size={11} /> : <ShieldCheck size={11} />}
                        {gate.blocked ? 'CỔNG CHẶN' : gate.warnings.length ? 'CỔNG CẢNH BÁO' : 'QUA CỔNG'}
                      </span>
                    )}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpanded(isOpen ? null : asset.symbol);
                      }}
                      title="Xem chi tiết từng tiêu chí quét"
                      className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border transition-all ${
                        isOpen
                          ? 'bg-sky-500/20 border-sky-500/50 text-sky-300'
                          : 'bg-[#17223b] border-[#243356] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <ScanSearch size={11} />
                      Chi tiết
                      <ChevronDown size={11} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
                    </button>
                  </div>
                </div>

                {/* Chi tiết từng tiêu chí quét */}
                {isOpen && (
                  <div
                    className="mt-2 pt-2 border-t border-[#1e2b48] space-y-2"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-bold text-slate-200">CHI TIẾT QUÉT #{asset.symbol}</span>
                      {pending && (
                        <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300">
                          TẠM TÍNH ({asset.warmup})
                        </span>
                      )}
                      {sig && (
                        <span className="font-mono text-slate-400">
                          Điểm <strong className="text-sky-300">{sc}</strong>/{scMax}
                          {sig.verdict && <span className="text-slate-500"> · {sig.verdict}</span>}
                        </span>
                      )}
                    </div>
                    {sig?.engineName && (
                      <div className="text-[10px] text-slate-500">
                        Engine: <span className="text-slate-300">{sig.engineName}</span>
                        {sig.rationale && <span className="text-slate-500"> — {sig.rationale}</span>}
                      </div>
                    )}
                    {gate && (gate.blocked || gate.warnings.length > 0) && (
                      <div className={`text-[10px] p-2 rounded-lg border ${gate.blocked ? 'bg-rose-950/40 border-rose-800 text-rose-300' : 'bg-amber-950/40 border-amber-800 text-amber-300'}`}>
                        <span className="font-bold">{gate.blocked ? '🚫 Cổng RADAR chặn tín hiệu này:' : '⚠️ Cổng RADAR cảnh báo:'}</span>
                        <ul className="list-disc ml-4 mt-1 space-y-0.5">
                          {[...gate.reasons, ...gate.warnings].map((r, i) => <li key={i}>{r}</li>)}
                        </ul>
                      </div>
                    )}
                    {factors.length === 0 ? (
                      <div className="text-[11px] text-slate-500">
                        {warming
                          ? `Engine đang thu thập mẫu giá (${asset.warmup}) — đủ 20/20 mới chấm điểm.`
                          : 'Chưa có dữ liệu chấm điểm cho mã này.'}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {factors.map((f) => (
                          <div key={f.id} className="space-y-0.5">
                            <div className="flex items-center justify-between text-[11px]">
                              <span className="text-slate-300 flex items-center gap-1.5">
                                <span className={f.passed ? 'text-emerald-400' : 'text-slate-500'}>
                                  {f.passed ? '✓' : '○'}
                                </span>
                                {f.label}
                              </span>
                              <span className="font-mono text-slate-400">
                                <strong className={f.passed ? 'text-slate-200' : 'text-slate-500'}>{f.points}</strong>/{f.maxPoints}
                              </span>
                            </div>
                            <div className="w-full bg-[#17223b] h-1 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full ${f.passed ? 'bg-sky-400' : 'bg-slate-600'}`}
                                style={{ width: `${f.maxPoints > 0 ? (f.points / f.maxPoints) * 100 : 0}%` }}
                              />
                            </div>
                            {f.detail && <div className="text-[10px] text-slate-500 pl-4">{f.detail}</div>}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="text-[10px] text-slate-500">
                      Nguồn: <span className="font-mono">{asset.sourceName || '—'}</span> · Cập nhật {timeAgo(asset.updatedAt)}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
