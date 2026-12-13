// Imports research seeds (data/seeds/*.json) gathered by research sessions. Validation is strict on
// provenance: every record must carry at least one source URL. Seeds collected from search-result
// snippets (pages not fetched) are recorded as evidence_type=search_snippet / confidence=low.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Db } from '../db/db.ts';
import { addEvidence, addFinancialClaim, addSnapshot, upsertAsset, upsertRow } from '../db/store.ts';
import { canonicalUrl, registrableHost, isSafeHttpUrl } from '../core/url.ts';
import { cleanExternalText } from '../core/sanitize.ts';
import { nowIso } from '../core/util.ts';
import type { ClaimType } from '../core/evidence.ts';

const url = z.string().refine(isSafeHttpUrl, 'must be http(s) URL');
const Source = z.object({ url, type: z.string().default('other'), retrieved_at: z.string().optional() });
const Fin = z.object({
  metric: z.string(),
  value: z.string(),
  currency: z.string().nullable().optional(),
  as_of: z.string().nullable().optional(),
  claim_type: z.enum(['verified', 'reported_by_operator', 'third_party_estimate', 'unverified']).catch('unverified'),
  source_url: url,
  quote: z.string().nullable().optional(),
});

export const WebsiteSeed = z.object({
  name: z.string().min(1),
  url,
  operator: z.string().nullable().optional(),
  launched: z.string().nullable().optional(),
  market: z.string().nullable().optional(),
  category: z.string().nullable().optional(),
  features: z.array(z.string()).default([]),
  uniqueness: z.string().nullable().optional(),
  revenue_model: z.array(z.string()).default([]),
  pricing: z.string().nullable().optional(),
  traffic_estimate: z.object({ value: z.string(), basis: z.string().optional(), source_url: url, claim_type: z.string() }).nullable().optional(),
  tech_stack: z.array(z.string()).default([]),
  competitors: z.array(z.string()).default([]),
  success_factors: z.array(z.string()).default([]),
  business_ideas_for_owner: z.array(z.string()).default([]),
  financial_claims: z.array(Fin).default([]),
  japan_presence: z.enum(['none', 'weak', 'strong', 'unknown']).catch('unknown'),
  sources: z.array(Source).min(1),
  checked_at: z.string(),
});
export const BusinessSeed = z.object({ subject: z.string(), url, model: z.string(), metrics: z.array(Fin).default([]), lesson: z.string(), sources: z.array(Source).min(1) });
export const DatasetSeed = z.object({
  name: z.string(),
  provider: z.string(),
  url,
  api_url: z.string().nullable().optional(),
  domain: z.string().default('other'),
  record_count: z.object({ value: z.string(), source_url: z.string().optional(), as_of: z.string().nullable().optional() }).nullable().optional(),
  formats: z.array(z.string()).default([]),
  has_api: z.boolean().default(false),
  auth: z.string().default('unknown'),
  rate_limit: z.string().nullable().optional(),
  update_frequency: z.string().nullable().optional(),
  license: z.string().default('unknown'),
  license_url: z.string().nullable().optional(),
  commercial_use: z.enum(['allowed', 'allowed_with_conditions', 'prohibited', 'unclear']).catch('unclear'),
  redistribution: z.enum(['allowed', 'allowed_with_conditions', 'prohibited', 'unclear']).catch('unclear'),
  attribution_required: z.boolean().nullable().optional(),
  cost: z.enum(['free', 'freemium', 'paid', 'unknown']).catch('unknown'),
  quality_notes: z.string().nullable().optional(),
  synergy: z.object({ OSSALT: z.string().nullable().optional(), KATACHI: z.string().nullable().optional(), other: z.string().nullable().optional() }).default({}),
  new_business_idea: z.string().nullable().optional(),
  sources: z.array(Source).min(1),
  checked_at: z.string(),
});
export const DormantSeed = z.object({
  name: z.string(),
  url,
  past_operation: z.string().nullable().optional(),
  operating_period: z.string().nullable().optional(),
  past_traction: z.array(z.object({ metric: z.string(), value: z.string(), claim_type: z.string(), source_url: url, quote: z.string().nullable().optional() })).default([]),
  current_status: z.enum(['shutting_down', 'shut_down', 'for_sale', 'seeking_maintainer', 'stale', 'unknown']).catch('unknown'),
  status_source_url: z.string().nullable().optional(),
  status_date: z.string().nullable().optional(),
  reason_stopped: z.string().nullable().optional(),
  remaining_demand: z.string().nullable().optional(),
  acquisition_route: z.enum(['A', 'B', 'C', 'D', 'E']),
  route_rationale: z.string().nullable().optional(),
  rights_notes: z.string().nullable().optional(),
  rebuild_idea: z.string().nullable().optional(),
  monetization_after_rebuild: z.string().nullable().optional(),
  sources: z.array(Source).min(1),
  checked_at: z.string(),
});
const Listing = z.object({ marketplace: z.string(), title: z.string(), url, asking_price: z.string().nullable().optional(), reported_revenue: z.string().nullable().optional(), reported_profit: z.string().nullable().optional(), category: z.string().nullable().optional(), age: z.string().nullable().optional(), checked_at: z.string(), notes: z.string().nullable().optional() });
const Marketplace = z.object({ name: z.string(), url, api_available: z.string(), api_notes: z.string().nullable().optional(), auth: z.string().nullable().optional(), pricing_for_buyers: z.string().nullable().optional(), scraping_policy: z.string().nullable().optional(), login_required_for_listings: z.boolean().nullable().optional(), recommended_access: z.string(), terms_url: z.string().nullable().optional(), checked_at: z.string() });
const Improvement = z.object({
  title: z.string(), current_issue: z.string(), competitor_strength: z.string(), feature: z.string(), differentiation: z.string(),
  oss_candidates: z.array(z.string()).default([]), data_needed: z.array(z.string()).default([]), difficulty: z.string(), estimated_cost: z.string(),
  expected_effect: z.string(), validation: z.string(), priority: z.number(), claude_code_prompt: z.string(),
});
const Competitors = z.object({ projects: z.record(z.string(), z.object({ observed: z.unknown(), competitors: z.array(z.object({ name: z.string(), url, sources: z.array(Source).default([]) }).passthrough()), improvements: z.array(Improvement) })) });

export interface SeedImportOptions {
  dir: string;
  /** true when the research session could not open source pages (only search snippets) */
  snippetOnly: boolean;
}

export interface SeedImportResult {
  websites: number;
  businesses: number;
  datasets: number;
  acquisitions: number;
  domains: number;
  listings: number;
  improvements: number;
  marketplaces: number;
  rejected: Array<{ file: string; index: number; error: string }>;
}

function load(dir: string, f: string): unknown {
  const p = join(dir, f);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

const clean = (s: string | null | undefined, n = 1000) => (s ? cleanExternalText(s, n).text : null);

export async function importSeeds(db: Db, opts: SeedImportOptions): Promise<SeedImportResult> {
  const r: SeedImportResult = { websites: 0, businesses: 0, datasets: 0, acquisitions: 0, domains: 0, listings: 0, improvements: 0, marketplaces: 0, rejected: [] };
  const at = nowIso();
  const evType = (declared: string) => (opts.snippetOnly ? 'search_snippet' : declared === 'pricing_page' || declared === 'official_site' || declared === 'official_docs' ? 'official_page' : declared === 'interview' ? 'revenue_disclosure' : 'media') as 'search_snippet';
  const conf = () => (opts.snippetOnly ? 'low' : 'medium') as 'low';
  const sourceEvidence = async (assetId: string, sources: Array<{ url: string; type: string; retrieved_at?: string }>, claim: string) => {
    for (const s of sources) await addEvidence(db, assetId, { evidence_type: evType(s.type), period: 'current', claim: `${claim}（出典種別: ${s.type}${opts.snippetOnly ? '・検索スニペットのみ' : ''}）`, value: null, url: s.url, retrieved_at: s.retrieved_at ?? at, confidence: conf(), claim_type: 'unverified' });
  };
  const finEvidence = async (assetId: string, f: z.infer<typeof Fin>) => {
    await addFinancialClaim(db, assetId, { ...f, quote: clean(f.quote, 300) });
    await addEvidence(db, assetId, { evidence_type: f.metric === 'sale_price' ? 'sale' : 'revenue_disclosure', period: 'past', claim: `${f.metric}: ${clean(f.value, 200)}`, value: f.claim_type, url: f.source_url, retrieved_at: at, confidence: opts.snippetOnly ? 'low' : f.claim_type === 'verified' ? 'high' : 'medium', claim_type: f.claim_type as ClaimType });
  };

  // ---- websites
  const ws = load(opts.dir, 'websites.json');
  if (Array.isArray(ws)) {
    for (const [i, raw] of ws.entries()) {
      const p = WebsiteSeed.safeParse(raw);
      if (!p.success) { r.rejected.push({ file: 'websites.json', index: i, error: p.error.issues[0]?.message ?? 'invalid' }); continue; }
      const w = p.data;
      const { id } = await upsertAsset(db, { type: 'website', canonicalKey: canonicalUrl(w.url), name: w.name, url: w.url, owner: clean(w.operator, 200), currentState: 'reference', summary: clean(w.uniqueness, 500), tags: [w.category ?? 'other', ...w.revenue_model] }, at);
      await addSnapshot(db, id, 'web-search-session', w, at);
      await upsertRow(db, 'websites', 'asset_id', {
        asset_id: id, operator: clean(w.operator, 200), launched: w.launched ?? null, market: clean(w.market, 300), category: w.category ?? null,
        features: JSON.stringify(w.features.map((x) => clean(x, 300))), uniqueness: clean(w.uniqueness, 500), revenue_model: JSON.stringify(w.revenue_model), pricing: clean(w.pricing, 300),
        traffic_estimate: w.traffic_estimate ? JSON.stringify(w.traffic_estimate) : null, tech_stack: JSON.stringify(w.tech_stack), competitors: JSON.stringify(w.competitors),
        success_factors: JSON.stringify(w.success_factors.map((x) => clean(x, 400))), business_ideas: JSON.stringify(w.business_ideas_for_owner.map((x) => clean(x, 600))), japan_presence: w.japan_presence,
      });
      await sourceEvidence(id, w.sources, 'サービスの存在・概要');
      for (const f of w.financial_claims) await finEvidence(id, f);
      if (w.traffic_estimate) await addEvidence(db, id, { evidence_type: 'media', period: 'current', claim: `アクセス/利用規模: ${clean(w.traffic_estimate.value, 200)}`, value: w.traffic_estimate.claim_type, url: w.traffic_estimate.source_url, retrieved_at: at, confidence: 'low', claim_type: (['reported_by_operator', 'third_party_estimate', 'verified'].includes(w.traffic_estimate.claim_type) ? w.traffic_estimate.claim_type : 'unverified') as ClaimType });
      r.websites++;
    }
  }

  // ---- business model case studies
  const bm = load(opts.dir, 'business_models.json');
  if (Array.isArray(bm)) {
    for (const [i, raw] of bm.entries()) {
      const p = BusinessSeed.safeParse(raw);
      if (!p.success) { r.rejected.push({ file: 'business_models.json', index: i, error: p.error.issues[0]?.message ?? 'invalid' }); continue; }
      const b = p.data;
      const { id } = await upsertAsset(db, { type: 'business', canonicalKey: canonicalUrl(b.url), name: b.subject, url: b.url, currentState: 'case_study', summary: clean(b.model, 400), tags: ['case_study'] }, at);
      await addSnapshot(db, id, 'web-search-session', b, at);
      await upsertRow(db, 'businesses', 'asset_id', { asset_id: id, model: clean(b.model, 400), lesson: clean(b.lesson, 600), details: JSON.stringify({ metrics: b.metrics.length }) });
      await sourceEvidence(id, b.sources, 'ビジネスモデル事例');
      for (const f of b.metrics) await finEvidence(id, f);
      r.businesses++;
    }
  }

  // ---- datasets
  const ds = load(opts.dir, 'datasets.json');
  if (Array.isArray(ds)) {
    for (const [i, raw] of ds.entries()) {
      const p = DatasetSeed.safeParse(raw);
      if (!p.success) { r.rejected.push({ file: 'datasets.json', index: i, error: p.error.issues[0]?.message ?? 'invalid' }); continue; }
      const d = p.data;
      const { id } = await upsertAsset(db, { type: 'dataset', canonicalKey: canonicalUrl(d.url), name: d.name, url: d.url, owner: d.provider, currentState: d.commercial_use, summary: clean(d.quality_notes, 500), tags: [d.domain, d.has_api ? 'api' : 'download'] }, at);
      await addSnapshot(db, id, 'web-search-session', d, at);
      await upsertRow(db, 'datasets', 'asset_id', {
        asset_id: id, provider: d.provider, domain: d.domain, api_url: d.api_url && isSafeHttpUrl(d.api_url) ? d.api_url : null, record_count: d.record_count ? JSON.stringify(d.record_count) : null,
        formats: JSON.stringify(d.formats), has_api: d.has_api ? 1 : 0, auth: d.auth, rate_limit: clean(d.rate_limit, 300), update_frequency: clean(d.update_frequency, 200),
        license: clean(d.license, 300), license_url: d.license_url && isSafeHttpUrl(d.license_url) ? d.license_url : null, commercial_use: d.commercial_use, redistribution: d.redistribution,
        attribution_required: d.attribution_required == null ? null : d.attribution_required ? 1 : 0, cost: d.cost, quality_notes: clean(d.quality_notes, 1500), synergy: JSON.stringify(d.synergy), new_business_idea: clean(d.new_business_idea, 600),
      });
      await sourceEvidence(id, d.sources, 'データ提供・ライセンス条件');
      r.datasets++;
    }
  }

  // ---- dormant sites -> acquisitions (+ domain asset)
  const dm = load(opts.dir, 'dormant_sites.json');
  if (Array.isArray(dm)) {
    for (const [i, raw] of dm.entries()) {
      const p = DormantSeed.safeParse(raw);
      if (!p.success) { r.rejected.push({ file: 'dormant_sites.json', index: i, error: p.error.issues[0]?.message ?? 'invalid' }); continue; }
      const d = p.data;
      const { id } = await upsertAsset(db, { type: 'acquisition', canonicalKey: canonicalUrl(d.url), name: d.name, url: d.url, currentState: d.current_status, summary: clean(d.past_operation, 400), tags: [`route_${d.acquisition_route}`, d.current_status] }, at);
      await addSnapshot(db, id, 'web-search-session', d, at);
      await upsertRow(db, 'acquisitions', 'asset_id', {
        asset_id: id, kind: 'dormant_site', marketplace: null, past_operation: clean(d.past_operation, 600), operating_period: d.operating_period ?? null, site_status: d.current_status,
        status_source_url: d.status_source_url && isSafeHttpUrl(d.status_source_url) ? d.status_source_url : null, status_date: d.status_date ?? null, reason_stopped: clean(d.reason_stopped, 600),
        remaining_demand: clean(d.remaining_demand, 800), acquisition_route: d.acquisition_route, route_rationale: clean(d.route_rationale, 800), rights_notes: clean(d.rights_notes, 800),
        asking_price: null, rebuild_idea: clean(d.rebuild_idea, 800), monetization_after: clean(d.monetization_after_rebuild, 600),
      });
      await sourceEvidence(id, d.sources, '運営状況・終了告知');
      if (d.status_source_url && isSafeHttpUrl(d.status_source_url)) await addEvidence(db, id, { evidence_type: 'shutdown_notice', period: 'current', claim: `状態: ${d.current_status}${d.status_date ? `（${d.status_date}）` : ''}`, value: null, url: d.status_source_url, retrieved_at: at, confidence: opts.snippetOnly ? 'low' : 'medium', claim_type: 'unverified' });
      for (const t of d.past_traction) {
        const ct = (['reported_by_operator', 'third_party_estimate', 'verified'].includes(t.claim_type) ? t.claim_type : 'unverified') as ClaimType;
        await addFinancialClaim(db, id, { metric: t.metric, value: t.value, claim_type: ct, source_url: t.source_url, quote: clean(t.quote, 300) });
        await addEvidence(db, id, { evidence_type: /revenue|mrr|arr|profit/i.test(t.metric) ? 'revenue_disclosure' : 'community', period: 'past', claim: `${t.metric}: ${clean(t.value, 200)}`, value: ct, url: t.source_url, retrieved_at: at, confidence: 'low', claim_type: ct });
      }
      // domain passport (ownership/RDAP/Wayback are filled by collectors; until then 未確認)
      const host = registrableHost(d.url);
      const dom = await upsertAsset(db, { type: 'domain', canonicalKey: host, name: host, url: `https://${host}`, currentState: 'unverified', summary: `${d.name} の旧ドメイン（ドメイン取得で旧サイトの著作権は移転しない）`, tags: [`route_${d.acquisition_route}`] }, at);
      await upsertRow(db, 'domains', 'asset_id', { asset_id: dom.id, domain: host, previous_use: clean(d.past_operation, 400), acquisition_route: d.acquisition_route });
      await sourceEvidence(dom.id, d.sources.slice(0, 2), '旧サイトの運営実績');
      r.acquisitions++;
      r.domains++;
    }
  }

  // ---- marketplaces (Source Registry) + public listings
  const mk = load(opts.dir, 'marketplaces.json') as { marketplaces?: unknown[]; listings?: unknown[] } | null;
  for (const [i, raw] of (mk?.marketplaces ?? []).entries()) {
    const p = Marketplace.safeParse(raw);
    if (!p.success) { r.rejected.push({ file: 'marketplaces.json', index: i, error: p.error.issues[0]?.message ?? 'invalid' }); continue; }
    const m = p.data;
    // reuse a registry entry for the same host (config/sources.json) instead of creating a duplicate
    const host = registrableHost(m.url);
    const existing = (await db.all<{ id: string; base_url: string }>('SELECT id, base_url FROM sources')).find((x) => isSafeHttpUrl(x.base_url) && registrableHost(x.base_url) === host);
    const sid = existing?.id ?? `mkt-${host.replace(/[^a-z0-9]+/g, '-')}`;
    await upsertRow(db, 'sources', 'id', {
      id: sid, name: m.name, kind: 'marketplace', base_url: m.url, terms_url: m.terms_url && isSafeHttpUrl(m.terms_url) ? m.terms_url : null, api_available: m.api_available, auth: clean(m.auth, 200) ?? 'unknown',
      pricing: clean(m.pricing_for_buyers, 300), rate_limit: null, commercial_terms: null, storage_terms: clean(m.scraping_policy, 600), fields: JSON.stringify(['listing title', 'asking price', 'reported revenue']),
      access_mode: m.recommended_access === 'api' ? 'manual_only' : 'manual_only', status: 'unknown', last_checked_at: m.checked_at, last_error: null,
      notes: `${clean(m.api_notes, 400) ?? ''}${m.login_required_for_listings ? ' / 掲載閲覧にログイン必要' : ''}。自動取得は行わない（規約確認・API契約は承認ゲート）`,
    });
    r.marketplaces++;
  }
  for (const [i, raw] of (mk?.listings ?? []).entries()) {
    const p = Listing.safeParse(raw);
    if (!p.success) { r.rejected.push({ file: 'marketplaces.json/listings', index: i, error: p.error.issues[0]?.message ?? 'invalid' }); continue; }
    const l = p.data;
    const { id } = await upsertAsset(db, { type: 'acquisition', canonicalKey: canonicalUrl(l.url), name: clean(l.title, 200) ?? l.title, url: l.url, currentState: 'for_sale', summary: clean(l.notes, 400), tags: ['listing', l.marketplace] }, at);
    await addSnapshot(db, id, 'web-search-session', l, at);
    await upsertRow(db, 'acquisitions', 'asset_id', { asset_id: id, kind: 'listing', marketplace: l.marketplace, site_status: 'for_sale', asking_price: l.asking_price ?? null, acquisition_route: 'A', route_rationale: '売却掲載（正式譲渡）。数値は売り手の自己申告', rights_notes: '譲渡範囲（ドメイン・コード・コンテンツ・商標）は契約書で確認', past_operation: l.category ?? null, operating_period: l.age ?? null });
    await addEvidence(db, id, { evidence_type: 'sale', period: 'current', claim: `売却掲載: ${clean(l.title, 200)}`, value: l.asking_price ?? null, url: l.url, retrieved_at: l.checked_at, confidence: 'low', claim_type: 'unverified' });
    if (l.reported_revenue) await addFinancialClaim(db, id, { metric: 'revenue', value: l.reported_revenue, claim_type: 'reported_by_operator', source_url: l.url, quote: null });
    r.listings++;
  }

  // ---- competitor benchmarks -> project_improvements
  const cp = load(opts.dir, 'competitors.json');
  if (cp) {
    const p = Competitors.safeParse(cp);
    if (!p.success) r.rejected.push({ file: 'competitors.json', index: 0, error: p.error.issues[0]?.message ?? 'invalid' });
    else {
      for (const [proj, v] of Object.entries(p.data.projects)) {
        const pid = proj.toLowerCase();
        for (const im of v.improvements) {
          await db.run(
            `INSERT INTO project_improvements(project_id,title,current_issue,competitor_strength,feature,differentiation,oss_candidates,data_needed,difficulty,estimated_cost,expected_effect,validation,priority,claude_code_prompt,sources,status,created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'proposed',?) ON CONFLICT(project_id,title) DO UPDATE SET current_issue=excluded.current_issue, priority=excluded.priority, claude_code_prompt=excluded.claude_code_prompt`,
            [pid, im.title, im.current_issue, im.competitor_strength, im.feature, im.differentiation, JSON.stringify(im.oss_candidates), JSON.stringify(im.data_needed), im.difficulty, im.estimated_cost, im.expected_effect, im.validation, im.priority, im.claude_code_prompt, JSON.stringify(v.competitors.map((c) => ({ name: c.name, url: c.url }))), at],
          );
          r.improvements++;
        }
      }
    }
  }
  return r;
}
