// site-treasure:v1 / site-treasure-research:v1 — pure rules + loader.
// Fixtures are synthetic shapes modelled on the seed data (never the real seed rows themselves).
import { describe, it, expect } from 'vitest';
import { siteTreasure, type SiteTreasureFacts } from '../../src/core/site-treasure.ts';
import { loadSiteTreasure } from '../../src/pipeline/site-treasure.ts';
import { memDb } from '../helpers.ts';

const base = (o: Partial<SiteTreasureFacts> = {}): SiteTreasureFacts => ({
  id: 'x', name: 'TestSite', url: 'https://example.com', origin: 'dormant_seed',
  status: 'shut_down', statusDate: '2024-06-01', statusSourceUrl: 'https://example.com/notice',
  pastOperation: 'テスト用サービス', operatingPeriod: '2019–2024', reasonStopped: '収益化できず',
  remainingDemand: null, traction: [], acquisitionRoute: null, routeRationale: null, rightsNotes: null,
  rebuildIdea: null, monetizationAfter: null, askingPrice: null, transferOffer: null, includes: [],
  category: null, repoUrl: null, codeLicense: null, contentLicense: null, repoStars: null,
  legalRisk: null, rebirthScore: null, rebirthExcluded: null,
  domain: { host: 'example.com', availability: null, availabilityReason: null, spamStatus: null, expiresAt: null, registrar: null, rdapStatus: [], referencePrice: null, waybackFirst: null, waybackLast: null, waybackCaptures: null },
  checkedAt: null, ...o,
});
const claim = (metric: string, value: string, claimType = 'reported_by_operator') => ({ metric, value, claimType, sourceUrl: 'https://example.com/src' });

describe('siteTreasure (pure rules)', () => {
  it('a stopped service with sourced traction, a demand analysis and a rebuild idea is a candidate: 作り直せる', () => {
    const t = siteTreasure(base({
      traction: [claim('MRR at shutdown', '$32k'), claim('Paying customers at shutdown', '800+')],
      remainingDemand: '代替を探す需要が残る（種データの分析）',
      acquisitionRoute: 'D', rebuildIdea: '小さい受け皿から作り直す', monetizationAfter: '月額課金',
    }));
    expect(t.candidate).toBe(true);
    expect(t.sheet.verdict).toBe('作り直せる');
    const methods = t.sheet.routes.map((r) => r.method);
    expect(methods.some((m) => m.includes('作り直す'))).toBe(true);
    expect(methods.some((m) => m.includes('ドメイン'))).toBe(true); // domain route is always compared when the host is known
    expect(methods.some((m) => m.includes('譲渡'))).toBe(false); // no transfer offer recorded
    // unknowns always name what is NOT measured
    expect(t.sheet.unknowns.join(' ')).toContain('商標');
    expect(t.sheet.unknowns.join(' ')).toContain('検索需要の実測');
    // the demand analysis is labelled analysis, never measurement
    expect(t.sheet.demandEvidence.join(' ')).toContain('実測ではない');
  });

  it('a for-sale brand asset whose seed says "not a rebuild" is 譲渡のみ意味がある, with the asking price quoted', () => {
    const t = siteTreasure(base({
      status: 'for_sale', acquisitionRoute: 'A', askingPrice: '$79,000',
      rebuildIdea: 'Not a rebuild — acquire and re-platform the existing service',
      traction: [claim('Monthly visitors', '1.2M', 'third_party_estimate')],
      remainingDemand: 'ブランド流入が残る（種データの分析）',
    }));
    expect(t.sheet.verdict).toBe('譲渡のみ意味がある');
    const transfer = t.sheet.routes.find((r) => r.method.includes('譲渡'))!;
    expect(transfer.cost).toContain('$79,000');
    expect(transfer.approval).toContain('承認制');
    expect(t.sheet.routes.some((r) => r.method.includes('作り直す'))).toBe(false);
  });

  it('open code with no recorded demand is NOT a candidate (verdict 未確認, code-reuse route only)', () => {
    const t = siteTreasure(base({
      origin: 'rebirth_seed', category: 'closed_site_code_on_github', transferOffer: 'open_source_only',
      repoUrl: 'https://github.com/example/send', codeLicense: 'MPL-2.0', traction: [],
    }));
    expect(t.candidate).toBe(false);
    expect(t.sheet.verdict).toBe('未確認');
    expect(t.sheet.routes.map((r) => r.method).some((m) => m.includes('公開コード'))).toBe(true);
    expect(t.reason).toContain('需要の証拠');
  });

  it('an operating site is 参考のみ and never a candidate', () => {
    const t = siteTreasure(base({ origin: 'rebirth_seed', status: 'active_oss', category: 'oss_full_site', traction: [claim('users', '1M')] }));
    expect(t.candidate).toBe(false);
    expect(t.sheet.verdict).toBe('参考のみ');
  });

  it('a spam-history domain is 使えない even with demand evidence', () => {
    const t = siteTreasure(base({
      traction: [claim('users', '10k')], remainingDemand: '需要あり',
      domain: { ...base().domain, spamStatus: 'spam' },
    }));
    expect(t.candidate).toBe(false);
    expect(t.sheet.verdict).toBe('使えない');
  });

  it('an acquirable domain with demand but no rebuild/transfer path is ドメイン取得を検討', () => {
    const t = siteTreasure(base({
      traction: [claim('users', '5k')], transferOffer: 'none',
      domain: { ...base().domain, availability: 'pending_delete' },
    }));
    expect(t.sheet.verdict).toBe('ドメイン取得を検討');
    const dom = t.sheet.routes.find((r) => r.method.includes('ドメイン'))!;
    expect(dom.rightsDuty).toContain('著作権・商標・顧客は移らない');
    expect(dom.approval).toContain('承認制');
  });

  it('priority grows with sourced traction and claim strength (ordering key, labelled parts)', () => {
    const none = siteTreasure(base());
    const weak = siteTreasure(base({ traction: [claim('users', '1k', 'unverified')] }));
    const strong = siteTreasure(base({ traction: [claim('users', '1k')], remainingDemand: '需要あり' }));
    expect(strong.priority).toBeGreaterThan(weak.priority);
    expect(weak.priority).toBeGreaterThan(none.priority);
    expect(strong.parts.every((p) => p.points <= p.max)).toBe(true);
  });
});

describe('loadSiteTreasure (loader)', () => {
  it('targets dormant_site acquisitions and seed rebirth rows only, and ranks candidates', async () => {
    const db = await memDb();
    const at = '2026-01-01T00:00:00Z';
    await db.run("INSERT INTO assets(id, asset_type, canonical_key, name, url, status, first_seen_at, last_checked_at) VALUES ('a1','acquisition','https://gummy.example','GummyLike','https://gummy.example','NEW',?,?)", [at, at]);
    await db.run(`INSERT INTO acquisitions(asset_id, kind, past_operation, operating_period, site_status, status_source_url, status_date, reason_stopped, remaining_demand, acquisition_route, rebuild_idea, monetization_after)
      VALUES ('a1','dormant_site','Reddit調査SaaS','2020–2025','shut_down','https://example.com/n','2025-06-01','収益化','代替を探す需要が残る','D','小さい受け皿から作り直す','月額課金')`);
    await db.run("INSERT INTO financial_claims(asset_id, metric, value, claim_type, source_url, recorded_at) VALUES ('a1','MRR at shutdown','$32k','reported_by_operator','https://example.com/x',?)", [at]);
    // a listing-kind acquisition is NOT a target
    await db.run("INSERT INTO assets(id, asset_type, canonical_key, name, url, status, first_seen_at, last_checked_at) VALUES ('a2','acquisition','https://listing.example','Listing','https://listing.example','NEW',?,?)", [at, at]);
    await db.run("INSERT INTO acquisitions(asset_id, kind, site_status) VALUES ('a2','listing','for_sale')");
    const res = await loadSiteTreasure(db);
    expect(res.targets).toBe(1);
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0]!.name).toBe('GummyLike');
    expect(res.candidates[0]!.sheet.verdict).toBe('作り直せる');
    expect(res.candidates[0]!.sheet.demandEvidence.join(' ')).toContain('$32k');
  });
});
