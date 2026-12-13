// Run summary for the daily workflow: printed as GitHub annotations (readable through the check-runs API,
// so the result of a scheduled run can be confirmed without downloading artifacts) and as step-summary markdown.
// Reports measured counts from the DB only.
import type { Db } from '../db/db.ts';

export interface RunSummary {
  dbSource: string;
  assets: Record<string, number>;
  repos: { total: number; enriched: number; enrichedSince: number };
  sourceRuns: Array<{ source_id: string; status: string; requests: number; items_fetched: number; error: string | null }>;
  bands: Record<string, number>;
  verified: { webArchive: number; domainRegistration: number };
}

export async function runSummary(db: Db, since: string, dbSource: string): Promise<RunSummary> {
  const assets = Object.fromEntries((await db.all<{ asset_type: string; n: number }>('SELECT asset_type, COUNT(*) n FROM assets GROUP BY asset_type ORDER BY asset_type')).map((r) => [r.asset_type, r.n]));
  const r = await db.get<{ total: number; enriched: number; recent: number }>(
    "SELECT COUNT(*) total, SUM(enrich_level='enriched') enriched, SUM(enriched_at >= ?) recent FROM repositories",
    [since],
  );
  const sourceRuns = await db.all<RunSummary['sourceRuns'][number]>(
    'SELECT source_id, status, requests, items_fetched, error FROM source_runs WHERE started_at >= ? ORDER BY id',
    [since],
  );
  const bands = Object.fromEntries(
    (await db.all<{ band: string; n: number }>('SELECT band, COUNT(*) n FROM evaluations WHERE id IN (SELECT MAX(id) FROM evaluations GROUP BY asset_id) GROUP BY band')).map((b) => [b.band, b.n]),
  );
  const ev = await db.get<{ wa: number; dr: number }>(
    "SELECT COUNT(DISTINCT CASE WHEN evidence_type='web_archive' THEN asset_id END) wa, COUNT(DISTINCT CASE WHEN evidence_type='domain_registration' THEN asset_id END) dr FROM historical_evidence",
  );
  return {
    dbSource,
    assets,
    repos: { total: r?.total ?? 0, enriched: r?.enriched ?? 0, enrichedSince: r?.recent ?? 0 },
    sourceRuns,
    bands,
    verified: { webArchive: ev?.wa ?? 0, domainRegistration: ev?.dr ?? 0 },
  };
}

const esc = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

export function summaryAnnotations(s: RunSummary): string[] {
  const kv = (o: Record<string, number>) => Object.entries(o).map(([k, v]) => `${k}=${v}`).join(' ');
  const runs = s.sourceRuns.map((r) => `${r.source_id}:${r.status}(${r.items_fetched})`).join(' ');
  const lines = [
    `::notice title=ATLAS db::source=${esc(s.dbSource)}`,
    `::notice title=ATLAS assets::${kv(s.assets)}`,
    `::notice title=ATLAS repos::total=${s.repos.total} enriched=${s.repos.enriched} enriched_this_run=${s.repos.enrichedSince}`,
    `::notice title=ATLAS bands::${kv(s.bands)}`,
    `::notice title=ATLAS verification::web_archive_assets=${s.verified.webArchive} domain_registration_assets=${s.verified.domainRegistration}`,
    `::notice title=ATLAS source runs::${esc(runs || 'none')}`,
  ];
  for (const r of s.sourceRuns.filter((x) => x.status !== 'ok')) lines.push(`::warning title=ATLAS ${r.source_id} ${r.status}::${esc((r.error ?? '').slice(0, 300))}`);
  return lines;
}

export function summaryMarkdown(s: RunSummary): string {
  const rows = s.sourceRuns.map((r) => `| ${r.source_id} | ${r.status} | ${r.requests} | ${r.items_fetched} | ${(r.error ?? '').slice(0, 120).replace(/\|/g, '\\|')} |`);
  return [
    '## ATLAS daily run',
    `- DB source: \`${s.dbSource}\``,
    `- Assets: ${Object.entries(s.assets).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `- Repositories: ${s.repos.total} (enriched ${s.repos.enriched}; this run ${s.repos.enrichedSince})`,
    `- Bands: ${Object.entries(s.bands).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `- Existence verification: Wayback ${s.verified.webArchive} assets, RDAP ${s.verified.domainRegistration} assets`,
    '',
    '| source | status | requests | items | error |',
    '|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}
