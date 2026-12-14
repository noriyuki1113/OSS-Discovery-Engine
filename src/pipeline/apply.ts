// APPLY ENGINE — daily step after evaluation.
//  1. rights:    rebuild the rights ledger (code / data / content / image / trademark) from stored licence records,
//                dataset terms and fixed rules. Records carry source URL, licence, check date and conditions.
//  2. proposals: for each own project (OSSALT, KATACHI first), rank discovered assets by fit × evaluation × rights
//                clarity and write improvement proposals with a Claude Code prompt. Assets whose rights are unknown or
//                prohibited are never used; websites and business cases are studied, not copied.
//  3. ventures:  draft new-business plans from commercially usable open data that no project uses yet, paired with a
//                studied business model. Drafts carry an unverified checklist.
// The owner's decisions are kept: approved / rejected / done proposals are never overwritten. Nothing is implemented
// or sent — applying a proposal to an existing repository is an approval-gated action.
import type { Db } from '../db/db.ts';
import { nowIso } from '../core/util.ts';
import { judgeLicense, type LicenseCategory } from '../core/license.ts';
import { RIGHTS_RULES, datasetRights, repoRights, siteRights, useModeOf, type RightRecord, type UseMode } from '../core/rights.ts';
import { APPLY_RULES, applyScore, buildProposal, ventureDraft, type ApplyMatch, type Candidate, type Project } from '../core/apply.ts';

const arr = (s: string | null | undefined): string[] => { try { const v = JSON.parse(s ?? '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };

export interface ApplyResult { rights: number; candidates: number; proposals: number; superseded: number; ventures: number; byProject: Record<string, number> }

export async function applyEngine(db: Db, opts: { now?: Date; perProject?: number; minorPerProject?: number; ventures?: number } = {}): Promise<ApplyResult> {
  const at = nowIso(opts.now ?? new Date());
  const rights = await refreshRights(db, at);
  const cands = await loadCandidates(db);
  const projects = (await db.all<{ id: string; name: string; url: string | null; repo: string | null; priority: number; keywords: string | null; status: string }>("SELECT id, name, url, repo, priority, keywords, status FROM portfolio_projects WHERE status='active' ORDER BY priority, id"))
    .map((p): Project => ({ id: p.id, name: p.name, url: p.url, repo: p.repo, priority: p.priority, keywords: arr(p.keywords) }));
  const res: ApplyResult = { rights, candidates: cands.length, proposals: 0, superseded: 0, ventures: 0, byProject: {} };
  const usedData = new Set<string>();
  for (const p of projects) {
    const limit = p.priority === 1 ? opts.perProject ?? 10 : opts.minorPerProject ?? 3;
    const matches = cands.map((c) => applyScore(p, c)).filter((m): m is ApplyMatch => !!m).sort((a, b) => b.applyScore - a.applyScore || (b.candidate.stars ?? 0) - (a.candidate.stars ?? 0));
    // keep a mix of kinds: at most 40% of a project's proposals from one asset type
    const perType = Math.max(1, Math.ceil(limit * 0.4));
    const taken: ApplyMatch[] = [];
    const count: Record<string, number> = {};
    for (const m of matches) {
      if (taken.length >= limit) break;
      if ((count[m.candidate.type] ?? 0) >= perType) continue;
      count[m.candidate.type] = (count[m.candidate.type] ?? 0) + 1;
      taken.push(m);
    }
    for (const m of taken) {
      if (m.candidate.type === 'dataset') usedData.add(m.candidate.id);
      const x = buildProposal(m);
      await db.run(
        `INSERT INTO project_improvements(project_id,title,current_issue,competitor_strength,feature,differentiation,oss_candidates,data_needed,difficulty,estimated_cost,expected_effect,validation,priority,claude_code_prompt,sources,status,created_at,origin,source_assets,rights,apply_score,updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'proposed',?,?,?,?,?,?)
         ON CONFLICT(project_id,title) DO UPDATE SET current_issue=excluded.current_issue, competitor_strength=excluded.competitor_strength, feature=excluded.feature, differentiation=excluded.differentiation,
           oss_candidates=excluded.oss_candidates, data_needed=excluded.data_needed, difficulty=excluded.difficulty, estimated_cost=excluded.estimated_cost, expected_effect=excluded.expected_effect,
           validation=excluded.validation, priority=excluded.priority, claude_code_prompt=excluded.claude_code_prompt, sources=excluded.sources, source_assets=excluded.source_assets, rights=excluded.rights,
           apply_score=excluded.apply_score, updated_at=excluded.updated_at, status=CASE WHEN project_improvements.status='superseded' THEN 'proposed' ELSE project_improvements.status END
         WHERE project_improvements.origin=? AND project_improvements.status IN ('proposed','superseded')`,
        [x.projectId, x.title, x.currentIssue, x.competitorStrength, x.feature, x.differentiation, JSON.stringify(x.ossCandidates), JSON.stringify(x.dataNeeded), x.difficulty, x.estimatedCost, x.expectedEffect, x.validation, x.priority, x.claudeCodePrompt, JSON.stringify(x.sources), at, APPLY_RULES, JSON.stringify(x.sourceAssets), JSON.stringify(x.rights), x.applyScore, at, APPLY_RULES],
      );
      res.proposals++;
      res.byProject[p.id] = (res.byProject[p.id] ?? 0) + 1;
    }
  }
  // proposals this run no longer produces (asset dropped, rights changed) are retired, not deleted
  res.superseded = (await db.run("UPDATE project_improvements SET status='superseded', updated_at=? WHERE origin=? AND status='proposed' AND (updated_at IS NULL OR updated_at < ?)", [at, APPLY_RULES, at])).changes;

  // new-business drafts: commercially usable data no project uses yet + the best-fitting studied business model
  const models = cands.filter((c) => c.type === 'business' || (c.type === 'website' && c.revenueModel.length));
  const data = cands.filter((c) => c.type === 'dataset' && !usedData.has(c.id) && (c.useMode === 'reuse' || c.useMode === 'reuse_with_conditions'))
    .sort((a, b) => (b.score ?? b.measured ?? 0) - (a.score ?? a.measured ?? 0) || (a.useMode === 'reuse' ? -1 : 1));
  for (const d of data.slice(0, opts.ventures ?? 5)) {
    const words = d.text.split(/\s+/).filter((w) => w.length > 3);
    const model = models.map((m) => ({ m, n: words.filter((w) => m.text.includes(w)).length })).sort((a, b) => b.n - a.n)[0];
    const v = ventureDraft(d, model && model.n > 0 ? model.m : null);
    if (!v) continue;
    await db.run(
      `INSERT INTO venture_proposals(title, customer, problem, competitors, revenue_model, differentiation, validation, based_on_assets, checklist, status, created_at, origin, rights, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,'draft',?,?,?,?)
       ON CONFLICT(title) DO UPDATE SET revenue_model=excluded.revenue_model, based_on_assets=excluded.based_on_assets, checklist=excluded.checklist, rights=excluded.rights, updated_at=excluded.updated_at,
         status=CASE WHEN venture_proposals.status='superseded' THEN 'draft' ELSE venture_proposals.status END
       WHERE venture_proposals.origin=? AND venture_proposals.status IN ('draft','superseded')`,
      [v.title, v.customer, v.problem, JSON.stringify(v.competitors), v.revenueModel, v.differentiation, v.validation, JSON.stringify(v.basedOn), JSON.stringify(v.checklist), at, APPLY_RULES, JSON.stringify(v.rights), at, APPLY_RULES],
    );
    res.ventures++;
  }
  await db.run("UPDATE venture_proposals SET status='superseded', updated_at=? WHERE origin=? AND status='draft' AND (updated_at IS NULL OR updated_at < ?)", [at, APPLY_RULES, at]);
  return res;
}

// ------------------------------------------------------------------ rights ledger
export async function refreshRights(db: Db, at: string): Promise<number> {
  const put = async (assetId: string, recs: RightRecord[]) => {
    for (const r of recs) {
      await db.run(
        `INSERT INTO rights_records(asset_id, kind, status, license, scope, conditions, source_url, checked_at, basis, rules, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(asset_id, kind) DO UPDATE SET status=excluded.status, license=excluded.license, scope=excluded.scope, conditions=excluded.conditions, source_url=excluded.source_url,
           checked_at=excluded.checked_at, basis=excluded.basis, rules=excluded.rules, updated_at=excluded.updated_at
         WHERE (rights_records.status, rights_records.license, rights_records.scope, rights_records.conditions, rights_records.source_url, rights_records.checked_at, rights_records.basis, rights_records.rules)
           IS NOT (excluded.status, excluded.license, excluded.scope, excluded.conditions, excluded.source_url, excluded.checked_at, excluded.basis, excluded.rules)`,
        [assetId, r.kind, r.status, r.license, r.scope, r.conditions, r.sourceUrl, r.checkedAt, r.basis, RIGHTS_RULES, at],
      );
    }
    return recs.length;
  };
  let n = 0;
  const repos = await db.all<{ asset_id: string; html_url: string; license_spdx: string | null; category: string | null; path: string | null; has_text: number | null; checked_at: string | null; scope_note: string | null }>(
    `SELECT r.asset_id, r.html_url, r.license_spdx, lr.license_category AS category, lr.license_path AS path, (lr.license_text IS NOT NULL AND length(lr.license_text) > 200) AS has_text, lr.checked_at, lr.scope_note
     FROM repositories r LEFT JOIN license_records lr ON lr.id = (SELECT id FROM license_records x WHERE x.asset_id=r.asset_id ORDER BY x.checked_at DESC LIMIT 1)`,
  );
  for (const r of repos) {
    n += await put(r.asset_id, repoRights({ url: r.html_url, spdx: r.license_spdx, category: (r.category as LicenseCategory | null) ?? (r.license_spdx ? judgeLicense({ spdx: r.license_spdx }).category : null), licensePath: r.path, hasFullText: !!r.has_text, checkedAt: r.checked_at, scopeNote: r.scope_note }));
  }
  const ds = await db.all<{ asset_id: string; url: string; license: string | null; license_url: string | null; commercial_use: string | null; redistribution: string | null; attribution_required: number | null; checked: string | null }>(
    'SELECT d.asset_id, a.url, d.license, d.license_url, d.commercial_use, d.redistribution, d.attribution_required, a.last_checked_at AS checked FROM datasets d JOIN assets a ON a.id=d.asset_id',
  );
  for (const d of ds) n += await put(d.asset_id, datasetRights({ url: d.url, license: d.license, licenseUrl: d.license_url, commercialUse: d.commercial_use, redistribution: d.redistribution, attributionRequired: d.attribution_required == null ? null : !!d.attribution_required, checkedAt: d.checked }));
  for (const s of await db.all<{ id: string; url: string | null }>("SELECT id, url FROM assets WHERE asset_type IN ('website','business','acquisition')")) n += await put(s.id, siteRights(s.url));
  return n;
}

// ------------------------------------------------------------------ candidates
async function loadCandidates(db: Db): Promise<Candidate[]> {
  const rows = await db.all<{ id: string; asset_type: string; name: string; url: string | null; summary: string | null; tags: string | null; score: number | null; band: string | null; breakdown: string | null; confidence: string | null; gate: string | null;
    description: string | null; topics: string | null; stars: number | null; spdx: string | null; features: string | null; revenue: string | null; lesson: string | null; model: string | null; domain: string | null; has_api: number | null; dlicense: string | null }>(
    `SELECT a.id, a.asset_type, a.name, a.url, a.summary, a.tags, e.score, e.band, e.breakdown, e.evidence_confidence AS confidence, e.gate_status AS gate,
       r.description, r.topics, r.stars, r.license_spdx AS spdx, w.features, w.revenue_model AS revenue, b.lesson, b.model, d.domain, d.has_api, d.license AS dlicense
     FROM assets a
     LEFT JOIN evaluations e ON e.id = (SELECT MAX(id) FROM evaluations x WHERE x.asset_id=a.id)
     LEFT JOIN repositories r ON r.asset_id=a.id LEFT JOIN websites w ON w.asset_id=a.id LEFT JOIN businesses b ON b.asset_id=a.id LEFT JOIN datasets d ON d.asset_id=a.id
     WHERE a.asset_type IN ('repository','dataset','website','business') AND a.status <> 'REJECTED' AND COALESCE(e.gate_status,'unknown') <> 'fail'`,
  );
  const recs = new Map<string, RightRecord[]>();
  for (const r of await db.all<{ asset_id: string; kind: string; status: string; license: string | null; scope: string; conditions: string; source_url: string | null; checked_at: string | null; basis: string }>('SELECT asset_id, kind, status, license, scope, conditions, source_url, checked_at, basis FROM rights_records')) {
    const list = recs.get(r.asset_id) ?? [];
    list.push({ kind: r.kind as RightRecord['kind'], status: r.status as RightRecord['status'], license: r.license, scope: r.scope, conditions: r.conditions, sourceUrl: r.source_url, checkedAt: r.checked_at, basis: r.basis });
    recs.set(r.asset_id, list);
  }
  return rows.map((r): Candidate => {
    const rights = recs.get(r.id) ?? [];
    const useMode: UseMode = useModeOf(rights, r.asset_type);
    const measured = r.breakdown ? (JSON.parse(r.breakdown) as { measuredScore?: number }).measuredScore ?? null : null;
    return {
      id: r.id, type: r.asset_type as Candidate['type'], name: r.name, url: r.url, summary: r.summary,
      text: [r.name, r.summary, r.description, r.model, r.lesson, r.domain, ...arr(r.tags), ...arr(r.topics)].filter(Boolean).join(' ').toLowerCase(),
      score: r.score, measured, band: r.band ?? 'unrated', confidence: r.confidence ?? 'insufficient',
      useMode, rights, license: r.spdx ?? r.dlicense, stars: r.stars,
      features: arr(r.features), revenueModel: arr(r.revenue).filter((x) => !/^(unknown|none|n\/a|null|)$/i.test(String(x).trim())), lesson: r.lesson, domain: r.domain, hasApi: r.has_api == null ? null : !!r.has_api,
    };
  });
}
