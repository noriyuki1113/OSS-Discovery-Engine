// OSS activity / status classification. Deliberately NOT based on the last-update date alone:
// a finished, stable library with few open issues is STABLE_COMPLETE, not ABANDONED.
import { monthsBetween } from './util.ts';
import type { LicenseCategory } from './license.ts';

export const OSS_CLASSES = [
  'ACTIVE',
  'STABLE_COMPLETE',
  'LOW_ACTIVITY',
  'DORMANT',
  'ABANDONED',
  'ARCHIVED',
  'SUCCESSOR_EXISTS',
  'MAINTAINER_WANTED',
  'RIGHTS_UNCLEAR',
  'SECURITY_RISK',
] as const;
export type OssClass = (typeof OSS_CLASSES)[number];

export const OSS_CLASS_LABEL_JA: Record<OssClass, string> = {
  ACTIVE: '活発',
  STABLE_COMPLETE: '安定・完成',
  LOW_ACTIVITY: '低活動',
  DORMANT: '休眠',
  ABANDONED: '放置',
  ARCHIVED: 'アーカイブ済み',
  SUCCESSOR_EXISTS: '後継あり',
  MAINTAINER_WANTED: 'メンテナー募集',
  RIGHTS_UNCLEAR: '権利不明確',
  SECURITY_RISK: 'セキュリティリスク',
};

export interface ClassifyInput {
  archived: boolean;
  pushedAt: string | null;
  lastCommitAt?: string | null;
  lastReleaseAt?: string | null;
  stars: number;
  openIssues: number;
  /** issues+PRs updated in the last 90 days (null = not measured) */
  recentIssueActivity?: number | null;
  /** issues/PRs opened by others in 90d that got no maintainer reaction (null = not measured) */
  description?: string | null;
  readmeSignals?: ReadmeSignals | null;
  licenseCategory: LicenseCategory;
  openSevereAdvisories?: number; // unfixed critical/high advisories
}

export interface ReadmeSignals {
  maintainerWanted: boolean;
  deprecated: boolean;
  successor: { name: string; url: string | null } | null;
  featureComplete: boolean;
}

export interface Classification {
  primary: OssClass;
  flags: OssClass[];
  monthsSinceActivity: number | null;
  reasons: string[];
}

// Strong: explicit call for maintainers. Weak: "unmaintained"-style phrases, which in lists/awesome READMEs
// often describe OTHER projects -> only counted when they refer to this project or sit in the opening notice.
const MW = /(maintainers? (wanted|needed)|looking for (a |new )?maintainers?|seeking (a |new )?maintainers?|need(s)? (a )?new maintainer|help wanted: maintainer)/i;
const WEAK_MW = /(unmaintained|no longer (actively )?maintained|not (actively )?maintained)/i;
const SELF_WEAK_MW = /(this|the) (project|repo|repository|library|package|tool|module|plugin|extension|app|crate|gem|fork)( is| has been)? (now )?(unmaintained|no longer (actively )?maintained|not (actively )?maintained)/i;
const DEPRECATED = /(\bdeprecated\b|end[- ]of[- ]life|\beol\b|no longer (being )?developed|development (has )?(stopped|ended|ceased)|this project is (dead|discontinued|archived))/i;
const COMPLETE = /(feature[- ]complete|considered (complete|done|finished)|is (complete|done|finished) and stable|stable and complete)/i;
// Successor pointers. Strong phrases ("superseded by X", "moved to X") count on their own; "use X instead" only
// when the project itself is deprecated / looking for maintainers. "try X" / "see X" are promotional or
// cross-references far more often than successor notices, so they are not accepted.
const SUCCESSOR_STRONG = /(?:moved to|migrated to|superseded by|replaced by|successor(?: is|:)|continued (?:at|in|as))\s+\[?([A-Za-z0-9_.\-/ ]{2,60}?)\]?\s*(?:\((https?:\/\/[^)\s]+)\))?\s*(?:instead|\.|,|\n|$)/i;
const SUCCESSOR_USE = /\buse\s+\[?([A-Za-z0-9_.\-/ ]{2,60}?)\]?\s*(?:\((https?:\/\/[^)\s]+)\))?\s*instead\b/i;
const NOT_A_NAME = /^(?:the|this|a|an|it|our|my|your|their|its|issues?|github|here|there|version|v?\d[\d.]*)\b/i;

/** Regex-only extraction from README text (untrusted). Never interprets instructions. */
export function readmeSignalsFrom(text: string | null | undefined, description?: string | null): ReadmeSignals {
  const head = `${description ?? ''}\n${(text ?? '').slice(0, 6000)}`;
  const opening = `${description ?? ''}\n${(text ?? '').slice(0, 500)}`;
  const maintainerWanted = MW.test(head) || SELF_WEAK_MW.test(head) || WEAK_MW.test(opening);
  const deprecated = DEPRECATED.test(head);
  let successor: ReadmeSignals['successor'] = null;
  for (const re of deprecated || maintainerWanted ? [SUCCESSOR_STRONG, SUCCESSOR_USE] : [SUCCESSOR_STRONG]) {
    const m = re.exec(head);
    if (m && m[1] && !NOT_A_NAME.test(m[1].trim())) { successor = { name: m[1].trim(), url: m[2] ?? null }; break; }
  }
  return { maintainerWanted: maintainerWanted && !/maintainers? wanted.*(?:filled|found)/i.test(head), deprecated, successor, featureComplete: COMPLETE.test(head) };
}

export function classifyRepository(input: ClassifyInput, now: Date = new Date()): Classification {
  const reasons: string[] = [];
  const flags = new Set<OssClass>();

  const lastActivity = [input.lastCommitAt, input.pushedAt, input.lastReleaseAt]
    .filter((d): d is string => !!d)
    .sort()
    .at(-1) ?? null;
  const months = monthsBetween(lastActivity, now);

  // --- activity class (date is ONE input, combined with issue activity / completeness signals)
  let activity: OssClass;
  const rs = input.readmeSignals;
  const activeIssues = input.recentIssueActivity ?? null;
  const issueLoad = input.stars > 0 ? input.openIssues / input.stars : 0;
  if (months === null) {
    activity = 'LOW_ACTIVITY';
    reasons.push('最終活動日を取得できず（未確認）');
  } else if (months < 6) {
    activity = 'ACTIVE';
    reasons.push(`直近${months.toFixed(1)}か月以内に活動`);
  } else if (rs?.featureComplete || (issueLoad < 0.01 && (activeIssues ?? 0) <= 2 && input.openIssues <= 10 && months < 36)) {
    activity = 'STABLE_COMPLETE';
    reasons.push(rs?.featureComplete ? 'READMEに完成・安定の明記' : `未解決Issueが少なく(${input.openIssues}件)利用者の新規報告も少ない: 完成型の可能性`);
  } else if (months < 12) {
    activity = 'LOW_ACTIVITY';
    reasons.push(`最終活動から${months.toFixed(1)}か月`);
  } else if (months < 24) {
    activity = 'DORMANT';
    reasons.push(`最終活動から${months.toFixed(1)}か月（12か月以上停止）`);
  } else {
    // 24+ months: ABANDONED only if users are still knocking (demand without response) or issue backlog is large
    if ((activeIssues ?? 0) >= 3 || issueLoad >= 0.02 || input.openIssues >= 50) {
      activity = 'ABANDONED';
      reasons.push(`最終活動から${months.toFixed(1)}か月、未対応Issue ${input.openIssues}件${activeIssues != null ? `・直近90日のIssue/PR更新 ${activeIssues}件` : ''}`);
    } else {
      activity = 'DORMANT';
      reasons.push(`最終活動から${months.toFixed(1)}か月だが未対応の需要シグナルは小さい`);
    }
  }
  flags.add(activity);

  if (input.archived) {
    flags.add('ARCHIVED');
    reasons.push('GitHub上でアーカイブ済み（読み取り専用）');
  }
  if (rs?.successor) {
    flags.add('SUCCESSOR_EXISTS');
    reasons.push(`後継の記載: ${rs.successor.name}`);
  }
  if (rs?.maintainerWanted) {
    flags.add('MAINTAINER_WANTED');
    reasons.push('メンテナー募集・メンテナンス停止の記載');
  }
  if (rs?.deprecated && !rs.successor) reasons.push('非推奨・開発終了の記載（後継は未特定）');
  if (input.licenseCategory === 'none' || input.licenseCategory === 'unknown' || input.licenseCategory === 'source_available') {
    flags.add('RIGHTS_UNCLEAR');
    reasons.push(`ライセンス区分: ${input.licenseCategory}`);
  }
  if ((input.openSevereAdvisories ?? 0) > 0) {
    flags.add('SECURITY_RISK');
    reasons.push(`未修正の重大/高リスク脆弱性 ${input.openSevereAdvisories}件`);
  }

  const order: OssClass[] = ['SECURITY_RISK', 'RIGHTS_UNCLEAR', 'ARCHIVED', 'SUCCESSOR_EXISTS', 'MAINTAINER_WANTED', activity];
  const primary = order.find((c) => flags.has(c)) ?? activity;
  return { primary, flags: OSS_CLASSES.filter((c) => flags.has(c)), monthsSinceActivity: months, reasons };
}
