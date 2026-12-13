// Job runner: duplicate-execution lock, retries with exponential backoff, dead-letter, resume cursor,
// global kill switch, and per-run budget guard.
import type { Db } from '../db/db.ts';
import { backoffMs, nowIso } from './util.ts';
import { appendAudit } from './audit.ts';

export class KillSwitchError extends Error {
  constructor() {
    super('停止スイッチが有効です（settings.kill_switch=on）');
  }
}
export class BudgetExceededError extends Error {}

export async function getSetting(db: Db, key: string): Promise<string | null> {
  return (await db.get<{ value: string }>('SELECT value FROM settings WHERE key=?', [key]))?.value ?? null;
}
export async function setSetting(db: Db, key: string, value: string, actor = 'system'): Promise<void> {
  await db.run('INSERT INTO settings(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', [key, value, nowIso()]);
  await appendAudit(db, actor, 'settings.set', key, { value });
}

export async function assertNotKilled(db: Db): Promise<void> {
  if ((await getSetting(db, 'kill_switch')) === 'on') throw new KillSwitchError();
}

export interface JobContext {
  jobId: number;
  cursor: unknown;
  saveCursor(c: unknown): Promise<void>;
  log(level: 'info' | 'warn' | 'error', msg: string): Promise<void>;
}

export interface RunJobOptions {
  maxAttempts?: number;
  rand?: () => number;
  now?: () => Date;
  /** a 'running' lock older than this is treated as left behind by a dead process (default 3h) */
  staleLockMs?: number;
}

/**
 * Runs `fn` under a lock named `name`. If another run holds the lock -> returns 'locked' (no duplicate run).
 * On failure: attempt++, next_run_at = now + backoff; after maxAttempts -> status 'dead' (failure queue).
 * A failed job's cursor is preserved so the next run resumes where it stopped.
 */
export async function runJob(db: Db, name: string, fn: (ctx: JobContext) => Promise<void>, opts: RunJobOptions = {}): Promise<'ok' | 'locked' | 'failed' | 'dead' | 'killed' | 'waiting'> {
  const now = opts.now ?? (() => new Date());
  if ((await getSetting(db, 'kill_switch')) === 'on') return 'killed';
  const maxAttempts = opts.maxAttempts ?? 3;

  // stale lock recovery: a process killed mid-run (runner timeout, cancel) never releases its lock.
  // Without this, a DB persisted after such a run would report 'locked' forever.
  const staleBefore = nowIso(new Date(now().getTime() - (opts.staleLockMs ?? 3 * 3600_000)));
  await db.run(
    "UPDATE jobs SET status='failed', lock_key=NULL, next_run_at=NULL, finished_at=?, error='stale lock released (process did not finish)' WHERE name=? AND status='running' AND started_at < ?",
    [nowIso(now()), name, staleBefore],
  );

  // resume: latest non-ok job of this name keeps its cursor/attempt
  const prev = await db.get<{ id: number; attempt: number; cursor: string | null; status: string; next_run_at: string | null }>(
    "SELECT id, attempt, cursor, status, next_run_at FROM jobs WHERE name=? AND status IN ('failed','running') ORDER BY id DESC LIMIT 1",
    [name],
  );
  if (prev?.status === 'failed' && prev.next_run_at && Date.parse(prev.next_run_at) > now().getTime()) return 'waiting';

  let jobId: number;
  try {
    if (prev?.status === 'failed') {
      const r = await db.run("UPDATE jobs SET status='running', lock_key=?, started_at=?, error=NULL WHERE id=? AND status='failed'", [name, nowIso(now()), prev.id]);
      if (r.changes !== 1) return 'locked';
      jobId = prev.id;
    } else {
      const r = await db.run("INSERT INTO jobs(name, lock_key, status, attempt, max_attempts, started_at) VALUES (?,?,'running',0,?,?)", [name, name, maxAttempts, nowIso(now())]);
      jobId = r.lastId ?? 0;
    }
  } catch (e) {
    if (String(e).includes('UNIQUE')) return 'locked';
    throw e;
  }

  const ctx: JobContext = {
    jobId,
    cursor: prev?.status === 'failed' && prev.cursor ? JSON.parse(prev.cursor) : null,
    saveCursor: async (c) => {
      await db.run('UPDATE jobs SET cursor=? WHERE id=?', [JSON.stringify(c), jobId]);
    },
    log: async (level, msg) => {
      await db.run('INSERT INTO execution_logs(job_id, level, message, at) VALUES (?,?,?,?)', [jobId, level, msg.slice(0, 4000), nowIso()]);
    },
  };

  try {
    await fn(ctx);
    await db.run("UPDATE jobs SET status='ok', lock_key=NULL, finished_at=?, cursor=NULL WHERE id=?", [nowIso(now()), jobId]);
    return 'ok';
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    const row = await db.get<{ attempt: number }>('SELECT attempt FROM jobs WHERE id=?', [jobId]);
    const attempt = (row?.attempt ?? 0) + 1;
    const killed = e instanceof KillSwitchError;
    const dead = attempt >= maxAttempts || e instanceof BudgetExceededError;
    const next = new Date(now().getTime() + backoffMs(attempt, 60_000, 6 * 3600_000, opts.rand)).toISOString();
    await db.run('UPDATE jobs SET status=?, lock_key=NULL, attempt=?, next_run_at=?, finished_at=?, error=? WHERE id=?', [dead ? 'dead' : 'failed', attempt, dead ? null : next, nowIso(now()), err.slice(0, 2000), jobId]);
    await ctx.log('error', err);
    if (dead) await appendAudit(db, 'system', 'job.dead', name, { jobId, err: err.slice(0, 300) });
    return killed ? 'killed' : dead ? 'dead' : 'failed';
  }
}

// ---- cost / budget guard
export async function recordCost(db: Db, service: string, unit: string, quantity: number, costUsd = 0): Promise<void> {
  await db.run('INSERT INTO cost_logs(service, unit, quantity, cost_usd, at) VALUES (?,?,?,?,?)', [service, unit, quantity, costUsd, nowIso()]);
}

/** Monthly USD cap (settings.budget_usd_month, default 0 = free tier only) — any paid spend beyond it is refused. */
export async function assertBudget(db: Db, addUsd: number): Promise<void> {
  const cap = Number((await getSetting(db, 'budget_usd_month')) ?? '0');
  const month = nowIso().slice(0, 7);
  const spent = (await db.get<{ s: number | null }>("SELECT SUM(cost_usd) s FROM cost_logs WHERE substr(at,1,7)=?", [month]))?.s ?? 0;
  if (spent + addUsd > cap) throw new BudgetExceededError(`月間予算超過: 使用済み$${spent.toFixed(2)} + $${addUsd.toFixed(2)} > 上限$${cap.toFixed(2)}`);
}
