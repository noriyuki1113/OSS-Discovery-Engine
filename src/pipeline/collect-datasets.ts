// Discovers datasets in public data catalogs through their official, unauthenticated search APIs
// (catalog.data.gov CKAN, data.europa.eu, Hugging Face Hub, Zenodo). Only catalog METADATA is stored;
// dataset files are never downloaded. License -> commercial-use mapping is conservative: anything
// not clearly open is 'unclear' (held for owner review), NC/ND-style licenses are 'prohibited'.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Db } from '../db/db.ts';
import { addEvidence, addSnapshot, assetIdFor, finishSourceRun, startSourceRun, upsertAsset, upsertRow } from '../db/store.ts';
import { HttpClient } from '../collectors/http.ts';
import { ckanSearch, europaSearch, hfDatasets, zenodoSearch, type DatasetHit } from '../collectors/public-apis.ts';
import { assertNotKilled, recordCost } from '../core/jobs.ts';
import { canonicalUrl, isSafeHttpUrl } from '../core/url.ts';
import { cleanExternalText } from '../core/sanitize.ts';
import { nowIso } from '../core/util.ts';

export const CATALOGS = ['data-gov-ckan', 'data-europa', 'huggingface', 'zenodo'] as const;
export type CatalogId = (typeof CATALOGS)[number];

export const DatasetQueryConfig = z.object({
  perQuery: z.number().int().min(1).max(50).default(10),
  queries: z.array(z.object({ q: z.string().min(2), domain: z.string().default('other'), catalogs: z.array(z.enum(CATALOGS)).min(1) })).min(1),
});
export type DatasetQueryConfig = z.infer<typeof DatasetQueryConfig>;

export function loadDatasetQueries(path: string): DatasetQueryConfig {
  return DatasetQueryConfig.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export type UseTerm = 'allowed' | 'allowed_with_conditions' | 'prohibited' | 'unclear';
export interface LicenseTerms { commercial: UseTerm; redistribution: UseTerm; attribution: boolean | null }

/** Conservative mapping of catalog license labels. Unknown / "other" / "not specified" => unclear. */
export function datasetLicenseTerms(label: string | null | undefined): LicenseTerms {
  const l = (label ?? '').toLowerCase().trim();
  if (!l || /not specified|unknown|other|notspecified|license not|^none$|proprietary|all rights reserved/.test(l)) return { commercial: 'unclear', redistribution: 'unclear', attribution: null };
  if (/\bnc\b|non-?commercial|-nc-|-nc$|by-nc/.test(l)) return { commercial: 'prohibited', redistribution: /\bnd\b|-nd/.test(l) ? 'prohibited' : 'allowed_with_conditions', attribution: true };
  if (/\bnd\b|-nd\b|-nd-|no ?deriv/.test(l)) return { commercial: 'allowed_with_conditions', redistribution: 'allowed_with_conditions', attribution: true };
  if (/cc0|cc-zero|public domain|pddl|u\.?s\.? government work|publicdomain|unlicense/.test(l)) return { commercial: 'allowed', redistribution: 'allowed', attribution: false };
  if (/\bmit\b|apache|bsd|isc/.test(l)) return { commercial: 'allowed_with_conditions', redistribution: 'allowed_with_conditions', attribution: true };
  if (/cc-?by|creative commons attribution|odc-by|odbl|open data commons|ogl|open government licen[cs]e|dl-de|etalab|licence ouverte|cc by/.test(l)) {
    return { commercial: 'allowed_with_conditions', redistribution: 'allowed_with_conditions', attribution: true };
  }
  if (/gpl|lgpl|agpl|mpl|epl/.test(l)) return { commercial: 'allowed_with_conditions', redistribution: 'allowed_with_conditions', attribution: true };
  return { commercial: 'unclear', redistribution: 'unclear', attribution: null };
}

const API_FORMATS = /^(api|json|geojson|xml|wms|wfs|sparql|arcgis geoservices rest api|esri rest|ogc|rest)$/i;

/** Portfolio synergy as a labelled HYPOTHESIS from keyword overlap (not measured demand). */
export function synergyFor(text: string, portfolio: Array<{ name: string; keywords: string[] }>): { OSSALT: string | null; KATACHI: string | null; other: string | null } {
  const t = ` ${text.toLowerCase()} `;
  const hit = (kws: string[]) => kws.filter((k) => new RegExp(`(^|[^a-z0-9])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(t));
  const out = { OSSALT: null as string | null, KATACHI: null as string | null, other: null as string | null };
  const others: string[] = [];
  for (const p of portfolio) {
    const h = hit(p.keywords);
    if (!h.length) continue;
    const note = `仮説（キーワード一致: ${h.slice(0, 3).join(', ')}）`;
    if (p.name === 'OSSALT') out.OSSALT = note;
    else if (p.name === 'KATACHI') out.KATACHI = note;
    else others.push(`${p.name} ${note}`);
  }
  out.other = others.length ? others.slice(0, 2).join(' / ') : null;
  return out;
}

const PROVIDER: Record<CatalogId, string> = { 'data-gov-ckan': 'catalog.data.gov', 'data-europa': 'data.europa.eu', huggingface: 'Hugging Face Hub', zenodo: 'Zenodo' };

export interface DatasetCollectResult { queries: number; fetched: number; stored: number; newAssets: number; errors: string[]; requests: number; byCatalog: Record<string, number> }

export async function collectDatasets(
  db: Db,
  cfg: DatasetQueryConfig,
  opts: { http?: HttpClient; now?: Date; log?: (m: string) => void; portfolio?: Array<{ name: string; keywords: string[] }> } = {},
): Promise<DatasetCollectResult> {
  const at = nowIso(opts.now ?? new Date());
  const log = opts.log ?? (() => {});
  const http = opts.http ?? new HttpClient({ maxRequests: 80, minIntervalMs: 1200, maxRetries: 2 });
  const portfolio = opts.portfolio ?? (await db.all<{ name: string; keywords: string }>('SELECT name, keywords FROM portfolio_projects').catch(() => [])).map((p) => ({ name: p.name, keywords: safeArr(p.keywords) }));
  const res: DatasetCollectResult = { queries: 0, fetched: 0, stored: 0, newAssets: 0, errors: [], requests: 0, byCatalog: {} };
  const runs = new Map<CatalogId, { id: number; ok: number; err: string[]; req0: number; req: number }>();
  const seen = new Set<string>();
  const consecutiveFails = new Map<CatalogId, number>();
  for (const q of cfg.queries) {
    for (const cat of q.catalogs) {
      await assertNotKilled(db);
      // circuit breaker: a catalog that failed twice in a row is skipped for the rest of this run
      if ((consecutiveFails.get(cat) ?? 0) >= 2) continue;
      if (!runs.has(cat)) runs.set(cat, { id: await startSourceRun(db, cat), ok: 0, err: [], req0: 0, req: 0 });
      const run = runs.get(cat)!;
      const before = http.requests;
      let hits: DatasetHit[] = [];
      try {
        hits = await search(http, cat, q.q, cfg.perQuery);
        res.queries++;
        consecutiveFails.set(cat, 0);
      } catch (e) {
        consecutiveFails.set(cat, (consecutiveFails.get(cat) ?? 0) + 1);
        const msg = `${cat} "${q.q}": ${String(e).slice(0, 160)}`;
        res.errors.push(msg);
        run.err.push(msg);
        run.req += http.requests - before;
        continue;
      }
      run.req += http.requests - before;
      res.fetched += hits.length;
      for (const h of hits) {
        if (!isSafeHttpUrl(h.url)) continue;
        const key = canonicalUrl(h.url);
        if (seen.has(key)) continue;
        seen.add(key);
        const terms = datasetLicenseTerms(h.license);
        const t = cleanExternalText(h.title, 300);
        const title = t.text || h.url;
        const publisher = h.publisher ? cleanExternalText(h.publisher, 200).text : null;
        const formats = h.formats.map((f) => cleanExternalText(f, 40).text).filter(Boolean).slice(0, 20);
        const hasApi = cat === 'huggingface' || formats.some((f) => API_FORMATS.test(f));
        const assetId = await assetIdFor('dataset', key);
        const existing = await db.get<{ quality_notes: string | null }>('SELECT quality_notes FROM datasets WHERE asset_id=?', [assetId]);
        const curated = !!existing && !(existing.quality_notes ?? '').startsWith('[catalog]');
        let id = assetId;
        if (!curated) {
          // owner/seed-curated assets and rows are never overwritten by catalog metadata (evidence is still added)
          const tags = [q.domain, hasApi ? 'api' : 'download', `catalog:${cat}`, ...(t.injectionSuspected ? ['injection-suspected'] : [])];
          const u = await upsertAsset(db, { type: 'dataset', canonicalKey: key, name: title, url: h.url, owner: publisher, currentState: terms.commercial, summary: null, tags }, at);
          id = u.id;
          if (u.isNew) res.newAssets++;
          await upsertRow(db, 'datasets', 'asset_id', {
            asset_id: id, provider: publisher ?? PROVIDER[cat], domain: q.domain, api_url: null, record_count: null,
            formats: JSON.stringify(formats), has_api: hasApi ? 1 : 0, auth: cat === 'huggingface' || cat === 'zenodo' ? 'none' : 'unknown', rate_limit: null,
            update_frequency: null, license: h.license ? cleanExternalText(h.license, 300).text : 'unknown', license_url: null,
            commercial_use: terms.commercial, redistribution: terms.redistribution, attribution_required: terms.attribution == null ? null : terms.attribution ? 1 : 0,
            cost: 'free', quality_notes: `[catalog] ${PROVIDER[cat]} の公式検索APIで取得したメタデータ。ライセンスはカタログ表示値で、レコード単位の例外・データ本体の品質は未確認。`,
            synergy: JSON.stringify(synergyFor(`${title} ${q.q}`, portfolio)), new_business_idea: null,
          });
        }
        await addSnapshot(db, id, cat, h, at);
        await addEvidence(db, id, { evidence_type: 'official_page', period: 'current', claim: `${PROVIDER[cat]} カタログ掲載（公式API）`, value: JSON.stringify({ publisher, modified: h.modified }), url: h.url, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
        await addEvidence(db, id, { evidence_type: 'license_text', period: 'current', claim: 'カタログ表示ライセンス', value: h.license ?? 'unknown', url: h.url, retrieved_at: at, confidence: h.license ? 'medium' : 'low', claim_type: 'measured' });
        res.stored++;
        run.ok++;
        res.byCatalog[cat] = (res.byCatalog[cat] ?? 0) + 1;
      }
      log(`${cat} "${q.q}": ${hits.length}`);
    }
  }
  for (const [cat, run] of runs) {
    await recordCost(db, cat, 'requests', run.req, 0);
    await finishSourceRun(db, run.id, { status: run.ok === 0 && run.err.length ? 'failed' : run.err.length ? 'partial' : 'ok', requests: run.req, fetched: run.ok, fresh: run.ok, error: run.err.slice(0, 5).join(' | ') || null });
  }
  res.requests = http.requests;
  if (res.queries === 0 && res.errors.length) throw new Error(`all catalog queries failed: ${res.errors[0]}`);
  return res;
}

function safeArr(s: string | null): string[] {
  try { const v = JSON.parse(s ?? '[]'); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}

async function search(http: HttpClient, cat: CatalogId, q: string, n: number): Promise<DatasetHit[]> {
  switch (cat) {
    case 'data-gov-ckan': return ckanSearch(http, q, n);
    case 'data-europa': return europaSearch(http, q, n);
    case 'huggingface': return hfDatasets(http, q, n);
    case 'zenodo': return zenodoSearch(http, q, n);
  }
}
