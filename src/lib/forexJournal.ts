import { item } from './sync/model';
import { marketKv } from './marketKv';
/**
 * forexJournal.ts — NHẬT KÝ DỮ LIỆU FOREX (RAM + IndexedDB).
 * Mỗi 15 phút chụp 1 snapshot: giá + heatmap đa khung tự tính + tâm lý MyFxBook + tin HIGH.
 * Khi đầy, chỉ xoay phần lịch sử đã xác minh trên GitHub.
 */
import { heatmap, HEATMAP_SYMBOLS, HEATMAP_TFS } from './priceHistory';
import { getCachedOutlook } from './sentiment';

const SNAP_GAP_MS = 15 * 60_000;
export const MAX_SNAPS = 672;
export const KEEP_LOCAL_SNAPS = 192;

type SnapKey = string | number;
interface BackupWindow {
  floorAt: number;
  syncedThroughAt: number;
  verified?: readonly SnapKey[];
}

export interface ForexSnap {
  rotated?: true; // Đánh dấu cửa sổ xuất local kể từ lần xoay gần nhất.
  backupId?: string; // Phân biệt hai lần chụp cùng mili giây, kể cả sau khi xóa kho.
  at: number;
  prices: Record<string, number>;
  /** { SYM: { minutes: pct|null } } */
  heat: Record<string, Record<number, number | null>>;
  /** { SYM: { longPct, shortPct } } — từ cache MyFxBook */
  sentiment: Record<string, { l: number; s: number }>;
  newsHigh: number;
  /** Tiêu đề tin HIGH trong cửa sổ lúc snapshot */
  newsTop: string[];
}

const read = marketKv.journal.get;

/** Trả về các bản cần GIỮ, theo nguyên thứ tự ghi. */
export function planRotation<T extends { at: number; backupId?: string }>(
  snaps: T[], floorAt: number, syncedThroughAt: number, keepLocal: number, maxSnaps: number,
  verified?: ReadonlySet<SnapKey>,
): T[] {
  if (snaps.length < maxSnaps || keepLocal >= snaps.length ||
      !Number.isFinite(floorAt) || floorAt <= 0 || !Number.isFinite(syncedThroughAt) ||
      syncedThroughAt < floorAt) return snaps;
  const newest = new Set(snaps.map((_, i) => i)
    .sort((a, b) => snaps[b].at - snaps[a].at || b - a)
    .slice(0, Math.max(0, keepLocal)));
  return snaps.filter((s, i) => newest.has(i) || !(floorAt <= s.at && s.at <= syncedThroughAt) ||
    (verified !== undefined && !verified.has(s.backupId ?? s.at)));
}

export function getForexJournal(): ForexSnap[] {
  return read();
}

export function journalForExport(): ForexSnap[] {
  const journal = read();
  if (!journal.some((s) => s.rotated)) return journal;
  return journal.slice().sort((a, b) => a.at - b.at).slice(-KEEP_LOCAL_SNAPS);
}

export function lastSnapAt(): number {
  const a = read();
  return a.length ? a[a.length - 1].at : 0;
}

function buildSnap(prices: Record<string, number>, newsHigh: number, newsTop: string[] = []): ForexSnap {
  const outlook = getCachedOutlook();
  const sentiment: Record<string, { l: number; s: number }> = {};
  for (const s of HEATMAP_SYMBOLS) {
    const row = outlook.find((r) => r.symbol === s);
    if (row) sentiment[s] = { l: row.longPct, s: row.shortPct };
  }
  return {
    backupId: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
    at: Date.now(),
    prices: { ...prices },
    heat: heatmap(),
    sentiment,
    newsHigh,
    newsTop: newsTop.slice(0, 12),
  };
}

/** Chụp snapshot nếu đã quá 15 phút — trả về snap mới hoặc null (đầy kho cũng null). */
export function maybeForexSnapshot(prices: Record<string, number>, newsHigh: number, newsTop: string[] = [], sync?: BackupWindow): ForexSnap | null {
  if (Date.now() - lastSnapAt() < SNAP_GAP_MS) return null;
  return saveSnapshot(buildSnap(prices, newsHigh, newsTop), sync, true);
}

/** Kho đã chạm ngưỡng xoay chưa? */
export function isJournalFull(): boolean {
  return read().length >= MAX_SNAPS;
}

/** Chụp ngay 1 snapshot (nút tay). Xoay và ghi cùng giao dịch với hàng đợi D1. */
export function takeForexSnapshot(prices: Record<string, number>, newsHigh: number, newsTop: string[] = [], sync?: BackupWindow): ForexSnap | null {
  return saveSnapshot(buildSnap(prices, newsHigh, newsTop), sync, false);
}

function saveSnapshot(snap: ForexSnap, sync: BackupWindow | undefined, automatic: boolean) {
  const verified = sync?.verified && new Set(sync.verified);
  const after = marketKv.journal.change(a => {
    if (automatic && a.length && snap.at - a[a.length - 1].at < SNAP_GAP_MS) return a;
    const kept = sync && a.length >= MAX_SNAPS
      ? planRotation(a, sync.floorAt, sync.syncedThroughAt, KEEP_LOCAL_SNAPS, MAX_SNAPS, verified)
      : a;
    if (kept.length >= MAX_SNAPS) return a;
    return [...kept, kept.length < a.length ? { ...snap, rotated: true } : snap];
  }, a => item('snapshot', a[a.length - 1], snap.at));
  const saved = after[after.length - 1];
  return saved?.backupId === snap.backupId ? saved : null;
}

/** Xóa toàn bộ journal — CHỈ gọi khi user bấm nút (sau khi đã xuất). */
export function clearJournal(): void {
  // Không xóa snapshot vừa đến từ tab khác sau lúc xác nhận.
  const confirmed = new Set(read().map(s => s.backupId ?? s.at));
  marketKv.journal.change(a => a.filter(s => !confirmed.has(s.backupId ?? s.at)));
}

/** Dung lượng kho (byte, ước tính) */
export function journalSize(): number {
  return marketKv.journal.size;
}

/** Xu hướng heatmap của 1 mã trong snapshot: số khung xanh - số khung đỏ */
export function heatBias(snap: ForexSnap, symbol: string): number {
  const row = snap.heat[symbol];
  if (!row) return 0;
  let b = 0;
  for (const tf of HEATMAP_TFS) {
    const v = row[tf];
    if (v === null) continue;
    if (v > 0) b++;
    else if (v < 0) b--;
  }
  return b;
}
