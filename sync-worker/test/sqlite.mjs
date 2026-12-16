import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// D1-compatible surface over the actual SQLite schema, no network or credentials.
export function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_sync.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0002_archive.sql', import.meta.url), 'utf8'));
  return {
    seed({ kind, id, updated_at, data }) {
      db.prepare('INSERT INTO sync_records(kind,id,updated_at,payload) VALUES (?,?,?,?)')
        .run(kind, id, updated_at, JSON.stringify(data));
    },
    prepare(sql) {
      const statement = db.prepare(sql);
      return { bind(...args) {
        return { all() { return { success: true, results: statement.all(...args) }; } };
      } };
    },
    batch(statements) {
      db.exec('BEGIN');
      try {
        const results = statements.map(s => s.all());
        db.exec('COMMIT');
        return results;
      } catch (err) { db.exec('ROLLBACK'); throw err; }
    },
  };
}

// R2 test double, including conditional put and checksum enforcement.
export function bucket() {
  const objects = new Map();
  return {
    objects, puts: 0, reads: 0,
    async get(key) {
      this.reads++;
      const bytes = objects.get(key);
      return bytes ? { body: new Blob([bytes]).stream(), size: bytes.length } : null;
    },
    async put(key, bytes, options) {
      if (options.onlyIf.get('If-None-Match') !== '*') throw Error('expected create only');
      if (objects.has(key)) return null;
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      if (!Buffer.from(digest).equals(Buffer.from(options.sha256))) throw Error('bad checksum');
      this.puts++;
      objects.set(key, bytes.slice());
      return { size: bytes.length };
    },
  };
}
