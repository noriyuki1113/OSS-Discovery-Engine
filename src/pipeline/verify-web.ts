// Independent verification of websites / dormant sites / domains with two official, free, read-only sources:
//  - Wayback Machine CDX API: first/last capture and capture counts per year (= existence & operating history)
//  - RDAP (rdap.org bootstrap): registration / expiry / registrar / status of the registrable domain
// Results are stored as EXISTENCE evidence (high confidence, measured). They prove that a site existed and when;
// they say nothing about revenue or traffic, so they feed the existence gate, not the business-evidence confidence.
import type { Db } from '../db/db.ts';
import { addEvidence, addSnapshot, finishSourceRun, startSourceRun, upsertRow } from '../db/store.ts';
import { HttpClient } from '../collectors/http.ts';
import { rdapDomain, waybackSummary, type RdapSummary, type WaybackSummary } from '../collectors/public-apis.ts';
import { assertNotKilled, recordCost } from '../core/jobs.ts';
import { isSafeHttpUrl } from '../core/url.ts';
import { nowIso } from '../core/util.ts';

const MULTI_PART_SUFFIX = new Set(['co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'co.uk', 'org.uk', 'ac.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'com.br', 'co.kr', 'com.cn', 'com.tw', 'co.in']);

/** eTLD+1 approximation (no public-suffix list dependency); good enough for RDAP lookups of well-known suffixes. */
export function registrableDomain(host: string): string {
  const parts = host.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const last2 = parts.slice(-2).join('.');
  return MULTI_PART_SUFFIX.has(last2) ? parts.slice(-3).join('.') : last2;
}

export interface VerifyTarget { assetId: string; type: string; url: string; waybackKey: string; domain: string | null }

/** Wayback key = host+path (a sub-page asset such as nytimes.com/games/wordle is checked at its own path).
 *  RDAP only for assets that ARE the whole site (root URL); a sub-page's domain registration says nothing about it. */
export function targetFor(assetId: string, type: string, url: string): VerifyTarget | null {
  if (!isSafeHttpUrl(url)) return null;
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const path = u.pathname.replace(/\/+$/, '');
  return { assetId, type, url, waybackKey: `${host}${path}`, domain: path === '' ? registrableDomain(host) : null };
}

export interface VerifyResult { targets: number; wayback: number; rdap: number; unregistered: number; errors: string[]; requests: number }

export async function verifyWeb(db: Db, opts: { http?: HttpClient; now?: Date; limit?: number; refreshDays?: number; log?: (m: string) => void } = {}): Promise<VerifyResult> {
  const now = opts.now ?? new Date();
  const at = nowIso(now);
  const log = opts.log ?? (() => {});
  // polite: 1 request / 1.5 s (Wayback and rdap.org both ask clients to keep volume low)
  const http = opts.http ?? new HttpClient({ maxRequests: 400, minIntervalMs: 1500, maxRetries: 2, headers: { 'user-agent': 'web-opportunity-atlas/0.1 (research; read-only)' } });
  const refresh = (opts.refreshDays ?? 14) * 86_400_000;
  const rows = await db.all<{ id: string; asset_type: string; url: string; kind: string | null; checked: string | null }>(
    `SELECT a.id, a.asset_type, a.url, q.kind,
       (SELECT MAX(retrieved_at) FROM historical_evidence h WHERE h.asset_id=a.id AND h.evidence_type IN ('web_archive','domain_registration')) AS checked
     FROM assets a LEFT JOIN acquisitions q ON q.asset_id=a.id
     WHERE a.asset_type IN ('website','acquisition','domain') AND a.url IS NOT NULL AND a.status <> 'REJECTED'`,
  );
  // marketplace listing pages are not the asset itself -> skip; refresh at most every refreshDays
  const due = rows.filter((r) => r.kind !== 'listing').filter((r) => !r.checked || now.getTime() - Date.parse(r.checked) >= refresh);
  const targets = due.map((r) => targetFor(r.id, r.asset_type, r.url)).filter((t): t is VerifyTarget => !!t).slice(0, opts.limit ?? 120);
  const res: VerifyResult = { targets: targets.length, wayback: 0, rdap: 0, unregistered: 0, errors: [], requests: 0 };
  const runId = await startSourceRun(db, 'wayback-cdx');
  const rdapRunId = await startSourceRun(db, 'rdap');
  let rdapRequests = 0;
  const rdapCache = new Map<string, RdapSummary | Error>();
  let waybackFails = 0;
  let rdapFails = 0;
  try {
    for (const t of targets) {
      await assertNotKilled(db);
      // circuit breaker: 5 consecutive failures of BOTH services = outage/blocked -> stop early instead of hammering
      if (waybackFails >= 5 && rdapFails >= 5) {
        res.errors.push(`aborted after consecutive failures (remaining ${targets.length - targets.indexOf(t)} targets skipped)`);
        break;
      }
      let ok = '';
      // ---- Wayback
      if (waybackFails < 5) try {
        const w: WaybackSummary = await waybackSummary(http, t.waybackKey);
        await addSnapshot(db, t.assetId, 'wayback-cdx', { key: t.waybackKey, ...w }, at);
        const archiveUrl = `https://web.archive.org/web/*/${t.waybackKey}`;
        if (w.captures > 0) {
          await addEvidence(db, t.assetId, { evidence_type: 'web_archive', period: 'past', claim: 'Wayback初回キャプチャ（この時点で公開されていた）', value: w.first, url: archiveUrl, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
          const recent = w.last ? now.getTime() - Date.parse(w.last) < 180 * 86_400_000 : false;
          await addEvidence(db, t.assetId, { evidence_type: 'web_archive', period: recent ? 'current' : 'past', claim: 'Wayback最終キャプチャ', value: w.last, url: archiveUrl, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
          await addEvidence(db, t.assetId, { evidence_type: 'web_archive', period: 'past', claim: 'Waybackキャプチャ数（月単位で集約）と年別内訳', value: `${w.captures} ${JSON.stringify(w.years)}`, url: archiveUrl, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
        } else {
          await addEvidence(db, t.assetId, { evidence_type: 'web_archive', period: 'past', claim: 'Waybackにキャプチャなし', value: '0', url: archiveUrl, retrieved_at: at, confidence: 'medium', claim_type: 'measured' });
        }
        if (t.type === 'domain') await db.run('UPDATE domains SET wayback_first=?, wayback_last=?, wayback_captures=? WHERE asset_id=?', [w.first, w.last, w.captures, t.assetId]);
        res.wayback++;
        waybackFails = 0;
        ok += 'W';
      } catch (e) {
        waybackFails++;
        res.errors.push(`wayback ${t.waybackKey}: ${String(e).slice(0, 160)}`);
      }
      // ---- RDAP (once per registrable domain)
      if (t.domain) {
        let r = rdapCache.get(t.domain);
        if (!r && rdapFails < 5) {
          try {
            rdapRequests++;
            r = await rdapDomain(http, t.domain);
            rdapFails = 0;
          } catch (e) {
            rdapFails++;
            r = e instanceof Error ? e : new Error(String(e));
            res.errors.push(`rdap ${t.domain}: ${String(e).slice(0, 160)}`);
          }
          rdapCache.set(t.domain, r);
        }
        if (r && !(r instanceof Error)) {
          const rdapUrl = `https://rdap.org/domain/${t.domain}`;
          if (r.registered) {
            await addEvidence(db, t.assetId, { evidence_type: 'domain_registration', period: 'past', claim: 'ドメイン登録日（RDAP）', value: r.registeredAt, url: rdapUrl, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
            await addEvidence(db, t.assetId, { evidence_type: 'domain_registration', period: 'current', claim: 'ドメイン有効期限・レジストラ・状態（RDAP）', value: JSON.stringify({ expires: r.expiresAt, registrar: r.registrar, status: r.status }), url: rdapUrl, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
          } else {
            res.unregistered++;
            // rdap.org also answers 404 for TLDs without RDAP: never conclude "available" from this alone
            await addEvidence(db, t.assetId, { evidence_type: 'domain_registration', period: 'current', claim: 'RDAPで登録情報が見つからない（未登録の可能性。レジストラで要確認。旧サイトの著作権・商標は取得できない）', value: null, url: rdapUrl, retrieved_at: at, confidence: 'medium', claim_type: 'measured' });
          }
          if (t.type === 'domain') {
            await upsertRow(db, 'domains', 'asset_id', { asset_id: t.assetId, domain: t.domain, registrar: r.registrar, registered_at: r.registeredAt, expires_at: r.expiresAt, rdap_status: JSON.stringify(r.status) });
          }
          res.rdap++;
          ok += 'R';
        }
      }
      log(`${t.waybackKey}: ${ok || 'failed'}`);
    }
    res.requests = http.requests;
    await recordCost(db, 'wayback-cdx', 'requests', http.requests - rdapRequests, 0);
    await recordCost(db, 'rdap', 'requests', rdapRequests, 0);
    const failedAll = targets.length > 0 && res.wayback === 0 && res.rdap === 0;
    const wErr = res.errors.filter((e) => e.startsWith('wayback'));
    const rErr = res.errors.filter((e) => e.startsWith('rdap'));
    const st = (ok: number, errs: string[]) => (ok === 0 && errs.length ? 'failed' : errs.length ? 'partial' : 'ok') as 'failed' | 'partial' | 'ok';
    await finishSourceRun(db, runId, { status: st(res.wayback, wErr), requests: http.requests - rdapRequests, fetched: targets.length, fresh: res.wayback, error: wErr.slice(0, 5).join(' | ') || null });
    await finishSourceRun(db, rdapRunId, { status: st(res.rdap, rErr), requests: rdapRequests, fetched: rdapCache.size, fresh: res.rdap, error: rErr.slice(0, 5).join(' | ') || null });
    if (failedAll) throw new Error(`verification failed for every target: ${res.errors[0] ?? 'unknown'}`);
  } catch (e) {
    res.requests = http.requests;
    if (!/verification failed for every target/.test(String(e))) {
      await finishSourceRun(db, runId, { status: 'failed', requests: http.requests, fetched: targets.length, fresh: res.wayback, error: String(e).slice(0, 500) }).catch(() => {});
      await finishSourceRun(db, rdapRunId, { status: 'failed', requests: rdapRequests, fetched: rdapCache.size, fresh: res.rdap, error: String(e).slice(0, 500) }).catch(() => {});
    }
    throw e;
  }
  return res;
}
