import type { Db } from '../db/db.ts';
import { evidenceConfidence, EXISTENCE_TYPES } from '../core/evidence.ts';
import { evidenceFor } from '../db/store.ts';
import { scoreDataset, scoreOss, scoreWeb, type Evaluation, type PortfolioProfile, type RepoFacts, type WebFacts } from '../core/scoring.ts';
import type { LicenseCategory } from '../core/license.ts';
import type { OssClass } from '../core/oss-classify.ts';
import { nowIso, parseJsonArray } from '../core/util.ts';
import { reviewAsset } from './agents.ts';

interface RepoRow {
  asset_id: string; full_name: string; description: string | null; topics: string | null; language: string | null; stars: number; forks: number;
  created_at: string | null; pushed_at: string | null; last_commit_at: string | null; last_release_at: string | null; archived: number; open_issues: number;
  recent_issue_activity: number | null; homepage: string | null; contributors: number | null; oss_class: string; oss_flags: string | null; successor: string | null; package_usage: string | null; enrich_level: string; security_checked: number;
}

export async function loadPortfolio(db: Db): Promise<PortfolioProfile[]> {
  const rows = await db.all<{ id: string; name: string; keywords: string | null }>('SELECT id, name, keywords FROM portfolio_projects ORDER BY priority, id');
  return rows.map((r) => ({ id: r.id, name: r.name, keywords: parseJsonArray(r.keywords) }));
}

async function repoFacts(db: Db, r: RepoRow): Promise<RepoFacts> {
  const lic = await db.get<{ license_category: LicenseCategory; detected_spdx: string | null; has_text: number }>('SELECT license_category, detected_spdx, license_text IS NOT NULL AND license_text <> \'\' AS has_text FROM license_records WHERE asset_id=? ORDER BY checked_at DESC LIMIT 1', [r.asset_id]);
  // search and enrichment payloads are separate snapshots (rotation keeps the last enrichment while search refreshes daily)
  type Raw = { search?: { size?: number; license?: { spdx_id?: string | null } | null }; enrichment?: { hasCi?: boolean; hasTests?: boolean; releaseCount?: number | null } | null };
  const snapOf = async (key: string) => {
    const s = await db.get<{ raw_json: string }>(`SELECT raw_json FROM asset_snapshots WHERE asset_id=? AND source_id='github-api' AND json_extract(raw_json, '$.${key}') IS NOT NULL ORDER BY id DESC LIMIT 1`, [r.asset_id]);
    return s ? (JSON.parse(s.raw_json) as Raw) : {};
  };
  const raw: Raw = { search: (await snapOf('search')).search, enrichment: (await snapOf('enrichment')).enrichment };
  const pkg = r.package_usage ? (JSON.parse(r.package_usage) as { downloads_monthly: number | null; deprecated: boolean | null; registry?: string; name?: string }) : null;
  const enriched = r.enrich_level === 'enriched';
  const sev = enriched && r.security_checked ? ((await db.get<{ n: number }>("SELECT COUNT(*) n FROM security_findings WHERE asset_id=? AND fixed=0 AND severity IN ('critical','high')", [r.asset_id]))?.n ?? 0) : null;
  let licenseCategory: LicenseCategory = lic?.license_category ?? 'unknown';
  if (!lic) {
    // search-level only: derive from the SPDX in the search payload
    const { judgeLicense } = await import('../core/license.ts');
    licenseCategory = judgeLicense({ spdx: raw.search?.license?.spdx_id ?? null }).category;
  }
  const lastActivityAt = [r.last_commit_at, r.pushed_at, r.last_release_at].filter(Boolean).sort().at(-1) ?? null;
  return {
    fullName: r.full_name, description: r.description, topics: parseJsonArray(r.topics), language: r.language, stars: r.stars, forks: r.forks,
    sizeKb: raw.search?.size ?? null, createdAt: r.created_at, lastActivityAt, archived: !!r.archived, openIssues: r.open_issues,
    recentIssueActivity: r.recent_issue_activity, contributors: r.contributors, releases: enriched ? (raw.enrichment?.releaseCount ?? null) : null,
    hasCi: enriched ? (raw.enrichment?.hasCi ?? null) : null, hasTests: enriched ? (raw.enrichment?.hasTests ?? null) : null,
    packageDownloadsMonthly: pkg?.downloads_monthly ?? null, packageDeprecated: pkg?.deprecated ?? null, dependentsHint: null,
    licenseCategory, ossClass: r.oss_class as OssClass, ossFlags: parseJsonArray(r.oss_flags) as OssClass[], severeAdvisories: sev,
    successorName: r.successor ? (JSON.parse(r.successor) as { name: string }).name : null,
    licenseSpdx: lic?.detected_spdx ?? raw.search?.license?.spdx_id ?? null, licenseFullText: !!lic?.has_text,
    homepage: r.homepage, packageRegistry: pkg?.registry ?? null, packageName: pkg?.name ?? null,
  };
}

async function webFacts(db: Db, assetId: string, kind: WebFacts['kind']): Promise<WebFacts> {
  const fin = await db.all<{ metric: string; claim_type: string }>('SELECT metric, claim_type FROM financial_claims WHERE asset_id=?', [assetId]);
  const ev = await evidenceFor(db, assetId);
  const existenceVerified = ev.some((e) => EXISTENCE_TYPES.has(e.evidence_type) && e.confidence === 'high');
  const biz = ev.filter((e) => !EXISTENCE_TYPES.has(e.evidence_type));
  const urls = new Set(biz.map((e) => e.url));
  const onlySnippets = biz.length > 0 && biz.every((e) => e.evidence_type === 'search_snippet' || e.confidence === 'low');
  if (kind === 'reference_site') {
    const w = await db.get<{ category: string | null; revenue_model: string | null; pricing: string | null; launched: string | null; competitors: string | null; japan_presence: string | null; traffic_estimate: string | null }>('SELECT * FROM websites WHERE asset_id=?', [assetId]);
    const traffic = w?.traffic_estimate ? [JSON.parse(w.traffic_estimate) as { claim_type: string }] : [];
    return {
      kind, category: w?.category ?? null, revenueModels: parseJsonArray(w?.revenue_model), pricing: w?.pricing ?? null, launched: w?.launched ?? null,
      competitors: parseJsonArray(w?.competitors), japanPresence: (w?.japan_presence ?? 'unknown') as WebFacts['japanPresence'], trafficClaims: traffic,
      financialClaims: fin.filter((f) => !['users', 'traffic'].includes(f.metric)), pastTraction: fin.filter((f) => ['users', 'traffic'].includes(f.metric)),
      siteStatus: 'active', acquisitionRoute: null, rightsNotes: null, sourceCount: urls.size, onlySearchSnippets: onlySnippets, existenceVerified,
    };
  }
  const a = await db.get<{ kind: string; acquisition_route: string | null; site_status: string | null; rights_notes: string | null; past_operation: string | null }>('SELECT * FROM acquisitions WHERE asset_id=?', [assetId]);
  return {
    kind, category: 'micro_saas', revenueModels: [], pricing: null, launched: null, competitors: [], japanPresence: 'unknown', trafficClaims: [],
    financialClaims: fin.filter((f) => !['users', 'traffic'].includes(f.metric)), pastTraction: fin.filter((f) => ['users', 'traffic', 'visitors'].includes(f.metric)),
    siteStatus: a?.site_status ?? null, acquisitionRoute: (a?.acquisition_route ?? null) as WebFacts['acquisitionRoute'], rightsNotes: a?.rights_notes ?? null,
    sourceCount: urls.size, onlySearchSnippets: onlySnippets, existenceVerified,
  };
}

export async function evaluateAsset(db: Db, assetId: string, type: string, portfolio: PortfolioProfile[], now = new Date()): Promise<Evaluation | null> {
  const ev = await evidenceFor(db, assetId);
  // Web/acquisition/dataset: confidence reflects BUSINESS evidence only; existence evidence feeds the existence gate.
  const ec = evidenceConfidence(type === 'repository' ? ev : ev.filter((e) => !EXISTENCE_TYPES.has(e.evidence_type)));
  if (type === 'repository') {
    const r = await db.get<RepoRow>('SELECT * FROM repositories WHERE asset_id=?', [assetId]);
    return r ? scoreOss(await repoFacts(db, r), portfolio, ec, now) : null;
  }
  if (type === 'website') return scoreWeb(await webFacts(db, assetId, 'reference_site'), ec, now);
  if (type === 'acquisition') {
    const k = await db.get<{ kind: string }>('SELECT kind FROM acquisitions WHERE asset_id=?', [assetId]);
    return scoreWeb(await webFacts(db, assetId, k?.kind === 'listing' ? 'listing' : 'dormant_site'), ec, now);
  }
  if (type === 'dataset') {
    const d = await db.get<{ commercial_use: string; redistribution: string; has_api: number; auth: string; record_count: string | null; update_frequency: string | null; cost: string; synergy: string | null; new_business_idea: string | null; license: string | null }>('SELECT * FROM datasets WHERE asset_id=?', [assetId]);
    if (!d) return null;
    const syn = d.synergy ? (JSON.parse(d.synergy) as { OSSALT?: string | null; KATACHI?: string | null; other?: string | null }) : {};
    return scoreDataset(
      {
        commercialUse: d.commercial_use, redistribution: d.redistribution, hasApi: !!d.has_api, auth: d.auth, recordCount: !!d.record_count, updateFrequency: d.update_frequency, cost: d.cost,
        synergy: { OSSALT: syn.OSSALT ?? null, KATACHI: syn.KATACHI ?? null, other: syn.other ?? null }, newBusinessIdea: d.new_business_idea,
        sourceCount: new Set(ev.map((e) => e.url)).size, onlySearchSnippets: ev.every((e) => e.evidence_type === 'search_snippet'), licenseKnown: !!d.license && !/unknown|不明/i.test(d.license),
      },
      ec,
    );
  }
  return null; // business case studies / domains are evidence records, not scored
}

export interface EvaluateResult { evaluated: number; changed: number; reviews: number; byBand: Record<string, number> }

export async function evaluateAll(db: Db, opts: { now?: Date; reviewTop?: number } = {}): Promise<EvaluateResult> {
  const now = opts.now ?? new Date();
  const portfolio = await loadPortfolio(db);
  const assets = await db.all<{ id: string; asset_type: string }>("SELECT id, asset_type FROM assets WHERE asset_type IN ('repository','website','acquisition','dataset') AND status NOT IN ('REJECTED')");
  const res: EvaluateResult = { evaluated: 0, changed: 0, reviews: 0, byBand: {} };
  const at = new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
  for (const a of assets) {
    const e = await evaluateAsset(db, a.id, a.asset_type, portfolio, now);
    if (!e) continue;
    res.evaluated++;
    res.byBand[e.band] = (res.byBand[e.band] ?? 0) + 1;
    const last = await db.get<{ score: number | null; band: string; gate_status: string; evidence_confidence: string; revival: number | null; has_revival: number; t_status: string | null; t_score: number | null; t_queue: number | null }>("SELECT score, band, gate_status, evidence_confidence, json_extract(breakdown,'$.revival.score') revival, json_extract(breakdown,'$.revival') IS NOT NULL has_revival, json_extract(breakdown,'$.treasure.status') t_status, CAST(json_extract(breakdown,'$.treasure.score') AS INTEGER) t_score, CAST(json_extract(breakdown,'$.treasure.queuePriority') AS INTEGER) t_queue FROM evaluations WHERE asset_id=? ORDER BY id DESC LIMIT 1", [a.id]);
    const sameRevival = last && !!last.has_revival === !!e.revival && (last.revival ?? null) === (e.revival?.score ?? null) && (last.t_status ?? null) === (e.treasure?.status ?? null) && (last.t_score ?? null) === (e.treasure?.score ?? null) && (last.t_queue ?? null) === (e.treasure?.queuePriority ?? null);
    if (last && sameRevival && last.score === e.score && last.band === e.band && last.gate_status === e.gateStatus && last.evidence_confidence === e.evidenceConfidence) continue;
    res.changed++;
    await db.run('INSERT INTO evaluations(asset_id,rubric,score,breakdown,evidence_confidence,band,hard_gates,gate_status,evaluator,evaluated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', [
      a.id, e.rubric, e.score, JSON.stringify({ criteria: e.criteria, measuredScore: e.measuredScore, unmeasuredWeight: e.unmeasuredWeight, actionable: e.actionable, ...(e.revival ? { revival: e.revival } : {}), ...(e.treasure ? { treasure: e.treasure } : {}) }),
      e.evidenceConfidence, e.band, JSON.stringify(e.gates), e.gateStatus, 'rules:v1', at,
    ]);
    if (a.asset_type !== 'repository' || e.measuredScore >= 60) {
      // DISCOVERED -> EVALUATED (owner-set states are never overwritten)
      await db.run("UPDATE assets SET status='EVALUATED' WHERE id=? AND status IN ('DISCOVERED','VERIFIED')", [a.id]);
    }
  }
  // role reviews for the strongest candidates of each type
  const top = await db.all<{ asset_id: string }>(
    `SELECT e.asset_id FROM evaluations e JOIN (SELECT asset_id, MAX(id) mid FROM evaluations GROUP BY asset_id) l ON l.mid=e.id
     ORDER BY COALESCE(e.score, 0) DESC LIMIT ?`,
    [opts.reviewTop ?? 40],
  );
  for (const t of top) res.reviews += await reviewAsset(db, t.asset_id, nowIso(now));
  return res;
}
