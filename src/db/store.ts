// Data-access helpers. Upserts are idempotent: re-running a collector never duplicates assets or evidence.
import type { Db, SqlValue } from './db.ts';
import { nowIso, sha256Hex, stableJson } from '../core/util.ts';
import type { Evidence } from '../core/evidence.ts';

export type AssetType = 'website' | 'business' | 'repository' | 'domain' | 'dataset' | 'acquisition';
const PREFIX: Record<AssetType, string> = { website: 'WEB', business: 'BIZ', repository: 'OSS', domain: 'DOM', dataset: 'DAT', acquisition: 'ACQ' };

export async function assetIdFor(type: AssetType, canonicalKey: string): Promise<string> {
  return `ATL-${PREFIX[type]}-${(await sha256Hex(`${type}|${canonicalKey}`)).slice(0, 10).toUpperCase()}`;
}

export interface AssetUpsert {
  type: AssetType;
  canonicalKey: string;
  name: string;
  url: string | null;
  owner?: string | null;
  currentState?: string | null;
  summary?: string | null;
  tags?: string[];
}

/** Returns {id, isNew}. Preserves owner-set fields (status, favorite, approval_state). */
export async function upsertAsset(db: Db, a: AssetUpsert, at = nowIso()): Promise<{ id: string; isNew: boolean }> {
  const id = await assetIdFor(a.type, a.canonicalKey);
  const existing = await db.get<{ id: string; current_state: string | null }>('SELECT id, current_state FROM assets WHERE id=?', [id]);
  if (!existing) {
    await db.run(
      `INSERT INTO assets(id,asset_type,canonical_key,name,url,owner,current_state,summary,tags,first_seen_at,last_checked_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [id, a.type, a.canonicalKey, a.name, a.url, a.owner ?? null, a.currentState ?? null, a.summary ?? null, JSON.stringify(a.tags ?? []), at, at],
    );
    await addHistory(db, id, 'created', null, a.currentState ?? null, at);
    return { id, isNew: true };
  }
  if ((existing.current_state ?? null) !== (a.currentState ?? null)) await addHistory(db, id, 'state', existing.current_state, a.currentState ?? null, at);
  await db.run('UPDATE assets SET name=?, url=?, owner=COALESCE(?,owner), current_state=?, summary=COALESCE(?,summary), tags=?, last_checked_at=? WHERE id=?', [
    a.name,
    a.url,
    a.owner ?? null,
    a.currentState ?? null,
    a.summary ?? null,
    JSON.stringify(a.tags ?? []),
    at,
    id,
  ]);
  return { id, isNew: false };
}

/** Passport change history lives in execution-independent audit-style rows (asset_snapshots with source 'history'). */
export async function addHistory(db: Db, assetId: string, kind: string, from: string | null, to: string | null, at: string): Promise<void> {
  const raw = stableJson({ kind, from, to, at });
  await db.run('INSERT OR IGNORE INTO asset_snapshots(asset_id, source_id, captured_at, content_hash, raw_json) VALUES (?,?,?,?,?)', [assetId, 'history', at, await sha256Hex(raw), raw]);
}

/** Stores the raw external payload (untrusted) only if it changed since the last snapshot. */
export async function addSnapshot(db: Db, assetId: string, sourceId: string, raw: unknown, at = nowIso()): Promise<boolean> {
  const json = stableJson(raw);
  const r = await db.run('INSERT OR IGNORE INTO asset_snapshots(asset_id, source_id, captured_at, content_hash, raw_json) VALUES (?,?,?,?,?)', [assetId, sourceId, at, await sha256Hex(json), json]);
  return r.changes > 0;
}

export async function addEvidence(db: Db, assetId: string, e: Evidence): Promise<void> {
  await db.run(
    `INSERT INTO historical_evidence(asset_id,evidence_type,period,claim,value,url,retrieved_at,confidence,claim_type)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(asset_id,evidence_type,url,claim) DO UPDATE SET value=excluded.value, retrieved_at=excluded.retrieved_at, confidence=excluded.confidence`,
    [assetId, e.evidence_type, e.period, e.claim.slice(0, 500), e.value ?? null, e.url, e.retrieved_at, e.confidence, e.claim_type],
  );
}

export async function evidenceFor(db: Db, assetId: string): Promise<Evidence[]> {
  return db.all<Evidence>('SELECT id, evidence_type, period, claim, value, url, retrieved_at, confidence, claim_type FROM historical_evidence WHERE asset_id=? ORDER BY period, retrieved_at DESC', [assetId]);
}

export async function upsertRow(db: Db, table: string, keyCol: string, row: Record<string, SqlValue | undefined>): Promise<void> {
  if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(keyCol)) throw new Error('bad identifier');
  const cols = Object.keys(row).filter((k) => row[k] !== undefined);
  for (const c of cols) if (!/^[a-z_]+$/.test(c)) throw new Error(`bad column ${c}`);
  const sql = `INSERT INTO ${table}(${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')}) ON CONFLICT(${keyCol}) DO UPDATE SET ${cols
    .filter((c) => c !== keyCol)
    .map((c) => `${c}=excluded.${c}`)
    .join(',')}`;
  await db.run(sql, cols.map((c) => row[c] as SqlValue));
}

export async function addFinancialClaim(
  db: Db,
  assetId: string,
  c: { metric: string; value: string; currency?: string | null; as_of?: string | null; claim_type: string; source_url: string; quote?: string | null },
): Promise<void> {
  await db.run(
    `INSERT OR IGNORE INTO financial_claims(asset_id,metric,value,currency,as_of,claim_type,source_url,quote,recorded_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    [assetId, c.metric, c.value, c.currency ?? null, c.as_of ?? null, c.claim_type, c.source_url, c.quote ?? null, nowIso()],
  );
}

export async function startSourceRun(db: Db, sourceId: string): Promise<number> {
  const r = await db.run("INSERT INTO source_runs(source_id, started_at, status) VALUES (?,?,'running')", [sourceId, nowIso()]);
  return r.lastId ?? 0;
}
export async function finishSourceRun(db: Db, id: number, s: { status: 'ok' | 'partial' | 'failed' | 'skipped'; requests: number; fetched: number; fresh: number; error?: string | null }): Promise<void> {
  await db.run('UPDATE source_runs SET finished_at=?, status=?, requests=?, items_fetched=?, items_new=?, error=? WHERE id=?', [nowIso(), s.status, s.requests, s.fetched, s.fresh, s.error ?? null, id]);
  const src = await db.get<{ source_id: string }>('SELECT source_id FROM source_runs WHERE id=?', [id]);
  if (src) await db.run('UPDATE sources SET status=?, last_checked_at=?, last_error=? WHERE id=?', [s.status === 'failed' ? 'degraded' : 'ok', nowIso(), s.error ?? null, src.source_id]);
}
