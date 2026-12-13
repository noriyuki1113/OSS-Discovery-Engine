import { describe, expect, it } from 'vitest';
import { bandFor, finalize, scoreDataset, synergyMatches, scoreOss, scoreWeb, HOLD_THRESHOLD, type RepoFacts, type WebFacts, type CriterionResult } from '../../src/core/scoring.ts';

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
