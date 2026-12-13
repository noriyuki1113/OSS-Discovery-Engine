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

// ---------------- candidate digest: the top-scored assets, one annotation each (GitHub shows at most 10
// notices per step, so the workflow prints these in their own step). Scores/reasons come from the stored
// rule-based evaluation; nothing here is an LLM judgement.
export interface CandidateDigest {
  id: string;
  type: string;
  name: string;
  url: string | null;
  score: number;
  band: string;
  prevBand: string | null;
  isNew: boolean;
  evidence: string;
  gateStatus: string;
  openGates: string[];
  strengths: string[];
  unknowns: string[];
  tags: string[];
}

const RANKED_BANDS = ['top', 'focus', 'candidate', 'watch'];

export async function candidateDigest(db: Db, since: string, limit = 10): Promise<CandidateDigest[]> {
  const rows = await db.all<{ id: string; asset_type: string; name: string; url: string | null; tags: string | null; score: number; band: string; evidence_confidence: string; gate_status: string; hard_gates: string; breakdown: string; evaluated_at: string; eid: number }>(
    `SELECT a.id, a.asset_type, a.name, a.url, a.tags, e.score, e.band, e.evidence_confidence, e.gate_status, e.hard_gates, e.breakdown, e.evaluated_at, e.id eid
     FROM evaluations e JOIN assets a ON a.id=e.asset_id
     WHERE e.id IN (SELECT MAX(id) FROM evaluations GROUP BY asset_id) AND e.band IN (${RANKED_BANDS.map(() => '?').join(',')}) AND a.status <> 'REJECTED'
     ORDER BY e.score DESC, a.name LIMIT ?`,
    [...RANKED_BANDS, limit],
  );
  const out: CandidateDigest[] = [];
  for (const r of rows) {
    const prev = await db.get<{ band: string }>('SELECT band FROM evaluations WHERE asset_id=? AND id<? ORDER BY id DESC LIMIT 1', [r.id, r.eid]);
    const crit = (safeJson<{ criteria?: Array<{ label: string; points: number | null; max: number; reason: string }> }>(r.breakdown)?.criteria ?? []);
    const gates = safeJson<Array<{ gate: string; status: string; reason: string }>>(r.hard_gates) ?? [];
    const strengths = crit.filter((c) => c.points != null && c.max > 0 && c.points / c.max >= 0.7).sort((a, b) => b.max - a.max).slice(0, 3).map((c) => `${c.label} ${c.points}/${c.max}（${c.reason.slice(0, 60)}）`);
    const unknowns = crit.filter((c) => c.points == null).map((c) => c.label).slice(0, 4);
    const newlyRanked = r.evaluated_at >= since && (!prev || !RANKED_BANDS.includes(prev.band) || RANKED_BANDS.indexOf(prev.band) > RANKED_BANDS.indexOf(r.band));
    out.push({
      id: r.id, type: r.asset_type, name: r.name, url: r.url, score: r.score, band: r.band, prevBand: prev?.band ?? null, isNew: newlyRanked,
      evidence: r.evidence_confidence, gateStatus: r.gate_status, openGates: gates.filter((g) => g.status !== 'pass' && g.status !== 'n/a').map((g) => `${g.gate}:${g.status}`),
      strengths, unknowns, tags: (safeJson<string[]>(r.tags) ?? []).slice(0, 5),
    });
  }
  return out;
}

function safeJson<T>(s: string | null): T | null {
  try { return s ? (JSON.parse(s) as T) : null; } catch { return null; }
}

export function candidateAnnotations(c: CandidateDigest[]): string[] {
  if (!c.length) return ['::notice title=ATLAS candidates::候補帯（watch以上）の資産なし'];
  return c.map((x, i) => {
    const head = `${i + 1}. ${x.isNew ? '[NEW] ' : ''}${x.name} (${x.type}) ${x.score}点 ${x.band}${x.prevBand && x.prevBand !== x.band ? ` ←${x.prevBand}` : ''}`;
    const body = [
      head,
      `url: ${x.url ?? '-'}`,
      `証拠信頼度: ${x.evidence} / ゲート: ${x.gateStatus}${x.openGates.length ? ` (${x.openGates.join(', ')})` : ''}`,
      `強み: ${x.strengths.join(' / ') || '-'}`,
      `未確認: ${x.unknowns.join(', ') || 'なし'}`,
      `tags: ${x.tags.join(', ') || '-'}`,
      `id: ${x.id}`,
    ].join('\n');
    return `::notice title=ATLAS candidate ${i + 1}::${esc(body)}`;
  });
}

export function candidateMarkdown(c: CandidateDigest[]): string {
  return ['## 上位候補（ルール評価）', '', '| # | 名前 | 種別 | 点 | 帯 | 証拠 | ゲート | 未確認 |', '|---|---|---|---|---|---|---|---|',
    ...c.map((x, i) => `| ${i + 1} | ${x.isNew ? '🆕 ' : ''}${x.name.replace(/\|/g, '\\|')} | ${x.type} | ${x.score} | ${x.band} | ${x.evidence} | ${x.gateStatus} | ${x.unknowns.join(', ')} |`), ''].join('\n');
}

/** Facts for the morning push notification (local DB measurements + the D1 approval queue). */
export async function dailyFacts(db: Db, since: string, pendingApprovals: number): Promise<import('../core/notify.ts').DailyFacts> {
  const killed = (await db.get<{ value: string }>("SELECT value FROM settings WHERE key='kill_switch'"))?.value === 'on';
  const digest = await candidateDigest(db, since, 1000);
  const s = await runSummary(db, since, '');
  const done = (await db.get<{ n: number }>("SELECT COUNT(*) n FROM jobs WHERE name LIKE 'deep_dive:%' AND status='ok' AND finished_at >= ?", [since]))?.n ?? 0;
  return {
    ranked: digest.length,
    candidates: digest.filter((d) => ['top', 'focus', 'candidate'].includes(d.band)).length,
    newlyRanked: digest.filter((d) => d.isNew).length,
    topName: digest[0]?.name ?? null,
    topScore: digest[0]?.score ?? null,
    pendingApprovals,
    failedSources: [...new Set(s.sourceRuns.filter((r) => r.status === 'failed').map((r) => r.source_id))],
    deepDivesDone: done,
    domainAlerts: await domainAlerts(db, since),
    killed,
  };
}

/** availability changes recorded by DOMAIN REBIRTH since a time, into a state worth acting on (from history rows) */
export async function domainAlerts(db: Db, since: string): Promise<Array<{ domain: string; to: string }>> {
  const watch = ['取得可能の可能性', '削除待ち', '請戻し期間', '期限切れ（猶予期間）', '期限間近'];
  const rows = await db.all<{ name: string; to_state: string; from_state: string | null }>(
    `SELECT a.name, json_extract(s.raw_json,'$.to') AS to_state, json_extract(s.raw_json,'$.from') AS from_state FROM asset_snapshots s JOIN assets a ON a.id=s.asset_id
     WHERE s.source_id='history' AND json_extract(s.raw_json,'$.kind')='availability' AND s.captured_at >= ? ORDER BY s.id`,
    [since],
  );
  // a change between known states into the watch-list, or a newly found domain that is already obtainable
  const firstCheck = (r: { from_state: string | null }) => !r.from_state || r.from_state === '未確認';
  return rows
    .filter((r) => (firstCheck(r) ? ['取得可能の可能性', '削除待ち'].includes(r.to_state) : watch.includes(r.to_state)))
    .map((r) => ({ domain: r.name, to: r.to_state }));
}
