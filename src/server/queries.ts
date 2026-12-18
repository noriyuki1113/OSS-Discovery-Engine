// Read models shared by the HTTP API (Node dev server / Cloudflare Worker) and the CLI export.
import type { Db, SqlValue } from '../db/db.ts';
import { loadSiteTreasure } from '../pipeline/site-treasure.ts';

export const ASSET_TYPES = ['website', 'business', 'repository', 'domain', 'dataset', 'acquisition'] as const;
const SORTS: Record<string, string> = {
  score: 'COALESCE(e.score, -1) DESC, measured DESC',
  measured: 'measured DESC',
  name: 'a.name COLLATE NOCASE ASC',
  recent: 'a.first_seen_at DESC',
  stars: 'COALESCE(r.stars, 0) DESC',
  revival: "COALESCE(CAST(json_extract(e.breakdown,'$.revival.score') AS INTEGER), -1) DESC, COALESCE(e.score, -1) DESC",
};

export interface ListParams {
  since?: string;
  type?: string;
  q?: string;
  sort?: string;
  band?: string;
  state?: string;
  gate?: string;
  favorite?: boolean;
  status?: string;
  tag?: string;
  revival?: boolean; // only dormant / archived repositories that have a 再生スコア
  limit?: number;
  offset?: number;
}

export async function listAssets(db: Db, p: ListParams): Promise<{ total: number; items: Record<string, SqlValue>[] }> {
  const where: string[] = ['1=1'];
  const args: SqlValue[] = [];
  if (p.type) { where.push('a.asset_type = ?'); args.push(p.type); }
  if (p.q) { where.push("(a.name LIKE ? ESCAPE '\\' OR COALESCE(a.summary,'') LIKE ? ESCAPE '\\' OR COALESCE(a.url,'') LIKE ? ESCAPE '\\')"); const like = `%${p.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`; args.push(like, like, like); }
  if (p.band) {
    const bands = p.band.split(',').filter((b) => /^(top|focus|candidate|watch|low|held)$/.test(b)).slice(0, 6);
    if (bands.length) { where.push(`e.band IN (${bands.map(() => '?').join(',')})`); args.push(...bands); }
  }
  if (p.since && /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/.test(p.since)) { where.push('a.first_seen_at > ?'); args.push(p.since); }
  if (p.state) { where.push('a.current_state = ?'); args.push(p.state); }
  if (p.gate) { where.push('e.gate_status = ?'); args.push(p.gate); }
  if (p.favorite) where.push('a.favorite = 1');
  if (p.status) { where.push('a.status = ?'); args.push(p.status); } else where.push("a.status != 'REJECTED'");
  // tags is a JSON array: match the quoted element exactly; escape LIKE wildcards instead of deleting them
  if (p.tag) { where.push("a.tags LIKE ? ESCAPE '\\'"); args.push(`%"${p.tag.replace(/"/g, '').replace(/[\\%_]/g, (m) => `\\${m}`)}"%`); }
  if (p.revival) where.push("json_extract(e.breakdown,'$.revival') IS NOT NULL");
  const order = SORTS[p.sort ?? 'score'] ?? SORTS.score;
  const from = `FROM assets a LEFT JOIN evaluations e ON e.id = (SELECT MAX(id) FROM evaluations WHERE asset_id=a.id) LEFT JOIN repositories r ON r.asset_id=a.id WHERE ${where.join(' AND ')}`;
  const total = (await db.get<{ n: number }>(`SELECT COUNT(*) n ${from}`, args))?.n ?? 0;
  const items = await db.all(
    `SELECT a.id, a.asset_type, a.name, a.url, a.owner, a.status, a.current_state, a.summary, a.tags, a.favorite, a.approval_state, a.first_seen_at, a.last_checked_at,
      e.score, e.band, e.gate_status, e.evidence_confidence, CAST(json_extract(e.breakdown,'$.measuredScore') AS INTEGER) measured,
      CAST(json_extract(e.breakdown,'$.revival.score') AS INTEGER) revival, json_extract(e.breakdown,'$.revival.excluded') revival_excluded,
      r.stars, r.forks, r.language, r.pushed_at, r.license_spdx, r.archived
     ${from} ORDER BY ${order} LIMIT ? OFFSET ?`,
    [...args, Math.min(500, p.limit ?? 50), p.offset ?? 0],
  );
  return { total, items };
}

const TYPE_TABLE: Record<string, string> = { website: 'websites', business: 'businesses', repository: 'repositories', domain: 'domains', dataset: 'datasets', acquisition: 'acquisitions' };

/** DIGITAL ASSET PASSPORT */
export async function assetPassport(db: Db, id: string): Promise<Record<string, unknown> | null> {
  const asset = await db.get('SELECT * FROM assets WHERE id=?', [id]);
  if (!asset) return null;
  const table = TYPE_TABLE[String(asset.asset_type)];
  const detail = table ? await db.get(`SELECT * FROM ${table} WHERE asset_id=?`, [id]) : null;
  const [evidence, evaluations, licenses, security, financial, reviews, history, approvals, plans] = await Promise.all([
    db.all('SELECT * FROM historical_evidence WHERE asset_id=? ORDER BY period, confidence, retrieved_at DESC', [id]),
    db.all('SELECT id, rubric, score, band, evidence_confidence, gate_status, hard_gates, breakdown, evaluator, evaluated_at FROM evaluations WHERE asset_id=? ORDER BY id DESC LIMIT 20', [id]),
    db.all('SELECT id, detected_spdx, license_category, commercial_use, scope_note, license_path, license_text, extra_license_files, checked_at FROM license_records WHERE asset_id=? ORDER BY checked_at DESC', [id]),
    db.all('SELECT * FROM security_findings WHERE asset_id=? ORDER BY found_at DESC', [id]),
    db.all('SELECT * FROM financial_claims WHERE asset_id=? ORDER BY recorded_at DESC', [id]),
    db.all('SELECT * FROM agent_reviews WHERE asset_id=? ORDER BY id', [id]),
    db.all("SELECT captured_at, raw_json FROM asset_snapshots WHERE asset_id=? AND source_id='history' ORDER BY id DESC LIMIT 50", [id]),
    db.all('SELECT id, action, target, status, requested_at, decided_at FROM approvals WHERE target LIKE ? ORDER BY id DESC', [`%${id}%`]),
    db.all('SELECT * FROM acquisition_plans WHERE asset_id=? ORDER BY id DESC', [id]),
  ]);
  const snapshots = (await db.get<{ n: number }>("SELECT COUNT(*) n FROM asset_snapshots WHERE asset_id=? AND source_id!='history'", [id]))?.n ?? 0;
  const deepDives = await db.all("SELECT id, status, next_run_at requested_at, finished_at, error, json_extract(cursor,'$.result') result FROM jobs WHERE name=? ORDER BY id DESC LIMIT 5", [`deep_dive:${id}`]);
  const rebirth = String(asset.asset_type) === 'domain' ? await db.get('SELECT * FROM domain_rebirth WHERE asset_id=?', [id]) : null;
  const links = await db.all(
    `SELECT l.relation, l.verified, l.evidence_url, a.id, a.name, a.asset_type, 'to' AS dir FROM asset_links l JOIN assets a ON a.id=l.to_id WHERE l.from_id=?
     UNION ALL SELECT l.relation, l.verified, l.evidence_url, a.id, a.name, a.asset_type, 'from' AS dir FROM asset_links l JOIN assets a ON a.id=l.from_id WHERE l.to_id=?`,
    [id, id],
  );
  const site = await db.get('SELECT * FROM site_rebirth WHERE asset_id=?', [id]);
  const rights = await assetRights(db, id);
  const applied = await db.all("SELECT id, project_id, title, status, apply_score FROM project_improvements WHERE status<>'superseded' AND source_assets LIKE ? ORDER BY id DESC LIMIT 10", [`%"${id}"%`]).catch(() => []);
  return { asset, detail, evidence, evaluations, licenses, security, financial, reviews, history, approvals, plans, snapshots, deepDives, rebirth, links, site, rights, applied };
}

/** DOMAIN REBIRTH list: watch = obtainable or close to it; all = every domain; excluded = spam / still operating */
export async function listDomainRebirth(db: Db, p: { view?: string; limit?: number; offset?: number } = {}) {
  const view = p.view === 'all' || p.view === 'excluded' ? p.view : 'watch';
  const where = view === 'watch'
    ? "r.availability IN ('available_maybe','pending_delete','redemption','expired_grace','expiring_soon') AND r.excluded IS NULL"
    : view === 'excluded' ? 'r.excluded IS NOT NULL' : '1=1';
  const total = (await db.get<{ n: number }>(`SELECT COUNT(*) n FROM domain_rebirth r JOIN assets a ON a.id=r.asset_id WHERE a.status <> 'REJECTED' AND ${where}`))?.n ?? 0;
  const items = await db.all(
    `SELECT r.asset_id AS id, r.domain, r.availability, r.availability_reason, r.availability_checked_at, r.spam_status, r.linkage, r.score, r.excluded, r.rights, r.cost, r.wayback,
       (SELECT a2.name FROM asset_links l JOIN assets a2 ON a2.id=l.from_id WHERE l.to_id=r.asset_id AND a2.asset_type='repository' ORDER BY l.verified DESC LIMIT 1) AS repo
     FROM domain_rebirth r JOIN assets a ON a.id=r.asset_id
     WHERE a.status <> 'REJECTED' AND ${where}
     ORDER BY r.score IS NULL, r.score DESC, r.domain LIMIT ? OFFSET ?`,
    [Math.min(200, p.limit ?? 50), p.offset ?? 0],
  );
  const counts = await db.all<{ availability: string; n: number }>("SELECT availability, COUNT(*) n FROM domain_rebirth GROUP BY availability");
  return { view, total, items, counts };
}

/** FULL WEBSITE REBIRTH list, filtered by tier (top/deep/low_cost/oss_full/whole_site), category or 'excluded' */
export async function listSiteRebirth(db: Db, p: { tier?: string; category?: string; limit?: number; offset?: number } = {}) {
  const tier = ['top', 'deep', 'low_cost', 'oss_full', 'whole_site', 'excluded', 'all'].includes(p.tier ?? '') ? p.tier! : 'all';
  const conds = ["a.status <> 'REJECTED'"];
  const args: Array<string | number> = [];
  if (tier === 'excluded') conds.push('s.excluded IS NOT NULL');
  else if (tier !== 'all') { conds.push("EXISTS (SELECT 1 FROM json_each(s.tiers) WHERE value=?)"); args.push(tier); }
  if (p.category && /^[a-z_]+$/.test(p.category)) { conds.push('s.category=?'); args.push(p.category); }
  const where = conds.join(' AND ');
  const total = (await db.get<{ n: number }>(`SELECT COUNT(*) n FROM site_rebirth s JOIN assets a ON a.id=s.asset_id WHERE ${where}`, args))?.n ?? 0;
  const items = await db.all(
    `SELECT s.asset_id AS id, a.name, s.category, s.origin, s.site_url, s.domain, s.repo_url, s.transfer_offer, s.asking_price, s.restorability, s.legal_reuse, s.cost, s.score, s.excluded, s.tiers, s.facts
     FROM site_rebirth s JOIN assets a ON a.id=s.asset_id WHERE ${where}
     ORDER BY s.score IS NULL, s.score DESC, a.name LIMIT ? OFFSET ?`,
    [...args, Math.min(200, p.limit ?? 50), p.offset ?? 0],
  );
  const tierCounts: Record<string, number> = {};
  for (const r of await db.all<{ value: string; n: number }>("SELECT j.value, COUNT(*) n FROM site_rebirth s JOIN assets a ON a.id=s.asset_id, json_each(COALESCE(s.tiers,'[]')) j WHERE a.status <> 'REJECTED' GROUP BY j.value")) tierCounts[r.value] = r.n;
  const categories = await db.all("SELECT s.category, COUNT(*) n FROM site_rebirth s JOIN assets a ON a.id=s.asset_id WHERE a.status <> 'REJECTED' GROUP BY s.category");
  const all = (await db.get<{ n: number; seeds: number; excluded: number }>("SELECT COUNT(*) n, SUM(origin='seed') seeds, SUM(excluded IS NOT NULL) excluded FROM site_rebirth s JOIN assets a ON a.id=s.asset_id WHERE a.status <> 'REJECTED'"))!;
  return { tier, total, items, tierCounts, categories, all };
}

export async function dashboardSummary(db: Db, since?: string): Promise<Record<string, unknown>> {
  if (since && !/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/.test(since)) since = undefined;
  const counts = await db.all('SELECT asset_type, COUNT(*) n FROM assets GROUP BY asset_type');
  const bands = await db.all(`SELECT e.band, COUNT(*) n FROM evaluations e WHERE e.id IN (SELECT MAX(id) FROM evaluations GROUP BY asset_id) GROUP BY e.band`);
  const gates = await db.all(`SELECT e.gate_status, COUNT(*) n FROM evaluations e WHERE e.id IN (SELECT MAX(id) FROM evaluations GROUP BY asset_id) GROUP BY e.gate_status`);
  const ossClasses = await db.all('SELECT oss_class, COUNT(*) n FROM repositories GROUP BY oss_class ORDER BY n DESC');
  const runs = await db.all('SELECT source_id, started_at, finished_at, status, requests, items_fetched, items_new, error FROM source_runs ORDER BY id DESC LIMIT 10');
  const pending = (await db.get<{ n: number }>("SELECT COUNT(*) n FROM approvals WHERE status='pending'"))?.n ?? 0;
  const latestReport = await db.get('SELECT kind, period, created_at FROM reports ORDER BY created_at DESC LIMIT 1');
  const kill = (await db.get<{ value: string }>("SELECT value FROM settings WHERE key='kill_switch'"))?.value ?? 'off';
  const top = await listAssets(db, { sort: 'score', limit: 8 });
  // application outputs (the main goal since the pivot): proposals per project, new-business drafts, rights ledger
  const applied = {
    improvements: await db.all("SELECT project_id, COUNT(*) n, SUM(origin='apply:v1') auto FROM project_improvements WHERE status IN ('proposed','approved') GROUP BY project_id ORDER BY n DESC").catch(() => []),
    ventures: (await db.get<{ n: number }>("SELECT COUNT(*) n FROM venture_proposals WHERE status IN ('proposed','approved','draft')").catch(() => null))?.n ?? 0,
    rights: await db.all('SELECT status, COUNT(*) n FROM rights_records GROUP BY status').catch(() => []),
  };
  // treasure:v2 — at most three, and zero is a valid answer. Only activity-stopped repos with measured
  // demand appear here (candidates carry a treasure-research:v1 sheet in the breakdown JSON).
  // Rights-unconfirmed repos never appear here; they are returned separately, ordered by the same
  // demand key so the next licence to read is obvious.
  const treasureRows = (status: string, order: string, limit: number) => db.all(
    `SELECT a.id, a.name, a.url, a.summary, r.stars, r.license_spdx, r.oss_class, json_extract(e.breakdown,'$.treasure') treasure
     FROM assets a JOIN evaluations e ON e.id = (SELECT MAX(id) FROM evaluations WHERE asset_id=a.id) LEFT JOIN repositories r ON r.asset_id=a.id
     WHERE a.status <> 'REJECTED' AND json_extract(e.breakdown,'$.treasure.status') = ? ORDER BY ${order} DESC LIMIT ?`, [status, limit]).catch(() => []);
  const treasure = {
    candidates: await treasureRows('candidate', "CAST(json_extract(e.breakdown,'$.treasure.score') AS INTEGER)", 3),
    rightsQueue: await treasureRows('rights_queue', "CAST(json_extract(e.breakdown,'$.treasure.queuePriority') AS INTEGER)", 5),
    counts: await db.all(`SELECT json_extract(e.breakdown,'$.treasure.status') status, COUNT(*) n FROM evaluations e WHERE e.id IN (SELECT MAX(id) FROM evaluations GROUP BY asset_id) AND json_extract(e.breakdown,'$.treasure') IS NOT NULL GROUP BY status`).catch(() => []),
  };
  // site-treasure:v1 — the site axis of the treasure hunt (dormant sites / site-rebirth seeds).
  // Sheets are generated at read time from stored facts (src/pipeline/site-treasure.ts), so they
  // always reflect the newest RDAP / Wayback verification results. At most three, zero is valid.
  const st = await loadSiteTreasure(db, 3).catch(() => null);
  const siteTreasure = st ? {
    candidates: st.candidates.map((c) => ({ id: c.id, name: c.name, url: c.url, origin: c.origin, priority: c.priority, reason: c.reason, sheet: JSON.stringify(c.sheet) })),
    targets: st.targets,
    eligible: st.eligible,
  } : { candidates: [], targets: 0, eligible: 0 };
  const newSince = since ? {
    since,
    total: (await listAssets(db, { since, limit: 1 })).total,
    notable: (await listAssets(db, { since, band: 'top,focus,candidate,watch', limit: 1 })).total,
  } : null;
  return { counts, bands, gates, ossClasses, runs, pendingApprovals: pending, latestReport, killSwitch: kill, top: top.items, newSince, applied, treasure, siteTreasure };
}

export const listSources = (db: Db) => db.all('SELECT * FROM sources ORDER BY kind, name');
export const listApprovals = (db: Db) => db.all('SELECT * FROM approvals ORDER BY CASE status WHEN \'pending\' THEN 0 ELSE 1 END, id DESC LIMIT 200');
export const listAudit = (db: Db) => db.all('SELECT id, actor, action, target, detail, hash, at FROM audit_logs ORDER BY id DESC LIMIT 300');
export const listReports = (db: Db) => db.all('SELECT id, kind, period, markdown, created_at FROM reports ORDER BY created_at DESC LIMIT 60');
export const listPortfolio = (db: Db) => db.all("SELECT p.*, (SELECT COUNT(*) FROM project_improvements i WHERE i.project_id=p.id AND i.status<>'superseded') improvements FROM portfolio_projects p ORDER BY priority, name");
// a proposal the APPLY engine replaced ('superseded') is history, not a proposal: hidden from the dashboard
const IMP_ORDER = "CASE status WHEN 'proposed' THEN 0 WHEN 'approved' THEN 1 WHEN 'done' THEN 2 ELSE 3 END, priority, COALESCE(apply_score, 0) DESC, id";
export const listImprovements = (db: Db, project?: string) =>
  project ? db.all(`SELECT * FROM project_improvements WHERE project_id=? AND status<>'superseded' ORDER BY ${IMP_ORDER}`, [project]) : db.all(`SELECT * FROM project_improvements WHERE status<>'superseded' ORDER BY project_id, ${IMP_ORDER}`);
export const listVentures = (db: Db) => db.all("SELECT * FROM venture_proposals WHERE status<>'superseded' ORDER BY CASE status WHEN 'approved' THEN 0 WHEN 'proposed' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END, id");
/** rights ledger of one asset (code / data / content / image / trademark, recorded separately) */
export const assetRights = (db: Db, id: string) =>
  db.all("SELECT kind, status, license, scope, conditions, source_url, checked_at, basis FROM rights_records WHERE asset_id=? ORDER BY CASE kind WHEN 'code' THEN 0 WHEN 'data' THEN 1 WHEN 'content' THEN 2 WHEN 'image' THEN 3 ELSE 4 END", [id]).catch(() => []);
export const listSettings = (db: Db) => db.all('SELECT key, value, updated_at FROM settings WHERE key NOT LIKE \'secret%\' ORDER BY key');
export const costSummary = (db: Db) => db.all("SELECT service, unit, substr(at,1,7) month, SUM(quantity) quantity, SUM(cost_usd) cost_usd FROM cost_logs GROUP BY service, unit, month ORDER BY month DESC, service");

const csvCell = (v: unknown): string => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // CSV formula-injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0] ?? {});
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n') + '\r\n';
}
