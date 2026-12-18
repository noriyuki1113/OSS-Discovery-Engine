// Site treasure loader: assembles SiteTreasureFacts from stored rows and runs the pure rules
// (src/core/site-treasure.ts). Read-only and deterministic — sheets are generated at read time
// (dashboard summary, daily report), so no extra sync/migration is needed and the newest RDAP /
// Wayback verification results are always reflected.
//
// Targets (site-treasure:v1): the researched seed sets only —
//   1. acquisitions with kind='dormant_site'   (data/seeds/dormant_sites.json, 17 rows)
//   2. site_rebirth rows with origin='seed'    (data/seeds/site_rebirth.json, 41 rows)
// Cross-matched / discovered rows are excluded: their facts are derived, not researched.
import type { Db } from '../db/db.ts';
import { registrableHost } from '../core/url.ts';
import { siteTreasure, SITE_TREASURE_THRESHOLD, type SiteDomainFacts, type SitePriorityPart, type SiteResearchSheet, type SiteTreasureFacts, type SiteTractionClaim } from '../core/site-treasure.ts';

export interface SiteTreasureEntry {
  id: string;
  name: string;
  url: string | null;
  origin: SiteTreasureFacts['origin'];
  priority: number;
  parts: SitePriorityPart[];
  reason: string;
  eligible: boolean;
  candidate: boolean;
  sheet: SiteResearchSheet;
}

export interface SiteTreasureResult {
  /** candidates (eligible, priority >= threshold), best first, at most `limit` */
  candidates: SiteTreasureEntry[];
  /** every target, best first (for tests / diagnostics) */
  entries: SiteTreasureEntry[];
  targets: number;
  eligible: number;
}

interface DomainRow { asset_id: string; expires_at: string | null; registrar: string | null; rdap_status: string | null; wayback_first: string | null; wayback_last: string | null; wayback_captures: number | null }
interface RebirthRow { availability: string | null; availability_reason: string | null; spam_status: string | null; cost: string | null }

const jparse = <T>(s: string | null, fallback: T): T => { try { return s ? { ...fallback, ...(JSON.parse(s) as object) } as T : fallback; } catch { return fallback; } };
const jarr = (s: string | null): string[] => { try { const v: unknown = s ? JSON.parse(s) : []; return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };

async function domainFacts(db: Db, domainAssetId: string | null, siteAssetId: string): Promise<SiteDomainFacts> {
  const out: SiteDomainFacts = { host: null, availability: null, availabilityReason: null, spamStatus: null, expiresAt: null, registrar: null, rdapStatus: [], referencePrice: null, waybackFirst: null, waybackLast: null, waybackCaptures: null };
  const dom = domainAssetId ? await db.get<DomainRow>('SELECT asset_id, expires_at, registrar, rdap_status, wayback_first, wayback_last, wayback_captures FROM domains WHERE asset_id=?', [domainAssetId]) : null;
  if (dom) {
    out.expiresAt = dom.expires_at; out.registrar = dom.registrar;
    out.rdapStatus = jarr(dom.rdap_status);
    out.waybackFirst = dom.wayback_first; out.waybackLast = dom.wayback_last; out.waybackCaptures = dom.wayback_captures;
    const reb = await db.get<RebirthRow>('SELECT availability, availability_reason, spam_status, cost FROM domain_rebirth WHERE asset_id=?', [dom.asset_id]);
    if (reb) {
      out.availability = reb.availability; out.availabilityReason = reb.availability_reason; out.spamStatus = reb.spam_status;
      const cost = jparse<{ registration: { amount: string; currency: string; basis: string } | null; registrationNote: string | null }>(reb.cost, { registration: null, registrationNote: null });
      out.referencePrice = cost.registration ? `登録参考価格 ${cost.registration.currency} ${cost.registration.amount}/年（${cost.registration.basis}）` : cost.registrationNote;
    }
  }
  // fall back to the recorded verification evidence on the site asset itself (dormant seeds store
  // RDAP / Wayback results there, not on a domains row)
  if (!out.expiresAt || !out.waybackLast) {
    const evs = await db.all<{ claim: string; value: string | null }>(
      "SELECT claim, value FROM historical_evidence WHERE asset_id=? AND evidence_type IN ('domain_registration','web_archive') ORDER BY retrieved_at DESC", [siteAssetId]);
    for (const e of evs) {
      if (!out.expiresAt && e.claim.startsWith('ドメイン有効期限') && e.value) {
        const v = jparse<{ expires: string | null; registrar: string | null; status: string[] }>(e.value, { expires: null, registrar: null, status: [] });
        out.expiresAt = v.expires; out.registrar ??= v.registrar; if (!out.rdapStatus.length) out.rdapStatus = v.status ?? [];
      }
      if (!out.waybackLast && e.claim === 'Wayback最終キャプチャ' && e.value) out.waybackLast = e.value;
      if (!out.waybackFirst && e.claim === 'Wayback初回キャプチャ' && e.value) out.waybackFirst = e.value;
    }
  }
  return out;
}

async function tractionOf(db: Db, assetId: string): Promise<SiteTractionClaim[]> {
  const rows = await db.all<{ metric: string; value: string; claim_type: string; source_url: string | null }>(
    'SELECT metric, value, claim_type, source_url FROM financial_claims WHERE asset_id=? ORDER BY id', [assetId]);
  return rows.map((r) => ({ metric: r.metric, value: r.value, claimType: r.claim_type, sourceUrl: r.source_url }));
}

export async function loadSiteTreasure(db: Db, limit = 3): Promise<SiteTreasureResult> {
  const facts: SiteTreasureFacts[] = [];

  // 1) dormant-site acquisitions (the researched dormant_sites.json seeds)
  const dormant = await db.all<{
    id: string; name: string; url: string | null; past_operation: string | null; operating_period: string | null;
    site_status: string | null; status_source_url: string | null; status_date: string | null; reason_stopped: string | null;
    remaining_demand: string | null; acquisition_route: string | null; route_rationale: string | null; rights_notes: string | null;
    asking_price: string | null; rebuild_idea: string | null; monetization_after: string | null;
  }>(`SELECT a.id, a.name, a.url, q.past_operation, q.operating_period, q.site_status, q.status_source_url, q.status_date,
             q.reason_stopped, q.remaining_demand, q.acquisition_route, q.route_rationale, q.rights_notes, q.asking_price,
             q.rebuild_idea, q.monetization_after
      FROM assets a JOIN acquisitions q ON q.asset_id = a.id
      WHERE q.kind = 'dormant_site' AND a.status <> 'REJECTED'`);
  for (const r of dormant) {
    const host = r.url ? registrableHost(r.url) : null;
    const domRow = host ? await db.get<{ asset_id: string }>('SELECT asset_id FROM domains WHERE domain=?', [host]) : null;
    const domain = await domainFacts(db, domRow?.asset_id ?? null, r.id);
    domain.host = host;
    facts.push({
      id: r.id, name: r.name, url: r.url, origin: 'dormant_seed',
      status: r.site_status, statusDate: r.status_date, statusSourceUrl: r.status_source_url,
      pastOperation: r.past_operation, operatingPeriod: r.operating_period, reasonStopped: r.reason_stopped,
      remainingDemand: r.remaining_demand, traction: await tractionOf(db, r.id),
      acquisitionRoute: (r.acquisition_route as SiteTreasureFacts['acquisitionRoute']) ?? null,
      routeRationale: r.route_rationale, rightsNotes: r.rights_notes, rebuildIdea: r.rebuild_idea,
      monetizationAfter: r.monetization_after, askingPrice: r.asking_price,
      transferOffer: null, includes: [], category: null, repoUrl: null, codeLicense: null, contentLicense: null,
      repoStars: null, legalRisk: null, rebirthScore: null, rebirthExcluded: null, domain, checkedAt: null,
    });
  }

  // 2) site-rebirth seeds (sites that stopped, with code or a transfer path recorded)
  const rebirth = await db.all<{
    id: string; name: string; url: string | null; category: string; site_url: string | null; domain: string | null;
    repo_url: string | null; domain_asset_id: string | null; transfer_offer: string | null; includes: string | null;
    asking_price: string | null; content_license: string | null; facts: string | null; archive: string | null;
    score: number | null; excluded: string | null;
  }>(`SELECT a.id, a.name, a.url, s.category, s.site_url, s.domain, s.repo_url, s.domain_asset_id, s.transfer_offer,
             s.includes, s.asking_price, s.content_license, s.facts, s.archive, s.score, s.excluded
      FROM site_rebirth s JOIN assets a ON a.id = s.asset_id
      WHERE s.origin = 'seed' AND a.status <> 'REJECTED'`);
  for (const r of rebirth) {
    const fx = jparse<{
      pastOperation: string | null; period: string | null; status: string | null; statusSourceUrl: string | null;
      statusDate: string | null; codeLicense: string | null; repoStars: number | null; legalRisk: 'high' | 'medium' | null;
      notes: string | null; traction: Array<{ metric: string; value: string; claim_type: string; source_url: string | null }> | null;
      sources: Array<{ url: string }> | null; checkedAt: string | null;
    }>(r.facts, { pastOperation: null, period: null, status: null, statusSourceUrl: null, statusDate: null, codeLicense: null, repoStars: null, legalRisk: null, notes: null, traction: null, sources: null, checkedAt: null });
    const arch = jparse<{ first: string | null; last: string | null; captures: number | null }>(r.archive, { first: null, last: null, captures: null });
    const domain = await domainFacts(db, r.domain_asset_id, r.id);
    const siteUrl = r.site_url ?? r.url;
    domain.host = r.domain ?? (siteUrl ? registrableHost(siteUrl) : null);
    domain.waybackFirst ??= arch.first; domain.waybackLast ??= arch.last; domain.waybackCaptures ??= arch.captures;
    let traction = await tractionOf(db, r.id);
    if (!traction.length && fx.traction?.length) traction = fx.traction.map((t) => ({ metric: t.metric, value: t.value, claimType: t.claim_type, sourceUrl: t.source_url ?? null }));
    facts.push({
      id: r.id, name: r.name, url: r.site_url ?? r.url, origin: 'rebirth_seed',
      status: fx.status, statusDate: fx.statusDate, statusSourceUrl: fx.statusSourceUrl,
      pastOperation: fx.pastOperation, operatingPeriod: fx.period, reasonStopped: fx.notes,
      remainingDemand: null, traction,
      acquisitionRoute: null, routeRationale: null, rightsNotes: null, rebuildIdea: null,
      monetizationAfter: null, askingPrice: r.asking_price,
      transferOffer: r.transfer_offer, includes: jarr(r.includes), category: r.category,
      repoUrl: r.repo_url, codeLicense: fx.codeLicense, contentLicense: r.content_license,
      repoStars: fx.repoStars, legalRisk: fx.legalRisk, rebirthScore: r.score, rebirthExcluded: r.excluded,
      domain, checkedAt: fx.checkedAt,
    });
  }

  const entries: SiteTreasureEntry[] = facts.map((f) => {
    const t = siteTreasure(f);
    return { id: f.id, name: f.name, url: f.url, origin: f.origin, priority: t.priority, parts: t.parts, reason: t.reason, eligible: t.eligible, candidate: t.candidate, sheet: t.sheet };
  }).sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
  const eligibleCount = entries.filter((e) => e.eligible).length;
  const candidates = entries.filter((e) => e.candidate).slice(0, limit);
  return { candidates, entries, targets: entries.length, eligible: eligibleCount };
}

export { SITE_TREASURE_THRESHOLD };
