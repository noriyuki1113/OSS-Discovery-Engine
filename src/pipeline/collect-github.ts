import type { Db } from '../db/db.ts';
import { addEvidence, addSnapshot, finishSourceRun, startSourceRun, upsertAsset, upsertRow } from '../db/store.ts';
import { enrichRepoViaGit } from '../collectors/github-git.ts';
import { enrichRepo, getRepo, githubClient, searchRepos, RestUnavailableError, type GhSearchItem, type QuerySpec, type RepoEnrichment } from '../collectors/github.ts';
import { readmeSiteUrls } from '../core/domain-rebirth.ts';
import { classifyRepository, readmeSignalsFrom, SIGNALS_VERSION } from '../core/oss-classify.ts';
import { judgeLicense } from '../core/license.ts';
import { cleanExternalText } from '../core/sanitize.ts';
import { nowIso, sha256Hex } from '../core/util.ts';
import { assertNotKilled, recordCost } from '../core/jobs.ts';
import type { HttpClient } from '../collectors/http.ts';
import { pendingDeepDives, tagsToPurposesQueries } from './deep-dive.ts';

export interface GithubCollectConfig {
  queries: QuerySpec[];
  enrich: { maxRepos: number; minStars: number; refreshDays?: number };
}

export interface CollectResult {
  searched: number;
  unique: number;
  newAssets: number;
  enriched: number;
  requests: number;
  errors: string[];
  byQuery: Record<string, number>;
  /** repositories whose enrichment is still fresh (kept, not re-fetched) */
  skippedFresh?: number;
  /** dashboard deep-dive requests given enrichment priority this run */
  deepDives?: number;
}

/** priority for enrichment: rebirth first, then demand per attention (open issues vs stars) — fame must not take the daily slots */
function enrichOrder(items: Array<GhSearchItem & { purposes: Set<string> }>): typeof items {
  return [...items].sort((a, b) => {
    const pa = a.purposes.has('oss_rebirth') ? 1 : 0;
    const pb = b.purposes.has('oss_rebirth') ? 1 : 0;
    const asym = (x: GhSearchItem) => x.open_issues_count / Math.log10(Math.max(10, x.stargazers_count));
    return pb - pa || asym(b) - asym(a);
  });
}

export async function collectGithub(db: Db, cfg: GithubCollectConfig, opts: { http?: HttpClient; now?: Date; token?: string; log?: (m: string) => void; mode?: 'api' | 'git' } = {}): Promise<CollectResult> {
  const now = opts.now ?? new Date();
  const log = opts.log ?? (() => {});
  const http = opts.http ?? githubClient({ token: opts.token });
  const runId = await startSourceRun(db, 'github-api');
  const res: CollectResult & { mode?: string } = { searched: 0, unique: 0, newAssets: 0, enriched: 0, requests: 0, errors: [], byQuery: {} };
  const byId = new Map<number, GhSearchItem & { purposes: Set<string>; queries: Set<string> }>();

  try {
    for (const q of cfg.queries) {
      await assertNotKilled(db);
      try {
        const items = await searchRepos(http, q, now);
        res.byQuery[q.id] = items.length;
        res.searched += items.length;
        for (const it of items) {
          const cur = byId.get(it.id) ?? { ...it, purposes: new Set<string>(), queries: new Set<string>() };
          cur.purposes.add(q.purpose);
          cur.queries.add(q.id);
          byId.set(it.id, cur);
        }
        log(`search ${q.id}: ${items.length}`);
      } catch (e) {
        res.errors.push(`search ${q.id}: ${String(e).slice(0, 200)}`);
      }
    }
    if (byId.size === 0 && res.errors.length > 0) throw new Error(`all GitHub searches failed: ${res.errors[0]}`);

    // Dashboard deep-dive requests: always enriched this run (ahead of the rotation), fetched directly when today's
    // search did not return them. Existing purpose/query tags are kept.
    const priority = new Set<number>();
    for (const d of await pendingDeepDives(db, ['repository'])) {
      const gid = Number((await db.get<{ github_id: number }>('SELECT github_id FROM repositories WHERE asset_id=?', [d.assetId]))?.github_id);
      try {
        if (!byId.has(gid)) {
          const it = await getRepo(http, d.name);
          const pq = tagsToPurposesQueries(d.tags);
          byId.set(it.id, { ...it, purposes: new Set(pq.purposes), queries: new Set(pq.queries) });
          priority.add(it.id);
        } else priority.add(gid);
      } catch (e) {
        res.errors.push(`deep dive ${d.name}: ${String(e).slice(0, 200)}`);
      }
    }
    res.deepDives = priority.size;
    res.unique = byId.size;

    // Daily rotation: never-enriched first, then the stalest; skip repos enriched within refreshDays.
    const refreshMs = (cfg.enrich.refreshDays ?? 7) * 86_400_000;
    const stored = await db.all<{ github_id: number; enriched_at: string | null; successor: string | null }>('SELECT github_id, enriched_at, successor FROM repositories');
    const last = new Map(stored.map((r) => [r.github_id, r.enriched_at]));
    const stale = new Set(stored.filter((r) => staleSignals(r.successor)).map((r) => r.github_id));
    const due = enrichOrder([...byId.values()])
      .filter((r) => stale.has(r.id) || r.stargazers_count >= cfg.enrich.minStars)
      .filter((r) => { const t = last.get(r.id); return stale.has(r.id) || !t || now.getTime() - Date.parse(t) >= refreshMs; });
    // never-enriched first, then README signals from older rules, then the stalest
    const rank = (id: number) => (!last.get(id) ? 0 : stale.has(id) ? 1 : 2);
    due.sort((a, b) => rank(a.id) - rank(b.id) || String(last.get(a.id) ?? '').localeCompare(String(last.get(b.id) ?? '')));
    const toEnrich = new Set([...priority, ...due.filter((r) => !priority.has(r.id)).slice(0, Math.max(0, cfg.enrich.maxRepos - priority.size)).map((r) => r.id)]);
    res.skippedFresh = [...byId.values()].filter((r) => { const t = last.get(r.id); return !stale.has(r.id) && !!t && now.getTime() - Date.parse(t) < refreshMs; }).length;
    let mode: 'api' | 'git' = opts.mode ?? 'api';

    for (const item of byId.values()) {
      await assertNotKilled(db);
      let enr: RepoEnrichment | null = null;
      if (toEnrich.has(item.id)) {
        try {
          if (mode === 'api') {
            try {
              enr = await enrichRepo(http, item.full_name, now);
            } catch (e) {
              if (!(e instanceof RestUnavailableError)) throw e;
              mode = 'git';
              log(`REST per-repo endpoints unavailable -> switching to git enrichment (${String(e).slice(0, 120)})`);
            }
          }
          if (mode === 'git') enr = await enrichRepoViaGit(http, item.full_name, now);
          res.enriched++;
          const errs = enr?.errors.filter((e) => !e.startsWith('mode=')) ?? [];
          if (errs.length) res.errors.push(...errs.map((e) => `${item.full_name} ${e}`));
        } catch (e) {
          enr = null;
          res.errors.push(`enrich ${item.full_name}: ${String(e).slice(0, 200)}`);
        }
      }
      const isNew = await saveRepo(db, item, enr, now, [...item.purposes], [...item.queries]);
      if (isNew) res.newAssets++;
    }
    res.requests = http.requests;
    res.mode = mode;
    await recordCost(db, 'github-api', 'requests', http.requests, 0);
    await finishSourceRun(db, runId, { status: res.errors.length ? 'partial' : 'ok', requests: http.requests, fetched: res.unique, fresh: res.newAssets, error: res.errors.slice(0, 5).join(' | ') || null });
  } catch (e) {
    res.requests = http.requests;
    await finishSourceRun(db, runId, { status: 'failed', requests: http.requests, fetched: res.unique, fresh: res.newAssets, error: String(e).slice(0, 500) });
    throw e;
  }
  return res;
}

interface PrevRow {
  asset_id: string;
  enrich_level: string | null; enrich_mode: string | null; enriched_at: string | null; security_checked: number;
  last_commit_at: string | null; last_release_at: string | null; recent_issue_activity: number | null; contributors: number | null;
  license_spdx: string | null; package_usage: string | null; maintainer_wanted: number; deprecation_notice: string | null; successor: string | null;
  prev_license_text: string | null;
}

/** A successor stored by older README rules is not trusted (e.g. "use cases" read as a successor): drop it until re-fetched. */
export function keptSuccessor(json: string | null): { name: string; url: string | null } | null {
  if (!json) return null;
  const v = JSON.parse(json) as { name: string; url: string | null; v?: number };
  return v.v === SIGNALS_VERSION ? { name: v.name, url: v.url } : null;
}

/** Stored successor written by older rules: re-fetch the README regardless of refreshDays. */
export const staleSignals = (json: string | null): boolean => !!json && keptSuccessor(json) === null;

export async function saveRepo(db: Db, it: GhSearchItem, enr: RepoEnrichment | null, now: Date, purposes: string[], queries: string[]): Promise<boolean> {
  const at = nowIso(now);
  const desc = cleanExternalText(it.description ?? '', 500);
  // Not enriched today: keep the earlier measurements instead of overwriting them with nulls.
  const prev = enr ? null : await db.get<PrevRow>('SELECT r.*, (SELECT license_text FROM license_records l WHERE l.asset_id=r.asset_id ORDER BY l.checked_at DESC LIMIT 1) AS prev_license_text FROM repositories r WHERE r.github_id=?', [it.id]);
  const kept = prev?.enrich_level === 'enriched' ? prev : null;
  const signals = enr
    ? readmeSignalsFrom(enr.readmeText, it.description)
    : kept
      ? { ...readmeSignalsFrom(null, it.description), maintainerWanted: !!kept.maintainer_wanted, deprecated: !!kept.deprecation_notice, successor: keptSuccessor(kept.successor) }
      : readmeSignalsFrom(null, it.description);
  const lic = judgeLicense({ spdx: enr?.licenseSpdx ?? kept?.license_spdx ?? it.license?.spdx_id ?? null, text: enr?.licenseText ?? kept?.prev_license_text ?? null, extraLicenseFiles: enr?.extraLicenseFiles });
  const severe = enr
    ? enr.advisories.filter((a) => ['critical', 'high'].includes(a.severity) && !a.patched).length
    : kept?.security_checked
      ? ((await db.get<{ n: number }>("SELECT COUNT(*) n FROM security_findings WHERE asset_id=? AND fixed=0 AND severity IN ('critical','high')", [prev!.asset_id]))?.n ?? 0)
      : undefined;
  const cls = classifyRepository(
    {
      archived: it.archived,
      pushedAt: it.pushed_at,
      lastCommitAt: enr?.lastCommitAt ?? kept?.last_commit_at ?? null,
      lastReleaseAt: enr?.lastReleaseAt ?? kept?.last_release_at ?? null,
      stars: it.stargazers_count,
      openIssues: it.open_issues_count,
      recentIssueActivity: enr?.recentIssueActivity ?? kept?.recent_issue_activity ?? null,
      description: it.description,
      readmeSignals: signals,
      licenseCategory: lic.category,
      openSevereAdvisories: severe,
    },
    now,
  );

  const { id, isNew } = await upsertAsset(db, {
    type: 'repository',
    canonicalKey: `github:${it.id}`,
    name: it.full_name,
    url: it.html_url,
    owner: it.owner?.login ?? null,
    currentState: cls.primary,
    summary: desc.text || null,
    // query ids are prefixed: they say which search found the repo, not what the repo is
    tags: [...purposes, ...queries.map((q) => `q:${q}`), ...(it.topics ?? []).slice(0, 10)],
  }, at);

  // search payload and enrichment are stored separately so an unchanged repository is not re-snapshotted
  await addSnapshot(db, id, 'github-api', { search: it }, at);
  if (enr) await addSnapshot(db, id, 'github-api', { enrichment: { ...enr, readmeText: undefined, licenseText: undefined } }, at);

  await upsertRow(db, 'repositories', 'asset_id', {
    asset_id: id,
    github_id: it.id,
    full_name: it.full_name,
    html_url: it.html_url,
    owner_login: it.owner?.login ?? null,
    owner_type: it.owner?.type ?? null,
    description: desc.text || null,
    stars: it.stargazers_count,
    forks: it.forks_count,
    watchers: it.watchers_count,
    open_issues: it.open_issues_count,
    contributors: enr?.contributors ?? kept?.contributors ?? null,
    language: it.language,
    topics: JSON.stringify(it.topics ?? []),
    created_at: it.created_at,
    pushed_at: it.pushed_at,
    last_commit_at: enr?.lastCommitAt ?? kept?.last_commit_at ?? null,
    last_release_at: enr?.lastReleaseAt ?? kept?.last_release_at ?? null,
    archived: it.archived ? 1 : 0,
    disabled: it.disabled ? 1 : 0,
    is_fork: it.fork ? 1 : 0,
    homepage: it.homepage && /^https?:\/\//.test(it.homepage) ? it.homepage : null,
    license_spdx: enr?.licenseSpdx ?? kept?.license_spdx ?? it.license?.spdx_id ?? null,
    oss_class: cls.primary,
    oss_flags: JSON.stringify(cls.flags),
    successor: signals.successor ? JSON.stringify({ ...signals.successor, evidence: 'README/description', v: SIGNALS_VERSION }) : null,
    maintainer_wanted: signals.maintainerWanted ? 1 : 0,
    deprecation_notice: signals.deprecated ? 'README/descriptionに非推奨・終了の記載' : null,
    package_usage: enr && (enr.npmPackage || enr.pypiPackage) ? JSON.stringify({ registry: enr.npmPackage ? 'npm' : 'pypi', name: enr.npmPackage ?? enr.pypiPackage, deprecated: enr.packageDeprecated, downloads_monthly: enr.packageDownloadsMonthly ?? null }) : (kept?.package_usage ?? null),
    recent_issue_activity: enr?.recentIssueActivity ?? kept?.recent_issue_activity ?? null,
    enrich_level: enr || kept ? 'enriched' : 'search',
    enrich_mode: enr?.mode ?? kept?.enrich_mode ?? null,
    security_checked: enr ? (enr.securityChecked ? 1 : 0) : (kept?.security_checked ?? 0),
    enriched_at: enr ? at : (kept?.enriched_at ?? null),
  });

  // official site URLs written in the README (for DOMAIN REBIRTH discovery); the README itself is not stored
  if (enr?.readmeText) for (const u of readmeSiteUrls(enr.readmeText)) await db.run('INSERT OR IGNORE INTO repo_site_urls(asset_id, url, source, found_at) VALUES (?,?,?,?)', [id, u, 'readme', at]);

  // ---- evidence (measured from GitHub API => high confidence)
  const api = `https://api.github.com/repos/${it.full_name}`;
  await addEvidence(db, id, { evidence_type: 'star_history', period: 'past', claim: '累積スター数（過去の人気）', value: String(it.stargazers_count), url: it.html_url, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
  await addEvidence(db, id, { evidence_type: 'repo_metadata', period: 'current', claim: '最終push日時', value: it.pushed_at, url: api, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
  if (it.archived) await addEvidence(db, id, { evidence_type: 'repo_metadata', period: 'current', claim: 'アーカイブ済み', value: 'true', url: it.html_url, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
  if (enr) {
    if (enr.lastReleaseAt) await addEvidence(db, id, { evidence_type: 'release', period: 'past', claim: '最新リリース日', value: enr.lastReleaseAt, url: `${it.html_url}/releases`, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
    if (enr.recentIssueActivity !== null)
      await addEvidence(db, id, { evidence_type: 'community', period: 'current', claim: '直近90日に更新されたIssue/PR数（上限100）', value: String(enr.recentIssueActivity), url: `${it.html_url}/issues`, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
    if (enr.contributors !== null) await addEvidence(db, id, { evidence_type: 'repo_metadata', period: 'past', claim: 'コントリビューター数', value: String(enr.contributors), url: `${it.html_url}/graphs/contributors`, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
    if (signals.maintainerWanted || signals.deprecated || signals.successor)
      await addEvidence(db, id, { evidence_type: 'shutdown_notice', period: 'current', claim: [signals.maintainerWanted && 'メンテナー募集/停止の記載', signals.deprecated && '非推奨/終了の記載', signals.successor && `後継: ${signals.successor.name}`].filter(Boolean).join(' / '), value: null, url: `${it.html_url}#readme`, retrieved_at: at, confidence: 'medium', claim_type: 'measured' });
    if (enr.licenseText) {
      const hash = await sha256Hex(enr.licenseText);
      await db.run(
        `INSERT INTO license_records(asset_id,detected_spdx,license_category,commercial_use,scope_note,license_path,license_text_sha256,license_text,extra_license_files,checked_at)
         VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(asset_id,license_text_sha256) DO UPDATE SET checked_at=excluded.checked_at, license_category=excluded.license_category`,
        [id, enr.licenseSpdx ?? it.license?.spdx_id ?? null, lic.category, lic.commercialUse, [lic.scopeNote, ...lic.notes].join('\n'), enr.licensePath, hash, enr.licenseText, JSON.stringify(enr.extraLicenseFiles), at],
      );
      await addEvidence(db, id, { evidence_type: 'license_text', period: 'current', claim: `LICENSE全文取得（${enr.licenseSpdx ?? it.license?.spdx_id ?? 'SPDX未検出'}）`, value: lic.category, url: `${it.html_url}/blob/HEAD/${enr.licensePath ?? 'LICENSE'}`, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
    } else {
      await db.run(
        `INSERT INTO license_records(asset_id,detected_spdx,license_category,commercial_use,scope_note,license_path,license_text_sha256,license_text,extra_license_files,checked_at)
         VALUES (?,?,?,?,?,NULL,'none',NULL,?,?) ON CONFLICT(asset_id,license_text_sha256) DO UPDATE SET checked_at=excluded.checked_at`,
        [id, enr.licenseSpdx ?? it.license?.spdx_id ?? null, lic.category, lic.commercialUse, [lic.scopeNote, ...lic.notes].join('\n'), JSON.stringify(enr.extraLicenseFiles), at],
      );
    }
    for (const a of enr.advisories) {
      await db.run('INSERT OR IGNORE INTO security_findings(asset_id,source,advisory_id,severity,summary,url,fixed,found_at) VALUES (?,?,?,?,?,?,?,?)', [id, 'github-advisory', a.ghsa_id, a.severity, a.summary, a.html_url, a.patched ? 1 : 0, at]);
    }
  }
  return isNew;
}
