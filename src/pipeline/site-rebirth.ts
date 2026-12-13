// FULL WEBSITE REBIRTH ENGINE — daily pipeline step (runs after DOMAIN REBIRTH).
//  1. seeds:     researched candidates (data/seeds/site_rebirth.json). Only real, sourced records are accepted.
//  2. discover:  candidates derived from ATLAS data — sites closed while their code stays on GitHub, sites whose
//                repository asks for a successor, and whole web applications published as OSS.
//  3. archive:   restorability only — Wayback coverage by file type, Common Crawl page count (capped, polite).
//  4. evaluate:  13 components judged separately (obtainable / method / rights / cost), restorability and legal
//                reuse kept apart, cost range, score, tiers.
// Nothing is bought, contacted, negotiated, executed or published here. Those are approval-gated actions.
import { readFileSync, existsSync } from 'node:fs';
import { z } from 'zod';
import type { Db } from '../db/db.ts';
import { addEvidence, addFinancialClaim, finishSourceRun, startSourceRun, upsertAsset } from '../db/store.ts';
import { HttpClient } from '../collectors/http.ts';
import { commonCrawlPages, waybackCoverage } from '../collectors/public-apis.ts';
import { recordCost } from '../core/jobs.ts';
import { nowIso } from '../core/util.ts';
import { canonicalUrl, isSafeHttpUrl } from '../core/url.ts';
import { cleanExternalText } from '../core/sanitize.ts';
import { judgeLicense, type LicenseCategory } from '../core/license.ts';
import { projectDomain } from '../core/domain-rebirth.ts';
import type { ClaimType, EvidenceType } from '../core/evidence.ts';
import {
  SITE_CATEGORIES, assessComponents, assignRankTiers, estimateCost, scoreSite, stackFromRepo, summarize,
  type ArchiveCoverage, type SiteCategory, type SiteFacts, type Stack, type Tier, type TransferOffer,
} from '../core/site-rebirth.ts';

const DAY = 86_400_000;
/** listing / community hosts: a candidate URL there is not the site's own domain */
const LISTING_HOSTS = /(^|\.)(flippa\.com|acquire\.com|empireflippers\.com|microns\.io|indiehackers\.com|sideprojectors\.com|motion-invest\.com|reddit\.com|news\.ycombinator\.com|producthunt\.com)$/;
const url = z.string().refine(isSafeHttpUrl, 'must be http(s) URL');
const CATS = Object.keys(SITE_CATEGORIES) as [SiteCategory, ...SiteCategory[]];

export const SiteSeed = z.object({
  name: z.string().min(1),
  url,
  category: z.enum(CATS),
  past_operation: z.string().nullable().optional(),
  operating_period: z.string().nullable().optional(),
  past_traction: z.array(z.object({ metric: z.string(), value: z.string(), claim_type: z.string().default('unverified'), source_url: url })).default([]),
  status: z.string().nullable().optional(),
  status_source_url: url,
  status_date: z.string().nullable().optional(),
  repo_url: url.nullable().optional(),
  code_license: z.string().nullable().optional(),
  content_license: z.string().nullable().optional(),
  transfer_offer: z.enum(['free', 'for_sale', 'seeking_maintainer', 'open_source_only', 'none', 'unknown']).catch('unknown'),
  asking_price: z.string().nullable().optional(),
  price_source_url: url.nullable().optional(),
  includes: z.array(z.string()).default([]),
  stack: z.object({ frontend: z.boolean(), backend: z.boolean(), database: z.boolean(), basis: z.string().optional() }).nullable().optional(),
  repo_stars: z.number().int().nonnegative().nullable().optional(),
  repo_archived: z.boolean().nullable().optional(),
  legal_risk: z.enum(['high', 'medium']).nullable().optional(),
  risk_note: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  sources: z.array(z.object({ url, type: z.string().default('other'), accessed: z.string().optional() })).min(1),
  checked_at: z.string(),
});
export type SiteSeed = z.infer<typeof SiteSeed>;

export interface SiteRunResult { seeded: number; rejected: Array<{ index: number; error: string }>; discovered: number; archived: number; crawled: number; evaluated: number; tiers: Record<Tier, number>; errors: string[]; requests: number }

const evidenceType = (t: string, u: string): EvidenceType =>
  /web\.archive\.org/.test(u) || /archive/i.test(t) ? 'web_archive' : /github\.com/.test(u) ? 'repo_metadata' : /sale|listing|market/i.test(t) ? 'sale' : /forum|community|reddit|news\.ycombinator/i.test(t + u) ? 'community' : /news|media|press|blog/i.test(t) ? 'media' : 'official_page';
const clean = (s: string | null | undefined, n = 800) => (s ? cleanExternalText(s, n).text : null);

export async function siteRebirth(
  db: Db,
  opts: { seedFile?: string | null; http?: { wayback?: HttpClient; commoncrawl?: HttpClient }; now?: Date; archiveLimit?: number; crawlLimit?: number; log?: (m: string) => void } = {},
): Promise<SiteRunResult> {
  const now = opts.now ?? new Date();
  const at = nowIso(now);
  const ua = { 'user-agent': 'web-opportunity-atlas/0.1 (research; read-only)' };
  const wayback = opts.http?.wayback ?? new HttpClient({ maxRequests: 80, minIntervalMs: 4000, maxRetries: 2, retryBaseMs: 5000, timeoutMs: 60_000, headers: ua });
  const cc = opts.http?.commoncrawl ?? new HttpClient({ maxRequests: 25, minIntervalMs: 3000, maxRetries: 1, retryBaseMs: 5000, timeoutMs: 60_000, headers: ua });
  const res: SiteRunResult = { seeded: 0, rejected: [], discovered: 0, archived: 0, crawled: 0, evaluated: 0, tiers: { whole_site: 0, low_cost: 0, oss_full: 0, deep: 0, top: 0 }, errors: [], requests: 0 };
  const run = await startSourceRun(db, 'wayback-coverage');
  try {
    if (opts.seedFile !== null) await importSiteSeeds(db, opts.seedFile ?? 'data/seeds/site_rebirth.json', at, res);
    res.discovered = await discoverFromAtlas(db, at);
    await archiveChecks(db, wayback, cc, now, opts.archiveLimit ?? 40, opts.crawlLimit ?? 10, res, opts.log ?? (() => {}));
    const ev = await evaluateSites(db, at);
    res.evaluated = ev.evaluated;
    res.tiers = ev.tiers;
  } finally {
    res.requests = wayback.requests + cc.requests;
    await recordCost(db, 'wayback-coverage', 'requests', wayback.requests, 0);
    await recordCost(db, 'common-crawl', 'requests', cc.requests, 0);
    const errs = res.errors.filter((e) => e.startsWith('wayback') || e.startsWith('commoncrawl'));
    await finishSourceRun(db, run, { status: res.archived === 0 && errs.length ? 'failed' : errs.length ? 'partial' : 'ok', requests: res.requests, fetched: res.archived + res.crawled, fresh: res.archived, error: errs.slice(0, 5).join(' | ') || null });
  }
  return res;
}

// ------------------------------------------------------------------ 1. researched seeds
export async function importSiteSeeds(db: Db, file: string, at: string, res: Pick<SiteRunResult, 'seeded' | 'rejected'>): Promise<void> {
  if (!existsSync(file)) return;
  const list = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  if (!Array.isArray(list)) return;
  for (const [i, raw] of list.entries()) {
    const p = SiteSeed.safeParse(raw);
    if (!p.success) { res.rejected.push({ index: i, error: `${p.error.issues[0]?.path.join('.')}: ${p.error.issues[0]?.message ?? 'invalid'}` }); continue; }
    const s = p.data;
    const { id } = await upsertAsset(db, { type: 'acquisition', canonicalKey: canonicalUrl(s.url), name: s.name, url: s.url, currentState: s.status ?? s.category, summary: clean(s.past_operation, 400), tags: ['site_rebirth', s.category, `offer_${s.transfer_offer}`] }, at);
    for (const src of s.sources) await addEvidence(db, id, { evidence_type: evidenceType(src.type, src.url), period: 'current', claim: `出典: ${clean(src.type, 40)}`, value: null, url: src.url, retrieved_at: src.accessed ?? s.checked_at, confidence: 'medium', claim_type: 'unverified' });
    await addEvidence(db, id, { evidence_type: 'shutdown_notice', period: 'current', claim: `状態: ${clean(s.status, 200) ?? SITE_CATEGORIES[s.category]}${s.status_date ? `（${s.status_date}）` : ''}`, value: null, url: s.status_source_url, retrieved_at: s.checked_at, confidence: 'medium', claim_type: 'unverified' });
    for (const t of s.past_traction) {
      const ct = (['reported_by_operator', 'third_party_estimate', 'verified'].includes(t.claim_type) ? t.claim_type : 'unverified') as ClaimType;
      await addFinancialClaim(db, id, { metric: t.metric, value: clean(t.value, 200) ?? '', claim_type: ct, source_url: t.source_url });
    }
    const repo = s.repo_url ? await db.get<{ asset_id: string }>('SELECT asset_id FROM repositories WHERE lower(html_url)=lower(?)', [s.repo_url.replace(/\/+$/, '')]) : null;
    // archives are checked on the site's own host; only a site on its own registrable domain gets a domain asset
    // (a subdomain such as send.firefox.com cannot be acquired apart from its parent domain)
    const apex0 = projectDomain(s.url);
    const apex = apex0 && !LISTING_HOSTS.test(apex0) ? apex0 : null;
    const host = apex ? new URL(s.url).hostname.toLowerCase().replace(/^www\./, '') : null;
    const domain = host;
    const domId = apex && host === apex ? await ensureDomain(db, apex, `${s.name} のドメイン（ドメインの取得で旧サイトの著作権・商標は移らない）`, at) : null;
    await db.run(
      `INSERT INTO site_rebirth(asset_id, category, origin, site_url, domain, repo_asset_id, repo_url, domain_asset_id, transfer_offer, includes, asking_price, price_source_url, content_license, facts, discovered_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(asset_id) DO UPDATE SET category=excluded.category, origin='seed', site_url=excluded.site_url, domain=excluded.domain, repo_asset_id=excluded.repo_asset_id, repo_url=excluded.repo_url,
         domain_asset_id=excluded.domain_asset_id, transfer_offer=excluded.transfer_offer, includes=excluded.includes, asking_price=excluded.asking_price, price_source_url=excluded.price_source_url,
         content_license=excluded.content_license, facts=excluded.facts`,
      [id, s.category, 'seed', s.url, domain, repo?.asset_id ?? null, s.repo_url ?? null, domId, s.transfer_offer, JSON.stringify(s.includes), clean(s.asking_price, 100), s.price_source_url ?? null, clean(s.content_license, 60),
        JSON.stringify({ pastOperation: clean(s.past_operation), period: clean(s.operating_period, 100), status: clean(s.status, 300), statusSourceUrl: s.status_source_url, statusDate: s.status_date ?? null, codeLicense: clean(s.code_license, 60), stack: s.stack ?? null, repoStars: s.repo_stars ?? null, repoArchived: s.repo_archived ?? null, legalRisk: s.legal_risk ?? null, riskNote: clean(s.risk_note, 300), notes: clean(s.notes), traction: s.past_traction, sources: s.sources, checkedAt: s.checked_at }), at],
    );
    if (repo && domId) await db.run('INSERT OR IGNORE INTO asset_links(from_id, to_id, relation, evidence_url, verified, found_at) VALUES (?,?,?,?,0,?)', [repo.asset_id, domId, 'homepage', s.status_source_url, at]);
    res.seeded++;
  }
}

async function ensureDomain(db: Db, domain: string, summary: string, at: string): Promise<string> {
  const { id } = await upsertAsset(db, { type: 'domain', canonicalKey: domain, name: domain, url: `https://${domain}`, currentState: 'unverified', summary, tags: ['site_rebirth'] }, at);
  await db.run('INSERT OR IGNORE INTO domains(asset_id, domain) VALUES (?, ?)', [id, domain]);
  await db.run('INSERT OR IGNORE INTO domain_rebirth(asset_id, domain) VALUES (?, ?)', [id, domain]);
  return id;
}

// ------------------------------------------------------------------ 2. derived from ATLAS data
interface RepoRow { asset_id: string; full_name: string; html_url: string; homepage: string | null; language: string | null; topics: string | null; archived: number; maintainer_wanted: number; deprecation_notice: string | null; pushed_at: string | null; license_spdx: string | null; description: string | null }

export async function discoverFromAtlas(db: Db, at: string): Promise<number> {
  const before = (await db.get<{ n: number }>('SELECT COUNT(*) n FROM site_rebirth'))!.n;
  const add = async (r: RepoRow, category: SiteCategory, domain: string | null, domId: string | null, offer: TransferOffer, why: string) => {
    await db.run(
      `INSERT INTO site_rebirth(asset_id, category, origin, site_url, domain, repo_asset_id, repo_url, domain_asset_id, transfer_offer, includes, facts, discovered_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(asset_id) DO UPDATE SET category=CASE WHEN site_rebirth.origin='seed' THEN site_rebirth.category ELSE excluded.category END,
         domain=COALESCE(site_rebirth.domain, excluded.domain), domain_asset_id=COALESCE(site_rebirth.domain_asset_id, excluded.domain_asset_id),
         facts=CASE WHEN site_rebirth.origin='seed' THEN site_rebirth.facts ELSE excluded.facts END`,
      [r.asset_id, category, 'cross_match', domain ? `https://${domain}` : r.homepage, domain, r.asset_id, r.html_url, domId, offer, JSON.stringify(offer === 'open_source_only' ? ['code'] : []),
        JSON.stringify({ pastOperation: clean(r.description, 400), status: why, statusSourceUrl: r.html_url, traction: [], derived: true }), at],
    );
  };
  const repos = await db.all<RepoRow & { dom_id: string | null; availability: string | null; wayback: string | null; linkage: string | null }>(
    `SELECT r.asset_id, r.full_name, r.html_url, r.homepage, r.language, r.topics, r.archived, r.maintainer_wanted, r.deprecation_notice, r.pushed_at, r.license_spdx, r.description,
       l.to_id AS dom_id, d.availability, d.wayback, d.linkage
     FROM repositories r JOIN assets a ON a.id=r.asset_id
     LEFT JOIN asset_links l ON l.from_id=r.asset_id AND l.relation IN ('homepage','readme_site')
     LEFT JOIN domain_rebirth d ON d.asset_id=l.to_id
     WHERE a.status <> 'REJECTED' AND r.is_fork=0`,
  );
  const seen = new Set<string>();
  for (const r of repos) {
    if (seen.has(r.asset_id)) continue;
    const domain = projectDomain(r.homepage);
    const lc = judgeLicense({ spdx: r.license_spdx }).category;
    const open = ['permissive', 'public_domain', 'weak_copyleft', 'strong_copyleft', 'network_copyleft'].includes(lc);
    const stack = stackFromRepo(r.language, JSON.parse(r.topics ?? '[]') as string[]);
    const wb = r.wayback ? (JSON.parse(r.wayback) as { last: string | null }) : null;
    const siteGone = r.availability && ['available_maybe', 'pending_delete', 'redemption', 'expired_grace'].includes(r.availability);
    const siteStale = r.availability === 'registered' && wb?.last && Date.parse(wb.last) < Date.parse(at) - 365 * DAY;
    if (r.dom_id && (siteGone || siteStale)) {
      seen.add(r.asset_id);
      await add(r, 'closed_site_code_on_github', domain, r.dom_id, open ? 'open_source_only' : 'unknown', siteGone ? '公式サイトのドメインが失効・削除待ち。コードは GitHub に現存' : '公式サイトが1年以上更新されていない（Wayback）。コードは GitHub に現存');
    } else if (r.maintainer_wanted && domain) {
      seen.add(r.asset_id);
      await add(r, 'seeking_successor', domain, r.dom_id, 'seeking_maintainer', 'README・説明にメンテナー（後継者）募集の記載');
    } else if (open && stack.siteLike && stack.backend && domain) {
      seen.add(r.asset_id);
      await add(r, 'oss_full_site', domain, r.dom_id, 'open_source_only', `Web アプリ全体（${stack.basis}）が OSS として公開`);
    }
  }
  return (await db.get<{ n: number }>('SELECT COUNT(*) n FROM site_rebirth'))!.n - before;
}

// ------------------------------------------------------------------ 3. restorability (archives)
async function archiveChecks(db: Db, wayback: HttpClient, cc: HttpClient, now: Date, limit: number, crawlLimit: number, res: SiteRunResult, log: (m: string) => void) {
  const rows = await db.all<{ asset_id: string; domain: string; archive_checked_at: string | null; commoncrawl_checked_at: string | null; score: number | null }>('SELECT asset_id, domain, archive_checked_at, commoncrawl_checked_at, score FROM site_rebirth WHERE domain IS NOT NULL ORDER BY COALESCE(score, -1) DESC');
  const due = (t: string | null, days: number) => !t || now.getTime() - Date.parse(t) >= days * DAY;
  const at = nowIso(now);
  for (const r of rows.filter((x) => due(x.archive_checked_at, 30)).slice(0, limit)) {
    try {
      const cov = await waybackCoverage(wayback, r.domain);
      await db.run('UPDATE site_rebirth SET archive=?, archive_checked_at=? WHERE asset_id=?', [JSON.stringify(cov), at, r.asset_id]);
      res.archived++;
      log(`wayback ${r.domain}: html ${cov.html}, img ${cov.images}`);
    } catch (e) {
      res.errors.push(`wayback ${r.domain}: ${String(e).slice(0, 160)}`);
      if (/budget|429/.test(String(e))) break;
    }
  }
  for (const r of rows.filter((x) => due(x.commoncrawl_checked_at, 90)).slice(0, crawlLimit)) {
    try {
      const c = await commonCrawlPages(cc, r.domain);
      await db.run('UPDATE site_rebirth SET commoncrawl=?, commoncrawl_checked_at=? WHERE asset_id=?', [JSON.stringify(c), at, r.asset_id]);
      res.crawled++;
    } catch (e) {
      res.errors.push(`commoncrawl ${r.domain}: ${String(e).slice(0, 160)}`);
      if (/budget|429/.test(String(e))) break;
    }
  }
}

// ------------------------------------------------------------------ 4. evaluate
interface Row {
  asset_id: string; category: SiteCategory; origin: string; domain: string | null; repo_asset_id: string | null; repo_url: string | null; domain_asset_id: string | null; transfer_offer: TransferOffer;
  includes: string | null; asking_price: string | null; content_license: string | null; facts: string | null; archive: string | null; commoncrawl: string | null;
}

export async function evaluateSites(db: Db, at: string): Promise<{ evaluated: number; tiers: Record<Tier, number> }> {
  const rows = await db.all<Row>('SELECT asset_id, category, origin, domain, repo_asset_id, repo_url, domain_asset_id, transfer_offer, includes, asking_price, content_license, facts, archive, commoncrawl FROM site_rebirth');
  const prices = new Map((await db.all<{ tld: string; registration: string }>('SELECT tld, registration FROM tld_prices')).map((p) => [p.tld, Number(p.registration)]));
  const scored: Parameters<typeof assignRankTiers>[0] = [];
  for (const r of rows) {
    const facts = JSON.parse(r.facts ?? '{}') as { legalRisk?: 'high' | 'medium' | null; status?: string | null; codeLicense?: string | null; stack?: (Omit<Stack, 'basis'> & { basis?: string }) | null; traction?: SiteFacts['traction']; repoStars?: number | null };
    const repo = r.repo_asset_id
      ? await db.get<{ full_name: string; license_spdx: string | null; language: string | null; topics: string | null; stars: number | null; breakdown: string | null; category: string | null }>(
        `SELECT r.full_name, r.license_spdx, r.language, r.topics, r.stars,
           (SELECT breakdown FROM evaluations e WHERE e.asset_id=r.asset_id ORDER BY e.id DESC LIMIT 1) AS breakdown,
           (SELECT license_category FROM license_records lr WHERE lr.asset_id=r.asset_id ORDER BY lr.checked_at DESC LIMIT 1) AS category
         FROM repositories r WHERE r.asset_id=?`, [r.repo_asset_id])
      : null;
    const dom = r.domain_asset_id ? await db.get<{ availability: string; spam_status: string }>('SELECT availability, spam_status FROM domain_rebirth WHERE asset_id=?', [r.domain_asset_id]) : null;
    let repoFacts: SiteFacts['repo'] = null;
    if (repo) {
      const st = stackFromRepo(repo.language, JSON.parse(repo.topics ?? '[]') as string[]);
      repoFacts = { fullName: repo.full_name, licenseCategory: (repo.category as LicenseCategory | null) ?? judgeLicense({ spdx: repo.license_spdx }).category, spdx: repo.license_spdx, stack: st, hasDocs: true };
    } else if (r.repo_url) {
      // repository known only from research (not collected yet): license and layers as stated in the sources
      const spdx = facts.codeLicense ?? null;
      repoFacts = { fullName: r.repo_url.replace(/^https?:\/\/github\.com\//, ''), licenseCategory: spdx ? judgeLicense({ spdx }).category : null, spdx, stack: facts.stack ? { ...facts.stack, basis: facts.stack.basis ?? '調査時の記載による' } : null, hasDocs: true };
    }
    const tld = r.domain?.split('.').slice(1).join('.');
    const f: SiteFacts = {
      category: r.category,
      transferOffer: r.transfer_offer,
      includes: JSON.parse(r.includes ?? '[]') as string[],
      askingPrice: r.asking_price,
      repo: repoFacts,
      contentLicense: r.content_license,
      domainState: dom?.availability ?? null,
      operating: facts.status === 'active_oss' || facts.status === 'active',
      subdomainOf: r.domain && !r.domain_asset_id && projectDomain(`https://${r.domain}`) !== r.domain ? projectDomain(`https://${r.domain}`) : null,
      domainPriceUsd: tld ? prices.get(tld) ?? prices.get(r.domain!.split('.').at(-1)!) ?? null : null,
      wayback: r.archive ? (JSON.parse(r.archive) as ArchiveCoverage) : null,
      commonCrawl: r.commoncrawl ? (JSON.parse(r.commoncrawl) as { pages: number; indexes: string[] }) : null,
      traction: facts.traction ?? [],
    };
    const crit = repo?.breakdown ? (JSON.parse(repo.breakdown) as { criteria?: Array<{ label: string; points: number | null; max: number }> }).criteria ?? [] : [];
    const ratio = (re: RegExp) => { const x = crit.find((c) => re.test(c.label)); return x && x.points != null ? x.points / x.max : null; };
    const comps = assessComponents(f);
    const cost = estimateCost(f, comps);
    const sc = scoreSite(f, comps, cost, { demandRatio: ratio(/現在の需要/), stars: repo?.stars ?? facts.repoStars ?? null, synergyRatio: ratio(/相乗/), spam: dom?.spam_status ?? null });
    const sum = summarize(comps);
    await db.run('UPDATE site_rebirth SET components=?, restorability=?, legal_reuse=?, cost=?, score=?, excluded=?, parts=?, tiers=?, rules=?, evaluated_at=? WHERE asset_id=?',
      [JSON.stringify(comps), sum.restorability, sum.legalReuse, JSON.stringify(cost), sc.score, sc.excluded, JSON.stringify(sc.parts), JSON.stringify(sc.tiers), sc.rules, at, r.asset_id]);
    // a researched seed carries sources; a derived candidate is sourced by its repository page
    scored.push({ id: r.asset_id, score: sc.score, tiers: sc.tiers, sourced: r.origin === 'seed' || !!r.repo_url, operating: f.operating, legalRisk: facts.legalRisk ?? null, stars: repo?.stars ?? facts.repoStars ?? null, name: r.asset_id, formalTransfer: ['free', 'for_sale', 'seeking_maintainer'].includes(f.transferOffer) });
  }
  const ranked = assignRankTiers(scored);
  const tiers: Record<Tier, number> = { whole_site: 0, low_cost: 0, oss_full: 0, deep: 0, top: 0 };
  for (const [id, t] of ranked) {
    for (const x of t) tiers[x]++;
    await db.run('UPDATE site_rebirth SET tiers=? WHERE asset_id=?', [JSON.stringify(t), id]);
  }
  return { evaluated: rows.length, tiers };
}
