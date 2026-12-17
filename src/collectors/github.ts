// GitHub collector (official REST API only). Search → candidate repos; enrich → license text, README signals,
// last commit/release, contributors, issue activity, repo layout, package + advisory lookup.
import { HttpClient } from './http.ts';
import { cleanExternalText } from '../core/sanitize.ts';

const API = 'https://api.github.com';

export interface GhSearchItem {
  id: number;
  full_name: string;
  html_url: string;
  description: string | null;
  owner: { login: string; type: string } | null;
  stargazers_count: number;
  forks_count: number;
  watchers_count: number;
  open_issues_count: number;
  language: string | null;
  topics?: string[];
  created_at: string;
  pushed_at: string;
  updated_at: string;
  archived: boolean;
  disabled: boolean;
  fork: boolean;
  homepage: string | null;
  size: number;
  default_branch: string;
  license: { spdx_id: string | null; key: string } | null;
}

export interface QuerySpec {
  id: string;
  label: string;
  q: string; // may contain {{months:N}} placeholders -> YYYY-MM-DD N months ago
  sort?: 'stars' | 'updated' | 'forks';
  pages?: number;
  purpose: 'oss_rebirth' | 'technology_scout' | 'site_rebirth';
}

export function expandQuery(q: string, now: Date): string {
  return q.replace(/\{\{months:(\d+)\}\}/g, (_, n: string) => {
    const d = new Date(now);
    d.setUTCMonth(d.getUTCMonth() - Number(n));
    return d.toISOString().slice(0, 10);
  }).replace(/\{\{days:(\d+)\}\}/g, (_, n: string) => new Date(now.getTime() - Number(n) * 86400_000).toISOString().slice(0, 10));
}

export function githubClient(opts: { token?: string; maxRequests?: number; fetchImpl?: typeof fetch; sleepImpl?: (ms: number) => Promise<void> } = {}): HttpClient {
  const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return new HttpClient({ headers, maxRequests: opts.maxRequests ?? 3000, minIntervalMs: 150, fetchImpl: opts.fetchImpl, sleepImpl: opts.sleepImpl });
}

/** Single repository (same shape as a search item). Used for dashboard deep-dive requests not found by today's search. */
export async function getRepo(http: HttpClient, fullName: string): Promise<GhSearchItem> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(fullName)) throw new Error(`bad repository name: ${fullName.slice(0, 80)}`);
  const { data } = await http.json<GhSearchItem>(`${API}/repos/${fullName}`);
  if (!data || typeof data.id !== 'number') throw new Error(`repository not found: ${fullName}`);
  return data;
}

export async function searchRepos(http: HttpClient, spec: QuerySpec, now: Date, perPage = 100): Promise<GhSearchItem[]> {
  const out: GhSearchItem[] = [];
  const q = expandQuery(spec.q, now);
  for (let page = 1; page <= (spec.pages ?? 1); page++) {
    const url = `${API}/search/repositories?q=${encodeURIComponent(q)}&sort=${spec.sort ?? 'stars'}&order=desc&per_page=${perPage}&page=${page}`;
    const { data } = await http.json<{ items: GhSearchItem[]; total_count: number }>(url);
    const items = data?.items ?? [];
    out.push(...items);
    if (items.length < perPage) break;
  }
  return out;
}

export class RestUnavailableError extends Error {}

export interface RepoEnrichment {
  mode?: 'api' | 'git';
  securityChecked?: boolean;
  licenseSpdx: string | null;
  licensePath: string | null;
  licenseText: string | null;
  extraLicenseFiles: string[];
  readmeText: string | null; // cleaned, truncated, untrusted
  readmeInjectionSuspected: boolean;
  lastCommitAt: string | null;
  lastReleaseAt: string | null;
  releaseCount: number | null; // 0 or >=1 (we request 1 item)
  contributors: number | null;
  recentIssueActivity: number | null;
  rootFiles: string[];
  hasTests: boolean;
  hasCi: boolean;
  npmPackage: string | null;
  pypiPackage: string | null;
  advisories: Array<{ ghsa_id: string; severity: string; summary: string; html_url: string; patched: boolean }>;
  packageDeprecated: boolean | null;
  packageDownloadsMonthly?: number | null;
  requests: number;
  errors: string[];
}

const b64 = (s: string) => Buffer.from(s, 'base64').toString('utf8');

function lastPageFromLink(link: string | null): number | null {
  if (!link) return null;
  const m = /[?&]page=(\d+)>;\s*rel="last"/.exec(link);
  return m ? Number(m[1]) : null;
}

export async function enrichRepo(http: HttpClient, fullName: string, now: Date): Promise<RepoEnrichment> {
  const before = http.requests;
  const errors: string[] = [];
  const base = `${API}/repos/${fullName}`;
  const safe = async <T>(label: string, f: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      errors.push(`${label}: ${String(e).slice(0, 160)}`);
      return fallback;
    }
  };

  const lic = await safe('license', async () => (await http.json<{ path: string; content: string; license: { spdx_id: string | null } }>(`${base}/license`, { accept404: true })).data, null);
  const readme = await safe('readme', async () => (await http.json<{ content: string }>(`${base}/readme`, { accept404: true })).data, null);
  const readmeClean = cleanExternalText(readme ? b64(readme.content) : null, 8000);
  const release = await safe('release', async () => (await http.json<Array<{ published_at: string | null; created_at: string }>>(`${base}/releases?per_page=1`, { accept404: true })).data, null);
  const commits = await safe('commits', async () => (await http.json<Array<{ commit: { committer: { date: string } | null; author: { date: string } | null } }>>(`${base}/commits?per_page=1`, { accept404: true })).data, null);
  const contributors = await safe(
    'contributors',
    async () => {
      const r = await http.request(`${base}/contributors?per_page=1&anon=1`, { accept404: true });
      if (r.status === 404 || !r.body.trim()) return null;
      return lastPageFromLink(r.headers.get('link')) ?? (JSON.parse(r.body) as unknown[]).length;
    },
    null,
  );
  const since = new Date(now.getTime() - 90 * 86400_000).toISOString();
  const issues = await safe('issues', async () => (await http.json<unknown[]>(`${base}/issues?state=all&since=${since}&per_page=100`, { accept404: true })).data, null);
  const root = await safe('contents', async () => (await http.json<Array<{ name: string; type: string; path: string }>>(`${base}/contents/`, { accept404: true })).data, null);
  const rootFiles = Array.isArray(root) ? root.map((f) => f.name) : [];
  const hasTests = rootFiles.some((n) => /^(tests?|spec|__tests__|test_.*|.*_test|e2e|testing)$/i.test(n)) || rootFiles.some((n) => /^(jest|vitest|karma|pytest|tox|phpunit|playwright)\b/i.test(n));
  let hasCi = rootFiles.some((n) => /^(\.travis\.yml|\.circleci|appveyor\.yml|\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile)$/i.test(n));
  if (rootFiles.includes('.github')) {
    const wf = await safe('workflows', async () => (await http.json<unknown[]>(`${base}/contents/.github/workflows`, { accept404: true })).data, null);
    if (Array.isArray(wf) && wf.length > 0) hasCi = true;
  }
  const extraLicenseFiles = rootFiles.filter((n) => /^(licen[cs]e|copying|notice)[-._]?/i.test(n) && n !== lic?.path);

  // package identity (read-only manifest lookup; content treated as data)
  let npmPackage: string | null = null;
  let pypiPackage: string | null = null;
  if (rootFiles.includes('package.json')) {
    const pj = await safe('package.json', async () => (await http.json<{ content: string }>(`${base}/contents/package.json`, { accept404: true })).data, null);
    try {
      const p = pj ? (JSON.parse(b64(pj.content)) as { name?: string; private?: boolean }) : null;
      if (p?.name && !p.private && /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(p.name)) npmPackage = p.name;
    } catch {
      /* not JSON */
    }
  } else if (rootFiles.includes('pyproject.toml')) {
    const pp = await safe('pyproject', async () => (await http.json<{ content: string }>(`${base}/contents/pyproject.toml`, { accept404: true })).data, null);
    const m = pp ? /^\s*name\s*=\s*["']([A-Za-z0-9._-]+)["']/m.exec(b64(pp.content)) : null;
    if (m?.[1]) pypiPackage = m[1];
  }

  let packageDeprecated: boolean | null = null;
  let packageDownloadsMonthly: number | null = null;
  const advisories: RepoEnrichment['advisories'] = [];
  const eco = npmPackage ? 'npm' : pypiPackage ? 'pip' : null;
  const pkg = npmPackage ?? pypiPackage;
  if (eco && pkg) {
    const adv = await safe(
      'advisories',
      async () => (await http.json<Array<{ ghsa_id: string; severity: string; summary: string; html_url: string; withdrawn_at: string | null; vulnerabilities: Array<{ package: { name: string }; first_patched_version: string | null }> }>>(`${API}/advisories?ecosystem=${eco}&affects=${encodeURIComponent(pkg)}&per_page=100`)).data,
      null,
    );
    for (const a of adv ?? []) {
      if (a.withdrawn_at) continue;
      const v = a.vulnerabilities.filter((x) => x.package.name.toLowerCase() === pkg.toLowerCase());
      advisories.push({ ghsa_id: a.ghsa_id, severity: a.severity, summary: cleanExternalText(a.summary, 300).text, html_url: a.html_url, patched: v.length > 0 && v.every((x) => !!x.first_patched_version) });
    }
    if (npmPackage) {
      const meta = await safe('npm', async () => (await http.json<{ 'dist-tags'?: { latest?: string }; versions?: Record<string, { deprecated?: string }> }>(`https://registry.npmjs.org/${npmPackage.replace('/', '%2F')}`, { accept404: true, headers: { accept: 'application/vnd.npm.install-v1+json' } })).data, null);
      const latest = meta?.['dist-tags']?.latest;
      if (meta && latest) packageDeprecated = !!meta.versions?.[latest]?.deprecated;
      // real usage, not attention: npm's official download counts (PyPI has no official equivalent -> stays null)
      const dl = await safe('npm-downloads', async () => (await http.json<{ downloads: number }>(`https://api.npmjs.org/downloads/point/last-month/${npmPackage.replace('/', '%2F')}`, { accept404: true })).data, null);
      if (dl && typeof dl.downloads === 'number') packageDownloadsMonthly = dl.downloads;
    }
  }

  if (!lic && !readme && !commits && errors.length >= 3) {
    throw new RestUnavailableError(`per-repo REST endpoints unavailable for ${fullName}: ${errors[0]}`);
  }
  const commitDate = commits?.[0]?.commit.committer?.date ?? commits?.[0]?.commit.author?.date ?? null;
  return {
    mode: 'api',
    securityChecked: !!(eco && pkg) && !errors.some((e) => e.startsWith('advisories')),
    licenseSpdx: lic?.license?.spdx_id ?? null,
    licensePath: lic?.path ?? null,
    licenseText: lic?.content ? b64(lic.content).slice(0, 60_000) : null,
    extraLicenseFiles,
    readmeText: readme ? readmeClean.text : null,
    readmeInjectionSuspected: readmeClean.injectionSuspected,
    lastCommitAt: commitDate,
    lastReleaseAt: release?.[0]?.published_at ?? release?.[0]?.created_at ?? null,
    releaseCount: release ? release.length : null,
    contributors,
    recentIssueActivity: issues ? issues.length : null,
    rootFiles,
    hasTests,
    hasCi,
    npmPackage,
    pypiPackage,
    advisories,
    packageDeprecated,
    packageDownloadsMonthly,
    requests: http.requests - before,
    errors,
  };
}
