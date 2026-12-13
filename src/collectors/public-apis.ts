// Collectors for official public APIs. All read-only, unauthenticated, low-volume.
// NOTE: in the Claude Code cloud sandbox these hosts are blocked by the egress allow-list; they are unit-tested
// with recorded fixtures and are meant to run from GitHub Actions (open egress). See docs/SOURCE_REGISTRY.md.
import type { HttpClient } from './http.ts';
import { cleanExternalText } from '../core/sanitize.ts';

// ---------------- Hacker News (Algolia HN Search API) — Show HN launches & shutdown announcements
export interface HnHit {
  objectID: string;
  title: string | null;
  url: string | null;
  points: number | null;
  num_comments: number | null;
  created_at: string;
  _tags?: string[];
}
export interface HnSignal {
  title: string;
  url: string; // story URL (or HN item URL when none)
  hnUrl: string;
  points: number;
  comments: number;
  createdAt: string;
  injectionSuspected: boolean;
}
export async function hnSearch(http: HttpClient, query: string, opts: { tags?: string; sinceDays?: number; minPoints?: number; hits?: number } = {}): Promise<HnSignal[]> {
  const filters = [`points>${opts.minPoints ?? 50}`];
  if (opts.sinceDays) filters.push(`created_at_i>${Math.floor(Date.now() / 1000) - opts.sinceDays * 86400}`);
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=${encodeURIComponent(opts.tags ?? 'story')}&numericFilters=${encodeURIComponent(filters.join(','))}&hitsPerPage=${opts.hits ?? 50}`;
  const { data } = await http.json<{ hits: HnHit[] }>(url);
  return (data?.hits ?? []).map(normalizeHnHit);
}
export function normalizeHnHit(h: HnHit): HnSignal {
  const t = cleanExternalText(h.title ?? '', 300);
  const hnUrl = `https://news.ycombinator.com/item?id=${h.objectID}`;
  return { title: t.text, url: h.url ?? hnUrl, hnUrl, points: h.points ?? 0, comments: h.num_comments ?? 0, createdAt: h.created_at, injectionSuspected: t.injectionSuspected };
}

// ---------------- Wayback Machine CDX API — historical existence of a site
export interface WaybackSummary {
  first: string | null;
  last: string | null;
  captures: number;
  years: Record<string, number>;
}
export async function waybackSummary(http: HttpClient, domain: string): Promise<WaybackSummary> {
  // collapse by month to keep the response small; fields: timestamp,statuscode
  const url = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(domain)}&output=json&fl=timestamp,statuscode&collapse=timestamp:6&limit=2000`;
  const r = await http.request(url, { accept404: true });
  return parseCdx(r.status === 404 ? '[]' : r.body);
}
export function parseCdx(body: string): WaybackSummary {
  const rows = (JSON.parse(body || '[]') as string[][]).slice(1);
  const ts = rows.map((r) => r[0] ?? '').filter((t) => /^\d{14}$/.test(t)).sort();
  const years: Record<string, number> = {};
  for (const t of ts) years[t.slice(0, 4)] = (years[t.slice(0, 4)] ?? 0) + 1;
  const iso = (t?: string) => (t ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}Z` : null);
  return { first: iso(ts[0]), last: iso(ts.at(-1)), captures: ts.length, years };
}

// ---------------- RDAP — domain registration status (rdap.org bootstrap redirector)
export interface RdapSummary {
  registered: boolean;
  registrar: string | null;
  registeredAt: string | null;
  expiresAt: string | null;
  status: string[];
}
export async function rdapDomain(http: HttpClient, domain: string): Promise<RdapSummary> {
  const r = await http.request(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { accept404: true, headers: { accept: 'application/rdap+json' } });
  if (r.status === 404) return { registered: false, registrar: null, registeredAt: null, expiresAt: null, status: [] };
  return parseRdap(JSON.parse(r.body));
}
interface RdapJson {
  status?: string[];
  events?: Array<{ eventAction: string; eventDate: string }>;
  entities?: Array<{ roles?: string[]; vcardArray?: [string, Array<[string, unknown, string, string]>] }>;
}
export function parseRdap(j: RdapJson): RdapSummary {
  const ev = (a: string) => j.events?.find((e) => e.eventAction === a)?.eventDate ?? null;
  const reg = j.entities?.find((e) => e.roles?.includes('registrar'));
  const fn = reg?.vcardArray?.[1]?.find((v) => v[0] === 'fn')?.[3] ?? null;
  return { registered: true, registrar: fn, registeredAt: ev('registration'), expiresAt: ev('expiration'), status: j.status ?? [] };
}

// ---------------- CKAN (catalog.data.gov) and data.europa.eu — dataset discovery
export interface DatasetHit {
  title: string;
  url: string;
  publisher: string | null;
  license: string | null;
  modified: string | null;
  formats: string[];
  source: string;
}
export async function ckanSearch(http: HttpClient, q: string, rows = 20, base = 'https://catalog.data.gov'): Promise<DatasetHit[]> {
  const { data } = await http.json<{ result: { results: CkanPkg[] } }>(`${base}/api/3/action/package_search?q=${encodeURIComponent(q)}&rows=${rows}&sort=views_recent%20desc`);
  return (data?.result.results ?? []).map((p) => normalizeCkan(p, base));
}
interface CkanPkg {
  name: string;
  title: string;
  organization?: { title?: string } | null;
  license_title?: string | null;
  metadata_modified?: string | null;
  resources?: Array<{ format?: string }>;
}
export function normalizeCkan(p: CkanPkg, base = 'https://catalog.data.gov'): DatasetHit {
  return {
    title: cleanExternalText(p.title, 300).text,
    url: `${base}/dataset/${encodeURIComponent(p.name)}`,
    publisher: p.organization?.title ?? null,
    license: p.license_title ?? null,
    modified: p.metadata_modified ?? null,
    formats: [...new Set((p.resources ?? []).map((r) => (r.format ?? '').toUpperCase()).filter(Boolean))],
    source: 'data.gov',
  };
}
export async function europaSearch(http: HttpClient, q: string, limit = 20): Promise<DatasetHit[]> {
  const { data } = await http.json<{ result: { results: EuropaDs[] } }>(`https://data.europa.eu/api/hub/search/search?q=${encodeURIComponent(q)}&filter=dataset&limit=${limit}`);
  return (data?.result.results ?? []).map(normalizeEuropa);
}
interface EuropaDs {
  id: string;
  title?: Record<string, string>;
  publisher?: { name?: string } | null;
  modified?: string | null;
  distributions?: Array<{ format?: { label?: string } | null; license?: { label?: string } | null }>;
}
export function normalizeEuropa(d: EuropaDs): DatasetHit {
  const title = d.title?.en ?? Object.values(d.title ?? {})[0] ?? d.id;
  const lic = d.distributions?.map((x) => x.license?.label).find(Boolean) ?? null;
  return {
    title: cleanExternalText(title, 300).text,
    url: `https://data.europa.eu/data/datasets/${encodeURIComponent(d.id)}`,
    publisher: d.publisher?.name ?? null,
    license: lic,
    modified: d.modified ?? null,
    formats: [...new Set((d.distributions ?? []).map((x) => x.format?.label ?? '').filter(Boolean))],
    source: 'data.europa.eu',
  };
}

// ---------------- npm downloads API (api.npmjs.org)
export async function npmMonthlyDownloads(http: HttpClient, pkg: string): Promise<number | null> {
  const { data } = await http.json<{ downloads: number }>(`https://api.npmjs.org/downloads/point/last-month/${pkg.replace('/', '%2F')}`, { accept404: true });
  return data?.downloads ?? null;
}

// OSV (api.osv.dev) is POST-only; security lookups use the GitHub Advisory Database API in github.ts instead.

// ---------------- Hugging Face datasets & Zenodo
export async function hfDatasets(http: HttpClient, search: string, limit = 20): Promise<DatasetHit[]> {
  const { data } = await http.json<Array<{ id: string; lastModified?: string; cardData?: { license?: string | string[] } }>>(`https://huggingface.co/api/datasets?search=${encodeURIComponent(search)}&sort=downloads&direction=-1&limit=${limit}&full=true`);
  return (data ?? []).map((d) => ({
    title: d.id,
    url: `https://huggingface.co/datasets/${d.id}`,
    publisher: d.id.split('/')[0] ?? null,
    license: Array.isArray(d.cardData?.license) ? d.cardData.license.join(', ') : (d.cardData?.license ?? null),
    modified: d.lastModified ?? null,
    formats: [],
    source: 'huggingface',
  }));
}
export async function zenodoSearch(http: HttpClient, q: string, size = 20): Promise<DatasetHit[]> {
  const { data } = await http.json<{ hits: { hits: Array<{ id: number; links: { self_html?: string }; metadata: { title: string; license?: { id?: string }; publication_date?: string; creators?: Array<{ name: string }> } }> } }>(
    `https://zenodo.org/api/records?q=${encodeURIComponent(q)}&type=dataset&size=${size}&sort=mostviewed`,
  );
  return (data?.hits.hits ?? []).map((h) => ({
    title: cleanExternalText(h.metadata.title, 300).text,
    url: h.links.self_html ?? `https://zenodo.org/records/${h.id}`,
    publisher: h.metadata.creators?.[0]?.name ?? null,
    license: h.metadata.license?.id ?? null,
    modified: h.metadata.publication_date ?? null,
    formats: [],
    source: 'zenodo',
  }));
}

// ---------------- IANA RDAP bootstrap — which TLDs publish RDAP at all (official registry list)
/** TLDs listed in the IANA RDAP bootstrap file. A 404 from rdap.org means "not registered" only for these. */
export async function rdapBootstrapTlds(http: HttpClient): Promise<Set<string>> {
  const { data } = await http.json<{ services: Array<[string[], string[]]> }>('https://data.iana.org/rdap/dns.json');
  return new Set((data?.services ?? []).flatMap(([tlds]) => tlds.map((t) => t.toLowerCase())));
}

// ---------------- Wayback: one archived HTML page per year, and the page itself (title / lang / links only)
export interface WaybackCapture { timestamp: string; original: string }
/** One successful HTML capture per year (CDX collapse on the year), oldest first. */
export async function waybackYearlyCaptures(http: HttpClient, host: string): Promise<WaybackCapture[]> {
  const url = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(host)}&output=json&fl=timestamp,original&filter=statuscode:200&filter=mimetype:text/html&collapse=timestamp:4&limit=60`;
  const r = await http.request(url, { accept404: true });
  if (r.status === 404) return [];
  return (JSON.parse(r.body || '[]') as string[][]).slice(1).filter((x) => /^\d{14}$/.test(x[0] ?? '') && /^https?:\/\//.test(x[1] ?? '')).map((x) => ({ timestamp: x[0]!, original: x[1]! }));
}

export interface ArchivedPage { timestamp: string; url: string; archiveUrl: string; title: string | null; lang: string | null; description: string | null; githubRepos: string[]; text: string }
/** Fetches the raw archived page (`id_` = original bytes, no Wayback toolbar). Only short, cleaned fields are kept;
 *  the page is untrusted data and nothing in it is ever followed or executed. */
export async function waybackPage(http: HttpClient, cap: WaybackCapture): Promise<ArchivedPage> {
  const archiveUrl = `https://web.archive.org/web/${cap.timestamp}/${cap.original}`;
  const r = await http.request(`https://web.archive.org/web/${cap.timestamp}id_/${cap.original}`, { accept404: true });
  return parseArchivedHtml(r.status === 404 ? '' : r.body.slice(0, 400_000), cap, archiveUrl);
}
const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ');
// eslint-disable-next-line no-control-regex -- strip control characters from archived pages
const oneLine = (s: string | null | undefined, max: number) => (s ? decode(s).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || null : null);
export function parseArchivedHtml(html: string, cap: WaybackCapture, archiveUrl: string): ArchivedPage {
  const title = oneLine(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1], 200);
  const lang = oneLine(/<html[^>]*\blang=["']?([A-Za-z-]{2,10})/i.exec(html)?.[1], 10);
  const description = oneLine(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i.exec(html)?.[1] ?? /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i.exec(html)?.[1], 300);
  const githubRepos = [...new Set([...html.matchAll(/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})/g)].map((m) => `${m[1]}/${m[2]!.replace(/\.git$/, '')}`.toLowerCase()))].slice(0, 50);
  const text = oneLine(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '), 3000) ?? '';
  return { timestamp: cap.timestamp, url: cap.original, archiveUrl, title, lang, description, githubRepos, text };
}

// ---------------- Porkbun public price list (official, unauthenticated pricing endpoint) — reference only
export interface TldPrice { registration: string; renewal: string }
export async function porkbunPricing(http: HttpClient): Promise<Record<string, TldPrice>> {
  // documented as needing no API key; POST with an empty JSON body as the API expects
  const r = await http.request('https://api.porkbun.com/api/json/v3/pricing/get', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });
  const j = JSON.parse(r.body) as { status?: string; pricing?: Record<string, { registration?: string; renewal?: string }> };
  if (j.status !== 'SUCCESS' || !j.pricing) throw new Error('porkbun pricing: unexpected response');
  const out: Record<string, TldPrice> = {};
  for (const [tld, p] of Object.entries(j.pricing)) if (p.registration && p.renewal && /^[\d.]+$/.test(p.registration) && /^[\d.]+$/.test(p.renewal)) out[tld.toLowerCase()] = { registration: p.registration, renewal: p.renewal };
  return out;
}

// ---------------- FULL WEBSITE REBIRTH: archive coverage (restorability only; says nothing about rights)
export interface ArchiveCoverage { html: number; images: number; styles: number; scripts: number; other: number; capped: boolean; first: string | null; last: string | null }
/** Unique archived URLs of a site by MIME type (Wayback CDX, collapsed by URL key; one request, capped). */
export async function waybackCoverage(http: HttpClient, domain: string, limit = 5000): Promise<ArchiveCoverage> {
  const url = `https://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(domain)}&matchType=domain&output=json&fl=timestamp,mimetype&filter=statuscode:200&collapse=urlkey&limit=${limit}`;
  const r = await http.request(url, { accept404: true });
  return parseCoverage(r.status === 404 ? '[]' : r.body, limit);
}
export function parseCoverage(body: string, limit: number): ArchiveCoverage {
  const rows = (JSON.parse(body || '[]') as string[][]).slice(1);
  const c: ArchiveCoverage = { html: 0, images: 0, styles: 0, scripts: 0, other: 0, capped: rows.length >= limit, first: null, last: null };
  const ts: string[] = [];
  for (const [t, m = ''] of rows) {
    if (t && /^\d{14}$/.test(t)) ts.push(t);
    if (/html/.test(m)) c.html++;
    else if (/^image\//.test(m)) c.images++;
    else if (/css/.test(m)) c.styles++;
    else if (/javascript|ecmascript/.test(m)) c.scripts++;
    else c.other++;
  }
  ts.sort();
  const iso = (t?: string) => (t ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : null);
  c.first = iso(ts[0]);
  c.last = iso(ts.at(-1));
  return c;
}

/** Common Crawl URL index: number of captured pages of a domain in the latest crawl (capped, one request + collinfo). */
export async function commonCrawlPages(http: HttpClient, domain: string, limit = 1000): Promise<{ pages: number; indexes: string[]; capped: boolean }> {
  const info = await http.request('https://index.commoncrawl.org/collinfo.json');
  const latest = (JSON.parse(info.body) as Array<{ id: string; 'cdx-api': string }>)[0];
  if (!latest || !/^https:\/\/index\.commoncrawl\.org\//.test(latest['cdx-api'])) return { pages: 0, indexes: [], capped: false };
  const r = await http.request(`${latest['cdx-api']}?url=${encodeURIComponent(`*.${domain}`)}&output=json&fl=url&limit=${limit}`, { accept404: true });
  const pages = r.status === 404 ? 0 : r.body.split('\n').filter((l) => l.trim().startsWith('{')).length;
  return { pages, indexes: [latest.id], capped: pages >= limit };
}
