// HTTP API shared by the Node dev server and the Cloudflare Worker. Fetch-API style: (Request) => Response.
import type { Db } from '../db/db.ts';
import { authenticate, csrfOk, type AuthEnv } from './auth.ts';
import * as Q from './queries.ts';
import { claudeCodePrompt, existingUseIdeas, venturePlan, acquisitionPlan, saveAcquisitionPlan, outreachDraft, outreachPurposes, OUTREACH_PURPOSES, type OutreachPurpose, domainRebirthPlan, domainApprovalRequest, DOMAIN_REQUEST_KINDS, type DomainRequestKind, siteRebirthPlan, siteApprovalRequest, SITE_REQUEST_KINDS, type SiteRequestKind } from './generators.ts';
import { GATED_ACTIONS, decideApproval, requestApproval, type GatedAction } from '../core/approvals.ts';
import { appendAudit, verifyAuditChain } from '../core/audit.ts';
import { setSetting } from '../core/jobs.ts';
import { loadPortfolio } from '../pipeline/evaluate.ts';
import { nowIso } from '../core/util.ts';
import { automationStatus, dispatchRun, recentRuns, type AutomationEnv } from './automation.ts';
import { broadcast, ensureVapid, listDevices, removeSubscription, saveSubscription } from '../core/notify.ts';

export interface AppEnv extends AuthEnv, AutomationEnv {
  db: Db;
}

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

export const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...extra } });

export const withSecurityHeaders = (r: Response): Response => {
  const h = new Headers(r.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) h.set(k, v);
  return new Response(r.body, { status: r.status, headers: h });
};

const ACTIONS = ['favorite', 'unfavorite', 'hold', 'reject', 'shortlist', 'restore', 'deep_dive', 'gen_existing_use', 'gen_venture_plan', 'gen_acquisition_plan', 'gen_claude_prompt', 'gen_outreach', 'gen_rebirth_plan', 'request_domain_approval', 'gen_site_plan', 'request_site_approval'] as const;
type Action = (typeof ACTIONS)[number];
const STATUS_FOR: Partial<Record<Action, string>> = { hold: 'ON_HOLD', reject: 'REJECTED', shortlist: 'SHORTLISTED', restore: 'EVALUATED' };

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('content-length') ?? '0');
  if (len > 64 * 1024) throw new Error('body too large');
  const t = await req.text();
  if (t.length > 64 * 1024) throw new Error('body too large');
  const v: unknown = t ? JSON.parse(t) : {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('body must be an object');
  return v as Record<string, unknown>;
}

export async function handleApi(req: Request, env: AppEnv): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (!path.startsWith('/api/')) return json({ error: 'not_found' }, 404);
  if (path === '/api/health') return json({ ok: true, at: nowIso() });

  const auth = await authenticate(req, env);
  if (!auth.ok) return json({ error: auth.code }, auth.status);
  if (!csrfOk(req)) return json({ error: 'csrf' }, 403);
  const db = env.db;
  const owner = auth.owner;
  const sp = url.searchParams;
  const m = req.method;

  try {
    if (m === 'GET' && path === '/api/summary') return json(await Q.dashboardSummary(db, sp.get('since') ?? undefined));
    if (m === 'GET' && path === '/api/assets') {
      return json(await Q.listAssets(db, { type: sp.get('type') ?? undefined, q: sp.get('q') ?? undefined, sort: sp.get('sort') ?? undefined, band: sp.get('band') ?? undefined, state: sp.get('state') ?? undefined, gate: sp.get('gate') ?? undefined, favorite: sp.get('favorite') === '1', status: sp.get('status') ?? undefined, tag: sp.get('tag') ?? undefined, revival: sp.get('revival') === '1', since: sp.get('since') ?? undefined, limit: Number(sp.get('limit') ?? 50), offset: Number(sp.get('offset') ?? 0) }));
    }
    const am = /^\/api\/assets\/(ATL-[A-Z]{3}-[0-9A-F]{10})(\/action)?$/.exec(path);
    if (am) {
      const id = am[1]!;
      const p = await Q.assetPassport(db, id);
      if (!p) return json({ error: 'not_found' }, 404);
      if (m === 'GET' && !am[2]) return json({ ...p, outreach: outreachPurposes(p).map((k) => [k, OUTREACH_PURPOSES[k]]) });
      if (m === 'POST' && am[2]) {
        const body = await readBody(req);
        const action = body.action as Action;
        if (!ACTIONS.includes(action)) return json({ error: 'bad_action' }, 400);
        let output: unknown = null;
        if (action === 'favorite' || action === 'unfavorite') await db.run('UPDATE assets SET favorite=? WHERE id=?', [action === 'favorite' ? 1 : 0, id]);
        else if (STATUS_FOR[action]) await db.run('UPDATE assets SET status=? WHERE id=?', [STATUS_FOR[action]!, id]);
        else if (action === 'deep_dive') {
          if (await db.get("SELECT 1 FROM jobs WHERE name=? AND status='queued'", [`deep_dive:${id}`])) output = 'すでに優先再調査の待機中です。';
          else {
            await db.run("INSERT INTO jobs(name, status, cursor, next_run_at) VALUES (?, 'queued', ?, ?)", [`deep_dive:${id}`, JSON.stringify({ assetId: id, requestedBy: owner }), nowIso()]);
            output = '優先再調査を登録しました。次回の日次実行で、この資産を最優先で再取得（GitHub / Wayback / RDAP）して再評価します。外部への連絡は行いません。';
          }
        } else if (action === 'gen_existing_use') output = existingUseIdeas(p, await loadPortfolio(db));
        else if (action === 'gen_venture_plan') output = venturePlan(p);
        else if (action === 'gen_claude_prompt') output = claudeCodePrompt(p, typeof body.project === 'string' && /^[\w.-]+\/[\w.-]+$/.test(body.project) ? body.project : 'noriyuki1113/ossalt-new');
        else if (action === 'gen_rebirth_plan') output = domainRebirthPlan(p, await loadPortfolio(db));
        else if (action === 'request_domain_approval') {
          const kind = String(body.kind ?? '') as DomainRequestKind;
          if (!Object.hasOwn(DOMAIN_REQUEST_KINDS, kind)) return json({ error: 'bad_kind' }, 400);
          const req = domainApprovalRequest(p, kind);
          const approvalId = await requestApproval(db, { ...req, requestedBy: owner });
          output = `承認依頼 #${approvalId}（${GATED_ACTIONS[req.action]}）を作成しました。「承認待ち」で判断してください。承認しても ATLAS は購入・予約・入札・連絡を実行しません。手続きはオーナーご自身で行います。`;
        }
        else if (action === 'gen_site_plan') output = siteRebirthPlan(p, await loadPortfolio(db));
        else if (action === 'request_site_approval') {
          const kind = String(body.kind ?? '') as SiteRequestKind;
          if (!Object.hasOwn(SITE_REQUEST_KINDS, kind)) return json({ error: 'bad_kind' }, 400);
          const req = siteApprovalRequest(p, kind);
          const approvalId = await requestApproval(db, { ...req, requestedBy: owner });
          output = `承認依頼 #${approvalId}（${GATED_ACTIONS[req.action]}）を作成しました。「承認待ち」で判断してください。承認しても ATLAS は購入・交渉・連絡・コード実行・公開を行いません。手続きはオーナーご自身で行います。`;
        }
        else if (action === 'gen_outreach') {
          const purpose = String(body.purpose ?? '') as OutreachPurpose;
          if (!outreachPurposes(p).includes(purpose)) return json({ error: 'bad_purpose' }, 400);
          output = outreachDraft(p, purpose);
          await appendAudit(db, owner, 'asset.gen_outreach', id, { purpose, sent: false });
          return json({ ok: true, output });
        }
        else if (action === 'gen_acquisition_plan') {
          const plan = acquisitionPlan(p);
          await saveAcquisitionPlan(db, id, plan);
          output = plan;
        }
        await appendAudit(db, owner, `asset.${action}`, id, null);
        return json({ ok: true, output });
      }
    }
    if (m === 'GET' && path === '/api/compare') {
      const ids = (sp.get('ids') ?? '').split(',').filter((x) => /^ATL-[A-Z]{3}-[0-9A-F]{10}$/.test(x)).slice(0, 4);
      const items = [];
      for (const id of ids) {
        const p = await Q.assetPassport(db, id);
        if (p) items.push({ asset: p.asset, evaluation: (p.evaluations as unknown[])[0] ?? null, evidenceCount: (p.evidence as unknown[]).length });
      }
      return json({ items });
    }
    if (m === 'GET' && path === '/api/domain-rebirth') return json(await Q.listDomainRebirth(db, { view: sp.get('view') ?? undefined, limit: Number(sp.get('limit') ?? 50), offset: Number(sp.get('offset') ?? 0) }));
    if (m === 'GET' && path === '/api/site-rebirth') return json(await Q.listSiteRebirth(db, { tier: sp.get('tier') ?? undefined, category: sp.get('category') ?? undefined, limit: Number(sp.get('limit') ?? 50), offset: Number(sp.get('offset') ?? 0) }));
    if (m === 'GET' && path === '/api/automation') return json(await automationStatus(db, env));
    if (m === 'GET' && path === '/api/automation/runs') {
      try {
        return json({ items: await recentRuns(env) });
      } catch (e) {
        return json({ items: [], error: String(e instanceof Error ? e.message : e).slice(0, 200) });
      }
    }
    if (m === 'POST' && path === '/api/automation/run') {
      const r = await dispatchRun(db, env, owner);
      return r.ok ? json({ ok: true }) : json({ error: r.error, message: r.message }, r.status);
    }
    if (m === 'GET' && path === '/api/push') {
      // public VAPID key (created on first use) + this owner's registered devices (no endpoints or keys returned)
      return json({ publicKey: (await ensureVapid(db)).publicKey, devices: await listDevices(db) });
    }
    if (m === 'POST' && path === '/api/push/subscribe') {
      await saveSubscription(db, await readBody(req), req.headers.get('user-agent'));
      await appendAudit(db, owner, 'push.subscribe', null, null);
      return json({ ok: true });
    }
    if (m === 'POST' && path === '/api/push/unsubscribe') {
      const n = await removeSubscription(db, (await readBody(req)).endpoint);
      await appendAudit(db, owner, 'push.unsubscribe', null, { removed: n });
      return json({ ok: true, removed: n });
    }
    if (m === 'POST' && path === '/api/push/test') {
      const last = await db.get<{ at: string }>("SELECT at FROM audit_logs WHERE action='push.test' ORDER BY id DESC LIMIT 1");
      if (last && Date.now() - Date.parse(last.at) < 60_000) return json({ error: 'cooldown', message: 'テスト通知は1分に1回までです。' }, 429);
      const r = await broadcast(db, { title: 'ATLAS テスト通知', body: '通知は正常に届いています。毎朝の実行後にまとめを送ります。', url: '/automation', tag: 'atlas-test' }, { fetchImpl: env.fetchImpl });
      await appendAudit(db, owner, 'push.test', null, { sent: r.sent, failed: r.failed, removed: r.removed });
      return json({ ok: true, ...r, errors: r.errors.slice(0, 3) });
    }
    if (m === 'GET' && path === '/api/sources') return json(await Q.listSources(db));
    if (m === 'GET' && path === '/api/approvals') return json({ items: await Q.listApprovals(db), actions: GATED_ACTIONS });
    if (m === 'POST' && path === '/api/approvals') {
      const b = await readBody(req);
      const id = await requestApproval(db, { action: b.action as GatedAction, target: String(b.target ?? ''), payload: b.payload ?? {}, necessity: String(b.necessity ?? ''), cost: String(b.cost ?? ''), effect: String(b.effect ?? ''), risk: String(b.risk ?? ''), alternatives: String(b.alternatives ?? ''), requestedBy: owner });
      return json({ ok: true, id });
    }
    const ap = /^\/api\/approvals\/(\d+)$/.exec(path);
    if (m === 'POST' && ap) {
      const b = await readBody(req);
      if (b.decision !== 'approved' && b.decision !== 'rejected') return json({ error: 'bad_decision' }, 400);
      await decideApproval(db, Number(ap[1]), b.decision, owner);
      return json({ ok: true });
    }
    if (m === 'GET' && path === '/api/audit') return json({ items: await Q.listAudit(db), chain: await verifyAuditChain(db) });
    if (m === 'GET' && path === '/api/reports') return json(await Q.listReports(db));
    if (m === 'GET' && path === '/api/portfolio') return json(await Q.listPortfolio(db));
    if (m === 'GET' && path === '/api/improvements') return json(await Q.listImprovements(db, sp.get('project') ?? undefined));
    if (m === 'GET' && path === '/api/ventures') return json(await Q.listVentures(db));
    // owner decisions on proposals (recorded and audited; nothing is implemented, contacted or deployed)
    const pd = /^\/api\/(improvements|ventures)\/(\d+)$/.exec(path);
    if (m === 'POST' && pd) {
      const table = pd[1] === 'improvements' ? 'project_improvements' : 'venture_proposals';
      const id = Number(pd[2]);
      const b = await readBody(req);
      const row = await db.get<{ id: number; title: string; status: string; project_id?: string; claude_code_prompt?: string | null; rights?: string | null; estimated_cost?: string | null; expected_effect?: string | null }>(`SELECT * FROM ${table} WHERE id=?`, [id]);
      if (!row) return json({ error: 'not_found' }, 404);
      if (b.action === 'request_implementation' && table === 'project_improvements') {
        const approvalId = await requestApproval(db, {
          action: 'apply_to_existing_business', target: String(row.project_id), payload: { improvementId: id, title: row.title },
          necessity: `改善提案 #${id}「${row.title}」を ${String(row.project_id)} に実装するため（Claude Code で別ブランチ・Draft PR を作成）`,
          cost: String(row.estimated_cost ?? '外部費用なし（工数未見積）'),
          effect: String(row.expected_effect ?? '未検証の仮説'),
          risk: '既存事業のコード変更。第三者資産の権利条件（権利台帳）に反しないかを PR で確認する必要がある。main へのマージは別の承認対象',
          alternatives: '見送る／機能研究のみで独自設計する／小さな検証（ログ計測・プロトタイプ）から始める',
          requestedBy: owner,
        });
        await appendAudit(db, owner, 'improvement.request_implementation', String(id), { approvalId });
        return json({ ok: true, approvalId, message: `承認依頼 #${approvalId}（${GATED_ACTIONS.apply_to_existing_business}）を作成しました。承認しても ATLAS はコードを変更しません。実装は承認後にオーナーが Claude Code で行います。` });
      }
      const allowed = table === 'project_improvements' ? ['approved', 'rejected', 'done', 'proposed'] : ['approved', 'rejected', 'draft', 'proposed'];
      const status = String(b.status ?? '');
      if (!allowed.includes(status)) return json({ error: 'bad_status' }, 400);
      await db.run(`UPDATE ${table} SET status=? WHERE id=?`, [status, id]);
      await appendAudit(db, owner, `${pd[1] === 'improvements' ? 'improvement' : 'venture'}.status`, String(id), { from: row.status, to: status });
      return json({ ok: true });
    }
    if (m === 'GET' && path === '/api/settings') return json({ settings: await Q.listSettings(db), costs: await Q.costSummary(db) });
    if (m === 'POST' && path === '/api/settings') {
      const b = await readBody(req);
      const allowed: Record<string, RegExp> = { kill_switch: /^(on|off)$/, budget_usd_month: /^\d{1,4}(\.\d{1,2})?$/, github_max_requests_per_run: /^\d{1,5}$/ };
      const key = String(b.key ?? '');
      const value = String(b.value ?? '');
      if (!allowed[key] || !allowed[key].test(value)) return json({ error: 'bad_setting' }, 400);
      await setSetting(db, key, value, owner);
      return json({ ok: true });
    }
    const ex = /^\/api\/export\.(json|csv)$/.exec(path);
    if (m === 'GET' && ex) {
      const type = sp.get('type') ?? undefined;
      if (type && !(Q.ASSET_TYPES as readonly string[]).includes(type)) return json({ error: 'bad_type' }, 400);
      const { items } = await Q.listAssets(db, { type, limit: 500, sort: 'score' });
      await appendAudit(db, owner, 'export', `${ex[1]}:${type ?? 'all'}`, { n: items.length });
      const name = `atlas-${type ?? 'all'}-${nowIso().slice(0, 10)}.${ex[1]}`;
      if (ex[1] === 'json') return json(items, 200, { 'content-disposition': `attachment; filename="${name}"` });
      return new Response(Q.toCsv(items), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store', ...SECURITY_HEADERS } });
    }
    return json({ error: 'not_found' }, 404);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return json({ error: 'bad_request', message: msg.slice(0, 300) }, 400);
  }
}
