// Historical Evidence Engine — confidence model.
// Evidence = (type, period past|current, claim, url, retrieved_at, confidence, claim_type).
// Past popularity and current demand are evaluated SEPARATELY. Missing evidence => "未確認", never guessed.

export const EVIDENCE_TYPES = [
  'web_archive',
  'star_history',
  'release',
  'package_downloads',
  'media',
  'community',
  'backlinks',
  'revenue_disclosure',
  'sale',
  'review',
  'shutdown_notice',
  'repo_metadata',
  'official_page',
  'license_text',
  'search_snippet',
  'domain_registration',
] as const;

/** Evidence that proves an asset EXISTS / existed (archive captures, registry data) but says nothing about its business. */
export const EXISTENCE_TYPES: ReadonlySet<string> = new Set(['web_archive', 'domain_registration']);
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];
export type Confidence = 'high' | 'medium' | 'low';
export type ClaimType = 'measured' | 'verified' | 'reported_by_operator' | 'third_party_estimate' | 'unverified';

export interface Evidence {
  id?: number;
  evidence_type: EvidenceType;
  period: 'past' | 'current';
  claim: string;
  value?: string | null;
  url: string;
  retrieved_at: string;
  confidence: Confidence;
  claim_type: ClaimType;
}

/** Default confidence by how the evidence was obtained. */
export function defaultConfidence(type: EvidenceType, claimType: ClaimType): Confidence {
  if (claimType === 'unverified') return 'low';
  if (type === 'search_snippet') return 'low';
  if (claimType === 'measured' || claimType === 'verified') return 'high';
  if (claimType === 'reported_by_operator') return 'medium';
  return 'low';
}

export type EvidenceConfidence = 'high' | 'medium' | 'low' | 'insufficient';

const W: Record<Confidence, number> = { high: 3, medium: 2, low: 1 };

/**
 * Overall evidence confidence, shown SEPARATELY from the score.
 * - insufficient: no evidence, or only low-confidence evidence (snippets / unverified claims)
 * - high: >=2 distinct high-confidence evidence types covering both past and current
 */
export function evidenceConfidence(evidence: Evidence[]): EvidenceConfidence {
  if (evidence.length === 0) return 'insufficient';
  const types = new Set(evidence.map((e) => e.evidence_type));
  const highTypes = new Set(evidence.filter((e) => e.confidence === 'high').map((e) => e.evidence_type));
  const periods = new Set(evidence.filter((e) => e.confidence !== 'low').map((e) => e.period));
  const best = Math.max(...evidence.map((e) => W[e.confidence]));
  if (best === 1) return 'insufficient'; // only low-confidence evidence (e.g. search snippets, unverified claims) => hold
  if (highTypes.size >= 2 && periods.has('past') && periods.has('current')) return 'high';
  if (best >= 2 && types.size >= 2) return 'medium';
  return 'low';
}

/** Split past vs current for display: "過去の人気" と "現在の需要" を別々に扱う. */
export function splitByPeriod(evidence: Evidence[]): { past: Evidence[]; current: Evidence[] } {
  return { past: evidence.filter((e) => e.period === 'past'), current: evidence.filter((e) => e.period === 'current') };
}
