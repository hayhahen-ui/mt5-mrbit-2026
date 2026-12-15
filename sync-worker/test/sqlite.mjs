import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// D1-compatible surface over the actual SQLite schema, no network or credentials.
export function database() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_sync.sql', import.meta.url), 'utf8'));
  return {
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
