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
