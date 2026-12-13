// DOMAIN REBIRTH ENGINE — daily pipeline step.
//  1. discover: own-domain sites of dormant/archived repositories (GitHub homepage field + README "website:" links),
//     plus domains already in ATLAS (dormant-site seeds). Platform hosts (github.io, readthedocs, npm …) are skipped.
//  2. check:    RDAP registration state (IANA bootstrap decides whether "no record" can mean "not registered").
//               Watch-list states are re-checked daily, the rest weekly. A change is written to the passport history.
//  3. history:  Wayback CDX operating history; for the most promising domains, up to 3 archived pages (one per era)
//               are read for title/lang/GitHub links only: spam / parking / repurposing history and a back-link check.
//  4. price:    official public reference price per TLD (weekly).
//  5. evaluate: four separate rights, rebirth score, cost / effort estimates.
// Read-only official sources, polite rate limits, no scraping of marketplaces, nothing is bought, reserved or sent.
import type { Db } from '../db/db.ts';
import { addEvidence, addHistory, finishSourceRun, startSourceRun, upsertAsset, upsertRow } from '../db/store.ts';
import { HttpClient, HttpError } from '../collectors/http.ts';
import { porkbunPricing, rdapBootstrapTlds, rdapDomain, waybackPage, waybackSummary, waybackYearlyCaptures, type ArchivedPage, type RdapSummary } from '../collectors/public-apis.ts';
import { assertNotKilled, recordCost } from '../core/jobs.ts';
import { nowIso } from '../core/util.ts';
import { judgeLicense, verifyLicenseText, type LicenseCategory } from '../core/license.ts';
import {
  assessRights, classifyAvailability, projectDomain, rebirthScore, spamCheck, WATCH_STATES, AVAILABILITY_JA,
  type AvailabilityState, type Linkage, type SpamStatus,
} from '../core/domain-rebirth.ts';
import { pendingDeepDives } from './deep-dive.ts';

export interface RebirthRunResult {
  discovered: number;
  linked: number;
  checked: number;
  changes: Array<{ domain: string; from: string; to: string }>;
  wayback: number;
  spamChecked: number;
  priced: number;
  evaluated: number;
  errors: string[];
  requests: number;
}

const DAY = 86_400_000;

interface Clients { rdap: HttpClient; wayback: HttpClient; iana: HttpClient; price: HttpClient }

export async function domainRebirth(
  db: Db,
  opts: { http?: Partial<Clients>; now?: Date; limit?: number; spamLimit?: number; log?: (m: string) => void } = {},
): Promise<RebirthRunResult> {
  const now = opts.now ?? new Date();
  const at = nowIso(now);
  const log = opts.log ?? (() => {});
  const ua = { 'user-agent': 'web-opportunity-atlas/0.1 (research; read-only)' };
  const c: Clients = {
    rdap: opts.http?.rdap ?? new HttpClient({ maxRequests: 400, minIntervalMs: 1500, maxRetries: 2, retryBaseMs: 3000, timeoutMs: 30_000, headers: ua }),
    wayback: opts.http?.wayback ?? new HttpClient({ maxRequests: 300, minIntervalMs: 4000, maxRetries: 2, retryBaseMs: 5000, timeoutMs: 45_000, headers: ua }),
    iana: opts.http?.iana ?? new HttpClient({ maxRequests: 3, maxRetries: 2, retryBaseMs: 3000, timeoutMs: 30_000, headers: ua }),
    price: opts.http?.price ?? new HttpClient({ maxRequests: 2, maxRetries: 1, retryBaseMs: 3000, timeoutMs: 30_000, headers: ua }),
  };
  const res: RebirthRunResult = { discovered: 0, linked: 0, checked: 0, changes: [], wayback: 0, spamChecked: 0, priced: 0, evaluated: 0, errors: [], requests: 0 };
  const runId = await startSourceRun(db, 'rdap');
  const wbRun = await startSourceRun(db, 'wayback-pages');
  try {
    await discover(db, at, now, res);
    await refreshPrices(db, c.price, at, now, res);
    let tlds: Set<string> | null = null;
    try {
      tlds = await rdapBootstrapTlds(c.iana);
    } catch (e) {
      res.errors.push(`iana bootstrap: ${String(e).slice(0, 160)}`);
    }
    await checkDomains(db, c, tlds, at, now, opts.limit ?? 150, res, log);
    await historyChecks(db, c.wayback, at, now, opts.spamLimit ?? 15, res, log);
    res.evaluated = await evaluateDomains(db, at, now);
  } finally {
    res.requests = c.rdap.requests + c.wayback.requests + c.iana.requests + c.price.requests;
    await recordCost(db, 'rdap', 'requests', c.rdap.requests, 0);
    await recordCost(db, 'wayback-pages', 'requests', c.wayback.requests, 0);
    const rErr = res.errors.filter((e) => e.startsWith('rdap'));
    const wErr = res.errors.filter((e) => e.startsWith('wayback'));
    await finishSourceRun(db, runId, { status: res.checked === 0 && rErr.length ? 'failed' : rErr.length ? 'partial' : 'ok', requests: c.rdap.requests, fetched: res.checked + rErr.length, fresh: res.changes.length, error: rErr.slice(0, 5).join(' | ') || null });
    await finishSourceRun(db, wbRun, { status: res.wayback + res.spamChecked === 0 && wErr.length ? 'failed' : wErr.length ? 'partial' : 'ok', requests: c.wayback.requests, fetched: res.wayback + res.spamChecked, fresh: res.spamChecked, error: wErr.slice(0, 5).join(' | ') || null });
  }
  return res;
}

// ------------------------------------------------------------------ 1. discover
async function ensureDomainAsset(db: Db, domain: string, summary: string, at: string): Promise<string> {
  const existing = await db.get<{ id: string }>("SELECT id FROM assets WHERE asset_type='domain' AND canonical_key=?", [domain]);
  const id = existing?.id ?? (await upsertAsset(db, { type: 'domain', canonicalKey: domain, name: domain, url: `https://${domain}`, currentState: 'unverified', summary, tags: ['domain_rebirth'] }, at)).id;
  if (!(await db.get('SELECT 1 FROM domains WHERE asset_id=?', [id]))) await upsertRow(db, 'domains', 'asset_id', { asset_id: id, domain });
  await db.run('INSERT OR IGNORE INTO domain_rebirth(asset_id, domain) VALUES (?, ?)', [id, domain]);
  return id;
}

async function link(db: Db, from: string, to: string, relation: string, evidence: string | null, at: string, res: RebirthRunResult) {
  const r = await db.run('INSERT OR IGNORE INTO asset_links(from_id, to_id, relation, evidence_url, found_at) VALUES (?,?,?,?,?)', [from, to, relation, evidence, at]);
  res.linked += r.changes;
}

async function discover(db: Db, at: string, now: Date, res: RebirthRunResult) {
  const before = (await db.get<{ n: number }>('SELECT COUNT(*) n FROM domain_rebirth'))!.n;
  const idle = nowIso(new Date(now.getTime() - 182 * DAY));
  const repos = await db.all<{ asset_id: string; full_name: string; html_url: string; homepage: string | null; sites: string | null }>(
    `SELECT r.asset_id, r.full_name, r.html_url, r.homepage, (SELECT json_group_array(url) FROM repo_site_urls s WHERE s.asset_id=r.asset_id) AS sites
     FROM repositories r JOIN assets a ON a.id=r.asset_id
     WHERE a.status <> 'REJECTED' AND (r.archived=1 OR r.maintainer_wanted=1 OR r.deprecation_notice IS NOT NULL OR COALESCE(r.last_commit_at, r.pushed_at) < ?)`,
    [idle],
  );
  for (const r of repos) {
    const cands: Array<[string, string]> = [];
    if (r.homepage) cands.push([r.homepage, 'homepage']);
    for (const u of JSON.parse(r.sites ?? '[]') as string[]) cands.push([u, 'readme_site']);
    for (const [url, rel] of cands) {
      const d = projectDomain(url);
      if (!d) continue;
      const id = await ensureDomainAsset(db, d, `${r.full_name} の公式サイトとして記載されていたドメイン（取得しても旧サイトの著作権・商標は移らない）`, at);
      await link(db, r.asset_id, id, rel, rel === 'homepage' ? r.html_url : `${r.html_url}#readme`, at, res);
    }
  }
  // domains already in ATLAS (dormant-site seeds) and the sites that used them
  for (const d of await db.all<{ asset_id: string; domain: string }>("SELECT d.asset_id, d.domain FROM domains d JOIN assets a ON a.id=d.asset_id WHERE a.status <> 'REJECTED'")) {
    await db.run('INSERT OR IGNORE INTO domain_rebirth(asset_id, domain) VALUES (?, ?)', [d.asset_id, d.domain]);
  }
  for (const s of await db.all<{ id: string; url: string }>("SELECT id, url FROM assets WHERE asset_type IN ('acquisition','website') AND url IS NOT NULL")) {
    const d = projectDomain(s.url);
    const dom = d ? await db.get<{ asset_id: string }>('SELECT asset_id FROM domain_rebirth WHERE domain=?', [d]) : null;
    if (dom) await link(db, s.id, dom.asset_id, 'same_site', s.url, at, res);
  }
  res.discovered = (await db.get<{ n: number }>('SELECT COUNT(*) n FROM domain_rebirth'))!.n - before;
}

// ------------------------------------------------------------------ 2. registration state
async function checkDomains(db: Db, c: Clients, tlds: Set<string> | null, at: string, now: Date, limit: number, res: RebirthRunResult, log: (m: string) => void) {
  const rows = await db.all<{ asset_id: string; domain: string; availability: string; checked: string | null }>('SELECT asset_id, domain, availability, availability_checked_at AS checked FROM domain_rebirth');
  const priority = new Set((await pendingDeepDives(db, ['domain'])).map((d) => d.assetId));
  const due = rows
    .map((r) => {
      const age = r.checked ? now.getTime() - Date.parse(r.checked) : Infinity;
      const watch = WATCH_STATES.has(r.availability as AvailabilityState) || r.availability === 'unknown';
      const isDue = priority.has(r.asset_id) || !r.checked || age >= (watch ? 0.8 : 7) * DAY;
      return { ...r, isDue, rank: priority.has(r.asset_id) ? -3 : !r.checked ? -2 : watch ? -1 : -age };
    })
    .filter((r) => r.isDue)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit);
  let fails = 0;
  for (const r of due) {
    await assertNotKilled(db);
    if (fails >= 5) {
      res.errors.push(`rdap: aborted after 5 consecutive failures (${due.length - due.indexOf(r)} skipped)`);
      break;
    }
    let summary: RdapSummary | null = null;
    let restricted = false;
    try {
      summary = await rdapDomain(c.rdap, r.domain);
      fails = 0;
    } catch (e) {
      if (e instanceof HttpError && e.status === 403) restricted = true;
      else {
        fails++;
        res.errors.push(`rdap ${r.domain}: ${String(e).slice(0, 160)}`);
        continue;
      }
    }
    const tld = r.domain.split('.').at(-1)!;
    const av = classifyAvailability(summary, { tldHasRdap: tlds ? tlds.has(tld) : null, restricted }, now);
    await db.run('UPDATE domain_rebirth SET availability=?, availability_reason=?, availability_checked_at=? WHERE asset_id=?', [av.state, av.reason, at, r.asset_id]);
    if (summary?.registered) await db.run('UPDATE domains SET registrar=?, registered_at=?, expires_at=?, rdap_status=? WHERE asset_id=?', [summary.registrar, summary.registeredAt, summary.expiresAt, JSON.stringify(summary.status), r.asset_id]);
    if (av.state !== r.availability) {
      await addHistory(db, r.asset_id, 'availability', AVAILABILITY_JA[r.availability as AvailabilityState] ?? r.availability, AVAILABILITY_JA[av.state], at);
      await addEvidence(db, r.asset_id, { evidence_type: 'domain_registration', period: 'current', claim: `登録状態（RDAP）: ${AVAILABILITY_JA[av.state]}`, value: av.reason, url: `https://rdap.org/domain/${r.domain}`, retrieved_at: at, confidence: av.state === 'unknown' || av.state === 'restricted' ? 'low' : 'high', claim_type: 'measured' });
      if (r.checked) res.changes.push({ domain: r.domain, from: r.availability, to: av.state });
    }
    res.checked++;
    log(`${r.domain}: ${av.state}`);
  }
}

// ------------------------------------------------------------------ 3. operating history, spam, back-link
async function historyChecks(db: Db, http: HttpClient, at: string, now: Date, spamLimit: number, res: RebirthRunResult, log: (m: string) => void) {
  // Wayback CDX summary for domains never / not recently summarised (30 days), watch-list first
  const rows = await db.all<{ asset_id: string; domain: string; availability: string; wayback_checked_at: string | null; spam_checked_at: string | null; spam_status: string }>(
    'SELECT asset_id, domain, availability, wayback_checked_at, spam_checked_at, spam_status FROM domain_rebirth',
  );
  const watchFirst = (a: { availability: string }, b: { availability: string }) => Number(WATCH_STATES.has(b.availability as AvailabilityState)) - Number(WATCH_STATES.has(a.availability as AvailabilityState));
  const wbDue = rows.filter((r) => !r.wayback_checked_at || now.getTime() - Date.parse(r.wayback_checked_at) > 30 * DAY).sort(watchFirst).slice(0, 60);
  let fails = 0;
  for (const r of wbDue) {
    if (fails >= 4) break;
    await assertNotKilled(db);
    try {
      const w = await waybackSummary(http, r.domain);
      fails = 0;
      const activeYears = Object.keys(w.years).length;
      await db.run('UPDATE domain_rebirth SET wayback=?, wayback_checked_at=? WHERE asset_id=?', [JSON.stringify({ ...w, activeYears }), at, r.asset_id]);
      await db.run('UPDATE domains SET wayback_first=?, wayback_last=?, wayback_captures=? WHERE asset_id=?', [w.first, w.last, w.captures, r.asset_id]);
      if (w.captures) await addEvidence(db, r.asset_id, { evidence_type: 'web_archive', period: 'past', claim: 'Wayback 保存期間と保存回数（月単位）', value: `${w.first?.slice(0, 10)} 〜 ${w.last?.slice(0, 10)}・${w.captures}回・${activeYears}年分`, url: `https://web.archive.org/web/*/${r.domain}`, retrieved_at: at, confidence: 'high', claim_type: 'measured' });
      res.wayback++;
    } catch (e) {
      fails++;
      res.errors.push(`wayback ${r.domain}: ${String(e).slice(0, 160)}`);
    }
  }
  // spam / repurposing / back-link: only for domains that could actually be obtained (or are close), every 90 days
  const spamDue = rows
    .filter((r) => WATCH_STATES.has(r.availability as AvailabilityState) && (!r.spam_checked_at || now.getTime() - Date.parse(r.spam_checked_at) > 90 * DAY))
    .slice(0, spamLimit);
  for (const r of spamDue) {
    if (fails >= 4) break;
    await assertNotKilled(db);
    try {
      const caps = await waybackYearlyCaptures(http, r.domain);
      const pick = [...new Map([caps[0], caps[Math.floor(caps.length / 2)], caps.at(-1)].filter((x) => !!x).map((x) => [x!.timestamp, x!])).values()];
      const pages: ArchivedPage[] = [];
      for (const cap of pick) pages.push(await waybackPage(http, cap));
      fails = 0;
      const repos = await db.all<{ from_id: string; full_name: string; name: string }>("SELECT l.from_id, r.full_name, a.name FROM asset_links l JOIN repositories r ON r.asset_id=l.from_id JOIN assets a ON a.id=l.from_id WHERE l.to_id=?", [r.asset_id]);
      const spam = spamCheck(pages, repos.flatMap((x) => [x.name.split('/').at(-1)!, x.full_name]).concat(r.domain.split('.')[0]!));
      for (const x of repos) if (pages.some((p) => p.githubRepos.includes(x.full_name.toLowerCase()))) await db.run('UPDATE asset_links SET verified=1 WHERE from_id=? AND to_id=?', [x.from_id, r.asset_id]);
      await db.run('UPDATE domain_rebirth SET spam_status=?, spam=?, spam_checked_at=? WHERE asset_id=?', [
        spam.status,
        JSON.stringify({ checked: spam.checked, findings: spam.findings, pages: pages.map((p) => ({ timestamp: p.timestamp, title: p.title, lang: p.lang, archiveUrl: p.archiveUrl })) }),
        at,
        r.asset_id,
      ]);
      if (spam.status !== r.spam_status) await addHistory(db, r.asset_id, 'spam_history', r.spam_status, spam.status, at);
      res.spamChecked++;
      log(`${r.domain}: spam=${spam.status} pages=${pages.length}`);
    } catch (e) {
      fails++;
      res.errors.push(`wayback-pages ${r.domain}: ${String(e).slice(0, 160)}`);
    }
  }
}

// ------------------------------------------------------------------ 4. reference prices
async function refreshPrices(db: Db, http: HttpClient, at: string, now: Date, res: RebirthRunResult) {
  const last = (await db.get<{ t: string | null }>('SELECT MAX(fetched_at) t FROM tld_prices'))?.t;
  if (last && now.getTime() - Date.parse(last) < 7 * DAY) return;
  try {
    const prices = await porkbunPricing(http);
    for (const [tld, p] of Object.entries(prices)) {
      await db.run('INSERT INTO tld_prices(tld, registration, renewal, currency, source, fetched_at) VALUES (?,?,?,?,?,?) ON CONFLICT(tld) DO UPDATE SET registration=excluded.registration, renewal=excluded.renewal, fetched_at=excluded.fetched_at', [tld, p.registration, p.renewal, 'USD', 'porkbun-pricing', at]);
      res.priced++;
    }
  } catch (e) {
    res.errors.push(`price: ${String(e).slice(0, 160)}`);
  }
}

// ------------------------------------------------------------------ 5. evaluate
interface LinkedRepo { license_text: string | null; asset_id: string; full_name: string; owner_login: string | null; stars: number | null; language: string | null; license_spdx: string | null; package_usage: string | null; relation: string; verified: number; breakdown: string | null; category: string | null }

export async function evaluateDomains(db: Db, at: string, now = new Date()): Promise<number> {
  const rows = await db.all<{ asset_id: string; domain: string; availability: string; wayback: string | null; spam_status: string }>('SELECT asset_id, domain, availability, wayback, spam_status FROM domain_rebirth');
  const prices = new Map((await db.all<{ tld: string; registration: string; renewal: string; fetched_at: string }>('SELECT tld, registration, renewal, fetched_at FROM tld_prices')).map((p) => [p.tld, p]));
  let n = 0;
  for (const r of rows) {
    const repos = await db.all<LinkedRepo>(
      `SELECT r.asset_id, r.full_name, r.owner_login, r.stars, r.language, r.license_spdx, r.package_usage, l.relation, l.verified,
         (SELECT breakdown FROM evaluations e WHERE e.asset_id=r.asset_id ORDER BY e.id DESC LIMIT 1) AS breakdown,
         (SELECT license_category FROM license_records lr WHERE lr.asset_id=r.asset_id ORDER BY lr.checked_at DESC LIMIT 1) AS category,
         (SELECT license_text FROM license_records lr WHERE lr.asset_id=r.asset_id ORDER BY lr.checked_at DESC LIMIT 1) AS license_text
       FROM asset_links l JOIN repositories r ON r.asset_id=l.from_id WHERE l.to_id=? ORDER BY l.verified DESC, r.stars DESC`,
      [r.asset_id],
    );
    const best = repos[0] ?? null;
    const linkage: Linkage = !best ? 'none' : repos.some((x) => x.verified) ? 'backlink' : repos.some((x) => x.relation === 'homepage') ? 'homepage' : 'readme';
    const crit = best?.breakdown ? (JSON.parse(best.breakdown) as { criteria?: Array<{ label: string; points: number | null; max: number }> }).criteria ?? [] : [];
    const ratio = (re: RegExp) => { const x = crit.find((c) => re.test(c.label)); return x && x.points != null ? x.points / x.max : null; };
    const lc = (best?.category as LicenseCategory | null) ?? (best ? judgeLicense({ spdx: best.license_spdx }).category : null);
    const downloads = best?.package_usage ? ((JSON.parse(best.package_usage) as { downloads?: number | null }).downloads ?? null) : null;
    const wb = r.wayback ? (JSON.parse(r.wayback) as { activeYears: number; captures: number; last: string | null }) : null;
    const av = r.availability as AvailabilityState;
    const names = [...new Set([best?.full_name.split('/')[1], r.domain.split('.')[0]].filter((x): x is string => !!x))];
    const rights = assessRights({ domain: r.domain, availability: av, repo: best ? { fullName: best.full_name, owner: best.owner_login, licenseCategory: lc, spdx: best.license_spdx } : null, names });
    if (best) {
      const lt = verifyLicenseText(best.license_spdx, best.license_text);
      const code = rights[2]!;
      code.summary = `${code.summary}。${lt.note}`;
      if (lt.status === 'mismatch' && code.status === 'ok') code.status = 'conditional';
    }
    const score = rebirthScore({
      availability: av,
      wayback: wb,
      spam: r.spam_status as SpamStatus,
      linkage,
      repo: best ? { stars: best.stars ?? 0, demandRatio: ratio(/現在の需要/), downloads, licenseCategory: lc, language: best.language, synergyRatio: ratio(/相乗/) } : null,
    }, now);
    const tld = r.domain.split('.').slice(1).join('.');
    const price = prices.get(tld) ?? prices.get(r.domain.split('.').at(-1)!);
    const cost = {
      registration: price ? { amount: price.registration, renewal: price.renewal, currency: 'USD', basis: 'Porkbun 公開価格（通常登録の参考価格）', asOf: price.fetched_at.slice(0, 10) } : null,
      registrationNote: av === 'pending_delete' || av === 'redemption' || av === 'expired_grace' ? '削除後の取得予約・オークションの価格は含まない（各社で要確認・承認が必要）' : av === 'available_maybe' ? 'プレミアム価格・予約語の場合は異なる。レジストラで要確認' : '登録中のため、取得するなら登録者との交渉価格（未確認）',
      rebuild: !best ? '大（推定）: コードがなく、新しい内容とサービスを一から作る必要がある' : rights[2]!.status === 'ok' || rights[2]!.status === 'conditional' ? `小〜中（推定）: ${best.full_name} をライセンスの範囲でフォークし、新しい名称で再構築` : '中〜大（推定）: コードはあるがフォークできないため、独自実装が必要',
      monetization: [
        best ? 'OSS の継続版をホスティング提供（SaaS）・サポート契約・スポンサー' : null,
        '新しい名称での情報サイト・ツールとして独自コンテンツで運営',
        'OSSALT の掲載情報・比較データとして活用',
      ].filter(Boolean),
      monetizationNote: 'いずれも未検証の仮説。旧サイトの売上・アクセス数は把握していない',
    };
    await db.run(
      'UPDATE domain_rebirth SET linkage=?, rights=?, cost=?, score=?, excluded=?, parts=?, notes=?, rules=?, evaluated_at=? WHERE asset_id=?',
      [linkage, JSON.stringify(rights), JSON.stringify(cost), score.score, score.excluded, JSON.stringify(score.parts), JSON.stringify(score.notes), score.rules, at, r.asset_id],
    );
    n++;
  }
  return n;
}
