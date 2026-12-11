import { blobMd5 } from './md5';
import { download } from './drive';
import { verifyBytes } from './model';
import type { Row, Summary } from './model';

export async function* decode(blob: Blob, entry: Summary): AsyncGenerator<Row> {
  verifyBytes(entry, { size: blob.size, md5Checksum: await blobMd5(blob) });
  const stream = entry.gzip ? blob.stream().pipeThrough(new DecompressionStream('gzip')) : blob.stream();
  const reader = stream.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
  let tail = '', count = 0;
  const seen = new Set<string>();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (tail + value).split('\n');
      tail = lines.pop()!;
      for (const line of lines) {
        const row: Row = JSON.parse(line);
        if (typeof row.id !== 'string' || !row.id || row.id !== row.snapshot?.setupId || seen.has(row.id) ||
            !Number.isFinite(Date.parse(row.snapshot.asOf)) || row.snapshot.asOf < entry.fromAsOf || row.snapshot.asOf > entry.toAsOf)
          throw new Error('Bản ghi trong archive không hợp lệ.');
        seen.add(row.id); count++;
        yield row;
      }
    }
    if (tail || count !== entry.count) throw new Error('Số bản JSONL không khớp manifest.');
  } finally { await reader.cancel(); }
}

// Caller chọn rõ một archive. Loader phân tích có thể đọc stream mà không ghi ngược vào IDB.
export async function* archivedRows(entry: Summary, folder: string) {
  yield* decode(await download(entry, folder), entry);
}
