// Fallback enrichment via anonymous git (blob-less, no checkout) + Search API.
// Used when per-repo REST endpoints are unavailable (e.g. sandboxed egress proxies). Safety:
//  - repo name validated, git invoked with execFile (no shell), no checkout (no working tree, no hooks run),
//    protocol.file disabled, terminal prompts disabled; blobs are read as DATA only and never executed.
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { HttpClient } from './http.ts';
import type { RepoEnrichment } from './github.ts';
import { cleanExternalText } from '../core/sanitize.ts';

const run = promisify(execFile);
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', GIT_LFS_SKIP_SMUDGE: '1' };

async function git(cwd: string, args: string[], timeout = 60_000): Promise<string> {
  const { stdout } = await run('git', ['-c', 'protocol.file.allow=never', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: GIT_ENV, timeout, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

export async function enrichRepoViaGit(http: HttpClient, fullName: string, now: Date, opts: { issueSearch?: boolean } = {}): Promise<RepoEnrichment> {
  if (!REPO_RE.test(fullName) || fullName.includes('..')) throw new Error(`invalid repo name ${fullName}`);
  const before = http.requests;
  const errors: string[] = [];
  const dir = mkdtempSync(join(tmpdir(), 'atlas-git-'));
  try {
    await git(dir, ['clone', '--quiet', '--depth', '1', '--filter=blob:none', '--no-checkout', '--single-branch', `https://github.com/${fullName}.git`, 'r'], 120_000);
    const repo = join(dir, 'r');
    const lastCommitAt = (await git(repo, ['log', '-1', '--format=%cI'])).trim() || null;
    const rootFiles = (await git(repo, ['ls-tree', '--name-only', 'HEAD'])).split('\n').filter(Boolean);
    const show = async (path: string, max: number): Promise<string | null> => {
      try {
        return (await git(repo, ['show', `HEAD:${path}`])).slice(0, max);
      } catch (e) {
        errors.push(`git show ${path}: ${String(e).slice(0, 100)}`);
        return null;
      }
    };
    const licenseFiles = rootFiles.filter((n) => /^(licen[cs]e|copying|unlicense)(\.(md|txt|rst))?$/i.test(n));
    const licensePath = licenseFiles[0] ?? null;
    const licenseText = licensePath ? await show(licensePath, 60_000) : null;
    const extraLicenseFiles = rootFiles.filter((n) => /^(licen[cs]e|copying|notice)[-._]/i.test(n) && n !== licensePath);
    if (rootFiles.includes('ee')) extraLicenseFiles.push('ee/');
    const readmeName = rootFiles.find((n) => /^readme(\.(md|markdown|rst|txt|adoc))?$/i.test(n));
    const readmeRaw = readmeName ? await show(readmeName, 20_000) : null;
    const readme = cleanExternalText(readmeRaw, 8000);
    const hasTests = rootFiles.some((n) => /^(tests?|spec|__tests__|e2e|testing)$/i.test(n)) || rootFiles.some((n) => /^(jest|vitest|karma|pytest|tox|phpunit|playwright)\b/i.test(n));
    let hasCi = rootFiles.some((n) => /^(\.travis\.yml|\.circleci|appveyor\.yml|\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile)$/i.test(n));
    if (rootFiles.includes('.github')) {
      const wf = await git(repo, ['ls-tree', '--name-only', 'HEAD', '.github/workflows/']).catch(() => '');
      hasCi = hasCi || wf.trim().length > 0;
    }

    let npmPackage: string | null = null;
    let pypiPackage: string | null = null;
    if (rootFiles.includes('package.json')) {
      try {
        const p = JSON.parse((await show('package.json', 200_000)) ?? '{}') as { name?: string; private?: boolean };
        if (p.name && !p.private && /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(p.name)) npmPackage = p.name;
      } catch {
        /* not JSON */
      }
    } else if (rootFiles.includes('pyproject.toml')) {
      const m = /^\s*name\s*=\s*["']([A-Za-z0-9._-]+)["']/m.exec((await show('pyproject.toml', 50_000)) ?? '');
      if (m?.[1]) pypiPackage = m[1];
    }

    let packageDeprecated: boolean | null = null;
    if (npmPackage) {
      try {
        const meta = (await http.json<{ 'dist-tags'?: { latest?: string }; versions?: Record<string, { deprecated?: string }> }>(`https://registry.npmjs.org/${npmPackage.replace('/', '%2F')}`, { accept404: true, headers: { accept: 'application/vnd.npm.install-v1+json' } })).data;
        const latest = meta?.['dist-tags']?.latest;
        if (meta && latest) packageDeprecated = !!meta.versions?.[latest]?.deprecated;
      } catch (e) {
        errors.push(`npm: ${String(e).slice(0, 100)}`);
      }
    }

    // current demand: issues updated in last 90 days (Search API; 30 req/min — HttpClient spacing handles it)
    let recentIssueActivity: number | null = null;
    if (opts.issueSearch !== false) {
      try {
        const since = new Date(now.getTime() - 90 * 86400_000).toISOString().slice(0, 10);
        const r = await http.json<{ total_count: number }>(`https://api.github.com/search/issues?q=${encodeURIComponent(`repo:${fullName} is:issue updated:>${since}`)}&per_page=1`);
        recentIssueActivity = r.data ? Math.min(100, r.data.total_count) : null;
      } catch (e) {
        errors.push(`issue search: ${String(e).slice(0, 100)}`);
      }
    }

    return {
      mode: 'git',
      securityChecked: false,
      licenseSpdx: null, // SPDX id comes from the search payload; text-based checks run on licenseText
      licensePath,
      licenseText,
      extraLicenseFiles,
      readmeText: readmeRaw ? readme.text : null,
      readmeInjectionSuspected: readme.injectionSuspected,
      lastCommitAt,
      lastReleaseAt: null,
      releaseCount: null,
      contributors: null,
      recentIssueActivity,
      rootFiles,
      hasTests,
      hasCi,
      npmPackage,
      pypiPackage,
      advisories: [],
      packageDeprecated,
      requests: http.requests - before,
      errors: ['mode=git: releases/contributors/advisories unavailable (未確認)', ...errors],
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
