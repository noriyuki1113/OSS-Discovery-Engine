import { describe, expect, it } from 'vitest';
import { bandFor, finalize, isContentCollection, scoreDataset, synergyMatches, scoreOss, scoreWeb, HOLD_THRESHOLD, type RepoFacts, type WebFacts, type CriterionResult } from '../../src/core/scoring.ts';

const NOW = new Date('2026-12-12T00:00:00Z');
const repo = (o: Partial<RepoFacts> = {}): RepoFacts => ({
  fullName: 'acme/palette-studio', description: 'Self-hosted color palette design tool', topics: ['design', 'color', 'self-hosted'], language: 'TypeScript',
  stars: 8000, forks: 600, sizeKb: 3000, createdAt: '2019-01-01T00:00:00Z', lastActivityAt: '2024-01-01T00:00:00Z', archived: false, openIssues: 120,
  recentIssueActivity: 25, contributors: 40, releases: 1, hasCi: true, hasTests: true, packageDownloadsMonthly: null, packageDeprecated: null, dependentsHint: null,
  licenseCategory: 'permissive', ossClass: 'ABANDONED', ossFlags: ['ABANDONED'], severeAdvisories: 0, successorName: null, ...o,
});
const portfolio = [{ id: 'katachi', name: 'KATACHI', keywords: ['design', 'color', 'palette'] }, { id: 'ossalt', name: 'OSSALT', keywords: ['self-hosted', 'alternative'] }];

describe('bands', () => {
  it('maps score to the specified bands', () => {
    expect(bandFor(97)).toBe('top');
    expect(bandFor(95)).toBe('top');
    expect(bandFor(94)).toBe('focus');
    expect(bandFor(90)).toBe('focus');
    expect(bandFor(85)).toBe('candidate');
    expect(bandFor(70)).toBe('watch');
    expect(bandFor(69)).toBe('low');
    expect(bandFor(null)).toBe('held');
  });
});

describe('rubric integrity', () => {
  it('rubrics must total 100 points', () => {
    const bad: CriterionResult[] = [{ key: 'a', label: 'a', max: 90, points: 10, reason: '', basis: 'measured' }];
    expect(() => finalize('oss_v1', bad, [], 'high')).toThrow(/100/);
  });
  it('OSS rubric weights match the spec (15/20/10/15/15/10/10/5)', () => {
    const e = scoreOss(repo(), portfolio, 'high', NOW);
    expect(e.criteria.map((c) => c.max)).toEqual([15, 20, 10, 15, 15, 10, 10, 5]);
  });
  it('Web rubric weights match the spec (15/15/10/15/10/10/10/5/10)', () => {
    const w: WebFacts = { kind: 'reference_site', category: 'directory', revenueModels: ['ads'], pricing: null, launched: '2009', competitors: [], japanPresence: 'none', trafficClaims: [], financialClaims: [], pastTraction: [], siteStatus: 'active', acquisitionRoute: null, rightsNotes: null, sourceCount: 2, onlySearchSnippets: false };
    expect(scoreWeb(w, 'medium', NOW).criteria.map((c) => c.max)).toEqual([15, 15, 10, 15, 10, 10, 10, 5, 10]);
  });
});

describe('OSS scoring', () => {
  it('scores a strong, synergistic, permissive candidate highly and keeps score & confidence separate', () => {
    const e = scoreOss(repo(), portfolio, 'high', NOW);
    expect(e.score).not.toBeNull();
    expect(e.score!).toBeGreaterThanOrEqual(70);
    expect(e.evidenceConfidence).toBe('high');
  });
  it('holds the evaluation when demand + quality are unmeasured (>35 points missing)', () => {
    const e = scoreOss(repo({ recentIssueActivity: null, packageDownloadsMonthly: null, hasCi: null, hasTests: null, licenseCategory: 'unknown' }), portfolio, 'high', NOW);
    expect(e.unmeasuredWeight).toBe(30);
    expect(e.unmeasuredWeight).toBeLessThanOrEqual(HOLD_THRESHOLD);
    const e2 = scoreOss(repo({ recentIssueActivity: null, hasCi: null, hasTests: null }), portfolio, 'insufficient', NOW);
    expect(e2.score).toBeNull();
    expect(e2.band).toBe('held');
  });
  it('hard gate: no license fails copyright gate even with a high score -> not actionable', () => {
    const e = scoreOss(repo({ licenseCategory: 'none' }), portfolio, 'high', NOW);
    expect(e.gates.find((g) => g.gate === 'copyright')?.status).toBe('fail');
    expect(e.gateStatus).toBe('fail');
    expect(e.actionable).toBe(false);
  });
  it('hard gate: source-available fails commercial restriction', () => {
    expect(scoreOss(repo({ licenseCategory: 'source_available' }), portfolio, 'high', NOW).gates.find((g) => g.gate === 'commercial_restriction')?.status).toBe('fail');
  });
  it('stars alone do not drive the score: huge stars with no demand/quality vs moderate stars with demand', () => {
    const big = scoreOss(repo({ stars: 200000, recentIssueActivity: 0, hasTests: false, hasCi: false, topics: [], description: 'lib', contributors: 1 }), [], 'high', NOW);
    const mid = scoreOss(repo({ stars: 1500 }), portfolio, 'high', NOW);
    expect(mid.score!).toBeGreaterThan(big.score!);
  });
});

describe('current demand on dormant repos (httpie case)', () => {
  // httpie/cli as stored on 2026-12-13: last commit/push 2024-12-17, 81 issues/PRs updated in 90 days, no maintainer merges.
  const httpie = (o: Partial<RepoFacts> = {}) => repo({
    fullName: 'httpie/cli', description: 'Modern, user-friendly command-line HTTP client for the API era', topics: ['api', 'cli', 'http', 'json'], language: 'Python',
    stars: 38760, forks: 3800, sizeKb: 9000, createdAt: '2012-02-25T00:00:00Z', lastActivityAt: '2024-12-17T00:00:00Z', openIssues: 377, recentIssueActivity: 81,
    ossClass: 'DORMANT', ossFlags: ['DORMANT'], ...o,
  });
  const demand = (r: RepoFacts) => scoreOss(r, portfolio, 'high', NOW).criteria.find((c) => c.key === 'current_demand')!;
  it('issue traffic without maintainer activity for 12+ months is discounted and labelled as unanswered', () => {
    const d = demand(httpie());
    expect(d.points).toBeLessThanOrEqual(7);
    expect(d.reason).toMatch(/メンテナー活動なし 23か月/);
    expect(d.reason).toMatch(/未対応の要望/);
    expect(scoreOss(httpie(), portfolio, 'high', NOW).band).not.toBe('candidate');
  });
  it('the same traffic on an active repo keeps full weight', () => {
    const d = demand(httpie({ lastActivityAt: '2026-12-01T00:00:00Z', ossClass: 'ACTIVE', ossFlags: [] }));
    expect(d.points).toBe(17);
    expect(d.reason).not.toMatch(/未対応/);
  });
  it('6-12 months idle is a partial discount; archived is treated as no maintainer', () => {
    const half = demand(httpie({ lastActivityAt: '2026-04-01T00:00:00Z' })).points!;
    expect(half).toBeGreaterThan(demand(httpie()).points!);
    expect(half).toBeLessThan(17);
    expect(demand(httpie({ archived: true, lastActivityAt: '2026-12-01T00:00:00Z' })).reason).toMatch(/アーカイブ済/);
  });
  it('package downloads are not discounted (real usage, independent of maintainer activity)', () => {
    const d = demand(httpie({ packageDownloadsMonthly: 1_000_000 }));
    expect(d.basis).toBe('measured');
    expect(d.points).toBeGreaterThanOrEqual(13);
  });
});

describe('再生スコア (revival index) for dormant / archived repositories', () => {
  const tool = (o: Partial<RepoFacts> = {}) => repo({ fullName: 'acme/http-tool', description: 'Command-line HTTP client', topics: ['cli', 'http'], language: 'Python', stars: 38000, forks: 3800, lastActivityAt: '2024-12-17T00:00:00Z', recentIssueActivity: 81, ossClass: 'DORMANT', ossFlags: ['DORMANT'], ...o });
  const rv = (r: RepoFacts) => scoreOss(r, portfolio, 'high', NOW).revival;
  it('is computed for repos idle 6+ months or archived, and never changes the main score or band', () => {
    const e = scoreOss(tool(), portfolio, 'high', NOW);
    expect(e.revival?.score).toBeGreaterThan(70);
    expect(e.revival?.parts.reduce((t, p) => t + p.max, 0)).toBe(100);
    const without = { ...e, revival: undefined };
    expect(without.score).toBe(e.score);
    expect(rv(tool({ archived: true, lastActivityAt: '2026-11-01T00:00:00Z' }))?.notes[0]).toMatch(/アーカイブ済み/);
  });
  it('is not computed for active projects, even when they ask for maintainers', () => {
    expect(rv(tool({ lastActivityAt: '2026-12-01T00:00:00Z', ossClass: 'ACTIVE', ossFlags: [] }))).toBeNull();
    expect(rv(tool({ lastActivityAt: '2026-12-01T00:00:00Z', ossFlags: ['MAINTAINER_WANTED'] }))).toBeNull();
    expect(rv(tool({ lastActivityAt: '2026-08-01T00:00:00Z', ossFlags: ['MAINTAINER_WANTED'] }))).not.toBeNull();
  });
  it('excludes repos that cannot be forked and content collections, without guessing a score', () => {
    expect(rv(tool({ licenseCategory: 'none' }))).toMatchObject({ score: null, excluded: expect.stringMatching(/Fork・再配布できない/) });
    expect(rv(tool({ licenseCategory: 'source_available' }))?.score).toBeNull();
    expect(rv(tool({ fullName: 'someone/awesome-design-tools' }))?.excluded).toMatch(/リンク集/);
    expect(isContentCollection({ fullName: 'x/secret-knowledge', description: 'A collection of inspiring lists, manuals, cheatsheets', topics: ['awesome'], language: null })).toBe(true);
    expect(isContentCollection({ fullName: 'x/book', description: 'Dive into Deep Learning', topics: [], language: null })).toBe(true);
    expect(isContentCollection({ fullName: 'httpie/cli', description: 'HTTP client', topics: ['cli'], language: 'Python' })).toBe(false);
  });
  it('a documented successor and unpatched severe advisories lower the score; missing demand data is not guessed', () => {
    const base = rv(tool())!.score!;
    expect(rv(tool({ successorName: 'newtool' }))!.score).toBe(base - 5);
    expect(rv(tool({ severeAdvisories: 2 }))!.score).toBe(base - 5);
    const unknown = rv(tool({ recentIssueActivity: null, packageDownloadsMonthly: null }))!;
    expect(unknown.parts.find((p) => p.label === '取り残された利用者')).toMatchObject({ points: 0, reason: expect.stringMatching(/未確認/) });
  });
});

describe('Web scoring', () => {
  const w = (o: Partial<WebFacts> = {}): WebFacts => ({ kind: 'dormant_site', category: 'micro_saas', revenueModels: [], pricing: null, launched: null, competitors: [], japanPresence: 'unknown', trafficClaims: [], financialClaims: [], pastTraction: [], siteStatus: 'shut_down', acquisitionRoute: 'A', rightsNotes: null, sourceCount: 2, onlySearchSnippets: true, ...o });
  it('no traction / no revenue model => held (未確認), never guessed', () => {
    const e = scoreWeb(w(), 'low', NOW);
    expect(e.score).toBeNull();
    expect(e.criteria.filter((c) => c.points === null).map((c) => c.key)).toEqual(expect.arrayContaining(['market_demand', 'track_record', 'monetization']));
  });
  it('snippet-only evidence leaves fabricated-track-record & existence gates unknown', () => {
    const e = scoreWeb(w({ pastTraction: [{ claim_type: 'reported_by_operator' }], revenueModels: ['subscription'] }), 'low', NOW);
    expect(e.gates.find((g) => g.gate === 'fabricated_track_record')?.status).toBe('unknown');
    expect(e.gateStatus).not.toBe('pass');
    expect(e.actionable).toBe(false);
  });
  it('route E fails transfer authority', () => {
    expect(scoreWeb(w({ acquisitionRoute: 'E' }), 'low', NOW).gates.find((g) => g.gate === 'transfer_authority')?.status).toBe('fail');
  });
  it('route C (domain only) never implies copyright transfer', () => {
    const g = scoreWeb(w({ acquisitionRoute: 'C' }), 'low', NOW).gates.find((x) => x.gate === 'copyright');
    expect(g?.status).toBe('unknown');
    expect(g?.reason).toContain('著作権は移転しない');
  });
});

describe('Dataset scoring', () => {
  it('prohibited commercial use fails the gate', () => {
    const e = scoreDataset({ commercialUse: 'prohibited', redistribution: 'prohibited', hasApi: true, auth: 'none', recordCount: true, updateFrequency: 'daily', cost: 'free', synergy: { OSSALT: null, KATACHI: 'x', other: null }, newBusinessIdea: null, sourceCount: 1, onlySearchSnippets: false, licenseKnown: true }, 'medium');
    expect(e.gateStatus).toBe('fail');
  });
});

describe('partial evidence handling', () => {
  const crit = (pts: Array<[number, number | null]>): CriterionResult[] =>
    pts.map(([max, points], i) => ({ key: `k${i}`, label: `k${i}`, max, points, reason: '', basis: points === null ? 'unverified' : 'measured' }));

  it('holds when the unverified part could change the band', () => {
    const e = finalize('oss_v1', crit([[30, 25], [40, 35], [30, null]]), [], 'high');
    expect(e.measuredScore).toBe(60);
    expect(e.score).toBeNull();
    expect(e.band).toBe('held');
  });
  it('keeps a band when even full marks on unverified criteria cannot change it', () => {
    const e = finalize('oss_v1', crit([[40, 10], [40, 10], [20, null]]), [], 'high');
    expect(e.score).toBe(20);
    expect(e.band).toBe('low');
  });
  it('downgrades evidence confidence when coverage is partial', () => {
    expect(finalize('oss_v1', crit([[80, 10], [20, null]]), [], 'high').evidenceConfidence).toBe('medium');
    expect(finalize('oss_v1', crit([[70, 10], [30, null]]), [], 'high').evidenceConfidence).toBe('low');
    expect(finalize('oss_v1', crit([[90, 80], [10, null]]), [], 'high').evidenceConfidence).toBe('high');
  });
});

describe('synergyMatches', () => {
  const pf = [{ id: 'muselora', name: 'MUSELORA', keywords: ['art', 'museum'] }, { id: 'katachi', name: 'KATACHI', keywords: ['icon', 'design'] }];
  it('matches whole words (plural allowed), not substrings', () => {
    expect(synergyMatches(repo({ fullName: 'x/chat', description: 'Artificial intelligence chat with artifacts', topics: ['smart'] }), pf)).toEqual([]);
    const m = synergyMatches(repo({ fullName: 'x/gallery', description: 'Open art collection browser for museums', topics: ['icons'] }), pf);
    expect(m.find((s) => s.id === 'muselora')?.hits).toEqual(['art', 'museum']);
    expect(m.find((s) => s.id === 'katachi')?.hits).toEqual(['icon']);
  });
});

describe('お宝スコア (treasure:v2)', () => {
  const small = (o: Partial<RepoFacts> = {}) => repo({
    fullName: 'acme/palette-tool', stars: 300, forks: 60, recentIssueActivity: 25,
    lastActivityAt: '2025-06-01T00:00:00Z', licenseSpdx: 'MIT', licenseFullText: true, ...o,
  });
  const tr = (r: RepoFacts) => scoreOss(r, portfolio, 'high', NOW).treasure!;
  it('active projects are never candidates, however large the measured demand (activity gate)', () => {
    const active = tr(small({ ossClass: 'ACTIVE', ossFlags: ['ACTIVE'], lastActivityAt: '2026-11-20T00:00:00Z', recentIssueActivity: 100, stars: 95475, forks: 8942 }));
    expect(active.status).toBe('below');
    expect(active.status).not.toBe('candidate');
    expect(active.reason).toContain('現役のため対象外');
    expect(active.research).toBeNull();
    const low = tr(small({ ossClass: 'LOW_ACTIVITY', ossFlags: ['LOW_ACTIVITY'], lastActivityAt: '2026-03-01T00:00:00Z' }));
    expect(low.status).toBe('below');
    expect(low.reason).toContain('現役のため対象外');
  });
  it('a dormant project can be a candidate even at 50k stars: past attention is a track record, not a cap', () => {
    const famous = tr(small({ stars: 50000, forks: 7500, recentIssueActivity: 100, lastActivityAt: '2024-06-01T00:00:00Z' }));
    expect(famous.status).toBe('candidate');
    expect(famous.score!).toBeGreaterThanOrEqual(55);
    expect(famous.parts[0]!.points).toBeGreaterThan(tr(small()).parts[0]!.points);
    expect(tr(small()).status).toBe('candidate');
  });
  it('archived, maintainer-wanted and stable-complete (with demand) pass the activity gate', () => {
    expect(tr(small({ archived: true, ossClass: 'ARCHIVED', ossFlags: ['ARCHIVED'] })).status).toBe('candidate');
    expect(tr(small({ ossClass: 'LOW_ACTIVITY', ossFlags: ['LOW_ACTIVITY', 'MAINTAINER_WANTED'], lastActivityAt: '2026-03-01T00:00:00Z' })).status).toBe('candidate');
    expect(tr(small({ ossClass: 'STABLE_COMPLETE', ossFlags: ['STABLE_COMPLETE'] })).status).toBe('candidate');
  });
  it('unconfirmed rights never reach the top; they queue in demand order', () => {
    expect(tr(small({ licenseCategory: 'unknown' })).status).toBe('rights_queue');
    expect(tr(small({ licenseFullText: false })).status).toBe('rights_queue');
    expect(tr(small({ licenseCategory: 'unknown' })).score).toBeNull();
    expect(tr(small({ licenseCategory: 'unknown', stars: 50000 })).queuePriority!).toBeGreaterThan(tr(small({ licenseCategory: 'unknown' })).queuePriority!);
    expect(tr(small({ licenseCategory: 'none' })).status).toBe('excluded');
  });
  it('missing demand is unmeasured, not zero and not a high score; revenue is never guessed', () => {
    const t = tr(small({ recentIssueActivity: null, packageDownloadsMonthly: null }));
    expect(t.status).toBe('unmeasured');
    expect(t.score).toBeNull();
    expect(tr(small()).revenueEvidence).toMatch(/証拠なし/);
    expect(tr(small()).parts.reduce((a, x) => a + x.max, 0)).toBe(100);
  });
  it('quiet, generic and content repositories do not become treasure', () => {
    expect(tr(small({ recentIssueActivity: 1 })).status).toBe('below');
    expect(tr(small({ fullName: 'x/thing', description: 'A software api', topics: ['software'] })).status).toBe('below');
    expect(tr(small({ fullName: 'x/awesome-color' })).status).toBe('excluded');
    expect(tr(small({ successorName: 'newtool' })).status).toBe('excluded');
  });
  it('downloads count as demand and name the shelf; the main score is untouched', () => {
    const t = tr(small({ recentIssueActivity: null, packageDownloadsMonthly: 50000, packageRegistry: 'npm', packageName: 'palette-tool' }));
    expect(t.status).toBe('candidate');
    expect(t.entrance).toMatch(/npm/);
    expect(scoreOss(small(), portfolio, 'high', NOW).band).toBe(scoreOss(small({ licenseFullText: false }), portfolio, 'high', NOW).band);
  });
  it('candidates carry a research sheet: verdict, acquisition routes and uses (treasure-research:v1)', () => {
    const t = tr(small({ packageRegistry: 'npm', packageName: 'palette-tool' }));
    expect(t.status).toBe('candidate');
    const rs = t.research!;
    expect(rs).not.toBeNull();
    expect(rs.verdict).toBe('使える');
    expect(rs.routes.map((x) => x.method)).toContain('依存として使う');
    expect(rs.routes.map((x) => x.method)).toContain('Forkして引き継ぐ');
    const transfer = rs.routes.find((x) => x.method === 'メンテナー移管を打診する')!;
    expect(transfer.approval).toContain('必要');
    expect(transfer.cost).toContain('未確認'); // costs are never invented
    expect(rs.uses[0]!.target).toBe('KATACHI');
    expect(rs.uses[0]!.validation).toContain('30日');
    expect(rs.unknowns.join(' ')).toContain('競合Fork');
    expect(rs.unknowns.join(' ')).toContain('商標');
  });
  it('copyleft candidates are conditional in the research sheet', () => {
    const t = tr(small({ licenseCategory: 'weak_copyleft', licenseSpdx: 'LGPL-3.0' }));
    expect(t.status).toBe('candidate');
    expect(t.research!.verdict).toBe('条件付きで使える');
    expect(t.research!.verdictReason).toContain('LGPL-3.0');
  });
});
