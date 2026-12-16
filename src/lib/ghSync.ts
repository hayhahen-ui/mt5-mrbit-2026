/**
 * ghSync.ts — Đồng bộ masterdata lên GitHub (nhánh `data`) để dữ liệu
 * luôn sẵn có trong hệ thống, kể cả khi xóa local hay đổi máy.
 * - Ghi: snapshot journal → forex/YYYY-MM-DD.jsonl (append qua Contents API).
 * - PAT fine-grained của user lưu localStorage (như Trade.2026), quyền Contents: read+write
 *   trên repo hayhahen-ui/mt5-mrbit-2026.
 * - Nhánh `data` tách khỏi `main` để không trigger Vercel rebuild.
 */
import { marketKv } from './marketKv';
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

interface SyncState {
  lastAt: number;
  floorAt: number;
  lastOk: string;
  pushed: number;
  verified: (string | number)[]; // Chỉ cần giữ khóa của các snapshot còn trong kho local.
}
function getSyncState(): SyncState {
  const empty: SyncState = { lastAt: 0, floorAt: 0, lastOk: '', pushed: 0, verified: [] };
  try {
    const old = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null');
    if (old) return { ...empty, ...old, verified: Array.isArray(old.verified) ? old.verified : [] };
  } catch { /* Chưa có checkpoint đọc được. */ }
  return empty;
}
let checkpointError = '';
export function ghSyncStateError(): string { return checkpointError; }
function setSyncState(s: SyncState) {
  try {
    localStorage.setItem(SYNC_KEY, JSON.stringify(s));
    checkpointError = '';
  } catch {
    checkpointError = 'Không lưu được checkpoint GitHub vào localStorage. Hãy đồng bộ lại.';
    throw new Error(checkpointError);
  }
}
export function ghSyncStatus() {
  const state = getSyncState();
  return { ...state, syncedThroughAt: state.lastAt };
}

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

/** Ghi checkpoint riêng cho từng file đã được GitHub xác nhận. */
export async function ghSyncNow(): Promise<{ pushed: number; path: string }> {
  const pat = getGhPat();
  if (!pat) throw new Error('Chưa nhập GitHub PAT.');
  await marketKv.hydrate();
  await ensureDataBranch(pat);
  const previous = getSyncState();
  const journal = getForexJournal();
  const localKeys = new Set(journal.map((s) => s.backupId ?? s.at));
  const verified = new Set(previous.verified.filter((key) => localKeys.has(key)));
  const byDay = new Map<string, ForexSnap[]>();
  for (const s of journal) {
    if (verified.has(s.backupId ?? s.at)) continue;
    const path = dayPath(s.at);
    if (!byDay.has(path)) byDay.set(path, []);
    byDay.get(path)!.push(s);
  }

  let pushed = 0;
  let lastPath = '';
  for (const [path, snaps] of byDay) {
    let sha: string | undefined;
    let existing = '';
    try {
      const cur = await gh(`/repos/${REPO}/contents/${path}?ref=${BRANCH}`, pat);
      sha = cur.sha;
      if (typeof cur.content !== 'string' || cur.encoding !== 'base64') {
        throw new Error('GitHub chưa trả đủ nội dung file để xác minh.');
      }
      existing = b64decode(cur.content);
      if (existing && !existing.endsWith('\n')) existing += '\n';
    } catch (e) {
      if (!(e instanceof Error && e.message.startsWith('GitHub 404:'))) throw e;
    }
    // Cùng timestamp vẫn có thể là hai snapshot khác nhau.
    const have = new Set(existing.split('\n'));
    const missing = snaps.map((s) => JSON.stringify(s)).filter((line) => !have.has(line));
    if (missing.length) {
      const content = b64encode(existing + missing.join('\n') + '\n');
      await gh(`/repos/${REPO}/contents/${path}`, pat, {
        method: 'PUT',
        body: JSON.stringify({
          message: `masterdata forex ${path} (+${missing.length} snapshots)`,
          content, branch: BRANCH, ...(sha ? { sha } : {}),
        }),
      });
    }
    for (const s of snaps) verified.add(s.backupId ?? s.at);
    // Một tab khác có thể đã đẩy file khác trong lúc chờ mạng.
    const latest = getSyncState();
    for (const key of latest.verified) {
      if (localKeys.has(key)) verified.add(key);
    }
    const times = snaps.map((s) => s.at);
    setSyncState({
      lastAt: Math.max(latest.floorAt ? latest.lastAt : 0, ...times),
      floorAt: Math.min(latest.floorAt || Infinity, ...times),
      lastOk: new Date().toISOString(),
      pushed: latest.pushed + missing.length,
      verified: [...verified],
    });
    pushed += missing.length;
    lastPath = path;
  }
  return { pushed, path: lastPath };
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
