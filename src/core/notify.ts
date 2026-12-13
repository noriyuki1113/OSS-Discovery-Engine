// Owner notifications over Web Push. Used by the Worker (subscribe / test) and by the daily run (morning summary,
// reading subscriptions and the VAPID key from D1). Messages carry counts measured from the DB only.
import type { Db } from '../db/db.ts';
import { generateVapidKeys, parseVapid, sendPush, validateSubscription, type PushMessage, type VapidKeys } from './webpush.ts';
import { nowIso } from './util.ts';

export const VAPID_SETTING = 'secret_vapid';
/** VAPID "sub": a URL of the service (no personal e-mail address is sent to push services) */
export const VAPID_SUBJECT = 'https://web-opportunity-atlas.noriyuki-ktm.workers.dev';
const MAX_FAILURES = 5;

export async function getVapid(db: Db): Promise<VapidKeys | null> {
  return parseVapid((await db.get<{ value: string }>('SELECT value FROM settings WHERE key=?', [VAPID_SETTING]))?.value);
}

/** Creates the key pair on first use (race-safe: the first writer wins, everyone reads that one back). */
export async function ensureVapid(db: Db): Promise<VapidKeys> {
  const have = await getVapid(db);
  if (have) return have;
  const k = await generateVapidKeys();
  await db.run('INSERT INTO settings(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO NOTHING', [VAPID_SETTING, JSON.stringify(k), nowIso()]);
  const stored = await getVapid(db);
  if (!stored) throw new Error('VAPID key could not be stored');
  return stored;
}

const labelFor = (ua: string | null) => (!ua ? null : /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'ブラウザ');

export async function saveSubscription(db: Db, body: unknown, userAgent: string | null): Promise<void> {
  const s = validateSubscription(body);
  await db.run(
    `INSERT INTO push_subscriptions(endpoint,p256dh,auth,label,created_at) VALUES (?,?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, label=excluded.label, failures=0, last_error=NULL`,
    [s.endpoint, s.p256dh, s.auth, labelFor(userAgent), nowIso()],
  );
}

export async function removeSubscription(db: Db, endpoint: unknown): Promise<number> {
  if (typeof endpoint !== 'string') return 0;
  return (await db.run('DELETE FROM push_subscriptions WHERE endpoint=?', [endpoint])).changes;
}

export const listDevices = (db: Db) => db.all<{ id: number; label: string | null; created_at: string; last_success_at: string | null; last_error: string | null; failures: number; endpoint_host: string }>(
  "SELECT id, label, created_at, last_success_at, last_error, failures, substr(endpoint, 9, instr(substr(endpoint, 9), '/') - 1) endpoint_host FROM push_subscriptions ORDER BY id",
);

export interface BroadcastResult { sent: number; failed: number; removed: number; errors: string[] }

/** Sends to every stored device. Expired subscriptions (404/410) and ones failing repeatedly are removed. */
export async function broadcast(db: Db, msg: PushMessage, opts: { fetchImpl?: typeof fetch } = {}): Promise<BroadcastResult> {
  const res: BroadcastResult = { sent: 0, failed: 0, removed: 0, errors: [] };
  const keys = await getVapid(db);
  if (!keys) return res; // nobody ever subscribed
  const subs = await db.all<{ id: number; endpoint: string; p256dh: string; auth: string; failures: number }>('SELECT id, endpoint, p256dh, auth, failures FROM push_subscriptions ORDER BY id');
  for (const s of subs) {
    let out;
    try {
      out = await sendPush(s, msg, keys, { subject: VAPID_SUBJECT, fetchImpl: opts.fetchImpl });
    } catch (e) {
      out = { ok: false as const, status: 0, gone: true, error: `invalid stored subscription: ${String(e).slice(0, 100)}` };
    }
    if (out.ok) {
      res.sent++;
      await db.run('UPDATE push_subscriptions SET last_success_at=?, last_error=NULL, failures=0 WHERE id=?', [nowIso(), s.id]);
    } else if (out.gone || s.failures + 1 >= MAX_FAILURES) {
      res.removed++;
      res.errors.push(out.error);
      await db.run('DELETE FROM push_subscriptions WHERE id=?', [s.id]);
    } else {
      res.failed++;
      res.errors.push(out.error);
      await db.run('UPDATE push_subscriptions SET last_error=?, failures=failures+1 WHERE id=?', [out.error.slice(0, 300), s.id]);
    }
  }
  return res;
}

export interface DailyFacts {
  ranked: number;          // assets at watch or above
  candidates: number;      // assets at candidate or above
  newlyRanked: number;     // assets that entered / moved up into the ranked bands this run
  topName: string | null;
  topScore: number | null;
  pendingApprovals: number;
  failedSources: string[];
  deepDivesDone: number;
  /** DOMAIN REBIRTH: domains that moved into an obtainable / watch state this run */
  domainAlerts?: Array<{ domain: string; to: string }>;
  killed: boolean;
}

export function dailyMessage(f: DailyFacts): PushMessage {
  if (f.killed) return { title: 'ATLAS 停止中', body: '停止スイッチが有効なため、今朝の収集は実行していません。', url: '/settings', tag: 'atlas-daily', badge: f.pendingApprovals };
  const parts = [`検討候補以上 ${f.candidates}件`, `新たに上位入り ${f.newlyRanked}件`];
  if (f.pendingApprovals) parts.push(`承認待ち ${f.pendingApprovals}件`);
  if (f.deepDivesDone) parts.push(`優先再調査 完了${f.deepDivesDone}件`);
  const da = f.domainAlerts ?? [];
  if (da.length) parts.push(`ドメインの取得可能性 ${da.length}件（${da.slice(0, 2).map((d) => `${d.domain}: ${d.to}`).join('、')}${da.length > 2 ? ' ほか' : ''}）`);
  if (f.failedSources.length) parts.push(`取得失敗: ${f.failedSources.slice(0, 3).join(', ')}`);
  const top = f.topName ? `\n1位: ${f.topName}（${f.topScore}点）` : '';
  return { title: 'ATLAS 朝のまとめ', body: `${parts.join('・')}${top}`, url: (f.domainAlerts ?? []).length ? '/domain-rebirth' : f.newlyRanked ? '/candidates' : '/dashboard', tag: 'atlas-daily', badge: f.pendingApprovals };
}
