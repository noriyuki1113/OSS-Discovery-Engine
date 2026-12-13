// Automation status for the dashboard: when the daily pipeline last ran / runs next, per-source health, the deep-dive
// queue, and an optional "run now" that dispatches the owner's own GitHub Actions workflow. The dispatch needs a
// Worker secret GITHUB_DISPATCH_TOKEN (fine-grained, this repository only, Actions: read/write); without it the
// button is hidden. Dispatching runs the same pipeline as the schedule (kill switch, budgets and gates still apply).
import type { Db } from '../db/db.ts';
import { appendAudit } from '../core/audit.ts';
import { nowIso } from '../core/util.ts';

export interface AutomationEnv {
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPO?: string;
  fetchImpl?: typeof fetch;
}

export const DEFAULT_REPO = 'noriyuki1113/OSS-Discovery-Engine';
export const WORKFLOW = 'atlas-daily.yml';
/** schedule of .github/workflows/atlas-daily.yml (cron '5 21 * * *' UTC = 06:05 JST) */
export const DAILY_UTC = { hour: 21, minute: 5 };
export const STALE_HOURS = 26;
export const DISPATCH_COOLDOWN_MIN = 30;

const repoOf = (env: AutomationEnv) => (env.GITHUB_REPO && /^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPO) ? env.GITHUB_REPO : DEFAULT_REPO);

export function nextDailyRun(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), DAILY_UTC.hour, DAILY_UTC.minute));
  if (d.getTime() <= now.getTime()) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().replace('.000Z', 'Z');
}

async function lastDispatch(db: Db): Promise<string | null> {
  return (await db.get<{ at: string }>("SELECT at FROM audit_logs WHERE action='run.dispatch' ORDER BY id DESC LIMIT 1"))?.at ?? null;
}

export async function automationStatus(db: Db, env: AutomationEnv, now = new Date()): Promise<Record<string, unknown>> {
  const sources = await db.all('SELECT source_id, started_at, finished_at, status, requests, items_fetched, items_new, error FROM source_runs WHERE id IN (SELECT MAX(id) FROM source_runs GROUP BY source_id) ORDER BY started_at DESC');
  const lastRunAt = (await db.get<{ t: string | null }>('SELECT MAX(started_at) t FROM source_runs'))?.t ?? null;
  const latestEvaluationAt = (await db.get<{ t: string | null }>('SELECT MAX(evaluated_at) t FROM evaluations'))?.t ?? null;
  const latestReport = await db.get('SELECT kind, period, created_at FROM reports ORDER BY created_at DESC LIMIT 1');
  const killSwitch = (await db.get<{ value: string }>("SELECT value FROM settings WHERE key='kill_switch'"))?.value ?? 'off';
  const deepDives = await db.all(
    `SELECT j.id, substr(j.name, 11) asset_id, a.name, a.asset_type, j.status, j.next_run_at requested_at, j.finished_at, j.error, json_extract(j.cursor,'$.result') result
     FROM jobs j LEFT JOIN assets a ON a.id = substr(j.name, 11) WHERE j.name LIKE 'deep_dive:%' ORDER BY j.id DESC LIMIT 20`,
  );
  const stale = !lastRunAt || now.getTime() - Date.parse(lastRunAt) > STALE_HOURS * 3600_000;
  const last = await lastDispatch(db);
  const cooldownUntil = last ? new Date(Date.parse(last) + DISPATCH_COOLDOWN_MIN * 60_000).toISOString() : null;
  return {
    schedule: { label: '毎日 06:05（日本時間）', cronUtc: '5 21 * * *', nextRunAt: nextDailyRun(now) },
    lastRunAt, stale, staleHours: STALE_HOURS, latestEvaluationAt, latestReport, killSwitch, sources, deepDives,
    dispatch: { configured: !!env.GITHUB_DISPATCH_TOKEN, repo: repoOf(env), workflow: WORKFLOW, lastDispatchedAt: last, cooldownUntil: cooldownUntil && Date.parse(cooldownUntil) > now.getTime() ? cooldownUntil : null },
  };
}

export type DispatchResult = { ok: true } | { ok: false; status: number; error: string; message: string };

export async function dispatchRun(db: Db, env: AutomationEnv, owner: string, now = new Date()): Promise<DispatchResult> {
  if (!env.GITHUB_DISPATCH_TOKEN) return { ok: false, status: 501, error: 'not_configured', message: '手動実行は未設定です（Workerシークレット GITHUB_DISPATCH_TOKEN が必要）。' };
  if ((await db.get<{ value: string }>("SELECT value FROM settings WHERE key='kill_switch'"))?.value === 'on') return { ok: false, status: 409, error: 'kill_switch', message: '停止スイッチが有効なため実行しません。' };
  const last = await lastDispatch(db);
  if (last && now.getTime() - Date.parse(last) < DISPATCH_COOLDOWN_MIN * 60_000) return { ok: false, status: 429, error: 'cooldown', message: `前回の手動実行から${DISPATCH_COOLDOWN_MIN}分以内です。` };
  const repo = repoOf(env);
  const r = await (env.fetchImpl ?? fetch)(`https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'web-opportunity-atlas-dashboard', 'content-type': 'application/json' },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (r.status !== 204) {
    const t = (await r.text().catch(() => '')).slice(0, 200);
    await appendAudit(db, owner, 'run.dispatch_failed', repo, { status: r.status });
    return { ok: false, status: 502, error: 'github', message: `GitHubが実行を受け付けませんでした (HTTP ${r.status}) ${t}` };
  }
  await appendAudit(db, owner, 'run.dispatch', repo, { workflow: WORKFLOW, at: nowIso(now) });
  return { ok: true };
}

/** Recent runs of the daily workflow (public repository: works without a token, but uses it when present). */
export async function recentRuns(env: AutomationEnv): Promise<Array<Record<string, unknown>>> {
  const headers: Record<string, string> = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'web-opportunity-atlas-dashboard' };
  if (env.GITHUB_DISPATCH_TOKEN) headers.authorization = `Bearer ${env.GITHUB_DISPATCH_TOKEN}`;
  const r = await (env.fetchImpl ?? fetch)(`https://api.github.com/repos/${repoOf(env)}/actions/workflows/${WORKFLOW}/runs?per_page=5`, { headers });
  if (!r.ok) throw new Error(r.status === 403 && !env.GITHUB_DISPATCH_TOKEN ? 'GitHub が匿名アクセスを制限しています（GITHUB_DISPATCH_TOKEN を設定すると表示されます）' : `GitHub runs: HTTP ${r.status}`);
  const d = (await r.json()) as { workflow_runs?: Array<Record<string, unknown>> };
  return (d.workflow_runs ?? []).map((w) => ({ id: w.id, status: w.status, conclusion: w.conclusion, event: w.event, created_at: w.created_at, updated_at: w.updated_at, html_url: typeof w.html_url === 'string' && w.html_url.startsWith('https://github.com/') ? w.html_url : null }));
}
