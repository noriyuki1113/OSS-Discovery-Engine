import { readFileSync } from 'node:fs';
import type { Db } from '../db/db.ts';
import { upsertRow } from '../db/store.ts';
import { nowIso } from '../core/util.ts';

const CONFIG = new URL('../../config/', import.meta.url).pathname;
const readJson = <T>(f: string): T => JSON.parse(readFileSync(CONFIG + f, 'utf8')) as T;

interface SourceCfg { id: string; name: string; kind: string; base_url: string; terms_url: string | null; api_available: string; auth: string; pricing: string | null; rate_limit: string | null; commercial_terms: string | null; storage_terms: string | null; fields: string[]; access_mode: string; notes: string | null }
interface ProjectCfg { id: string; name: string; url: string | null; repo: string | null; priority: number; keywords: string[]; verified: string }

/** Idempotent: loads Source Registry + portfolio + default settings. Never overwrites owner-changed settings. */
export async function bootstrap(db: Db): Promise<{ sources: number; projects: number }> {
  const { sources } = readJson<{ sources: SourceCfg[] }>('sources.json');
  for (const s of sources) {
    const existing = await db.get<{ status: string; last_checked_at: string | null; last_error: string | null }>('SELECT status, last_checked_at, last_error FROM sources WHERE id=?', [s.id]);
    await upsertRow(db, 'sources', 'id', { ...s, fields: JSON.stringify(s.fields), status: existing?.status ?? 'unknown', last_checked_at: existing?.last_checked_at ?? null, last_error: existing?.last_error ?? null });
  }
  const { projects } = readJson<{ projects: ProjectCfg[] }>('portfolio.json');
  for (const p of projects) {
    await upsertRow(db, 'portfolio_projects', 'id', { id: p.id, name: p.name, url: p.url, repo: p.repo, priority: p.priority, keywords: JSON.stringify(p.keywords), verified: p.verified, status: 'active', notes: null });
  }
  const defaults: Record<string, string> = { kill_switch: 'off', budget_usd_month: '0', github_max_requests_per_run: '3000', schedule_profile: 'default' };
  for (const [k, v] of Object.entries(defaults)) await db.run('INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES (?,?,?)', [k, v, nowIso()]);
  return { sources: sources.length, projects: projects.length };
}

export function loadGithubConfig() {
  return readJson<{ queries: Array<{ id: string; label: string; q: string; sort?: 'stars' | 'updated' | 'forks'; pages?: number; purpose: 'oss_rebirth' | 'technology_scout' | 'site_rebirth' }>; enrich: { maxRepos: number; minStars: number } }>('github-queries.json');
}
