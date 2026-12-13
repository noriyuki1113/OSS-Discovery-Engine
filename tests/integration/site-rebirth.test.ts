// FULL WEBSITE REBIRTH ENGINE. MOCK DATA IS TEST-ONLY: every record and response below is synthetic.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memDb, noSleep } from '../helpers.ts';
import { HttpClient } from '../../src/collectors/http.ts';
import { parseCoverage } from '../../src/collectors/public-apis.ts';
import { assessComponents, assignRankTiers, estimateCost, priceToJpy, scoreSite, stackFromRepo, summarize, type SiteFacts } from '../../src/core/site-rebirth.ts';
import { siteRebirth } from '../../src/pipeline/site-rebirth.ts';
import { handleApi, type AppEnv } from '../../src/server/app.ts';

const NOW = new Date('2026-12-13T00:00:00Z');
const base = (o: Partial<SiteFacts> = {}): SiteFacts => ({
  category: 'shut_down_service', transferOffer: 'open_source_only', includes: ['code'], askingPrice: null,
  repo: { fullName: 'test-owner/fixture-site', licenseCategory: 'network_copyleft', spdx: 'AGPL-3.0', stack: { frontend: true, backend: true, database: true, basis: 'test' }, hasDocs: true },
  contentLicense: null, domainState: null, domainPriceUsd: null, wayback: null, commonCrawl: null, traction: [], ...o,
});
const comp = (f: SiteFacts, k: string) => assessComponents(f).find((c) => c.key === k)!;

describe('rules', () => {
  it('judges 13 components, each with obtainability, method, rights and cost', () => {
    const c = assessComponents(base());
    expect(c.map((x) => x.key)).toEqual(['domain', 'frontend', 'backend', 'database', 'articles', 'images', 'design', 'source', 'repository', 'trademark', 'manual', 'traffic', 'revenue']);
    for (const x of c) for (const k of ['obtainable', 'method', 'rights', 'cost', 'restorable', 'reuse'] as const) expect(x[k]).toBeTruthy();
  });

  it('keeps restorability and legal reuse apart: archived pages are restorable but not reusable', () => {
    const f = base({ wayback: { html: 1200, images: 300, styles: 20, scripts: 40, other: 5, capped: false, first: '2015-01-01', last: '2024-01-01' } });
    const a = comp(f, 'articles');
    expect(a.restorable).toBe('partial');
    expect(a.reuse).toBe('permission_required');
    expect(a.reuseTarget).toBe(false);
    expect(comp(f, 'images').reuseTarget).toBe(false);
    // open code is both restorable and reusable
    expect(comp(f, 'source')).toMatchObject({ restorable: 'full', reuse: 'allowed', reuseTarget: true });
    // explicitly licensed content becomes a reuse target; NC licences do not
    expect(comp(base({ contentLicense: 'CC-BY-SA-4.0' }), 'articles').reuseTarget).toBe(true);
    expect(comp(base({ contentLicense: 'CC-BY-NC-4.0' }), 'articles').reuseTarget).toBe(false);
  });

  it('never treats a database with user data, the brand or the domain as freely reusable', () => {
    const f = base();
    expect(comp(f, 'database').reuseTarget).toBe(false);
    expect(comp(f, 'trademark').reuseTarget).toBe(false);
    expect(comp(f, 'domain').reuseTarget).toBe(false);
    expect(comp(base({ subdomainOf: 'parent.example' }), 'domain')).toMatchObject({ obtainable: 'no', reuse: 'prohibited' });
  });

  it('code without an open licence, and no transfer offer, is excluded', () => {
    const f = base({ transferOffer: 'none', repo: { ...base().repo!, licenseCategory: 'non_commercial' as never, spdx: 'CC-BY-NC-SA-4.0' } });
    const c = assessComponents(f);
    const s = scoreSite(f, c, estimateCost(f, c), { demandRatio: null, stars: null, synergyRatio: null, spam: null });
    expect(s.score).toBeNull();
    expect(s.excluded).toMatch(/再利用できる資産がない/);
  });

  it('converts stated prices for the budget filter, and leaves unclear ones unknown', () => {
    expect(priceToJpy('Free')).toBe(0);
    expect(priceToJpy('USD 300')).toBe(45_000);
    expect(priceToJpy('$1 starting bid')).toBe(150);
    expect(priceToJpy('3万円')).toBe(30_000);
    expect(priceToJpy('make an offer')).toBeNull();
    expect(priceToJpy(null)).toBeNull();
  });

  it('tiers: an operating site is a code reference, never a deep-dive / top candidate; top is at most 5', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, score: 60 + (i % 5), tiers: ['low_cost' as const], sourced: true, operating: i === 0, stars: i, formalTransfer: true }));
    const t = assignRankTiers(rows);
    expect(t.get('s0')).toEqual(['low_cost']);
    expect([...t.values()].filter((x) => x.includes('top'))).toHaveLength(5);
    expect([...t.values()].filter((x) => x.includes('deep'))).toHaveLength(20);
    // unsourced candidates never get ranked
    expect(assignRankTiers([{ id: 'x', score: 90, tiers: ['low_cost'], sourced: false }]).get('x')).toEqual(['low_cost']);
  });

  it('detects layers from language and topics (estimate) and summarises both axes', () => {
    expect(stackFromRepo('Ruby', ['forum'])).toMatchObject({ frontend: true, backend: true, database: true, siteLike: true });
    expect(stackFromRepo('JavaScript', [])).toMatchObject({ frontend: true, backend: false });
    const s = summarize(assessComponents(base()));
    expect(s.restorability).toMatch(/^高/);
    expect(s.legalReuse).toMatch(/再利用可 \d+件/);
  });

  it('parses Wayback coverage by type', () => {
    const c = parseCoverage(JSON.stringify([['timestamp', 'mimetype'], ['20150101000000', 'text/html'], ['20160101000000', 'image/png'], ['20170101000000', 'text/css'], ['20180101000000', 'application/javascript'], ['20190101000000', 'application/pdf']]), 100);
    expect(c).toMatchObject({ html: 1, images: 1, styles: 1, scripts: 1, other: 1, capped: false, first: '2015-01-01', last: '2019-01-01' });
  });
});

describe('pipeline', () => {
  const seedFile = (records: unknown[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-site-'));
    const f = join(dir, 'site_rebirth.json');
    writeFileSync(f, JSON.stringify(records));
    return f;
  };
  const good = {
    name: 'TEST FIXTURE closed site', url: 'https://fixture-closed.example', category: 'closed_site_code_on_github', past_operation: 'test-only fixture',
    status: 'shut_down', status_source_url: 'https://fixture-closed.example/closing', repo_url: 'https://github.com/test-owner/fixture-closed', code_license: 'MIT',
    transfer_offer: 'open_source_only', includes: ['code'], stack: { frontend: true, backend: true, database: false, basis: 'test' },
    sources: [{ url: 'https://fixture-closed.example/closing', type: 'announcement' }], checked_at: '2026-12-13',
  };
  const net = () => {
    const urls: string[] = [];
    const fn = (async (u: string | URL | Request) => {
      urls.push(String(u));
      if (String(u).startsWith('https://web.archive.org/cdx/')) return new Response(JSON.stringify([['timestamp', 'mimetype'], ['20150101000000', 'text/html'], ['20200101000000', 'image/png']]), { status: 200 });
      if (String(u) === 'https://index.commoncrawl.org/collinfo.json') return new Response(JSON.stringify([{ id: 'CC-MAIN-TEST', 'cdx-api': 'https://index.commoncrawl.org/CC-MAIN-TEST-index' }]), { status: 200 });
      if (String(u).startsWith('https://index.commoncrawl.org/CC-MAIN-TEST-index')) return new Response('{"url":"a"}\n{"url":"b"}\n', { status: 200 });
      return new Response('not found', { status: 404 });
    }) as typeof fetch;
    return { fn, urls, client: () => new HttpClient({ fetchImpl: fn, sleepImpl: noSleep, maxRetries: 0, headers: {} }) };
  };

  it('imports only sourced seeds, checks archives politely, evaluates, and never contacts the site', async () => {
    const db = await memDb();
    const n = net();
    const listing = { ...good, name: 'TEST FIXTURE listing', url: 'https://flippa.com/123-fixture', category: 'cheap_sale', transfer_offer: 'for_sale', asking_price: 'USD 200', repo_url: null, code_license: null, stack: null, status_source_url: 'https://flippa.com/123-fixture' };
    const r = await siteRebirth(db, { seedFile: seedFile([good, { ...good, name: 'no sources', sources: [] }, { ...good, name: 'bad url', status_source_url: 'javascript:alert(1)' }, listing]), http: { wayback: n.client(), commoncrawl: n.client() }, now: NOW });
    expect(r.seeded).toBe(2);
    expect(r.rejected).toHaveLength(2);
    expect(r.archived).toBe(1); // the listing has no own domain
    expect(r.crawled).toBe(1);
    expect(n.urls.every((u) => u.startsWith('https://web.archive.org/') || u.startsWith('https://index.commoncrawl.org/'))).toBe(true);
    const rows = await db.all<{ name: string; domain: string | null; score: number | null; components: string; tiers: string; restorability: string; legal_reuse: string }>('SELECT a.name, s.domain, s.score, s.components, s.tiers, s.restorability, s.legal_reuse FROM site_rebirth s JOIN assets a ON a.id=s.asset_id ORDER BY a.name');
    expect(rows.map((x) => x.domain)).toEqual(['fixture-closed.example', null]);
    expect(JSON.parse(rows[0]!.components)).toHaveLength(13);
    expect(JSON.parse(rows[0]!.tiers)).toEqual(expect.arrayContaining(['low_cost', 'oss_full']));
    expect(JSON.parse(rows[1]!.tiers)).toContain('low_cost'); // USD 200 ≈ 30,000円
    // the closed site's domain is handed to DOMAIN REBIRTH for registration checks
    expect(await db.get("SELECT domain FROM domain_rebirth WHERE domain='fixture-closed.example'")).toBeTruthy();
    // re-running does not re-request archives within 30 days
    const before = n.urls.length;
    await siteRebirth(db, { seedFile: seedFile([good]), http: { wayback: n.client(), commoncrawl: n.client() }, now: NOW });
    expect(n.urls.length).toBe(before);
  });
});

describe('API', () => {
  const ORIGIN = 'http://127.0.0.1:8787';
  const call = (e: AppEnv, path: string, body?: unknown) =>
    handleApi(new Request(`${ORIGIN}${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-atlas-csrf': '1' } }), e);

  it('lists tiers, drafts a 12-section plan and creates approval requests without executing anything', async () => {
    const db = await memDb();
    const e = { db, ENVIRONMENT: 'local', OWNER_EMAILS: 'owner@example.com' } as AppEnv;
    const f = mkdtempSync(join(tmpdir(), 'atlas-site-'));
    writeFileSync(join(f, 's.json'), JSON.stringify([{
      name: 'TEST FIXTURE site', url: 'https://fixture-api.example', category: 'shut_down_service', status: 'shut_down', status_source_url: 'https://fixture-api.example/bye',
      repo_url: 'https://github.com/test-owner/fixture-api', code_license: 'MIT', transfer_offer: 'open_source_only', includes: ['code'], stack: { frontend: true, backend: true, database: true },
      sources: [{ url: 'https://fixture-api.example/bye', type: 'announcement' }], checked_at: '2026-12-13',
    }]));
    await siteRebirth(db, { seedFile: join(f, 's.json'), now: NOW, archiveLimit: 0, crawlLimit: 0 });
    const list = (await (await call(e, '/api/site-rebirth?tier=all')).json()) as { total: number; items: Array<{ id: string }>; tierCounts: Record<string, number> };
    expect(list.total).toBe(1);
    expect(list.tierCounts.low_cost).toBe(1);
    const id = list.items[0]!.id;
    const passport = (await (await call(e, `/api/assets/${id}`)).json()) as { site: { category: string } | null };
    expect(passport.site?.category).toBe('shut_down_service');
    const plan = (await (await call(e, `/api/assets/${id}/action`, { action: 'gen_site_plan' })).json()) as { output: string };
    for (const s of ['機能分析', '現在の市場需要', '競合分析', '技術スタック刷新', 'DB再構築', 'セキュリティ改善', 'UI/UX改善', 'モバイル対応', 'SEO改善', 'AIによる自動運営', '収益化戦略', '将来的な売却戦略']) expect(plan.output).toContain(s);
    expect(plan.output).toContain('現状: 運営終了');
    expect((await call(e, `/api/assets/${id}/action`, { action: 'request_site_approval', kind: 'wire_money' })).status).toBe(400);
    for (const kind of ['negotiate', 'run_code', 'publish']) {
      const r = (await (await call(e, `/api/assets/${id}/action`, { action: 'request_site_approval', kind })).json()) as { output: string };
      expect(r.output).toMatch(/行いません/);
    }
    const ap = await db.all<{ action: string; status: string }>('SELECT action, status FROM approvals ORDER BY id');
    expect(ap).toEqual([{ action: 'transfer_negotiation', status: 'pending' }, { action: 'run_third_party_code', status: 'pending' }, { action: 'publish_restored_site', status: 'pending' }]);
  });
});

describe('risk', () => {
  it('a high terms/legal risk keeps a candidate out of deep and top; a medium risk out of top only', () => {
    const rows = [
      { id: 'hi', score: 90, tiers: ['low_cost' as const], sourced: true, legalRisk: 'high' as const },
      { id: 'mid', score: 89, tiers: ['low_cost' as const], sourced: true, legalRisk: 'medium' as const, formalTransfer: true },
      { id: 'ok', score: 70, tiers: ['low_cost' as const], sourced: true, formalTransfer: true },
      { id: 'oss', score: 80, tiers: ['low_cost' as const], sourced: true },
    ];
    const t = assignRankTiers(rows);
    expect(t.get('hi')).toEqual(['low_cost']);
    expect(t.get('mid')).toEqual(['low_cost', 'deep']);
    expect(t.get('ok')).toEqual(['low_cost', 'deep', 'top']);
    // no formal transfer path (open source only / unknown): researched, never proposed for acquisition
    expect(t.get('oss')).toEqual(['low_cost', 'deep']);
  });
});
