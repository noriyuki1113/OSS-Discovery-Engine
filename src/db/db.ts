// Minimal async DB interface implemented by both node:sqlite (local / GitHub Actions) and Cloudflare D1.
export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;

export interface Db {
  all<T = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
  get<T = Row>(sql: string, params?: SqlValue[]): Promise<T | null>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number; lastId: number | null }>;
  exec(sql: string): Promise<void>;
}

// ---- Cloudflare D1 adapter (types kept structural so this file has no CF type dependency)
interface D1Like {
  prepare(sql: string): {
    bind(...v: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      first<T>(): Promise<T | null>;
      run(): Promise<{ meta: { changes?: number; last_row_id?: number } }>;
    };
  };
  exec(sql: string): Promise<unknown>;
}

export function d1Db(d1: D1Like): Db {
  return {
    async all<T>(sql: string, params: SqlValue[] = []) {
      return (await d1.prepare(sql).bind(...params).all<T>()).results;
    },
    async get<T>(sql: string, params: SqlValue[] = []) {
      return d1.prepare(sql).bind(...params).first<T>();
    },
    async run(sql: string, params: SqlValue[] = []) {
      const r = await d1.prepare(sql).bind(...params).run();
      return { changes: r.meta.changes ?? 0, lastId: r.meta.last_row_id ?? null };
    },
    async exec(sql: string) {
      await d1.exec(sql);
    },
  };
}
