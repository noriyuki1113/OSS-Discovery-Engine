// Deep-dive queue: the dashboard (D1) queues `deep_dive:<assetId>` jobs; the daily run pulls them, gives those assets
// priority in GitHub enrichment / Wayback+RDAP verification, re-evaluates everything, then marks each job done once a
// fresh evaluation exists. This is a prioritized re-fetch + re-evaluation only: no external contact of any kind.
import type { Db } from '../db/db.ts';
import { nowIso } from '../core/util.ts';

export const DEEP_DIVE_NAME = /^deep_dive:(ATL-[A-Z]{3}-[0-9A-F]{10})$/;
export const DEEP_DIVE_MAX_ATTEMPTS = 3;

export interface DeepDive {
  jobId: number;
  assetId: string;
  assetType: string;
  name: string;
  tags: string | null;
  d1Id: number | null;
  pulledAt: string;
  attempt: number;
}

/** Local queued deep dives, optionally limited to some asset types. */
export async function pendingDeepDives(db: Db, types?: string[]): Promise<DeepDive[]> {
  const rows = await db.all<{ id: number; name: string; cursor: string | null; next_run_at: string | null; attempt: number; asset_type: string; aname: string; tags: string | null }>(
    `SELECT j.id, j.name, j.cursor, j.next_run_at, j.attempt, a.asset_type, a.name aname, a.tags
     FROM jobs j JOIN assets a ON a.id = substr(j.name, 11)
     WHERE j.name LIKE 'deep_dive:%' AND j.status='queued' ORDER BY j.id`,
  );
  return rows
    .filter((r) => DEEP_DIVE_NAME.test(r.name) && (!types || types.includes(r.asset_type)))
    .map((r) => {
      let d1Id: number | null = null;
      try {
        const c = JSON.parse(r.cursor ?? '{}') as { d1Id?: unknown };
        d1Id = typeof c.d1Id === 'number' ? c.d1Id : null;
      } catch { /* ignore */ }
      return { jobId: r.id, assetId: r.name.slice(10), assetType: r.asset_type, name: r.aname, tags: r.tags, d1Id, pulledAt: r.next_run_at ?? '', attempt: r.attempt };
    });
}

/** Queue locally (idempotent per D1 job id). Returns false when the asset is unknown or already queued/handled. */
export async function enqueueDeepDive(db: Db, assetId: string, d1Id: number | null, at = nowIso()): Promise<boolean> {
  if (!(await db.get('SELECT 1 FROM assets WHERE id=?', [assetId]))) return false;
  const name = `deep_dive:${assetId}`;
  if (d1Id !== null && (await db.get("SELECT 1 FROM jobs WHERE name=? AND json_extract(cursor,'$.d1Id')=?", [name, d1Id]))) return false;
  if (d1Id === null && (await db.get("SELECT 1 FROM jobs WHERE name=? AND status='queued'", [name]))) return false;
  await db.run("INSERT INTO jobs(name, status, cursor, next_run_at) VALUES (?, 'queued', ?, ?)", [name, JSON.stringify({ assetId, d1Id }), at]);
  return true;
}

export interface Completion { jobId: number; assetId: string; d1Id: number | null; status: 'ok' | 'failed' | 'queued'; note: string }

/**
 * Called after evaluate: a deep dive is done when the asset has an evaluation newer than the time it was pulled.
 * Otherwise attempt++ and it stays queued; after DEEP_DIVE_MAX_ATTEMPTS runs it is marked failed.
 */
export async function completeDeepDives(db: Db, at = nowIso()): Promise<Completion[]> {
  const out: Completion[] = [];
  for (const d of await pendingDeepDives(db)) {
    const ev = await db.get<{ evaluated_at: string; score: number | null; band: string }>('SELECT evaluated_at, score, band FROM evaluations WHERE asset_id=? ORDER BY id DESC LIMIT 1', [d.assetId]);
    if (ev && ev.evaluated_at >= d.pulledAt) {
      const note = `再評価済み ${ev.evaluated_at} スコア${ev.score ?? '保留'} (${ev.band})`;
      await db.run("UPDATE jobs SET status='ok', finished_at=?, error=NULL WHERE id=?", [at, d.jobId]);
      out.push({ jobId: d.jobId, assetId: d.assetId, d1Id: d.d1Id, status: 'ok', note });
      continue;
    }
    const attempt = d.attempt + 1;
    if (attempt >= DEEP_DIVE_MAX_ATTEMPTS) {
      const note = `${attempt}回の日次実行で再評価されませんでした`;
      await db.run("UPDATE jobs SET status='failed', attempt=?, finished_at=?, error=? WHERE id=?", [attempt, at, note, d.jobId]);
      out.push({ jobId: d.jobId, assetId: d.assetId, d1Id: d.d1Id, status: 'failed', note });
    } else {
      await db.run('UPDATE jobs SET attempt=? WHERE id=?', [attempt, d.jobId]);
      out.push({ jobId: d.jobId, assetId: d.assetId, d1Id: d.d1Id, status: 'queued', note: `未完了 (${attempt}/${DEEP_DIVE_MAX_ATTEMPTS})` });
    }
  }
  return out;
}

/** Local deep dives that finished but whose D1 row may still say queued (the D1 write failed earlier). */
export async function finishedDeepDivesForD1(db: Db): Promise<Array<{ d1Id: number; status: string; finished_at: string | null; error: string | null }>> {
  const rows = await db.all<{ status: string; finished_at: string | null; error: string | null; d1Id: number | null }>(
    "SELECT status, finished_at, error, json_extract(cursor,'$.d1Id') d1Id FROM jobs WHERE name LIKE 'deep_dive:%' AND status IN ('ok','failed') AND json_extract(cursor,'$.d1Synced') IS NULL",
  );
  return rows.filter((r): r is typeof r & { d1Id: number } => typeof r.d1Id === 'number').map((r) => ({ d1Id: r.d1Id, status: r.status, finished_at: r.finished_at, error: r.error }));
}

export async function markD1Synced(db: Db, d1Id: number): Promise<void> {
  await db.run("UPDATE jobs SET cursor=json_set(cursor,'$.d1Synced',1) WHERE name LIKE 'deep_dive:%' AND json_extract(cursor,'$.d1Id')=?", [d1Id]);
}

/** existing purpose / query tags of a repository asset, so a priority refetch does not drop them */
export function tagsToPurposesQueries(tags: string | null): { purposes: string[]; queries: string[] } {
  let arr: unknown = [];
  try { arr = JSON.parse(tags ?? '[]'); } catch { /* ignore */ }
  const list = Array.isArray(arr) ? arr.map(String) : [];
  return {
    purposes: list.filter((t) => t === 'oss_rebirth' || t === 'technology_scout' || t === 'site_rebirth'),
    queries: list.filter((t) => t.startsWith('q:')).map((t) => t.slice(2)),
  };
}
