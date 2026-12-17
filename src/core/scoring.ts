// 100-point evaluation. IMPORTANT: a score is a structured prioritization aid, NOT a probability of success.
// - Each criterion is either measured (points + reason) or null (= 未確認, scores 0).
// - If unmeasured criteria exceed HOLD_THRESHOLD of the 100 points, the evaluation is HELD (no band).
// - Evidence confidence is reported separately from the score.
// - Hard gates are evaluated independently: a failing/unknown gate blocks execution regardless of score.
import { clamp, monthsBetween } from './util.ts';
import { licenseFitnessPoints, type LicenseCategory } from './license.ts';
import type { EvidenceConfidence } from './evidence.ts';
import type { OssClass } from './oss-classify.ts';

export const HOLD_THRESHOLD = 35;

export interface CriterionResult {
  key: string;
  label: string;
  max: number;
  points: number | null; // null = 未確認
  reason: string;
  basis: 'measured' | 'heuristic' | 'unverified';
}

export type Band = 'top' | 'focus' | 'candidate' | 'watch' | 'low' | 'held';
export const BAND_LABEL_JA: Record<Band, string> = {
  top: '最優先調査 (95+)',
  focus: '重点調査 (90-94)',
  candidate: '検討候補 (80-89)',
  watch: '経過観察 (70-79)',
  low: '低優先度 (≤69)',
  held: '評価保留（証拠不足）',
};

export const HARD_GATES = [
  'copyright',
  'trademark',
  'commercial_restriction',
  'transfer_authority',
  'unfixable_security',
  'tos_violation',
  'bad_seo_history',
  'fabricated_track_record',
  'asset_existence',
] as const;
export type HardGate = (typeof HARD_GATES)[number];
export const GATE_LABEL_JA: Record<HardGate, string> = {
  copyright: '著作権',
  trademark: '商標',
  commercial_restriction: '商用利用制限',
  transfer_authority: '譲渡権限',
  unfixable_security: '修復困難なセキュリティ問題',
  tos_violation: '規約違反',
  bad_seo_history: '不正なSEO履歴',
  fabricated_track_record: '過去実績の捏造',
  asset_existence: '資産の実在性',
};
export type GateStatus = 'pass' | 'fail' | 'unknown' | 'n/a';
export interface GateResult {
  gate: HardGate;
  status: GateStatus;
  reason: string;
}

export interface Evaluation {
  rubric: 'oss_v1' | 'web_v1' | 'dataset_v1';
  score: number | null;
  measuredScore: number;
  unmeasuredWeight: number;
  band: Band;
  criteria: CriterionResult[];
  gates: GateResult[];
  gateStatus: 'pass' | 'fail' | 'unknown';
  evidenceConfidence: EvidenceConfidence;
  actionable: boolean; // gates pass AND not held AND evidence not insufficient
  /** OSS only: separate "revival" view for dormant / archived repos. Never mixed into score or band. */
  revival?: RevivalIndex | null;
  /** OSS only: treasure view (demand vs attention). Never mixed into score or band. */
  treasure?: TreasureIndex | null;
}

export interface RevivalPart { label: string; max: number; points: number; reason: string }
export interface RevivalIndex {
  score: number | null; // null when a fork/rebuild is not permitted (excluded)
  excluded: string | null;
  parts: RevivalPart[];
  notes: string[];
}

export function bandFor(score: number | null): Band {
  if (score === null) return 'held';
  if (score >= 95) return 'top';
  if (score >= 90) return 'focus';
  if (score >= 80) return 'candidate';
  if (score >= 70) return 'watch';
  return 'low';
}

export function aggregateGates(gates: GateResult[]): 'pass' | 'fail' | 'unknown' {
  if (gates.some((g) => g.status === 'fail')) return 'fail';
  if (gates.some((g) => g.status === 'unknown')) return 'unknown';
  return 'pass';
}

export function finalize(
  rubric: Evaluation['rubric'],
  criteria: CriterionResult[],
  gates: GateResult[],
  evidenceConfidence: EvidenceConfidence,
): Evaluation {
  const total = criteria.reduce((s, c) => s + c.max, 0);
  if (total !== 100) throw new Error(`rubric ${rubric} must sum to 100, got ${total}`);
  const measuredScore = Math.round(criteria.reduce((s, c) => s + (c.points ?? 0), 0));
  const unmeasuredWeight = criteria.filter((c) => c.points === null).reduce((s, c) => s + c.max, 0);
  // Evidence confidence also reflects coverage: reliable-but-partial evidence must not read as "high".
  if (unmeasuredWeight > 15 && evidenceConfidence === 'high') evidenceConfidence = 'medium';
  if (unmeasuredWeight > 25 && evidenceConfidence === 'medium') evidenceConfidence = 'low';
  // Also hold when the unverified part (>15pt) could move the result into a different band:
  // a partial score must not be presented as a final "見送り" judgement.
  const bandUnstable = unmeasuredWeight > 15 && bandFor(measuredScore) !== bandFor(Math.min(100, measuredScore + unmeasuredWeight));
  const held = unmeasuredWeight > HOLD_THRESHOLD || evidenceConfidence === 'insufficient' || bandUnstable;
  const score = held ? null : measuredScore;
  const gateStatus = aggregateGates(gates);
  return {
    rubric,
    score,
    measuredScore,
    unmeasuredWeight,
    band: bandFor(score),
    criteria,
    gates,
    gateStatus,
    evidenceConfidence,
    actionable: !held && gateStatus === 'pass',
  };
}

// ---------------------------------------------------------------- OSS rubric (oss_v1)
export interface PortfolioProfile {
  id: string;
  name: string;
  keywords: string[];
}

export interface RepoFacts {
  fullName: string;
  description: string | null;
  topics: string[];
  language: string | null;
  stars: number;
  forks: number;
  sizeKb: number | null;
  createdAt: string | null;
  lastActivityAt: string | null;
  archived: boolean;
  openIssues: number;
  recentIssueActivity: number | null; // issues/PRs updated in last 90d (cap 100)
  contributors: number | null;
  releases: number | null; // 0/1+ (has releases) when measured
  hasCi: boolean | null;
  hasTests: boolean | null;
  packageDownloadsMonthly: number | null;
  packageDeprecated: boolean | null;
  dependentsHint: number | null;
  licenseCategory: LicenseCategory;
  ossClass: OssClass;
  ossFlags: OssClass[];
  severeAdvisories: number | null; // null = not checked
  successorName: string | null;
  licenseSpdx?: string | null;
  licenseFullText?: boolean;
  homepage?: string | null;
  packageRegistry?: string | null;
  packageName?: string | null;
}

const MODERN_LANGS = new Set(['TypeScript', 'Go', 'Rust', 'Python', 'Kotlin', 'Swift', 'Dart', 'Elixir', 'Zig']);
const OK_LANGS = new Set(['JavaScript', 'Java', 'C#', 'Ruby', 'PHP', 'Scala', 'Vue', 'Svelte', 'Lua', 'Shell']);
const SAAS_WORDS = ['self-hosted', 'selfhosted', 'dashboard', 'saas', 'cms', 'analytics', 'crm', 'api', 'monitoring', 'scheduler', 'automation', 'workflow', 'collaboration', 'editor', 'wiki', 'database', 'search', 'notes', 'invoice', 'forms', 'chat', 'kanban', 'status-page', 'link', 'bookmark', 'photo', 'gallery', 'design', 'diagram'];

const text = (r: RepoFacts) => `${r.fullName} ${r.description ?? ''} ${r.topics.join(' ')}`.toLowerCase();

// Whole-word match (plural -s/-es allowed) so "art" does not hit "artificial" / "artifacts".
const kwCache = new Map<string, RegExp>();
function keywordRe(k: string): RegExp {
  let re = kwCache.get(k);
  if (!re) {
    const esc = k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp(`(?<![a-z0-9])${esc}(?:s|es)?(?![a-z0-9])`);
    kwCache.set(k, re);
  }
  return re;
}

export function synergyMatches(r: RepoFacts, portfolio: PortfolioProfile[]): Array<{ id: string; name: string; hits: string[] }> {
  const t = text(r);
  return portfolio
    .map((p) => ({ id: p.id, name: p.name, hits: p.keywords.filter((k) => keywordRe(k).test(t)) }))
    .filter((m) => m.hits.length > 0)
    .sort((a, b) => b.hits.length - a.hits.length);
}

/** Weight of issue/PR activity in 現在の需要, by months since the last maintainer commit/push/release. */
export function dormantIssueFactor(archived: boolean, idleMonths: number | null): number {
  if (archived) return 0.4;
  if (idleMonths === null) return 1;
  if (idleMonths >= 12) return 0.4;
  if (idleMonths >= 6) return 0.7;
  return 1;
}

export function scoreOss(r: RepoFacts, portfolio: PortfolioProfile[], ec: EvidenceConfidence, now = new Date()): Evaluation {
  const c: CriterionResult[] = [];

  // 過去の人気 15 (log scale of stars, forks as tiebreak). Measured from GitHub API.
  const pop = clamp(Math.log10(Math.max(1, r.stars)) * 3.4 + (r.forks > 1000 ? 1 : 0) - 3.4, 0, 15);
  c.push({ key: 'past_popularity', label: '過去の人気', max: 15, points: Math.round(pop), reason: `★${r.stars.toLocaleString()} / Fork ${r.forks.toLocaleString()}（スター数は過去の累積人気。現在の需要とは別評価）`, basis: 'measured' });

  // 現在の需要 20 = recent issue/PR activity (0-10) + package downloads (0-10). Unmeasured parts are not guessed.
  const parts: string[] = [];
  let demand = 0;
  let measuredParts = 0;
  if (r.recentIssueActivity !== null) {
    measuredParts++;
    const issuePts = clamp(Math.log2(1 + r.recentIssueActivity) * 1.6, 0, 10);
    const label = `直近90日のIssue/PR更新 ${r.recentIssueActivity}${r.recentIssueActivity >= 100 ? '+' : ''}件`;
    // Issue/PR traffic on a repo whose maintainers no longer commit, push or release is users knocking on a
    // closed door (external PRs, bug reports, bots), not demand the project is serving. Discount it.
    const idle = monthsBetween(r.lastActivityAt, now);
    const f = dormantIssueFactor(r.archived, idle);
    demand += issuePts * f;
    if (f < 1) parts.push(`${label}（メンテナー活動なし${r.archived ? '・アーカイブ済' : ` ${Math.floor(idle ?? 0)}か月`}のため未対応の要望とみなし${Math.round((1 - f) * 100)}%割引）`);
    else parts.push(label);
  }
  if (r.packageDownloadsMonthly !== null) {
    measuredParts++;
    demand += clamp(Math.log10(1 + r.packageDownloadsMonthly) * 1.6, 0, 10);
    parts.push(`パッケージDL ${r.packageDownloadsMonthly.toLocaleString()}/月`);
  }
  if (measuredParts === 0) c.push({ key: 'current_demand', label: '現在の需要', max: 20, points: null, reason: '未確認（Issue活動・パッケージ利用とも未取得）', basis: 'unverified' });
  else {
    // only one of two signals measured: scale to 20 but mark heuristic
    const pts = measuredParts === 2 ? demand : demand * 2 * 0.85;
    c.push({ key: 'current_demand', label: '現在の需要', max: 20, points: Math.round(clamp(pts, 0, 20)), reason: parts.join(' / ') + (measuredParts === 1 ? '（片方の指標のみ・15%割引）' : ''), basis: measuredParts === 2 ? 'measured' : 'heuristic' });
  }

  // コード品質 10 (proxy signals only — NOT a code review)
  if (r.hasCi === null && r.hasTests === null) c.push({ key: 'code_quality', label: 'コード品質', max: 10, points: null, reason: '未確認（リポジトリ構成を未取得）', basis: 'unverified' });
  else {
    let q = 0;
    const why: string[] = [];
    if (r.hasTests) { q += 4; why.push('テストあり'); } else why.push('テスト未検出');
    if (r.hasCi) { q += 2; why.push('CI設定あり'); }
    if ((r.contributors ?? 0) >= 10) { q += 2; why.push(`貢献者${r.contributors}人`); }
    if ((r.releases ?? 0) > 0) { q += 1; why.push('リリース運用あり'); }
    if (r.language && (MODERN_LANGS.has(r.language))) { q += 1; why.push(`${r.language}`); }
    c.push({ key: 'code_quality', label: 'コード品質', max: 10, points: clamp(q, 0, 10), reason: `${why.join('・')}（構成からの代理指標。コードレビューではない）`, basis: 'heuristic' });
  }

  // ライセンス適合性 15
  c.push({ key: 'license_fit', label: 'ライセンス適合性', max: 15, points: licenseFitnessPoints(r.licenseCategory), reason: `区分: ${r.licenseCategory}`, basis: 'measured' });

  // 収益化可能性 15 (heuristic: hosted-service potential from topics/description)
  const t = text(r);
  const saasHits = SAAS_WORDS.filter((w) => t.includes(w));
  const monet = clamp(4 + saasHits.length * 2.5 + (r.stars >= 1000 ? 2 : 0), 0, 15);
  c.push({ key: 'monetization', label: '収益化可能性', max: 15, points: Math.round(monet), reason: saasHits.length ? `ホスティング型/業務利用を示す語: ${saasHits.slice(0, 5).join(', ')}` : 'ライブラリ型（直接課金は難しく、既存事業への組込み向き）', basis: 'heuristic' });

  // 再開発の容易さ 10
  let ease = 5;
  const ew: string[] = [];
  if (r.language && MODERN_LANGS.has(r.language)) { ease += 3; ew.push(`${r.language}（モダン）`); } else if (r.language && OK_LANGS.has(r.language)) { ease += 1; ew.push(r.language); } else ew.push(`${r.language ?? '言語不明'}`);
  if (r.sizeKb !== null) { if (r.sizeKb < 5_000) { ease += 2; ew.push('小規模'); } else if (r.sizeKb > 100_000) { ease -= 3; ew.push('大規模'); } }
  const ageY = (monthsBetween(r.createdAt, now) ?? 0) / 12;
  if (ageY > 10) { ease -= 2; ew.push(`${ageY.toFixed(0)}年前作成（技術負債の可能性）`); }
  c.push({ key: 'rebuild_ease', label: '再開発の容易さ', max: 10, points: clamp(ease, 0, 10), reason: ew.join('・'), basis: 'heuristic' });

  // 既存事業との相乗効果 10
  const syn = synergyMatches(r, portfolio);
  const synPts = syn.length === 0 ? 1 : clamp(3 + (syn[0]?.hits.length ?? 0) * 2 + (syn.length > 1 ? 1 : 0), 0, 10);
  c.push({ key: 'synergy', label: '既存事業との相乗効果', max: 10, points: synPts, reason: syn.length ? syn.slice(0, 3).map((s) => `${s.name}: ${s.hits.slice(0, 3).join('/')}`).join(' | ') : '明確な接点なし（OSSALT掲載候補としてのみ）', basis: 'heuristic' });

  // 維持費 5
  let maint = 3;
  if (r.sizeKb !== null && r.sizeKb < 10_000) maint += 1;
  if (saasHits.includes('self-hosted') || saasHits.includes('database')) maint -= 1; // needs server/storage
  if (r.ossFlags.includes('SECURITY_RISK')) maint -= 2;
  c.push({ key: 'maintenance_cost', label: '維持費', max: 5, points: clamp(maint, 0, 5), reason: 'リポジトリ規模・サーバー要否・脆弱性からの推定', basis: 'heuristic' });

  const ev = finalize('oss_v1', c, ossGates(r), ec);
  ev.revival = revivalIndex(r, c, now);
  ev.treasure = treasureIndex(r, portfolio, now);
  return ev;
}

const CONTENT_TOPICS = new Set(['awesome', 'awesome-list', 'awesome-lists', 'list', 'lists', 'resources', 'books', 'book', 'ebook', 'tutorial', 'tutorials', 'course', 'courses', 'cheatsheet', 'cheat-sheet', 'interview', 'interview-questions', 'roadmap', 'learning-resources', 'education', 'free-programming-books', 'curated-list']);
/** Link lists, books, courses and cheat sheets: popular, but there is no software to take over. */
export function isContentCollection(r: Pick<RepoFacts, 'fullName' | 'description' | 'topics' | 'language'>): boolean {
  const name = r.fullName.split('/').pop() ?? '';
  if (/(^|[-_.])awesome([-_.]|$)/i.test(name)) return true;
  if (r.topics.some((t) => CONTENT_TOPICS.has(t.toLowerCase()))) return true;
  if (/\b(?:(?:a |an )?(?:curated |collection of |list of )(?:awesome |useful |free )?(?:list|links|resources|tools|websites|books|papers)|awesome list|cheat ?sheet|interview questions)\b/i.test(r.description ?? '')) return true;
  return r.language === null;
}

/**
 * 再生スコア (0-100) for repositories whose maintainers have stopped (archived, or no commit/push/release for
 * 6+ months, or asking for maintainers). The main score rewards *current* demand, which is exactly what a
 * dormant project lacks, so dormant projects are ranked here instead: past adoption, users left behind,
 * whether a fork is permitted, and whether the code is worth taking over. Heuristic; not a success probability.
 */
export function revivalIndex(r: RepoFacts, criteria: CriterionResult[], now = new Date()): RevivalIndex | null {
  const idle = monthsBetween(r.lastActivityAt, now);
  // "maintainers wanted" alone is not enough: an active project asking for help is not dormant
  const stopped = r.archived || (idle !== null && idle >= 6) || (r.ossFlags.includes('MAINTAINER_WANTED') && idle !== null && idle >= 3);
  if (!stopped) return null;
  const pts = (key: string) => criteria.find((x) => x.key === key)?.points ?? 0;
  const why = (key: string) => criteria.find((x) => x.key === key)?.reason ?? '';
  const notes: string[] = [];
  const status = r.archived ? 'アーカイブ済み（オーナーが開発終了を明示）' : r.ossFlags.includes('MAINTAINER_WANTED') && (idle ?? 0) < 6 ? 'メンテナー募集中' : `最終活動から${Math.floor(idle ?? 0)}か月`;
  notes.push(status);
  if (isContentCollection(r)) return { score: null, excluded: 'リンク集・教材・資料集など（引き継ぐソフトウェアがないため再生対象外）', parts: [], notes };
  if (r.licenseCategory === 'none' || r.licenseCategory === 'source_available') {
    return { score: null, excluded: r.licenseCategory === 'none' ? 'ライセンスなし（全著作権留保）のためFork・再配布できない' : 'ソース公開型ライセンスのためFork後の商用・サービス提供に制限', parts: [], notes };
  }
  const parts: RevivalPart[] = [];
  parts.push({ label: '過去の利用実績', max: 25, points: Math.round(clamp((Math.log10(Math.max(1, r.stars)) - 2) * 8.4, 0, 25)), reason: `★${r.stars.toLocaleString()} / Fork ${r.forks.toLocaleString()}` });
  if (r.packageDownloadsMonthly !== null) {
    parts.push({ label: '取り残された利用者', max: 20, points: Math.round(clamp(Math.log10(1 + r.packageDownloadsMonthly) * 2.6, 0, 20)), reason: `パッケージDL ${r.packageDownloadsMonthly.toLocaleString()}/月（実測）` });
  } else if (r.recentIssueActivity !== null) {
    parts.push({ label: '取り残された利用者', max: 20, points: Math.round(clamp(Math.log2(1 + r.recentIssueActivity) * 2.6, 0, 20)), reason: `直近90日のIssue/PR更新 ${r.recentIssueActivity}${r.recentIssueActivity >= 100 ? '+' : ''}件（メンテナー不在のまま寄せられた要望）${r.archived ? '。アーカイブ後は新規Issueを受け付けないため、アーカイブ前の数値' : ''}` });
  } else parts.push({ label: '取り残された利用者', max: 20, points: 0, reason: '未確認（Issue活動・パッケージ利用とも未取得。推測で加点しない）' });
  const lic = licenseFitnessPoints(r.licenseCategory);
  parts.push({ label: 'Fork・再配布の可否', max: 20, points: Math.round((lic / 15) * 20), reason: r.licenseCategory === 'unknown' ? 'ライセンス判定不能（全文確認が必要）' : `区分: ${r.licenseCategory}` });
  parts.push({ label: 'コードの引き継ぎやすさ', max: 10, points: pts('code_quality'), reason: why('code_quality') });
  parts.push({ label: '再開発の容易さ', max: 10, points: pts('rebuild_ease'), reason: why('rebuild_ease') });
  parts.push({ label: '既存事業との相乗効果', max: 10, points: pts('synergy'), reason: why('synergy') });
  parts.push(r.successorName
    ? { label: '後継の不在', max: 5, points: 0, reason: `後継の記載あり（${r.successorName}）。利用者は移行済みの可能性` }
    : { label: '後継の不在', max: 5, points: 5, reason: '後継の記載なし' });
  let score = parts.reduce((t, x) => t + x.points, 0);
  if ((r.severeAdvisories ?? 0) > 0) { score -= 5; notes.push(`未修正の重大/高アドバイザリ ${r.severeAdvisories}件（引き継ぎ前に修正が必要・5点減）`); }
  if (r.severeAdvisories === null) notes.push('脆弱性は未照会');
  notes.push('Forkは開発継続の手段で、正式な譲渡ではない。名称・ロゴは商標の可能性があるため変更が前提');
  return { score: clamp(score, 0, 100), excluded: null, parts, notes };
}

// ---------------------------------------------------------------- お宝スコア (treasure:v2)
/**
 * The main score answers "is this a good project?", which famous projects always win: stars are scored
 * directly, issue traffic and SaaS keywords correlate with fame, and nothing subtracts attention.
 * This separate view answers a different question — "is this a project whose activity has STOPPED while
 * measured demand remains, that one person can lawfully pick up?" (owner decision 2026-12-18) — and it
 * is deliberately hard to enter:
 *
 * - Activity gate first (treasure:v2): only archived repositories, ossClass DORMANT / ABANDONED /
 *   ARCHIVED, a MAINTAINER_WANTED flag, or STABLE_COMPLETE with measured demand are eligible. ACTIVE /
 *   LOW_ACTIVITY projects are never candidates, however good they are — a living project is a tool to
 *   use, not a treasure to pick up.
 * - Rights first: no / source-available licences are excluded; unknown, multiple, or a licence whose
 *   full text was never fetched go to a rights queue (ordered by the same demand key), never to the top.
 *   The project name and logo are never part of the asset (trademark stays unresearched, so renaming
 *   is a precondition, not a gate that blocks every repository forever).
 * - Demand must be measured (issues/PRs updated in 90 days, or package downloads). Missing demand is
 *   "unmeasured" with score null — it never becomes 0 points and never becomes a high score.
 * - Past attention is a track record, not a penalty: stars/forks show the project once had value, so
 *   they ADD to current demand instead of subtracting (v1 subtracted attention and capped stars at
 *   20,000; both are gone). Competing revival forks are a research-sheet unknown, not a score input.
 * - Revenue evidence is not collected for repositories (no payments, prices or affiliate terms in the
 *   DB), so it is reported as 未計測 and excluded from the 100 points instead of being guessed from
 *   keywords. Dependents are likewise unmeasured (dependentsHint is always null today).
 * - A specific fit to a living project is required; generic words (software, api, design...) do not count.
 * - Candidates carry a deterministic research sheet (treasure-research:v1): usability verdict,
 *   acquisition routes with rights duties and approval needs, concrete uses, and unknowns. Costs are
 *   never invented — an unmeasured cost stays 未確認.
 */
/** One acquisition route on the research sheet. Costs are never invented. */
export interface TreasureRoute {
  method: string;
  steps: string;
  cost: string;
  rightsDuty: string;
  approval: string;
}
/** One concrete use on the research sheet. */
export interface TreasureUse {
  target: string;
  how: string;
  entrance: string;
  validation: string;
  killCondition: string;
}
/** treasure-research:v1 — deterministic research sheet attached to candidates only. */
export interface TreasureResearch {
  verdict: '使える' | '条件付きで使える';
  verdictReason: string;
  routes: TreasureRoute[];
  uses: TreasureUse[];
  unknowns: string[];
}

export interface TreasureIndex {
  status: 'candidate' | 'below' | 'excluded' | 'unmeasured' | 'rights_queue';
  score: number | null;
  /** ordering key for the rights queue only; not a treasure score */
  queuePriority: number | null;
  reason: string;
  rights: string;
  entrance: string;
  revenueEvidence: string;
  fit: string;
  nextStep: string;
  killCondition: string;
  unmeasured: string[];
  parts: RevivalPart[];
  research: TreasureResearch | null;
}
export const TREASURE_THRESHOLD = 55;
const GENERIC_KEYWORDS = new Set(['software','api','design','art','image','book','knowledge','catalog','directory','package','analytics','productivity','open source','open-source','awesome','comparison','license','culture','archive','gallery','graphic','shape','event','calendar','map','dataset','government','statistics','scent','wine','beer','mystery']);
const ENDED_PROJECTS = new Set(['muselora']); // improvement ended 2026-12-04; never propose work for it
const HEAVY_TOPICS = new Set(['marketplace','social-network','chat','community','forum','crm','collaboration','video-conferencing','e-commerce','ecommerce']);

const COPYLEFT_CATEGORIES = new Set(['weak_copyleft', 'strong_copyleft', 'network_copyleft']);

/** treasure-research:v1 — deterministic research sheet for a candidate. Rules only; nothing is contacted or sent. */
export function treasureResearch(r: RepoFacts, fitName: string, fitHits: string[], entrance: string, killCondition: string, unmeasured: string[] = []): TreasureResearch {
  const spdx = r.licenseSpdx ?? r.licenseCategory;
  const copyleft = COPYLEFT_CATEGORIES.has(r.licenseCategory);
  const verdict: TreasureResearch['verdict'] = copyleft ? '条件付きで使える' : '使える';
  const verdictReason = copyleft
    ? `${spdx}（コピーレフト）。改変・再配布にはソース開示等の義務が伴うため、義務を守る使い方に限れば使える`
    : `${spdx}（LICENSE全文取得済み）。ライセンスの範囲で利用・改変・再配布ができる`;
  const licenseDuty = copyleft
    ? `${spdx} の義務（改変部分のソース開示・同一ライセンスでの配布等）を守る。LICENSE・NOTICE を保持する`
    : `LICENSE・著作権表示・NOTICE を保持する（${spdx}）`;
  const routes: TreasureRoute[] = [];
  if (r.packageRegistry && r.packageName) routes.push({
    method: '依存として使う',
    steps: `${r.packageRegistry} の ${r.packageName} を依存に追加し、無改変のまま使う`,
    cost: '取得費用なし（自前インフラ費用は未確認）',
    rightsDuty: licenseDuty,
    approval: '不要（既存事業への組み込み実装は別途承認ゲート）',
  });
  routes.push({
    method: 'セルフホストして使う',
    steps: '公式の手順で自分の環境に無改変で動かし、内部・自社サービスとして使う',
    cost: '取得費用なし（サーバー等の実費は未確認）',
    rightsDuty: copyleft ? `${licenseDuty}。無改変で動かすだけなら開示範囲はライセンス本文で確認する` : licenseDuty,
    approval: '不要',
  });
  routes.push({
    method: 'Forkして引き継ぐ',
    steps: 'Fork → 名称・ロゴを変更（商標は未調査のため流用しない）→ 止まっている保守（Issue対応・依存更新）を再開する',
    cost: '取得費用なし（保守の工数は未見積）',
    rightsDuty: licenseDuty,
    approval: '不要（公開・配布の開始はオーナー判断）',
  });
  routes.push({
    method: 'コードを組み込む',
    steps: '必要な部分だけを既存事業のコードへ取り込み、出典とライセンスを記録する',
    cost: '取得費用なし（組み込み工数は未見積）',
    rightsDuty: licenseDuty,
    approval: '不要（既存事業へのコード反映は承認ゲート「既存事業へのコード反映」）',
  });
  routes.push({
    method: '独自に再実装する',
    steps: '機能と需要だけを参考に、コードを複製せず独自に作り直す',
    cost: '未確認（再実装の工数・費用は見積もっていない）',
    rightsDuty: '参照元の文章・デザイン・コードは複製しない',
    approval: '不要',
  });
  routes.push({
    method: 'メンテナー移管を打診する',
    steps: '元のメンテナーへ引き継ぎ・譲渡の意思を確認する連絡文の下書きを作る（送信はしない）',
    cost: '未確認（譲渡条件は相手の回答まで分からない）',
    rightsDuty: 'Forkは譲渡ではない。正式な譲渡には権利者の意思確認が要る',
    approval: '必要（外部への連絡はオーナー承認制。下書きまでで止める）',
  });
  const uses: TreasureUse[] = [{
    target: fitName,
    how: `${r.fullName} を ${fitName} に組み込む／引き継ぐ（具体的な一致: ${fitHits.join('/')}）`,
    entrance,
    validation: '¥0・30日以内: Issue上位10件を読み、払う理由になる困りごとが1つあるか確認する。小さく試して利用・反応を実測する',
    killCondition,
  }, {
    target: '内部ツールとして使う',
    how: 'まず自分の作業自動化・内部利用で実測し、便益が出たものだけ表に出す',
    entrance: '内部利用（客のいる棚は適合先の導線を使う）',
    validation: '¥0・30日以内: 実際の自分のジョブ1件に当てて、時間削減と再現性を実測する',
    killCondition: '内部利用でも便益が実測できない／保守負担が便益を上回る',
  }];
  const unknowns: string[] = [
    '収益の証拠（支払い・価格・報酬条件は未収集）',
    '依存プロジェクト数',
    'プロジェクト名・ロゴの商標（未調査。使う前提にしない）',
    '競合Forkの有無（引き継ぎを名乗るForkが既にあるか未確認）',
  ];
  for (const u of unmeasured) if (!unknowns.includes(u)) unknowns.push(u);
  return { verdict, verdictReason, routes, uses, unknowns };
}

export function treasureIndex(r: RepoFacts, portfolio: PortfolioProfile[], now = new Date()): TreasureIndex {
  const unmeasured: string[] = ['収益の証拠（支払い・価格・報酬条件は未収集）', '依存プロジェクト数'];
  if (r.packageDownloadsMonthly === null) unmeasured.push('パッケージDL');
  if (r.severeAdvisories === null) unmeasured.push('脆弱性');
  const base = { score: null, queuePriority: null, revenueEvidence: '証拠なし（未計測。スコアには入れていない）', unmeasured, parts: [] as RevivalPart[], research: null };
  const rights = `${r.licenseSpdx ?? r.licenseCategory}${r.licenseFullText ? '（LICENSE全文取得済み）' : '（全文未取得）'}。名称・ロゴは使わず改名が前提`;
  const fits = synergyMatches(r, portfolio.filter((p) => !ENDED_PROJECTS.has(p.id)))
    .map((m) => ({ ...m, hits: m.hits.filter((k) => !GENERIC_KEYWORDS.has(k.toLowerCase())) }))
    .filter((m) => m.hits.length > 0)
    .sort((a, b) => b.hits.length - a.hits.length);
  const fit = fits.length ? `${fits[0]!.name}（具体的な一致: ${fits[0]!.hits.join('/')}）` : '具体的な適合先なし';
  const entrance = r.packageRegistry && r.packageName
    ? `${r.packageRegistry} の既存パッケージ棚（${r.packageName}）`
    : fits.length ? `${fits[0]!.name} の既存導線（検索SEO単独ではない）` : r.homepage ? '公式サイトはあるが、客のいる棚は未特定' : '入口未特定';
  const nextStep = 'Issue上位10件を読み、払う理由になる困りごとが1つあるかだけ確認する（作らない）';
  const killCondition = '困りごとが保守要望だけで、代替が既に棚にある／30日で有料の意思表示が取れる見込みがなければ終了';
  const out = (status: TreasureIndex['status'], reason: string, extra: Partial<TreasureIndex> = {}): TreasureIndex =>
    ({ ...base, status, reason, rights, entrance, fit, nextStep, killCondition, ...extra });

  if (isContentCollection(r)) return out('excluded', 'リンク集・教材・資料集（引き継ぐソフトウェアがない）');
  if (r.successorName) return out('excluded', `後継の記載あり（${r.successorName}）。需要は移行済みの可能性`);
  if (r.licenseCategory === 'none' || r.licenseCategory === 'source_available') return out('excluded', 'ライセンスなし／ソース公開型（商用に使えない）');

  const issues = r.recentIssueActivity;
  const dl = r.packageDownloadsMonthly;
  if (issues === null && dl === null) return out('unmeasured', '需要が未計測（Issue活動・パッケージDLとも未取得）。0点にも高得点にもしない');
  const demandLevel = Math.max(
    issues === null ? 0 : Math.log2(1 + Math.min(issues, 100)) / Math.log2(101),
    dl === null ? 0 : clamp(Math.log10(1 + dl) / 6, 0, 1),
  );
  // v2: past attention is a track record (the project once had value), never a penalty and never capped.
  const pastLevel = clamp((Math.log10(Math.max(1, r.stars)) - 2) / 3, 0, 1); // 100 stars=0, 100k=1
  const forkRatio = r.stars > 0 ? r.forks / r.stars : 0;
  const asymmetry = Math.round(clamp(40 * (demandLevel * 0.7 + pastLevel * 0.3) + (forkRatio >= 0.15 ? 3 : 0), 0, 40));
  const demandText = [issues === null ? null : `直近90日のIssue/PR更新 ${issues}${issues >= 100 ? '+' : ''}件`, dl === null ? null : `DL ${dl.toLocaleString()}/月`].filter(Boolean).join(' / ');

  // Activity gate (treasure:v2): a treasure is something whose activity has stopped. Demand is already
  // known to be measured here, which is the extra condition STABLE_COMPLETE needs.
  const idle = monthsBetween(r.lastActivityAt, now);
  const inactive = r.archived
    || r.ossClass === 'DORMANT' || r.ossClass === 'ABANDONED' || r.ossClass === 'ARCHIVED'
    || r.ossFlags.includes('MAINTAINER_WANTED')
    || r.ossClass === 'STABLE_COMPLETE';
  if (!inactive) {
    return out('below', `現役のため対象外（分類 ${r.ossClass}／最終活動から${idle === null ? '不明' : `${Math.floor(idle)}か月`}。お宝は活動が止まったものだけを対象にする）`);
  }

  if (r.licenseCategory === 'unknown' || r.licenseCategory === 'multiple' || !r.licenseFullText) {
    return out('rights_queue', `権利未確認のため上位には入れない。確認順の根拠: ${demandText} / ★${r.stars.toLocaleString()}`, { queuePriority: asymmetry });
  }
  if ((issues ?? 0) < 3 && (dl ?? 0) < 1000) return out('below', `需要の実測が小さい（${demandText}）。止まっているが、需要も残っていない`);
  if (!fits.length) return out('below', '既存事業への具体的な適合がない（一般語の一致は数えない）');

  const parts: RevivalPart[] = [{ label: '非対称性（現在の需要×過去の実績）', max: 40, points: asymmetry, reason: `${demandText}。過去の実績: ★${r.stars.toLocaleString()} / Fork ${r.forks.toLocaleString()}（Fork比 ${(forkRatio * 100).toFixed(0)}%。過去の注目は減点しない）` }];
  parts.push({ label: '既存事業への適合', max: 20, points: clamp(8 + fits[0]!.hits.length * 5 + (fits.length > 1 ? 2 : 0), 0, 20), reason: fit });
  // one person, no sales calls: modern/small/tested scores up; servers with users to support score down
  let ops = 8; const ow: string[] = [];
  if (r.language && MODERN_LANGS.has(r.language)) { ops += 4; ow.push(r.language); } else if (r.language && OK_LANGS.has(r.language)) { ops += 2; ow.push(r.language); } else ow.push(r.language ?? '言語不明');
  if (r.sizeKb !== null && r.sizeKb < 10_000) { ops += 3; ow.push('小規模'); } else if ((r.sizeKb ?? 0) > 100_000) { ops -= 4; ow.push('大規模'); }
  if (r.hasTests) { ops += 3; ow.push('テストあり'); }
  if (r.hasCi) ops += 1;
  if (r.topics.some((t) => HEAVY_TOPICS.has(t.toLowerCase()))) { ops -= 6; ow.push('利用者対応が重い種類'); }
  if (r.licenseCategory === 'network_copyleft' || r.licenseCategory === 'strong_copyleft') { ops -= 3; ow.push('コピーレフトの開示義務'); }
  if ((r.severeAdvisories ?? 0) > 0) { ops -= 4; ow.push(`重大/高アドバイザリ ${r.severeAdvisories}件`); }
  parts.push({ label: '1人で回るか', max: 20, points: clamp(ops, 0, 20), reason: `${ow.join('・')}（営業・電話・現物なしを前提）` });
  const fresh = r.archived ? 6 : idle === null ? 3 : idle < 18 ? 8 : idle < 36 ? 5 : 2;
  parts.push({ label: '止まってからの期間', max: 10, points: fresh, reason: r.archived ? 'アーカイブ済みで需要の実測あり' : idle === null ? '最終活動が未確認（分類で停止を確認）' : `最終活動から${Math.floor(idle)}か月、需要が残る` });
  parts.push({ label: '入口（客のいる棚）', max: 10, points: r.packageRegistry && r.packageName ? 10 : 7, reason: entrance });
  const score = parts.reduce((t, x) => t + x.points, 0);
  const isCandidate = score >= TREASURE_THRESHOLD;
  return out(isCandidate ? 'candidate' : 'below',
    isCandidate ? `活動は止まっている（${r.archived ? 'アーカイブ済み' : `最終活動から${idle === null ? '不明' : `${Math.floor(idle)}か月`}`}）のに需要（${demandText}）と過去の実績（★${r.stars.toLocaleString()}）が残っている` : `基準 ${TREASURE_THRESHOLD} 点に届かない`,
    { score, parts, research: isCandidate ? treasureResearch(r, fits[0]!.name, fits[0]!.hits, entrance, killCondition, unmeasured) : null });
}

export function ossGates(r: RepoFacts): GateResult[] {
  const g: GateResult[] = [];
  const lc = r.licenseCategory;
  g.push({ gate: 'copyright', status: lc === 'none' ? 'fail' : lc === 'unknown' ? 'unknown' : 'pass', reason: lc === 'none' ? 'ライセンスなし＝全著作権留保。Fork・再配布不可' : lc === 'unknown' ? 'ライセンス判定不能。全文確認が必要' : 'OSSライセンスで改変・再配布が許諾されている（範囲は要確認）' });
  g.push({ gate: 'trademark', status: 'unknown', reason: 'プロジェクト名・ロゴの商標は未調査。Fork時は名称変更を前提とする' });
  g.push({ gate: 'commercial_restriction', status: lc === 'source_available' ? 'fail' : lc === 'unknown' || lc === 'none' ? 'unknown' : 'pass', reason: lc === 'source_available' ? 'ソース公開型ライセンス（商用・サービス提供に制限）' : `区分 ${lc}` });
  g.push({ gate: 'transfer_authority', status: 'n/a', reason: 'Fork/ライブラリ利用は譲渡ではない。正式譲渡を目指す場合はオーナー（権利者）の意思確認が必要' });
  g.push({ gate: 'unfixable_security', status: r.severeAdvisories === null ? 'unknown' : r.severeAdvisories > 0 ? 'unknown' : 'pass', reason: r.severeAdvisories === null ? '脆弱性データ未照会' : r.severeAdvisories > 0 ? `重大/高の未修正アドバイザリ ${r.severeAdvisories}件（修復可能性は要調査）` : '既知の重大アドバイザリなし（GitHub Advisory照会）' });
  g.push({ gate: 'tos_violation', status: 'pass', reason: 'GitHub公式APIのみで取得' });
  g.push({ gate: 'bad_seo_history', status: 'n/a', reason: 'OSSリポジトリには適用しない' });
  g.push({ gate: 'fabricated_track_record', status: 'pass', reason: 'スター数等はGitHub APIの実測値（スター購入の検出は未実装）' });
  g.push({ gate: 'asset_existence', status: 'pass', reason: 'GitHub APIで実在を確認' });
  return g;
}

// ---------------------------------------------------------------- Web rubric (web_v1)
export interface WebFacts {
  kind: 'reference_site' | 'dormant_site' | 'listing';
  category: string | null;
  revenueModels: string[];
  pricing: string | null;
  launched: string | null;
  competitors: string[];
  japanPresence: 'none' | 'weak' | 'strong' | 'unknown';
  trafficClaims: Array<{ claim_type: string }>;
  financialClaims: Array<{ metric: string; claim_type: string }>;
  pastTraction: Array<{ claim_type: string }>;
  siteStatus: string | null;
  acquisitionRoute: 'A' | 'B' | 'C' | 'D' | 'E' | null;
  rightsNotes: string | null;
  sourceCount: number;
  onlySearchSnippets: boolean;
  /** existence/history independently confirmed (Wayback captures or registry data) */
  existenceVerified?: boolean;
}

const DATA_CATS = new Set(['database', 'data_business', 'archive', 'api', 'directory']);
const AUTO_CATS = new Set(['database', 'online_tool', 'api', 'directory', 'micro_saas', 'data_business', 'design_tool', 'archive']);
const HEAVY_CATS = new Set(['marketplace', 'community', 'media']);

export function scoreWeb(w: WebFacts, ec: EvidenceConfidence, now = new Date()): Evaluation {
  const c: CriterionResult[] = [];
  const reportedFin = w.financialClaims.filter((f) => f.claim_type !== 'unverified');
  const tractionN = w.trafficClaims.length + w.pastTraction.filter((p) => p.claim_type !== 'unverified').length;

  // 市場需要 15
  if (tractionN === 0 && reportedFin.length === 0) c.push({ key: 'market_demand', label: '市場需要', max: 15, points: null, reason: '未確認（利用者数・アクセスの根拠なし）', basis: 'unverified' });
  else c.push({ key: 'market_demand', label: '市場需要', max: 15, points: clamp(6 + tractionN * 3 + (reportedFin.length ? 2 : 0), 0, 15), reason: `需要の根拠 ${tractionN + reportedFin.length}件（自己申告/推定を含む）`, basis: 'heuristic' });

  // 過去の実績 15
  const launchedYear = w.launched ? Number(/\d{4}/.exec(w.launched)?.[0]) : NaN;
  const ageY = Number.isFinite(launchedYear) ? now.getUTCFullYear() - launchedYear : null;
  if (ageY === null && reportedFin.length === 0 && tractionN === 0) c.push({ key: 'track_record', label: '過去の実績', max: 15, points: null, reason: '未確認（開設時期・実績の根拠なし）', basis: 'unverified' });
  else {
    let p = 0;
    const why: string[] = [];
    if (ageY !== null) { p += clamp(ageY, 0, 8); why.push(`運営${ageY}年`); }
    if (reportedFin.length) { p += 5; why.push(`収益等の公開情報 ${reportedFin.length}件`); }
    if (tractionN) { p += 2; why.push('利用実績の言及あり'); }
    c.push({ key: 'track_record', label: '過去の実績', max: 15, points: clamp(p, 0, 15), reason: why.join('・'), basis: 'heuristic' });
  }

  // 現在の競合状況 10 (from owner's perspective: Japan market gap)
  const jp = w.japanPresence;
  const compPts = jp === 'none' ? 8 : jp === 'weak' ? 6 : jp === 'strong' ? 2 : 4;
  c.push({ key: 'competition', label: '現在の競合状況', max: 10, points: clamp(compPts - (w.competitors.length > 6 ? 1 : 0), 0, 10), reason: `日本での普及: ${jp} / 既知の競合 ${w.competitors.length}件`, basis: jp === 'unknown' ? 'unverified' : 'heuristic' });

  // 収益化可能性 15
  const rm = w.revenueModels.filter((m) => m !== 'unknown');
  const recurring = rm.some((m) => ['subscription', 'api', 'data_license', 'enterprise'].includes(m));
  if (rm.length === 0 && !w.pricing) c.push({ key: 'monetization', label: '収益化可能性', max: 15, points: null, reason: '未確認（収益モデル不明）', basis: 'unverified' });
  else c.push({ key: 'monetization', label: '収益化可能性', max: 15, points: clamp(4 + rm.length * 2 + (recurring ? 4 : 0) + (w.pricing ? 1 : 0), 0, 15), reason: `${rm.join(', ') || '価格表のみ'}${recurring ? '（継続収益型）' : ''}`, basis: 'heuristic' });

  // 自動運営可能性 10
  const cat = w.category ?? '';
  c.push({ key: 'automation', label: '自動運営可能性', max: 10, points: AUTO_CATS.has(cat) ? 8 : HEAVY_CATS.has(cat) ? 3 : 5, reason: `カテゴリ: ${cat || '不明'}`, basis: 'heuristic' });

  // 独自データ価値 10
  c.push({ key: 'data_value', label: '独自データ価値', max: 10, points: DATA_CATS.has(cat) ? 8 : cat === 'online_tool' || cat === 'design_tool' ? 4 : 3, reason: DATA_CATS.has(cat) ? '蓄積型データが資産になるカテゴリ' : 'データ蓄積は副次的', basis: 'heuristic' });

  // 取得・開発費用 10
  const buildCost = w.kind === 'listing' ? 4 : HEAVY_CATS.has(cat) ? 3 : cat === 'micro_saas' || cat === 'online_tool' ? 8 : 6;
  c.push({ key: 'acquisition_cost', label: '取得・開発費用', max: 10, points: buildCost, reason: w.kind === 'listing' ? '購入費用が発生' : '個人で再構築可能な規模か（カテゴリから推定）', basis: 'heuristic' });

  // 継続運営費用 5
  c.push({ key: 'running_cost', label: '継続運営費用', max: 5, points: HEAVY_CATS.has(cat) ? 2 : 4, reason: '静的配信/サーバーレスで運営可能か（推定）', basis: 'heuristic' });

  // 将来の事業売却価値 10
  c.push({ key: 'exit_value', label: '将来の事業売却価値', max: 10, points: clamp((recurring ? 5 : 2) + (DATA_CATS.has(cat) ? 3 : 1) + (reportedFin.length ? 1 : 0), 0, 10), reason: '継続収益・データ資産の有無から推定（売却実績の比較ではない）', basis: 'heuristic' });

  return finalize('web_v1', c, webGates(w), ec);
}

export function webGates(w: WebFacts): GateResult[] {
  const g: GateResult[] = [];
  const reference = w.kind === 'reference_site';
  const route = w.acquisitionRoute;
  g.push({ gate: 'copyright', status: reference ? 'n/a' : route === 'D' ? 'pass' : 'unknown', reason: reference ? '参考事例（取得対象ではない）。模倣ではなく独自実装のみ' : route === 'D' ? '独自再構築（旧コンテンツ・デザインは使用しない）' : 'コンテンツ著作権の帰属は未確認。ドメイン取得では著作権は移転しない' });
  g.push({ gate: 'trademark', status: reference ? 'n/a' : route === 'D' ? 'pass' : 'unknown', reason: route === 'D' ? '旧ブランド名を使用しない前提' : '商標登録状況は未調査' });
  g.push({ gate: 'commercial_restriction', status: reference ? 'n/a' : 'unknown', reason: '依存データ・APIの商用条件は未確認' });
  g.push({ gate: 'transfer_authority', status: reference || route === 'D' || route === 'C' ? 'n/a' : route === 'E' ? 'fail' : 'unknown', reason: route === 'E' ? '取得不可・対象外' : route === 'A' || route === 'B' ? '譲渡権限を持つ当事者の確認が必要（デューデリジェンス前）' : '譲渡を伴わない' });
  g.push({ gate: 'unfixable_security', status: reference ? 'n/a' : 'unknown', reason: '未監査' });
  g.push({ gate: 'tos_violation', status: 'pass', reason: '公開情報のみ。ログイン・CAPTCHA回避なし' });
  g.push({ gate: 'bad_seo_history', status: reference ? 'n/a' : route === 'C' || route === 'A' ? 'unknown' : 'n/a', reason: 'Wayback/被リンク監査は未実施' });
  g.push({ gate: 'fabricated_track_record', status: w.onlySearchSnippets ? 'unknown' : 'pass', reason: w.onlySearchSnippets ? '実績は検索スニペットのみ（一次情報未確認）' : '一次情報で確認' });
  g.push({
    gate: 'asset_existence',
    status: w.existenceVerified ? 'pass' : w.sourceCount === 0 ? 'fail' : w.onlySearchSnippets ? 'unknown' : 'pass',
    reason: w.existenceVerified ? 'Wayback/RDAPで実在・運営履歴を確認' : w.sourceCount === 0 ? '出典なし' : w.onlySearchSnippets ? '検索結果のみで確認（公式ページ未取得）' : '出典あり',
  });
  return g;
}

// ---------------------------------------------------------------- Dataset rubric (dataset_v1, ATLAS addition)
export interface DatasetFacts {
  commercialUse: string;
  redistribution: string;
  hasApi: boolean;
  auth: string;
  recordCount: boolean;
  updateFrequency: string | null;
  cost: string;
  synergy: { OSSALT: string | null; KATACHI: string | null; other: string | null };
  newBusinessIdea: string | null;
  sourceCount: number;
  onlySearchSnippets: boolean;
  licenseKnown: boolean;
}

export function scoreDataset(d: DatasetFacts, ec: EvidenceConfidence): Evaluation {
  const c: CriterionResult[] = [];
  const cu = d.commercialUse;
  c.push({ key: 'commercial_use', label: '商用利用可否', max: 25, points: cu === 'allowed' ? 25 : cu === 'allowed_with_conditions' ? 17 : cu === 'prohibited' ? 0 : null, reason: cu, basis: cu === 'unclear' ? 'unverified' : 'measured' });
  c.push({ key: 'redistribution', label: '再配布可否', max: 10, points: d.redistribution === 'allowed' ? 10 : d.redistribution === 'allowed_with_conditions' ? 6 : d.redistribution === 'prohibited' ? 0 : null, reason: d.redistribution, basis: d.redistribution === 'unclear' ? 'unverified' : 'measured' });
  c.push({ key: 'api', label: 'API・取得容易性', max: 15, points: (d.hasApi ? 10 : 4) + (d.auth === 'none' ? 5 : d.auth === 'api_key' ? 3 : 1), reason: `${d.hasApi ? 'APIあり' : 'API無し（一括DL等）'} / 認証: ${d.auth}`, basis: 'measured' });
  c.push({ key: 'scale_freshness', label: '規模・更新頻度', max: 10, points: (d.recordCount ? 5 : 2) + (d.updateFrequency ? 5 : 2), reason: `${d.recordCount ? 'レコード数の公開あり' : 'レコード数未確認'} / 更新: ${d.updateFrequency ?? '未確認'}`, basis: 'heuristic' });
  c.push({ key: 'cost', label: '費用', max: 10, points: d.cost === 'free' ? 10 : d.cost === 'freemium' ? 6 : d.cost === 'paid' ? 2 : null, reason: d.cost, basis: d.cost === 'unknown' ? 'unverified' : 'measured' });
  const syn = [d.synergy.OSSALT, d.synergy.KATACHI, d.synergy.other].filter(Boolean).length;
  c.push({ key: 'synergy', label: '既存事業との相乗効果', max: 20, points: clamp((d.synergy.OSSALT ? 8 : 0) + (d.synergy.KATACHI ? 8 : 0) + (d.synergy.other ? 4 : 0), 0, 20), reason: `活用先 ${syn}件`, basis: 'heuristic' });
  c.push({ key: 'new_business', label: '新規事業化の可能性', max: 10, points: d.newBusinessIdea ? 7 : 2, reason: d.newBusinessIdea ? '事業案あり' : '事業案なし', basis: 'heuristic' });
  const gates: GateResult[] = [
    { gate: 'copyright', status: !d.licenseKnown ? 'unknown' : 'pass', reason: d.licenseKnown ? 'ライセンス明示あり（レコード単位の例外は要確認）' : 'ライセンス不明' },
    { gate: 'trademark', status: 'n/a', reason: 'データ利用には通常適用しない（提供元ロゴの使用は不可）' },
    { gate: 'commercial_restriction', status: cu === 'prohibited' ? 'fail' : cu === 'unclear' ? 'unknown' : 'pass', reason: cu },
    { gate: 'transfer_authority', status: 'n/a', reason: '譲渡を伴わない' },
    { gate: 'unfixable_security', status: 'n/a', reason: '—' },
    { gate: 'tos_violation', status: 'pass', reason: '公式API/公開データのみ' },
    { gate: 'bad_seo_history', status: 'n/a', reason: '—' },
    { gate: 'fabricated_track_record', status: 'n/a', reason: '—' },
    { gate: 'asset_existence', status: d.sourceCount === 0 ? 'fail' : d.onlySearchSnippets ? 'unknown' : 'pass', reason: d.onlySearchSnippets ? '検索結果のみで確認' : '公式ドキュメントで確認' },
  ];
  return finalize('dataset_v1', c, gates, ec);
}
