// Sync between the pipeline's SQLite (GitHub Actions) and the dashboard's Cloudflare D1.
//
// Ownership:
//  * pipeline-owned tables (collected / derived data) are PUSHED to D1 as row-level deltas;
//  * dashboard-owned state lives in D1 and is PULLED before the pipeline runs: settings (kill switch, budget)
//    and the owner's per-asset decisions (status set by the owner, favorite, approval_state);
//  * approvals, jobs queued from the dashboard, acquisition plans and the dashboard audit log stay in D1 only.
// Only literal SQL built from local DB values is sent; nothing from D1 is executed locally except as data.
import { createHash } from 'node:crypto';
import type { Db, Row, SqlValue } from '../db/db.ts';
import { nowIso, stableJson } from '../core/util.ts';
import { DEEP_DIVE_NAME, completeDeepDives, enqueueDeepDive, finishedDeepDivesForD1, markD1Synced } from '../pipeline/deep-dive.ts';

export interface D1Client {
  /** run a read query, return rows */
  query<T = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** run several write statements in one request */
  exec(statements: string[]): Promise<void>;
}

/** Cloudflare D1 HTTP API client (api.cloudflare.com). Token needs only "D1: Edit" on the account. */
export function d1Http(o: { accountId: string; databaseId: string; token: string; fetchImpl?: typeof fetch }): D1Client {
  const f = o.fetchImpl ?? fetch;
  const url = `https://api.cloudflare.com/client/v4/accounts/${o.accountId}/d1/database/${o.databaseId}/query`;
  const call = async (body: unknown) => {
    for (let attempt = 0; ; attempt++) {
      const r = await f(url, { method: 'POST', headers: { authorization: `Bearer ${o.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
      const j = (await r.json().catch(() => ({}))) as { success?: boolean; errors?: Array<{ message: string }>; result?: Array<{ results?: unknown[] }> };
      if (r.ok && j.success !== false) return j.result ?? [];
      if ((r.status === 429 || r.status >= 500) && attempt < 3) {
        await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt));
        continue;
      }
      throw new Error(`D1 HTTP ${r.status}: ${(j.errors ?? []).map((e) => e.message).join('; ').slice(0, 300)}`);
    }
  };
  return {
    async query<T>(sql: string, params: SqlValue[] = []) {
      const res = await call({ sql, params });
      return (res[0]?.results ?? []) as T[];
    },
    async exec(statements: string[]) {
      if (statements.length) await call({ sql: statements.join(';\n') });
    },
  };
}

export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return 'NULL';
    return String(v);
  }
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return `X'${Buffer.from(v).toString('hex')}'`;
  // eslint-disable-next-line no-control-regex -- NUL cannot appear inside a SQL string literal
  return `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`;
}

interface TableSpec {
  name: string;
  /** extra WHERE for rows to sync */
  where?: string;
  /** columns never overwritten on an existing D1 row (owner decisions made in the dashboard) */
  keepOnUpdate?: string[];
  /** column -> SQL expression used on conflict instead of excluded.col */
  onUpdate?: Record<string, string>;
  /** bookkeeping timestamps that change on every run: a change only in these does not send the row (D1 write budget);
   *  the current value still goes out whenever another column of the row changes */
  volatile?: string[];
}

const OWNER_STATUSES = "('DISCOVERED','VERIFIED','EVALUATED')";
/** owner decisions on improvement proposals / new-business drafts (set only in the dashboard) */
const DECIDED = "('approved','rejected','done')";

// FK order (parents first). Dashboard-owned tables are deliberately absent.
export const PUSH_TABLES: TableSpec[] = [
  { name: 'sources', volatile: ['last_checked_at'] },
  // Small, high-value run-state tables go immediately after sources, BEFORE every bulk table below:
  // whatever sits behind the bulk tables is deferred to a later day once the daily statement cap
  // (10,000) is exhausted — on 2026-12-18 reports / source_runs never reached D1 and the dashboard's
  // last-run and latest-report labels stayed a day behind a successful run. (PR #26 described this
  // move as already done, but in fact the three tables only sat after evaluations, still behind
  // historical_evidence etc.; this ordering is the actual fix.)
  // FK check (migrations/0001_init.sql): reports and cost_logs have no FK; source_runs references
  // sources(id) (pushed first, above) and jobs(id) (not a pushed table).
  { name: 'reports' },
  { name: 'source_runs' },
  { name: 'cost_logs' }, // recorded by every collector; without this /settings shows no usage at all
  { name: 'assets', volatile: ['last_checked_at'], keepOnUpdate: ['favorite', 'approval_state', 'first_seen_at'], onUpdate: { status: `CASE WHEN assets.status IN ${OWNER_STATUSES} THEN excluded.status ELSE assets.status END` } },
  { name: 'websites' },
  { name: 'businesses' },
  { name: 'repositories', volatile: ['enriched_at'] },
  { name: 'domains' },
  { name: 'datasets' },
  { name: 'acquisitions' },
  { name: 'historical_evidence', volatile: ['retrieved_at'] },
  { name: 'license_records', volatile: ['checked_at'] }, // the current check date reaches the dashboard through rights_records
  { name: 'security_findings' },
  { name: 'market_signals' },
  { name: 'financial_claims' },
  { name: 'evaluations' },
  { name: 'agent_reviews' },
  { name: 'portfolio_projects' },
  // the owner's decision (approved / rejected / done) made in the dashboard wins; the engine's states (proposed /
  // superseded / draft) follow the local DB so a replaced proposal disappears from the dashboard too
  { name: 'project_improvements', volatile: ['updated_at'], onUpdate: { status: `CASE WHEN project_improvements.status IN ${DECIDED} THEN project_improvements.status ELSE excluded.status END` } },
  { name: 'venture_proposals', volatile: ['updated_at'], onUpdate: { status: `CASE WHEN venture_proposals.status IN ${DECIDED} THEN venture_proposals.status ELSE excluded.status END` } },
  { name: 'asset_snapshots', where: "source_id='history'" }, // passport change history only; raw payloads stay in Actions
  { name: 'asset_links' },
  { name: 'domain_rebirth' },
  { name: 'site_rebirth' },
  { name: 'rights_records', volatile: ['updated_at'] },
];

async function tableColumns(db: Db, t: string): Promise<{ cols: string[]; pk: string[] }> {
  const info = await db.all<{ name: string; pk: number }>(`PRAGMA table_info(${t})`);
  return { cols: info.map((c) => c.name), pk: info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name) };
}

export interface PushResult { upserts: number; deletes: number; requests: number; byTable: Record<string, number>; skippedTables: string[]; deferred: number; budget: { day: string; used: number; limit: number } }

/**
 * D1 write budget. The free plan allows 100,000 rows written per day per ACCOUNT (shared with every other D1 database
 * of the account), and D1 counts index entries too: measured on 2026-12-13, one pushed statement wrote ~2.8–3.5 rows.
 * The default daily cap of 10,000 statements (~35,000 rows) keeps ATLAS well under a third of the shared allowance,
 * however many times the workflow is run in a day; what does not fit goes out on the next day.
 */
export const DAILY_STATEMENT_CAP = 10_000;
const BUDGET_KEY = ['__budget', 'd1'] as const;

/** statements already pushed today (UTC day, the day D1's free-tier limit resets on) */
export async function pushBudget(db: Db, now = new Date(), limit = DAILY_STATEMENT_CAP): Promise<{ day: string; used: number; limit: number }> {
  const day = now.toISOString().slice(0, 10);
  const row = await db.get<{ hash: string }>('SELECT hash FROM sync_state WHERE tbl=? AND pk=?', [...BUDGET_KEY]);
  const [d, n] = (row?.hash ?? '').split(':');
  return { day, used: d === day ? Number(n) || 0 : 0, limit };
}

const hashRow = (r: Row, skip: string[] = []) => {
  const x = skip.length ? Object.fromEntries(Object.entries(r).filter(([k]) => !skip.includes(k))) : r;
  return createHash('sha256').update(stableJson(x)).digest('hex').slice(0, 32);
};

/** Pushes rows whose content changed since the last successful push, within the daily D1 write budget. */
export async function pushToD1(db: Db, d1: D1Client, opts: { maxRows?: number; maxRequestBytes?: number; dailyCap?: number; now?: Date } = {}): Promise<PushResult> {
  const budget = await pushBudget(db, opts.now, opts.dailyCap ?? DAILY_STATEMENT_CAP);
  const maxRows = Math.max(0, Math.min(opts.maxRows ?? Infinity, budget.limit - budget.used));
  const maxBytes = opts.maxRequestBytes ?? 90_000;
  const res: PushResult = { upserts: 0, deletes: 0, requests: 0, byTable: {}, skippedTables: [], deferred: 0, budget };
  let batch: string[] = [];
  let batchBytes = 0;
  let pendingState: Array<[string, string, string | null]> = []; // tbl, pk, hash (null = delete)
  const flush = async () => {
    if (!batch.length) return;
    await d1.exec(batch);
    res.requests++;
    budget.used += batch.length;
    await db.run('INSERT INTO sync_state(tbl,pk,hash) VALUES (?,?,?) ON CONFLICT(tbl,pk) DO UPDATE SET hash=excluded.hash', [...BUDGET_KEY, `${budget.day}:${budget.used}`]);
    for (const [tbl, pk, hash] of pendingState) {
      if (hash === null) await db.run('DELETE FROM sync_state WHERE tbl=? AND pk=?', [tbl, pk]);
      else await db.run('INSERT INTO sync_state(tbl,pk,hash) VALUES (?,?,?) ON CONFLICT(tbl,pk) DO UPDATE SET hash=excluded.hash', [tbl, pk, hash]);
    }
    batch = [];
    batchBytes = 0;
    pendingState = [];
  };
  const add = async (stmt: string, state: [string, string, string | null]) => {
    if (batchBytes + stmt.length > maxBytes) await flush();
    batch.push(stmt);
    batchBytes += stmt.length + 2;
    pendingState.push(state);
  };

  // a table added by a migration that the dashboard has not applied yet (Deploy dashboard runs D1 migrations) is
  // skipped instead of failing the whole push; it is pushed on the first run after the deploy
  let remote: Set<string> | null = null;
  try {
    remote = new Set((await d1.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'")).map((r) => r.name));
  } catch {
    remote = null;
  }
  // the same for a column added by a migration (ALTER TABLE): the table is skipped until the remote has every column
  let remoteCols: Map<string, Set<string>> | null = null;
  if (remote) {
    try {
      remoteCols = new Map();
      for (const r of await d1.query<{ t: string; c: string }>("SELECT m.name AS t, p.name AS c FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type='table'")) {
        const set = remoteCols.get(r.t) ?? new Set<string>();
        set.add(r.c);
        remoteCols.set(r.t, set);
      }
      if (!remoteCols.size) remoteCols = null;
    } catch {
      remoteCols = null;
    }
  }
  res.skippedTables = [];
  for (const t of PUSH_TABLES) {
    if (remote && !remote.has(t.name)) { res.skippedTables.push(t.name); continue; }
    const rc = remoteCols?.get(t.name);
    if (rc && (await tableColumns(db, t.name)).cols.some((c) => !rc.has(c))) res.skippedTables.push(t.name);
  }
  const deletions: Array<{ t: string; pkCols: string[]; keys: string[] }> = [];
  for (const spec of PUSH_TABLES) {
    if (res.skippedTables.includes(spec.name)) continue;
    const { cols, pk } = await tableColumns(db, spec.name);
    const pkCols = pk.length ? pk : ['rowid'];
    const known = new Map((await db.all<{ pk: string; hash: string }>('SELECT pk, hash FROM sync_state WHERE tbl=?', [spec.name])).map((r) => [r.pk, r.hash]));
    const rebased: Array<[string, string]> = [];
    const rows = await db.all<Row>(`SELECT * FROM ${spec.name}${spec.where ? ` WHERE ${spec.where}` : ''}`);
    const seen = new Set<string>();
    const updatable = cols.filter((c) => !pkCols.includes(c) && !(spec.keepOnUpdate ?? []).includes(c));
    const setClause = updatable.map((c) => `${c}=${spec.onUpdate?.[c] ?? `excluded.${c}`}`).join(', ');
    let n = 0;
    for (const r of rows) {
      const key = JSON.stringify(pkCols.map((c) => r[c]));
      seen.add(key);
      const hash = hashRow(r, spec.volatile);
      const prev = known.get(key);
      if (prev === hash) continue;
      // rows recorded before volatile columns were excluded from the hash: same content -> only re-record, no push
      if (spec.volatile && prev === hashRow(r)) { rebased.push([key, hash]); continue; }
      if (res.upserts >= maxRows) { res.deferred++; continue; } // budget reached: the rest goes out on a later day
      const stmt = `INSERT INTO ${spec.name}(${cols.join(',')}) VALUES (${cols.map((c) => sqlLiteral(r[c])).join(',')}) ON CONFLICT(${pkCols.join(',')}) DO ${setClause ? `UPDATE SET ${setClause}` : 'NOTHING'}`;
      await add(stmt, [spec.name, key, hash]);
      res.upserts++;
      n++;
    }
    res.byTable[spec.name] = n;
    for (const [k, h] of rebased) await db.run('UPDATE sync_state SET hash=? WHERE tbl=? AND pk=?', [h, spec.name, k]);
    const gone = [...known.keys()].filter((k) => !seen.has(k));
    if (gone.length) deletions.push({ t: spec.name, pkCols, keys: gone });
  }
  // deletes children-first
  for (const d of deletions.reverse()) {
    for (const key of d.keys) {
      if (res.upserts + res.deletes >= maxRows) { res.deferred++; continue; }
      const vals = JSON.parse(key) as SqlValue[];
      await add(`DELETE FROM ${d.t} WHERE ${d.pkCols.map((c, i) => `${c}=${sqlLiteral(vals[i])}`).join(' AND ')}`, [d.t, key, null]);
      res.deletes++;
    }
  }
  await flush();
  return res;
}

export interface PullResult { settings: number; assetDecisions: number; deepDives: number; proposalDecisions: number }

const PULL_SETTINGS = ['kill_switch', 'budget_usd_month', 'github_max_requests_per_run'];

/** Pulls the owner's dashboard decisions into the local DB (values are validated; never executed). */
export async function pullFromD1(db: Db, d1: D1Client): Promise<PullResult> {
  const res: PullResult = { settings: 0, assetDecisions: 0, deepDives: 0, proposalDecisions: 0 };
  const settings = await d1.query<{ key: string; value: string; updated_at: string }>(`SELECT key, value, updated_at FROM settings WHERE key IN (${PULL_SETTINGS.map(() => '?').join(',')})`, PULL_SETTINGS);
  const valid: Record<string, RegExp> = { kill_switch: /^(on|off)$/, budget_usd_month: /^\d{1,4}(\.\d{1,2})?$/, github_max_requests_per_run: /^\d{1,5}$/ };
  for (const s of settings) {
    if (!valid[s.key]?.test(String(s.value))) continue;
    const local = await db.get<{ updated_at: string }>('SELECT updated_at FROM settings WHERE key=?', [s.key]);
    if (local && local.updated_at >= s.updated_at) continue; // newer local change wins (e.g. CLI kill on)
    await db.run('INSERT INTO settings(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', [s.key, s.value, s.updated_at]);
    res.settings++;
  }
  const decided = await d1.query<{ id: string; status: string; favorite: number; approval_state: string }>(
    `SELECT id, status, favorite, approval_state FROM assets WHERE status NOT IN ${OWNER_STATUSES} OR favorite=1 OR approval_state<>'none'`,
  );
  const STATUS = /^[A-Z_]{2,32}$/;
  const APPROVAL = /^(none|pending|approved|rejected)$/;
  for (const a of decided) {
    if (!STATUS.test(a.status) || !APPROVAL.test(a.approval_state)) continue;
    const r = await db.run('UPDATE assets SET status=?, favorite=?, approval_state=? WHERE id=? AND (status<>? OR favorite<>? OR approval_state<>?)', [
      a.status, a.favorite ? 1 : 0, a.approval_state, a.id, a.status, a.favorite ? 1 : 0, a.approval_state,
    ]);
    res.assetDecisions += r.changes;
  }
  // owner decisions on proposals -> local, so the APPLY engine never rewrites or supersedes a decided proposal
  try {
    for (const t of ['project_improvements', 'venture_proposals'] as const) {
      const rows = await d1.query<{ id: number; status: string }>(`SELECT id, status FROM ${t} WHERE status IN ${DECIDED}`);
      for (const r of rows) {
        if (!/^(approved|rejected|done)$/.test(String(r.status)) || !Number.isInteger(Number(r.id))) continue;
        res.proposalDecisions += (await db.run(`UPDATE ${t} SET status=? WHERE id=? AND status<>?`, [r.status, Number(r.id), r.status])).changes;
      }
    }
  } catch { /* an older dashboard D1 without these tables/columns: nothing to pull */ }
  // deep-dive requests queued from the dashboard -> local queue (validated asset id; nothing in them is executed)
  const queued = await d1.query<{ id: number; name: string }>("SELECT id, name FROM jobs WHERE status='queued' AND name LIKE 'deep_dive:%' ORDER BY id LIMIT 50");
  const at = nowIso();
  for (const j of queued) {
    const m = DEEP_DIVE_NAME.exec(String(j.name));
    if (!m || !Number.isInteger(Number(j.id))) continue;
    if (await enqueueDeepDive(db, m[1]!, Number(j.id), at)) res.deepDives++;
  }
  return res;
}

export interface DeepDiveSyncResult { ok: number; failed: number; waiting: number; d1Updated: number }

/** After evaluate: settle local deep dives and write their outcome back to the D1 jobs rows the dashboard reads. */
export async function settleDeepDives(db: Db, d1: D1Client): Promise<DeepDiveSyncResult> {
  const done = await completeDeepDives(db);
  const res: DeepDiveSyncResult = { ok: done.filter((d) => d.status === 'ok').length, failed: done.filter((d) => d.status === 'failed').length, waiting: done.filter((d) => d.status === 'queued').length, d1Updated: 0 };
  const notes = new Map(done.map((d) => [d.d1Id, d.note]));
  for (const f of await finishedDeepDivesForD1(db)) {
    const note = notes.get(f.d1Id) ?? f.error ?? '';
    await d1.exec([`UPDATE jobs SET status=${sqlLiteral(f.status)}, finished_at=${sqlLiteral(f.finished_at)}, error=${f.status === 'failed' ? sqlLiteral(note.slice(0, 300)) : 'NULL'}, cursor=json_set(COALESCE(cursor,'{}'),'$.result',${sqlLiteral(note.slice(0, 300))}) WHERE id=${Number(f.d1Id)} AND status='queued'`]);
    await markD1Synced(db, f.d1Id);
    res.d1Updated++;
  }
  return res;
}

/** The D1 HTTP client seen through the Db interface (for code shared with the Worker, e.g. notifications). */
export function d1AsDb(d1: D1Client): Db {
  return {
    all: (sql, params) => d1.query(sql, params),
    get: async (sql, params) => (await d1.query(sql, params))[0] ?? null,
    run: async (sql, params) => { await d1.query(sql, params); return { changes: 0, lastId: null }; },
    exec: (sql) => d1.exec([sql]),
  } as Db;
}
