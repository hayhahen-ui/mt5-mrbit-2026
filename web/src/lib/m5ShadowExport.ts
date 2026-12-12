import { request, SHADOW_STORE, transaction } from './idb';

const BATCH_SIZE = 2_000;

/** Một snapshot chỉ đọc, theo khóa [candleT, symbol]. Tên tệp dùng giờ UTC như nến M5. */
export async function exportM5Shadow(clock: () => number = Date.now) {
  const stamp = new Date(clock()).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const parts: Blob[] = [];
  const count = await transaction([SHADOW_STORE], 'readonly', async tx => {
    const store = tx.objectStore(SHADOW_STORE);
    const total = await request(store.count());
    const scan = store.openCursor();
    const lines: string[] = [];
    let written = 0;
    // continue() dùng lại cùng IDBRequest. Không nhường transaction cho I/O khác.
    for (let cursor = await request(scan); cursor; cursor = await request(scan)) {
      lines.push(JSON.stringify(cursor.value) + '\n');
      written++;
      if (lines.length === BATCH_SIZE) {
        parts.push(new Blob([lines.join('')]));
        lines.length = 0;
      }
      cursor.continue();
    }
    if (lines.length) parts.push(new Blob([lines.join('')]));
    if (written !== total) throw new Error('Số dòng xuất không khớp với log M5.');
    return total;
  });
  return {
    filename: `m5-shadow-${stamp}-${count}.jsonl`,
    blob: new Blob(parts, { type: 'application/x-ndjson;charset=utf-8' }),
    count,
  };
}
