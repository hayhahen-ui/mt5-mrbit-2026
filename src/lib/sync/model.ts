// All sync IDs are scoped by kind. Only these local keys are eligible.
export const keys = {
  snapshot: 'nexuspilot-forex-journal-v1',
  kaizen: 'nexuspilot-kaizen-v1',
  neural: 'nexuspilot-neural-v1',
  capital: 'nexuspilot-account-v1',
  ledger: 'nexuspilot-journal-v1',
  fees: 'nexuspilot-fee-preset-v1',
  mode: 'nexuspilot-neural-mode',
  engines: 'nexuspilot-engines-v1',
  auto: 'nexuspilot-autoclose-default-v1',
};
export const singles = ['capital', 'fees', 'mode', 'engines', 'auto'] as const;
export type Single = typeof singles[number];
export const kinds = ['snapshot', 'm5', 'neural', 'kaizen', 'paper', 'settings'] as const;
export type Kind = typeof kinds[number];
export type Row = { kind: Kind; id: string; updated_at: number; data: any };
export type Winner = Row & { rev: number };

export const OUT = 'syncOutbox', STATE = 'syncState', LEGACY = 'syncLegacy', META = 'syncMeta';
export const WRITES = [OUT, STATE];
export const QUEUED = 'cockpit-queued', CHANGED = 'cockpit-pulled', FAILED = 'cockpit-storage-error';
export const config = {
  url: ((import.meta as any).env?.VITE_SYNC_URL || '').trim().replace(/\/+$/, ''),
  // Public builds leave this unset. A key entered in the UI lives only in this tab.
  key: ((import.meta as any).env?.VITE_SYNC_KEY || '').trim(),
};
export const withQueue = (stores: string[]) => config.url ? [...stores, ...WRITES] : stores;

export function single(id: Single, value: any, at = Date.now()): Row {
  // Reconstruct the allowed fields even for data from older localStorage formats.
  let data;
  switch (id) {
    case 'capital': data = { startBalance: Number(value.startBalance) }; break;
    case 'engines': data = { SMC: value.SMC !== false, TREND: value.TREND !== false, MEAN_REV: value.MEAN_REV !== false }; break;
    case 'auto': {
      const { mode, tp, sl, timeStopMin, tpUsd, slUsd } = value;
      data = { mode, tp, sl, timeStopMin, tpUsd, slUsd }; break;
    }
    default: data = { value };
  }
  return { kind: id === 'capital' ? 'paper' : 'settings', id, updated_at: at, data };
}

export function item(kind: Exclude<Kind, 'settings'>, data: any, at = Date.now()): Row {
  let id;
  switch (kind) {
    case 'snapshot': id = data.backupId ?? String(data.at); break;
    case 'm5': id = data.candleT + ':' + data.symbol; break;
    case 'neural': id = data.snapshot.setupId; data = { ...data, id }; break;
    case 'kaizen': id = data.id; break;
    case 'paper': id = 'entry:' + data.id; break;
  }
  if (!id || typeof id !== 'string') throw new Error('Thiếu ID khi đồng bộ.');
  return { kind, id, updated_at: at, data };
}

// Never give an old import the timestamp of the button click.
export function historical(kind: Exclude<Kind, 'settings'>, data: any): Row {
  const time = kind === 'snapshot' ? data.at : kind === 'm5'
    ? Math.max(data.observedAt || 0, data.markedAt || 0, data.markedAt15 || 0, data.markedAt30 || 0)
    : kind === 'neural' ? Date.parse(data.recordedAt || data.snapshot.asOf)
    : kind === 'kaizen' ? data.ts : Date.parse(data.closeTime);
  return item(kind, data, Number.isSafeInteger(time) && time > 0 ? time : 1);
}

export function checkWinner(w: Winner): void {
  const invalid = () => { throw new Error('Máy chủ trả bản ghi không hợp lệ.'); };
  if (!w || !kinds.includes(w.kind) || !w.id || !Number.isSafeInteger(w.rev) || w.rev <= 0
      || !Number.isSafeInteger(w.updated_at) || w.updated_at <= 0 || !w.data || typeof w.data !== 'object') invalid();
  if (w.kind === 'settings' || (w.kind === 'paper' && w.id === 'capital')) {
    if (!singles.includes(w.id as Single) || (w.id === 'capital') !== (w.kind === 'paper')) invalid();
    const x = w.data;
    if (w.id === 'capital' && !(Number.isFinite(x.startBalance) && x.startBalance > 0 && x.startBalance <= 1e8)) invalid();
    if (w.id === 'fees' && !['standard','raw'].includes(x.value)) invalid();
    if (w.id === 'mode' && !['off','shadow'].includes(x.value)) invalid();
    if (w.id === 'engines' && !['SMC','TREND','MEAN_REV'].every(k => typeof x[k] === 'boolean')) invalid();
    if (w.id === 'auto' && (!['AUTO','MANUAL'].includes(x.mode) || typeof x.tp !== 'boolean' || typeof x.sl !== 'boolean')) invalid();
  } else if (item(w.kind, w.data).id !== w.id) invalid();
}
