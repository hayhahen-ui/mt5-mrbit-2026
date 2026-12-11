# BRIEF GPT CODE — Wave A kho dữ liệu MT5-MRBIT-2026

Chào GPT, đây là Muse. Relay 3 bên user chốt: Muse soạn brief → ML AI soi
spec (xong, verdict ĐẠT HƯỚNG + 3 điểm sửa đã gộp vào spec dưới) → **GPT
code, chỉ trả unified diff, KHÔNG tự push/merge** → Muse kiểm chứng trên
clone sạch → user merge. Trả lời tiếng Việt.

Repo: `hayhahen-ui/mt5-mrbit-2026`, base main `d7a4054`. Repo có 2 cây
trùng `src/` + `web/src/` — mỗi file sửa phải sửa CẢ HAI cây y hệt
(DashboardStrip.tsx không đụng). Code hiện tại của từng file nằm cuối brief
(bản `web/src/`, cây `src/` giống hệt ở 7 file liên quan — ML AI đã diff
xác minh). `useMarketData.ts` chỉ trích đoạn liên quan kèm số dòng.

## Spec chốt Wave A

### A1. Rotation journal forex
- Hằng số: `MAX_SNAPS = 672` (giữ nguyên), thêm `KEEP_LOCAL_SNAPS = 192`.
- Hàm thuần `planRotation(snaps, floorAt, syncedThroughAt, keepLocal,
  maxSnaps)` trong `forexJournal.ts`: chỉ xoay khi `snaps.length >=
  maxSnaps`; xóa TOÀN BỘ snapshot đủ điều kiện mỗi lượt. Đủ điều kiện =
  nằm ngoài `keepLocal` bản mới nhất VÀ `floorAt <= at <= syncedThroughAt`.
  Không đủ điều kiện → không xóa bản nào.
- `takeForexSnapshot(prices, newsHigh, newsTop, sync?)` và
  `maybeForexSnapshot(...)` nhận thêm tham số tùy chọn
  `sync?: { floorAt: number; syncedThroughAt: number }`. Khi đầy: chạy
  rotation theo plan rồi ghi snapshot mới trong cùng lượt; vẫn đầy (không
  xoay được) → trả null như cũ. `forexJournal.ts` KHÔNG import ghSync
  (tránh vòng import).
- Caller truyền sync state: `useMarketData.ts` (dòng ~192) và
  `ForexJournalPanel.tsx` handleSnap đọc `ghSyncStatus()` từ ghSync.
- `ghSync.ts`: SyncState thêm `floorAt` (min at đã đẩy thành công, 0 nếu
  chưa). `ghSyncNow`: checkpoint sau mỗi file PUT thành công (cập nhật
  lastAt/floorAt theo file đó, lưu state ngay); `setSyncState` lỗi
  (localStorage đầy) phải nổi lên: lưu cờ lỗi trong bộ nhớ + export để
  heartbeat A3 hiển thị, không nuốt lặng.
- UI ForexJournalPanel: banner đầy kho đổi thành trạng thái xoay kho:
  đã backup tới mốc nào (fmtTime(syncedThroughAt)), export local sau xoay
  chỉ còn tối đa 192 bản gần nhất — full history trên GitHub nhánh data.
  Nút xóa tay giữ nguyên.

### A2. Trần Neural IndexedDB
- Hằng số trong `neural/repository.ts`: `NEURAL_MAX_RECORDS = 200_000`,
  `NEURAL_WARN_RECORDS = 160_000`.
- `saveNeuralRecord`: khi tổng bản ghi IDB >= trần → DỪNG ghi neural
  (không ghi nóng, không ghi lạnh), trả false; trạng thái trần export để
  UI banner. Đếm bằng `idbCount` (chính xác), cache count trong bộ nhớ,
  cập nhật khi ghi thành công; khởi tạo lười (lazy) lần ghi đầu.
  Lưu ý saveNeuralRecord đang đồng bộ (sync) — giữ chữ ký sync, count
  cache bất đồng bộ nạp nền; trước khi cache sẵn sàng thì cho ghi
  (không chặn oan), sau khi biết count >= trần mới chặn.
- Gọi `navigator.storage.persist()` 1 lần khi mở cockpit (đặt ở nơi hợp
  lý, vd StorageMeter useEffect hoặc repository init — khai rõ).
- KHÔNG xóa bản ghi IDB nào trong Wave A (xoay IDB là spec riêng sau).

### A3. Heartbeat dữ liệu (StorageMeter mở rộng)
- Hiển thị: snapshot journal cuối (lastSnapAt), sync GitHub cuối
  (ghSyncStatus().lastOk + backup tới mốc lastAt), lỗi setSyncState nếu
  có, Neural count/trần + cảnh báo vàng >=160k, đỏ/dừng >=200k.
  Bytes IDB ghi rõ là ước tính.

## Ràng buộc cứng
- Loss-safe: không xóa dữ liệu chưa xác minh backup (floorAt là sàn —
  chống clock skew: snap at < floorAt không bao giờ bị xoay xóa).
- Không đổi luật tín hiệu/ngưỡng/engine. Chỉ sửa đúng file đã khai:
  `lib/forexJournal.ts`, `lib/ghSync.ts`, `hooks/useMarketData.ts`,
  `components/ForexJournalPanel.tsx`, `components/StorageMeter.tsx`,
  `lib/neural/repository.ts` (mỗi file × 2 cây) + test mới
  `test-rotation.ts` ở gốc repo.
- Test mới phủ planRotation: đầy+sync đủ → xóa đúng tập đủ điều kiện,
  giữ 192 mới nhất; đầy+sync thiếu → 0 bản bị xóa; snap at < floorAt
  không bị xóa; chưa đầy → không xoay; biên keepLocal/maxSnaps.
  Chạy bằng `node --loader ./ts-resolve-loader.mjs test-rotation.ts`
  như 6 file test hiện có (103/103 pass baseline). Lưu ý: test import
  forexJournal sẽ kéo priceHistory/sentiment — nếu vướng localStorage
  lúc import thì tách planRotation sang module thuần riêng
  `lib/rotation.ts` (× 2 cây) và khai rõ trong diff.
- Diff: unified diff, context >=1 dòng mỗi đầu hunk, số dòng bắt đầu +
  count đúng (count gồm context), theo thứ tự file. Kèm SHA-256 của
  từng file đích sau sửa. Kèm số test đã chạy thật (pass/fail từng file)
  — chưa chạy thì nói chưa chạy, không báo pass.
- Không dán secret/PAT/domain chưa công khai vào diff hay báo cáo.

## Code hiện tại (base d7a4054)

### web/src/lib/forexJournal.ts
```
/**
 * forexJournal.ts — NHẬT KÝ DỮ LIỆU FOREX (append-only, localStorage).
 * Mỗi 15 phút chụp 1 snapshot: giá + heatmap đa khung tự tính + tâm lý MyFxBook + tin HIGH.
 * Không bao giờ tự xóa — chỉ cắt trần 192 bản ghi (~48 giờ).
 */
import { heatmap, HEATMAP_SYMBOLS, HEATMAP_TFS } from './priceHistory';
import { getCachedOutlook } from './sentiment';

const KEY = 'nexuspilot-forex-journal-v1';
const SNAP_GAP_MS = 15 * 60_000;
export const MAX_SNAPS = 672; // ~7 ngày — đầy thì DỪNG GHI + báo user, KHÔNG tự xóa

export interface ForexSnap {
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

function read(): ForexSnap[] {
  try {
    const raw = localStorage.getItem(KEY);
    const a = raw ? JSON.parse(raw) : [];
    return Array.isArray(a) ? a : [];
  } catch { return []; }
}

function write(a: ForexSnap[]) {
  try { localStorage.setItem(KEY, JSON.stringify(a)); } catch { /* bỏ qua */ }
}

export function getForexJournal(): ForexSnap[] {
  return read();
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
    at: Date.now(),
    prices: { ...prices },
    heat: heatmap(),
    sentiment,
    newsHigh,
    newsTop: newsTop.slice(0, 12),
  };
}

/** Chụp snapshot nếu đã quá 15 phút — trả về snap mới hoặc null (đầy kho cũng null). */
export function maybeForexSnapshot(prices: Record<string, number>, newsHigh: number, newsTop: string[] = []): ForexSnap | null {
  if (Date.now() - lastSnapAt() < SNAP_GAP_MS) return null;
  return takeForexSnapshot(prices, newsHigh, newsTop);
}

/** Kho đã đầy chưa (đầy → dừng ghi, giữ 100% dữ liệu cũ, chờ user). */
export function isJournalFull(): boolean {
  return read().length >= MAX_SNAPS;
}

/** Chụp ngay 1 snapshot (nút tay). Trả null nếu kho đã đầy (không tự xóa). */
export function takeForexSnapshot(prices: Record<string, number>, newsHigh: number, newsTop: string[] = []): ForexSnap | null {
  const a = read();
  if (a.length >= MAX_SNAPS) return null; // DỪNG — không shift xóa dữ liệu cũ
  const snap = buildSnap(prices, newsHigh, newsTop);
  a.push(snap);
  write(a);
  return snap;
}

/** Xóa toàn bộ journal — CHỈ gọi khi user bấm nút (sau khi đã xuất). */
export function clearJournal(): void {
  try { localStorage.removeItem(KEY); } catch { /* noop */ }
}

/** Dung lượng kho (byte, ước tính) */
export function journalSize(): number {
  try { return (localStorage.getItem(KEY) || '').length * 2; } catch { return 0; }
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
```

### web/src/lib/ghSync.ts
```
/**
 * ghSync.ts — Đồng bộ masterdata lên GitHub (nhánh `data`) để dữ liệu
 * luôn sẵn có trong hệ thống, kể cả khi xóa local hay đổi máy.
 * - Ghi: snapshot journal → forex/YYYY-MM-DD.jsonl (append qua Contents API).
 * - PAT fine-grained của user lưu localStorage (như Trade.2026), quyền Contents: read+write
 *   trên repo hayhahen-ui/mt5-mrbit-2026.
 * - Nhánh `data` tách khỏi `main` để không trigger Vercel rebuild.
 */
import { getForexJournal, ForexSnap } from './forexJournal';

const REPO = 'hayhahen-ui/mt5-mrbit-2026';
const BRANCH = 'data';
const PAT_KEY = 'nexuspilot-gh-pat-v1';
const SYNC_KEY = 'nexuspilot-gh-sync-v1';
const AUTO_KEY = 'nexuspilot-gh-autosync-v1';

export function getGhPat(): string {
  try { return localStorage.getItem(PAT_KEY) || ''; } catch { return ''; }
}
export function setGhPat(p: string) {
  try { p ? localStorage.setItem(PAT_KEY, p.trim()) : localStorage.removeItem(PAT_KEY); } catch { /* noop */ }
}
export function ghPatHint(): string {
  const p = getGhPat();
  return p ? `••••${p.slice(-4)}` : '';
}
export function ghAutoSync(): boolean {
  try { return localStorage.getItem(AUTO_KEY) === '1'; } catch { return false; }
}
export function setGhAutoSync(v: boolean) {
  try { localStorage.setItem(AUTO_KEY, v ? '1' : '0'); } catch { /* noop */ }
}

interface SyncState { lastAt: number; lastOk: string; pushed: number }
function getSyncState(): SyncState {
  try {
    const raw = localStorage.getItem(SYNC_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* noop */ }
  return { lastAt: 0, lastOk: '', pushed: 0 };
}
function setSyncState(s: SyncState) {
  try { localStorage.setItem(SYNC_KEY, JSON.stringify(s)); } catch { /* noop */ }
}
export function ghSyncStatus(): SyncState { return getSyncState(); }

async function gh(path: string, pat: string, init?: RequestInit): Promise<any> {
  const r = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${pat}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`GitHub ${r.status}: ${t.slice(0, 160) || r.statusText}`);
  }
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}

const b64encode = (s: string) =>
  btoa(unescape(encodeURIComponent(s)));
const b64decode = (s: string) =>
  decodeURIComponent(escape(atob(s.replace(/\n/g, ''))));

/** Đảm bảo nhánh `data` tồn tại (tạo từ main nếu chưa có). */
async function ensureDataBranch(pat: string): Promise<void> {
  try {
    await gh(`/repos/${REPO}/git/ref/heads/${BRANCH}`, pat);
    return; // đã có
  } catch { /* chưa có → tạo */ }
  const main = await gh(`/repos/${REPO}/git/ref/heads/main`, pat);
  const sha = main?.object?.sha;
  if (!sha) throw new Error('Không lấy được SHA của main.');
  await gh(`/repos/${REPO}/git/refs`, pat, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha }),
  });
}

function dayPath(at: number): string {
  const d = new Date(at);
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `forex/${ymd}.jsonl`;
}

/**
 * Đẩy các snapshot mới (at > lastAt) lên nhánh data.
 * Trả về số snapshot đã đẩy.
 */
export async function ghSyncNow(): Promise<{ pushed: number; path: string }> {
  const pat = getGhPat();
  if (!pat) throw new Error('Chưa nhập GitHub PAT.');
  await ensureDataBranch(pat);
  const st = getSyncState();
  const fresh = getForexJournal().filter((s) => s.at > st.lastAt);
  if (fresh.length === 0) return { pushed: 0, path: '' };

  // Gom theo ngày (thường chỉ 1 file)
  const byDay = new Map<string, ForexSnap[]>();
  for (const s of fresh) {
    const p = dayPath(s.at);
    if (!byDay.has(p)) byDay.set(p, []);
    byDay.get(p)!.push(s);
  }

  let lastPath = '';
  for (const [path, snaps] of byDay) {
    const lines = snaps.map((s) => JSON.stringify(s)).join('\n') + '\n';
    let sha: string | undefined;
    let existing = '';
    try {
      const cur = await gh(`/repos/${REPO}/contents/${path}?ref=${BRANCH}`, pat);
      sha = cur.sha;
      existing = b64decode(cur.content || '');
      if (existing && !existing.endsWith('\n')) existing += '\n';
    } catch (e: any) {
      if (!String(e.message || '').includes('404')) throw e; // file chưa có → tạo mới
    }
    // Chống trùng: bỏ snapshot đã có trong file (so at)
    const have = new Set(
      existing.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l).at; } catch { return -1; } })
    );
    const newLines = snaps.filter((s) => !have.has(s.at)).map((s) => JSON.stringify(s)).join('\n');
    if (!newLines) continue;
    const content = b64encode(existing + newLines + '\n');
    await gh(`/repos/${REPO}/contents/${path}`, pat, {
      method: 'PUT',
      body: JSON.stringify({
        message: `masterdata forex ${path} (+${snaps.length} snapshots)`,
        content,
        branch: BRANCH,
        ...(sha ? { sha } : {}),
      }),
    });
    lastPath = path;
  }

  const maxAt = Math.max(...fresh.map((s) => s.at));
  const nst: SyncState = {
    lastAt: maxAt,
    lastOk: new Date().toISOString(),
    pushed: st.pushed + fresh.length,
  };
  setSyncState(nst);
  return { pushed: fresh.length, path: lastPath };
}

/** Liệt kê file masterdata trên nhánh data (để hiển thị dung lượng). */
export async function ghRemoteIndex(): Promise<{ path: string; size: number }[]> {
  const pat = getGhPat();
  if (!pat) throw new Error('Chưa nhập GitHub PAT.');
  await ensureDataBranch(pat);
  try {
    const tree = await gh(`/repos/${REPO}/git/trees/heads/${BRANCH}?recursive=1`, pat);
    const items = (tree?.tree || []).filter((t: any) => t.path?.startsWith('forex/') && t.path?.endsWith('.jsonl'));
    return items.map((t: any) => ({ path: t.path, size: t.size || 0 }));
  } catch (e: any) {
    if (String(e.message || '').includes('404')) return [];
    throw e;
  }
}

export function ghRemoteSizeCache(): { at: number; bytes: number; files: number } | null {
  try {
    const raw = localStorage.getItem('nexuspilot-gh-remote-v1');
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
export async function ghRefreshRemoteSize(): Promise<{ bytes: number; files: number }> {
  const idx = await ghRemoteIndex();
  const bytes = idx.reduce((a, f) => a + f.size, 0);
  try {
    localStorage.setItem('nexuspilot-gh-remote-v1', JSON.stringify({ at: Date.now(), bytes, files: idx.length }));
  } catch { /* noop */ }
  return { bytes, files: idx.length };
}

/** % bộ nhớ localStorage đã dùng (ước tính trên trần 5MB). */
export function localStorageUsage(): { bytes: number; pct: number } {
  let bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const v = localStorage.getItem(k) || '';
      bytes += (k.length + v.length) * 2;
    }
  } catch { /* noop */ }
  const CAP = 5 * 1024 * 1024;
  return { bytes, pct: Math.min(100, (bytes / CAP) * 100) };
}
```

### web/src/lib/neural/repository.ts
```
import { NeuralRecord } from './contracts';
import { idbAdd, idbPut, idbGetAll, idbClear, idbSizeEstimate } from '../idb';

/**
 * neural/repository.ts — 2 tầng lưu trữ (như Kaizen):
 * - NÓNG (localStorage, đồng bộ): 200 bản gần nhất.
 * - LẠNH (IndexedDB): toàn bộ lịch sử, append-only, không tự xóa.
 * - Dedup theo dedupKey: sự kiện gửi lại không tạo bản ghi trùng.
 * - Snapshot bất biến: deep-copy khi ghi.
 */

const KEY = 'nexuspilot-neural-v1';
const HOT = 200;
const MIGRATED_KEY = 'nexuspilot-neural-migrated-v1';

type StoredRecord = NeuralRecord & { id: string };
const toStored = (rec: NeuralRecord): StoredRecord =>
  ({ ...JSON.parse(JSON.stringify(rec)), id: rec.snapshot.setupId } as StoredRecord);

export function loadNeuralRecords(): NeuralRecord[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveHot(records: NeuralRecord[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(records.slice(-HOT)));
  } catch {
    /* kho đầy — giữ nguyên dữ liệu cũ, không tự xóa */
  }
}

/** Đọc TOÀN BỘ (IDB + nóng, khử trùng theo setupId). */
export async function loadNeuralRecordsAll(): Promise<NeuralRecord[]> {
  const hot = loadNeuralRecords();
  let cold: NeuralRecord[] = [];
  try {
    cold = await idbGetAll<NeuralRecord>('neural');
  } catch { /* IDB chưa sẵn sàng */ }
  const seen = new Set(hot.map((r) => r.snapshot.setupId));
  return [...cold.filter((r) => r && !seen.has(r.snapshot.setupId)), ...hot];
}

/** Di trú 1 lần: chuyển bản ghi cũ xuống IndexedDB. */
export async function migrateNeuralToIdb(): Promise<number> {
  try {
    if (localStorage.getItem(MIGRATED_KEY) === '1') return 0;
  } catch { /* noop */ }
  const all = loadNeuralRecords();
  if (all.length <= HOT) {
    try { localStorage.setItem(MIGRATED_KEY, '1'); } catch { /* noop */ }
    return 0;
  }
  const cold = all.slice(0, all.length - HOT);
  const movedIds = new Set<string>();
  for (const r of cold) {
    try {
      await idbAdd('neural', toStored(r));
      movedIds.add(r.snapshot.setupId);
    } catch {
      try { await idbPut('neural', toStored(r)); movedIds.add(r.snapshot.setupId); } catch { /* giữ lại local */ }
    }
  }
  if (movedIds.size === 0) return 0; // IDB không dùng được → không cắt gì cả
  const remaining = all.filter((r) => !movedIds.has(r.snapshot.setupId));
  saveHot(remaining);
  try { localStorage.setItem(MIGRATED_KEY, '1'); } catch { /* noop */ }
  return movedIds.size;
}

export function clearNeuralRecords(): void {
  try {
    localStorage.removeItem(KEY);
  } catch { /* noop */ }
  idbClear('neural').catch(() => { /* noop */ });
}

/**
 * Ghi bản ghi; trả về false nếu dedupKey đã tồn tại (T07).
 * Deep-copy snapshot để đảm bảo bất biến (T04).
 */
export function saveNeuralRecord(rec: NeuralRecord): boolean {
  const all = loadNeuralRecords();
  if (all.some((r) => r.snapshot.dedupKey === rec.snapshot.dedupKey)) return false;
  const frozen: NeuralRecord = JSON.parse(JSON.stringify(rec));
  all.push(frozen);
  saveHot(all);
  idbAdd('neural', toStored(frozen)).catch(() => idbPut('neural', toStored(frozen)).catch(() => { /* noop */ }));
  return true;
}

/** Truy vấn có giới hạn mới nhất trước (cache nóng). */
export function queryNeuralRecords(limit = 50): NeuralRecord[] {
  return loadNeuralRecords().slice(-limit).reverse();
}

export function countNeuralRecords(): number {
  return loadNeuralRecords().length;
}

/** Thống kê kho cho đồng hồ bộ nhớ. */
export async function neuralStoreStats(): Promise<{ hot: number; cold: number; coldBytes: number }> {
  const est = await idbSizeEstimate('neural').catch(() => ({ count: 0, bytes: 0 }));
  return { hot: loadNeuralRecords().length, cold: est.count, coldBytes: est.bytes };
}
```

### web/src/components/StorageMeter.tsx
```
import React, { useEffect, useState } from 'react';
import { HardDrive, AlertTriangle, CloudUpload, Trash2, Database, ChevronDown } from 'lucide-react';
import {
  localStorageUsage, ghRemoteSizeCache, getGhPat, ghSyncNow, ghRefreshRemoteSize,
} from '../lib/ghSync';
import { clearJournal, getForexJournal } from '../lib/forexJournal';
import { kaizenStoreStats } from '../lib/kaizen';
import { neuralStoreStats } from '../lib/neural/repository';
import { storageQuota } from '../lib/idb';

/**
 * Đồng hồ bộ nhớ 3 tầng:
 * - localStorage (~5MB): cache nóng + cấu hình — thanh % + báo đầy >85%.
 * - IndexedDB (hàng GB): nhật ký Kaizen/Neural đầy đủ — kho lạnh trên cùng máy.
 * - GitHub nhánh data: bản sao masterdata trên cloud.
 * Luật: chỉ user bấm tay mới xóa — hệ thống không bao giờ tự xóa.
 */
export const StorageMeter: React.FC<{ onChanged?: () => void }> = ({ onChanged }) => {
  const [usage, setUsage] = useState(() => localStorageUsage());
  const [syncing, setSyncing] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [idb, setIdb] = useState<{ k: string; hot: number; cold: number; bytes: number }[]>([]);
  const [quota, setQuota] = useState<{ quota: number; usage: number } | null>(null);
  const [, force] = useState(0);

  const refresh = () => {
    setUsage(localStorageUsage());
    Promise.all([kaizenStoreStats(), neuralStoreStats()])
      .then(([k, n]) => setIdb([
        { k: 'Kaizen', hot: k.hot, cold: k.cold, bytes: k.coldBytes },
        { k: 'Neural', hot: n.hot, cold: n.cold, bytes: n.coldBytes },
      ]))
      .catch(() => { /* IDB chưa sẵn sàng */ });
    storageQuota().then(setQuota).catch(() => { /* noop */ });
  };

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 60000);
    return () => clearInterval(id);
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
        <span className={textColor}>Bộ nhớ trình duyệt</span>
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
            <Database size={10} /> IndexedDB — kho lạnh (toàn bộ lịch sử):
          </div>
          {idb.map((r) => (
            <div key={r.k} className="flex justify-between text-slate-500">
              <span>{r.k}: {r.cold} bản lạnh + {r.hot} nóng</span>
              <span className="shrink-0">{fmtB(r.bytes)}</span>
            </div>
          ))}
          {quota && quota.quota > 0 && (
            <div className="flex justify-between text-slate-500">
              <span>Hạn mức trình duyệt cấp</span>
              <span className="shrink-0">{fmtB(quota.usage)} / {fmtB(quota.quota)}</span>
            </div>
          )}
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
          IndexedDB: {idb.map((r) => `${r.k} ${r.cold + r.hot} bản (${fmtB(r.bytes)})`).join(' · ')}
          {remote && <span>· GitHub: {remote.files} file, {kb(remote.bytes)}</span>}
        </div>
      )}

      {pct > 85 && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-red-500/10 border border-red-500/50 text-[11px] text-red-200">
          <AlertTriangle size={13} className="shrink-0" />
          <span><strong>BỘ NHỚ SẮP ĐẦY ({pct.toFixed(0)}%)</strong> — hãy đẩy lên GitHub rồi xóa local ngay.</span>
          <button
            onClick={handleSyncThenClear}
            disabled={syncing}
            className="ml-auto px-2.5 py-1 rounded bg-sky-500/15 border border-sky-500/40 text-sky-300 text-[10px] font-bold flex items-center gap-1 shrink-0 disabled:opacity-50"
          >
            <CloudUpload size={11} /> {syncing ? 'Đang đẩy…' : 'Đồng bộ & xóa local'}
          </button>
        </div>
      )}
      {pct > 85 && (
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
```

### web/src/components/ForexJournalPanel.tsx
```
import React, { useEffect, useState } from 'react';
import { Database, Camera, ChevronDown } from 'lucide-react';
import {
  heatmap, HEATMAP_SYMBOLS, HEATMAP_TFS, HEATMAP_TF_LABELS, latestPrices, pointCounts,
  priceHistorySize,
} from '../lib/priceHistory';
import { Download, Trash2, AlertTriangle } from 'lucide-react';
import { StorageMeter } from './StorageMeter';
import {
  getForexJournal, lastSnapAt, takeForexSnapshot, heatBias, ForexSnap,
  isJournalFull, clearJournal, journalSize, MAX_SNAPS,
} from '../lib/forexJournal';

function cellColor(v: number | null): string {
  if (v === null) return 'bg-[#17223b] text-slate-600';
  if (v === 0) return 'bg-[#17223b] text-slate-400';
  const a = Math.min(Math.abs(v) * 2, 0.85); // % càng lớn màu càng đậm
  return v > 0
    ? `text-emerald-300 font-bold`
    : `text-rose-300 font-bold`;
}

function cellBg(v: number | null): React.CSSProperties {
  if (v === null || v === 0) return {};
  const a = Math.min(Math.abs(v) * 1.5, 0.45);
  return { backgroundColor: v > 0 ? `rgba(16,185,129,${a})` : `rgba(244,63,94,${a})` };
}

function fmtTime(t: number): string {
  try {
    return new Date(t).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  } catch { return '—'; }
}

/**
 * NHẬT KÝ DỮ LIỆU FOREX — heatmap đa khung tự tính từ giá thật app thu thập
 * + snapshot 15 phút (giá/heatmap/sentiment/tin HIGH), append-only.
 */
export const ForexJournalPanel: React.FC = () => {
  const [hm, setHm] = useState(() => heatmap());
  const [counts, setCounts] = useState<Record<string, number>>(() => pointCounts());
  const [journal, setJournal] = useState<ForexSnap[]>(() => getForexJournal());
  const [showHist, setShowHist] = useState(false);
  const [, force] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      setHm(heatmap());
      setCounts(pointCounts());
      setJournal(getForexJournal());
    }, 60000);
    return () => clearInterval(id);
  }, []);

  const handleSnap = () => {
    try {
      const r = takeForexSnapshot(latestPrices(), 0);
      if (!r) { alert('Kho snapshot đã đầy — hãy xuất dữ liệu ra file trước khi xóa.'); return; }
      setJournal(getForexJournal());
      setHm(heatmap());
      setFull(isJournalFull());
      force((x) => x + 1);
    } catch { /* noop */ }
  };

  const [full, setFull] = useState(() => isJournalFull());

  const dl = (name: string, text: string, type: string) => {
    const b = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

  const exportJSON = () => {
    const rawHist = (() => { try { return localStorage.getItem('nexuspilot-pricehist-v1'); } catch { return null; } })();
    dl(`forex-masterdata-${stamp()}.json`, JSON.stringify({
      exportedAt: new Date().toISOString(),
      journal: getForexJournal(),
      priceHistory: rawHist ? JSON.parse(rawHist) : {},
    }, null, 1), 'application/json');
  };
  const exportCSV = () => {
    const rows = ['at,time,symbol,price,h5m,h15m,h1h,h4h,h24h,longPct,shortPct,newsHigh,newsTop'];
    for (const s of getForexJournal()) {
      const t = new Date(s.at).toISOString();
      for (const sym of HEATMAP_SYMBOLS) {
        const se = s.sentiment?.[sym];
        rows.push([s.at, t, sym, s.prices?.[sym] ?? '',
          s.heat?.[sym]?.[5] ?? '', s.heat?.[sym]?.[15] ?? '', s.heat?.[sym]?.[60] ?? '',
          s.heat?.[sym]?.[240] ?? '', s.heat?.[sym]?.[1440] ?? '',
          se?.l ?? '', se?.s ?? '', s.newsHigh ?? '',
          `"${(s.newsTop || []).join(' | ').replace(/"/g, "'")}"`].join(','));
      }
    }
    dl(`forex-masterdata-${stamp()}.csv`, rows.join('\n'), 'text/csv');
  };
  const handleClear = () => {
    if (!confirm('Xuất file backup trước khi xóa? (OK = đã xuất xong, xóa kho)')) return;
    clearJournal();
    setJournal([]);
    setFull(false);
  };
  const kb = (b: number) => (b / 1024).toFixed(1) + ' KB';

  const last = lastSnapAt();

  return (
    <div className="glass-panel p-5 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Database size={16} className="text-emerald-400" />
          <span className="font-bold text-sm text-slate-100">NHẬT KÝ DỮ LIỆU FOREX</span>
          <span className="text-[10px] font-mono text-slate-500">
            {journal.length} snapshot{last ? ` · mới nhất ${fmtTime(last)}` : ' · chưa có'}
          </span>
        </div>
        <div className="flex gap-1.5">
          <button
            onClick={handleSnap}
            className="px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold hover:bg-emerald-500/25 flex items-center gap-1"
          >
            <Camera size={11} /> Ghi snapshot ngay
          </button>
          <button
            onClick={exportJSON}
            title="Tải toàn bộ masterdata (journal + lịch sử giá) dạng JSON"
            className="px-3 py-1.5 rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-300 text-[10px] font-bold hover:bg-sky-500/25 flex items-center gap-1"
          >
            <Download size={11} /> JSON
          </button>
          <button
            onClick={exportCSV}
            title="Tải journal dạng CSV (mở bằng Excel)"
            className="px-3 py-1.5 rounded-lg bg-sky-500/15 border border-sky-500/40 text-sky-300 text-[10px] font-bold hover:bg-sky-500/25 flex items-center gap-1"
          >
            <Download size={11} /> CSV
          </button>
        </div>
      </div>
      {full && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/40 text-[11px] text-amber-200">
          <AlertTriangle size={13} className="shrink-0" />
          <span>Kho snapshot đã đầy ({MAX_SNAPS} bản) — đã <strong>DỪNG GHI</strong>, giữ nguyên 100% dữ liệu. Hãy xuất file backup rồi bấm xóa.</span>
          <button onClick={handleClear} className="ml-auto px-2.5 py-1 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[10px] font-bold flex items-center gap-1 shrink-0">
            <Trash2 size={11} /> Xóa kho (tay)
          </button>
        </div>
      )}

      <div className="text-[11px] text-slate-400">
        Heatmap % thay đổi giá đa khung, tự tính từ giá thật app thu thập (thay cho MyFxBook heat-map).
        Snapshot 15 phút/lần: giá + heatmap + tâm lý MyFxBook + tin HIGH — lưu append-only, không tự xóa.
        <span className="font-mono text-slate-500">
          {' '}· journal {journal.length}/{MAX_SNAPS} ({kb(journalSize())}) · điểm giá {kb(priceHistorySize())}
        </span>
        <div className="mt-1.5">
          <StorageMeter onChanged={() => { setJournal(getForexJournal()); setFull(isJournalFull()); }} />
        </div>
        <span className="font-mono text-slate-500">
          {' '}· điểm giá đã ghi: {HEATMAP_SYMBOLS.map((x) => `${x}:${counts[x] ?? 0}`).join(' ')}
        </span>
      </div>

      {/* Heatmap */}
      <div className="overflow-x-auto">
        <table className="w-full text-[11px] font-mono">
          <thead>
            <tr className="text-slate-500">
              <th className="text-left py-1.5 pr-2 font-bold">Mã</th>
              {HEATMAP_TFS.map((tf) => (
                <th key={tf} className="py-1.5 px-2 font-bold text-center">{HEATMAP_TF_LABELS[tf]}</th>
              ))}
              <th className="py-1.5 px-2 font-bold text-center">Bias</th>
            </tr>
          </thead>
          <tbody>
            {HEATMAP_SYMBOLS.map((sym) => {
              const bias = HEATMAP_TFS.reduce((b, tf) => {
                const v = hm[sym]?.[tf];
                return b + (v === null || v === undefined ? 0 : v > 0 ? 1 : v < 0 ? -1 : 0);
              }, 0);
              return (
                <tr key={sym} className="border-t border-[#1e2b48]">
                  <td className="py-1.5 pr-2 font-bold text-slate-200">#{sym}</td>
                  {HEATMAP_TFS.map((tf) => {
                    const v = hm[sym]?.[tf] ?? null;
                    return (
                      <td key={tf} className={`py-1.5 px-2 text-center rounded ${cellColor(v)}`} style={cellBg(v)}>
                        {v === null ? '—' : `${v >= 0 ? '+' : ''}${v}%`}
                      </td>
                    );
                  })}
                  <td className={`py-1.5 px-2 text-center font-bold ${bias > 0 ? 'text-emerald-400' : bias < 0 ? 'text-rose-400' : 'text-slate-500'}`}>
                    {bias > 0 ? `▲${bias}` : bias < 0 ? `▼${-bias}` : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Lịch sử snapshot */}
      {journal.length > 0 && (
        <div>
          <button
            onClick={() => setShowHist(!showHist)}
            className="text-[11px] text-sky-400 hover:text-sky-300 flex items-center gap-1 font-bold"
          >
            <ChevronDown size={12} className={showHist ? 'rotate-180' : ''} />
            Lịch sử {journal.length} snapshot
          </button>
          {showHist && (
            <div className="mt-2 max-h-48 overflow-y-auto space-y-1">
              {[...journal].reverse().slice(0, 24).map((s) => (
                <div key={s.at} className="flex items-center gap-3 text-[10px] font-mono text-slate-400 bg-[#0b0f19] rounded-lg px-3 py-1.5 border border-[#1e2b48]">
                  <span className="text-slate-300">{fmtTime(s.at)}</span>
                  <span className="flex gap-2">
                    {HEATMAP_SYMBOLS.map((sym) => {
                      const b = heatBias(s, sym);
                      return (
                        <span key={sym} className={b > 0 ? 'text-emerald-400' : b < 0 ? 'text-rose-400' : 'text-slate-600'}>
                          {sym.replace('USD', '')}:{b > 0 ? `+${b}` : b}
                        </span>
                      );
                    })}
                  </span>
                  <span className="ml-auto">tin HIGH: {s.newsHigh}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
```

### web/src/hooks/useMarketData.ts (trích: import dòng 1-29, caller dòng 178-195)
```
import { useState, useEffect, useRef, useCallback } from 'react';
import { Asset, Signal, NewsEvent, MarketSnapshot, DataSource } from '../types';
import { INITIAL_ASSETS } from '../data/mockData';
import { fetchAllQuotes, fetchGoldQuote, fetchKrakenHistory } from '../lib/marketData';
import { Quote } from '../types';
import { getTdKey, tdCandles, TD_LIST, TD_QUOTE_LIST, tdHasQuota, sleep, TD_GAP_MS, recordTdError, clearTdError } from '../lib/twelvedata';
import { mergeTdCandles } from '../lib/tdStore';
import { getGhPat, ghAutoSync, ghSyncNow } from '../lib/ghSync';
import { migrateKaizenToIdb } from '../lib/kaizen';
import { migrateNeuralToIdb } from '../lib/neural/repository';
import { recordPricePoints } from '../lib/priceHistory';
import { fetchEconomicCalendar, getNewsSourceName } from '../lib/news';
import { PriceHistory, evaluateSignal } from '../lib/signalEngine';
import { getEngineToggles } from '../lib/engines';
import { guardQuote } from '../lib/quoteGuard';
import { observeCandidate } from '../lib/neural/observer';
import { recordPrices, seedCloses, HEATMAP_SYMBOLS } from '../lib/priceHistory';
import { maybeForexSnapshot } from '../lib/forexJournal';
import { totalScore } from '../lib/scoring';
import { maybeRelaySignal } from '../lib/signalRelay';
import { fetchFredSnapshotOnline, snapshotToSeries } from '../lib/research/fredStore';
import { fetchAllFred } from '../lib/research/fred';
import { computeMacroOnly } from '../lib/research/directionScore';
import { getCachedOutlook, findSentiment } from '../lib/sentiment';
import { getGoldFlow } from '../lib/research/useDirectionScores';
import { fetchGoldFlows } from '../lib/research/goldFlows';

export interface MarketDataState {
  assets: Asset[];
...
      }

      // Nhật ký dữ liệu forex: ghi lịch sử giá (heatmap) + snapshot 15 phút
      try {
        const realPrices: Record<string, number> = {};
        for (const [sym, q] of Object.entries(clean)) {
          if (q && q.source !== 'OFFLINE' && Number.isFinite(q.price) && q.price > 0) {
            realPrices[sym] = q.price;
          }
        }
        recordPrices(realPrices);
        const highNews = (news || []).filter((e) => e.impact === 'HIGH');
        const newsHigh = highNews.length;
        const newsTop = highNews.slice(0, 12).map((e) => `${e.currency} ${e.title}`);
        maybeForexSnapshot(realPrices, newsHigh, newsTop);
      } catch { /* không để journal làm hỏng luồng giá */ }

      setState((prev) => {
```
