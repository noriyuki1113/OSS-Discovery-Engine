// node:sqlite adapter + migration runner (Node 22.13+). Used locally and in GitHub Actions.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Db, Row, SqlValue } from './db.ts';

export function openSqlite(path: string): Db & { close(): void } {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  return {
    async all<T = Row>(sql: string, params: SqlValue[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
    async get<T = Row>(sql: string, params: SqlValue[] = []) {
      return (db.prepare(sql).get(...params) as T | undefined) ?? null;
    },
    async run(sql: string, params: SqlValue[] = []) {
      const r = db.prepare(sql).run(...params);
      return { changes: Number(r.changes), lastId: r.lastInsertRowid == null ? null : Number(r.lastInsertRowid) };
    },
    async exec(sql: string) {
      db.exec(sql);
    },
    close() {
      db.close();
    },
  };
}

export const MIGRATIONS_DIR = new URL('../../migrations/', import.meta.url).pathname;

/** Applies migrations/*.sql in order, once each (tracked in schema_migrations). */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set((await db.all<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  const applied: string[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    await db.exec(readFileSync(join(dir, f), 'utf8'));
    await db.run('INSERT INTO schema_migrations(name, applied_at) VALUES (?, ?)', [f, new Date().toISOString()]);
    applied.push(f);
  }
  return applied;
}
