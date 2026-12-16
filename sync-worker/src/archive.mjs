// Immutable, gzip-compressed JSON. The digest covers the original canonical UTF-8,
// so different gzip levels/headers on two devices do not create new identities.
export class Invalid extends Error {
  constructor(status = 400, code) { super(code); this.status = status; this.code = code; }
}
const RAW = 768 * 1024, WIRE = RAW + 4096, LIMIT = 256, TTL = 45000;
const key = id => 'v1/' + id + '.json.gz';
const encoder = new TextEncoder();
const conflict = () => new Invalid(409, 'PULL_FIRST');
const lookup = 'SELECT * FROM archive_manifest WHERE id=?';
const release = 'UPDATE archive_writer SET token=NULL, digest=NULL, expires=0 WHERE slot=1 AND token=?';

async function query(db, sql, ...args) {
  const result = await db.prepare(sql).bind(...args).all();
  if (!result.success) throw new Error(result.error || 'D1 archive query failed');
  return result.results;
}

// Some R2 exceptions contain only an operation or provider code. Preserve the
// service for diagnostics without putting request headers or bytes into the log.
async function r2(bucket, operation, ...args) {
  try { return await bucket[operation](...args); }
  catch (cause) { throw new Error('R2 ' + operation + ' failed', { cause }); }
}

async function bounded(stream, limit) {
  if (!stream) throw new Invalid();
  const reader = stream.getReader();
  const bytes = new Uint8Array(limit);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return bytes.subarray(0, size);
    if (size + value.byteLength > limit) {
      void reader.cancel().catch(() => {});
      throw new Invalid(413);
    }
    bytes.set(value, size);
    size += value.byteLength;
  }
}

async function inspect(bytes, id, validate) {
  let raw, rows;
  try {
    raw = await bounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')), RAW);
    rows = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch (e) { throw e instanceof Invalid ? e : new Invalid(400, 'BAD_GZIP'); }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== id)
    throw new Invalid(400, 'BAD_DIGEST');
  if (!Array.isArray(rows) || !rows.length || rows.length > LIMIT) throw new Invalid();
  let previous = '', first = Infinity, last = 0;
  for (const row of rows) {
    if (!['kaizen', 'm5', 'neural'].includes(row?.kind) ||
        Object.keys(row).length !== 4 || !validate(row.kind, row)) throw new Invalid(400, 'BAD_ROW');
    const order = row.kind + ':' + row.id;
    if (order <= previous) throw new Invalid(400, 'BAD_ORDER');
    previous = order;
    // The v1 per-row limit still applies, including multibyte payloads.
    if (encoder.encode(JSON.stringify(row.data)).length > 32768) throw new Invalid(413);
    first = Math.min(first, row.updated_at);
    last = Math.max(last, row.updated_at);
  }
  return [rows.length, first, last, bytes.length, raw.length];
}

async function publish(db, token, id, info) {
  // D1 batch is atomic. A late writer cannot publish after losing its lease.
  const insert = `INSERT INTO archive_manifest(id,count,first_at,last_at,bytes,raw_bytes,created_at)
    SELECT digest,?,?,?,?,?,? FROM archive_writer WHERE slot=1 AND token=? AND digest=?`;
  const results = await db.batch([
    db.prepare(insert).bind(...info, Date.now(), token, id),
    db.prepare(release).bind(token),
    db.prepare(lookup).bind(id),
  ]);
  const failed = results.find(r => !r.success);
  if (failed) throw new Error(failed.error || 'D1 publish failed');
  const entry = results[2].results[0];
  if (!entry) throw conflict();
  return entry;
}

async function upload(env, after, id, bytes, validate) {
  const { DB: db, ARCHIVE: bucket } = env;
  const info = await inspect(bytes, id, validate);
  const [existing] = await query(db, lookup, id);
  if (existing) return existing;
  const [lease] = await query(db, 'SELECT token,digest,expires FROM archive_writer WHERE slot=?', 1);
  if (lease.token) {
    // Resolve a crash between put and publication, even if the next batch changed.
    if (lease.digest !== id && lease.expires > Date.now()) throw conflict();
    const old = await r2(bucket, 'get', key(lease.digest));
    if (old) {
      const recovered = await inspect(await bounded(old.body, WIRE), lease.digest, validate);
      const entry = await publish(db, lease.token, lease.digest, recovered);
      if (entry.id === id) return entry;
      throw conflict();
    }
    if (lease.expires > Date.now()) throw conflict();
    await query(db, release, lease.token);
  }
  // Check the reader's base revision and acquire the lock in one SQLite statement.
  const token = crypto.randomUUID();
  const acquired = await query(db, `UPDATE archive_writer SET token=?,digest=?,expires=?
    WHERE slot=1 AND token IS NULL AND (SELECT COALESCE(MAX(rev),0) FROM archive_manifest)=?
    RETURNING slot`, token, id, Date.now() + TTL, after);
  if (!acquired.length) throw conflict();
  // Retain the lease on ambiguous failures. The next writer checks R2 before retrying.
  const result = await r2(bucket, 'put', key(id), bytes, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    sha256: await crypto.subtle.digest('SHA-256', bytes),
    httpMetadata: { contentType: 'application/gzip' },
  });
  if (!result) {
    const saved = await r2(bucket, 'get', key(id));
    if (!saved) throw new Error('R2 conditional write cannot be verified');
    return publish(db, token, id, await inspect(await bounded(saved.body, WIRE), id, validate));
  }
  if (result.size !== bytes.length) throw new Error('R2 size mismatch');
  return publish(db, token, id, info);
}

export async function archive(req, env, kind, params, after, headers, validate) {
  if (!env.ARCHIVE) throw new Error('R2 binding ARCHIVE missing');
  if (kind === 'manifest') {
    const rows = await query(env.DB, 'SELECT * FROM archive_manifest WHERE rev>? ORDER BY rev LIMIT 51', after);
    const more = rows.length > 50;
    if (more) rows.pop();
    return Response.json({ rows, next: rows.at(-1)?.rev ?? after, more }, { headers });
  }
  const id = params.get('id');
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Invalid();
  if (req.method === 'GET') {
    const [entry] = await query(env.DB, lookup, id);
    if (!entry) throw new Invalid(404);
    const object = await r2(env.ARCHIVE, 'get', key(id));
    if (!object || object.size !== entry.bytes) throw new Error('R2 manifest object missing or truncated');
    headers.set('Content-Type', 'application/gzip');
    return new Response(object.body, { headers });
  }
  if (req.headers.get('Content-Type') !== 'application/gzip') throw new Invalid(415);
  if (!params.has('after')) throw new Invalid();
  if (Number(req.headers.get('Content-Length')) > WIRE) throw new Invalid(413);
  const entry = await upload(env, after, id, await bounded(req.body, WIRE), validate);
  return Response.json({ rows: [entry] }, { headers });
}
