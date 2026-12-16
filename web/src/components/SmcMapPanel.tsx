import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { JournalEntry } from '../types';
import { pipSizeOf } from '../lib/account';
import { deriveEURGBP, M5, readSilverBars } from '../lib/m5Shadow';
import { marketClosed } from '../lib/sessions';
import { aggregateM15, latestTrade, M15, MIN_M15, structure, type Bar15 } from '../lib/smcMap';
import { getTdCache } from '../lib/tdStore';

const clock = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const date = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit' });
const stamp = (t: number) => t ? clock.format(t) + ' ' + date.format(t) + ' VN' : '—';
const price = (s: string, p: number) => p.toFixed(1 - Math.log10(pipSizeOf(s)));

function readMap(symbol: string, now: number) {
  if (symbol === 'XAGUSD') {
    const silver = readSilverBars(now);
    const at = silver.length ? silver[silver.length - 1].t + M5 : 0;
    return { bars: aggregateM15(silver, now), at, source: 'Gold-API · bạc M5 gom từ mẫu giá' };
  }
  const cache = getTdCache();
  const asOf = (s: string) => cache?.utcAsOf?.[s] ?? 0;
  const data = (s: string) => {
    const rows = cache?.candles[s];
    return Array.isArray(rows) ? rows.filter(Boolean) : [];
  };
  const cross = symbol === 'EURGBP';
  // Nến tạm lúc TD trả về không tự trở thành nến đóng theo đồng hồ của tab.
  const at = Math.min(now, cross ? Math.min(asOf('EURUSD'), asOf('GBPUSD')) : asOf(symbol));
  const input = cross ? deriveEURGBP(data('EURUSD'), data('GBPUSD')) : data(symbol);
  return { bars: aggregateM15(input, at), at, source: cross ? 'TwelveData M5 · EURUSD/GBPUSD' : 'TwelveData M5' };
}

type Drawing = ReturnType<typeof structure> & {
  bars: Bar15[]; symbol: string; trade: ReturnType<typeof latestTrade>;
};

function draw(canvas: HTMLCanvasElement, { bars, symbol, zones, levels, poc, trade }: Drawing) {
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = window.devicePixelRatio || 1;
  if (!ctx || !w || !h) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.scale(dpr, dpr);
  const style = getComputedStyle(canvas);
  const font = style.getPropertyValue('--font-mono').trim() || style.fontFamily;
  const right = w - 108, top = 22, bottom = h - 40;
  const full = bars.filter(b => !b.incomplete);
  const marks: [string, number, string][] = trade ? [
    ['Entry', trade.entryPrice, '#7dd3fc'], ['SL', trade.stopLoss, '#fb7185'], ['TP', trade.takeProfit, '#34d399'],
  ] : [];
  const prices = marks.map(m => m[1]);
  const low = Math.min(...full.map(b => b.l), ...prices), high = Math.max(...full.map(b => b.h), ...prices);
  const y = (p: number) => high === low ? (top + bottom) / 2 : top + (high - p) / (high - low) * (bottom - top);
  let gaps = 0;
  const slots = bars.map((b, i) => {
    if (i && b.t > bars[i - 1].t + M15) gaps++;
    return i + gaps;
  });
  const dx = (right - 12) / (bars.length + gaps);
  const x = (i: number) => 6 + (slots[i] + 0.5) * dx;
  const timeX = (iso: string) => {
    const t = Date.parse(iso), next = bars.findIndex(b => b.t > t);
    const i = next < 0 ? bars.length - 1 : Math.max(0, next - 1);
    return x(i) + dx * (Math.min(1, (t - bars[i].t) / M15) - 0.5);
  };
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, dash: number[] = []) => {
    ctx.strokeStyle = color; ctx.setLineDash(dash);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  };
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = 'bold ' + Math.min(44, right / 8) + 'px ' + font;
  ctx.fillStyle = '#94a3b81c';
  ctx.fillText(symbol + ' · M15', right / 2, h / 2);
  ctx.font = '11px ' + font;
  const stride = Math.max(1, Math.ceil(68 / dx));
  for (let i = Math.floor(stride / 2); i < bars.length; i += stride) {
    line(x(i), 0, x(i), bottom + 16, '#172338');
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(clock.format(bars[i].t), x(i), h - 12);
  }
  for (let i = 0; i <= 6; i++) {
    const row = top + (bottom - top) * i / 6;
    line(0, row, right, row, '#1b2941');
  }
  for (const z of zones) {
    const color = z.kind === 'OB' ? '#fb923c' : '#c084fc';
    const a = x(z.from) - dx / 2, b = x(z.to) + dx / 2;
    ctx.fillStyle = color + (z.mitigatedAt === null ? '36' : '16');
    ctx.fillRect(a, y(z.hi), b - a, Math.max(1, y(z.lo) - y(z.hi)));
    for (const p of [z.hi, z.lo]) line(a, y(p), b, y(p), color + (z.mitigatedAt === null ? 'ce' : '55'));
  }
  bars.forEach((b, i) => {
    if (b.incomplete) return;
    const color = b.c >= b.o ? '#2dd4bf' : '#fb7185';
    line(x(i), y(b.h), x(i), y(b.l), color);
    ctx.fillStyle = color;
    ctx.fillRect(x(i) - dx * 0.32, y(Math.max(b.o, b.c)), dx * 0.64, Math.max(1, Math.abs(y(b.o) - y(b.c))));
  });
  for (const l of levels) {
    const py = y(l.price);
    line(x(l.from), py, x(l.to), py, '#bae6fd', [4, 3]);
    ctx.fillStyle = '#bae6fd';
    ctx.fillText(l.kind, (x(l.from) + x(l.to)) / 2, py + (l.kind === 'EQH' ? -9 : 9));
  }
  if (trade) {
    const a = timeX(trade.openTime), b = timeX(trade.closeTime);
    for (const [, p, color] of marks) {
      ctx.fillStyle = color;
      ctx.fillRect(a - 3, y(p) - 3, 6, 6);
      line(a, y(p), b, y(p), color);
      line(b, y(p), right, y(p), color + '88', [2, 4]);
    }
  }
  if (poc !== null) {
    line(0, y(poc), right, y(poc), '#facc15');
    marks.push(['POC', poc, '#facc15']);
  }
  // Tách nhãn gần nhau, giữ đường nối về đúng mức giá.
  marks.sort((a, b) => b[1] - a[1]);
  const rows: number[] = [];
  ctx.textAlign = 'right';
  marks.forEach(([name, p, color], i) => {
    const row = Math.min(bottom + 8 - (marks.length - i - 1) * 20, Math.max(y(p), (rows[i - 1] ?? 0) + 20));
    rows.push(row);
    line(right, y(p), right + 7, row, color);
    ctx.fillStyle = color + '22';
    ctx.fillRect(right + 7, row - 9, w - right - 7, 18);
    ctx.fillStyle = color;
    ctx.fillText(name + ' ' + price(symbol, p), w - 5, row);
  });
  ctx.fillStyle = '#94a3b8';
  for (let i = 0; i <= (high === low ? 0 : 6); i++) {
    const p = low + (high - low) * i / 6;
    if (rows.every(row => Math.abs(row - y(p)) > 16)) ctx.fillText(price(symbol, p), w - 5, y(p));
  }
}

export function SmcMapPanel({ symbol, journal }: { symbol: string; journal: JournalEntry[] }) {
  const [now, setNow] = useState(Date.now);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('td-updated', refresh);
    return () => { clearInterval(timer); window.removeEventListener('td-updated', refresh); };
  }, []);
  const { bars, at, source } = useMemo(() => readMap(symbol, now), [symbol, now]);
  const full = useMemo(() => bars.filter(b => !b.incomplete), [bars]);
  const last = full.length ? full[full.length - 1].t + M15 : 0;
  const map = useMemo(() => {
    if (full.length < MIN_M15) return null;
    const trade = latestTrade(journal, symbol, full[0].t, last);
    return { ...structure(bars, symbol), symbol, bars, trade };
  }, [bars, full, symbol, journal, last]);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el || !map) return;
    const paint = () => draw(el, map);
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    window.addEventListener('resize', paint);
    paint();
    return () => { observer.disconnect(); window.removeEventListener('resize', paint); };
  }, [map]);

  const closed = marketClosed(new Date(now));
  const stale = now - last >= (symbol === 'XAGUSD' ? M15 : 3 * M15);
  const status = closed ? 'Đóng cửa' : !map ? 'Thiếu dữ liệu' : stale ? 'Dữ liệu cũ' : 'Nến đã đóng';
  const ob = map?.zones.filter(z => z.kind === 'OB').length ?? 0;
  const trade = map?.trade;
  return (
    <section className="glass-panel w-full min-w-0 py-3 space-y-3 text-xs text-slate-300 [&>div]:px-3" aria-label="Bản đồ SMC khung 15m">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-bold text-slate-100">Bản đồ SMC khung 15m</h3>
        <span className="font-mono text-sky-300">{symbol} · {full.length} nến</span>
        <span className={'ml-auto rounded px-2 py-1 ' + (closed || stale || !map
          ? 'bg-amber-500/10 text-amber-300' : 'bg-emerald-500/10 text-emerald-300')}>{status}</span>
      </div>
      <div className="text-slate-400">{source} · Cập nhật {stamp(at)} · Đóng M15 {stamp(last)} · Độc lập với TradingView</div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono">
        <span className="text-orange-400">OB (cam)</span><span className="text-purple-400">FVG (tím)</span>
        <span className="text-sky-200">EQH/EQL (đứt)</span><span className="text-yellow-300">POC (vàng)</span>
        <span>Entry/SL/TP · lệnh đã đóng</span>
      </div>
      {map ? <>
        <canvas ref={canvas} className="block w-full h-[360px] bg-[#080c14] font-mono"
          role="img" aria-label={'Bản đồ SMC ' + symbol + ' M15, giờ Việt Nam'} />
        <p className="sr-only">{full.length} nến hoàn chỉnh, {ob} OB, {map.zones.length - ob} FVG,
          {' '}{map.levels.length} mức EQH/EQL. POC {map.poc === null ? 'không xác định' : price(symbol, map.poc)}.</p>
        {trade && <p className="px-3 font-mono">Đóng {stamp(Date.parse(trade.closeTime))} · Entry {price(symbol, trade.entryPrice)}
          {' · '}SL {price(symbol, trade.stopLoss)} · TP {price(symbol, trade.takeProfit)}</p>}
      </> : <p className="mx-3 rounded-lg bg-slate-950/50 p-5 text-center text-amber-300">
        Thiếu dữ liệu · chưa đủ nến M15 ({full.length}/{MIN_M15})
      </p>}
      <p className="px-3 text-[11px] text-slate-400">Chỉ hiển thị, không tham gia quyết định giao dịch.
        POC là proxy theo biên độ nến, không phải volume thật.</p>
    </section>
  );
}
