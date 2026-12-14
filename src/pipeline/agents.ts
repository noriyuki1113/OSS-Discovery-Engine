// AI専門エージェント組織 — current implementation is DETERMINISTIC RULES (engine 'rules:v1'), not an LLM.
// Each role reads the same evidence through a different lens and must cite evidence ids.
// The INDEPENDENT AUDITOR here is a logically separated rule set (it only reads the stored evaluation +
// evidence, never the other roles' outputs). It is NOT an independent external expert audit.
import type { Db } from '../db/db.ts';
import { evidenceFor } from '../db/store.ts';
import type { Evidence } from '../core/evidence.ts';
import type { CriterionResult, GateResult } from '../core/scoring.ts';

export const ROLES = ['CEO', 'CSO', 'CFO', 'CTO', 'CPO', 'DATA_SCOUT', 'OSS_SCOUT', 'MA_SCOUT', 'LEGAL_SECURITY', 'AUDITOR'] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL_JA: Record<Role, string> = {
  CEO: 'CEO（最終事業戦略）',
  CSO: 'CSO（市場・競合）',
  CFO: 'CFO（費用・収益・買収価格）',
  CTO: 'CTO（技術）',
  CPO: 'CPO（製品・UX）',
  DATA_SCOUT: 'DATA SCOUT',
  OSS_SCOUT: 'OSS SCOUT',
  MA_SCOUT: 'M&A SCOUT',
  LEGAL_SECURITY: 'LEGAL & SECURITY',
  AUDITOR: 'INDEPENDENT AUDITOR（論理分離・同一基盤）',
};

type Stance = 'support' | 'conditional' | 'oppose' | 'abstain';
interface Review { role: Role; stance: Stance; summary: string; evidence: Evidence[] }

const ids = (ev: Evidence[]) => JSON.stringify(ev.map((e) => e.id).filter((x) => x != null));
const crit = (cs: CriterionResult[], k: string) => cs.find((c) => c.key === k);

export function buildReviews(assetType: string, criteria: CriterionResult[], gates: GateResult[], score: number | null, ec: string, ev: Evidence[], fin: Array<{ claim_type: string }>): Review[] {
  const out: Review[] = [];
  const past = ev.filter((e) => e.period === 'past');
  const current = ev.filter((e) => e.period === 'current');
  const failed = gates.filter((g) => g.status === 'fail');
  const unknown = gates.filter((g) => g.status === 'unknown');

  // LEGAL & SECURITY — gates only
  const legalEv = ev.filter((e) => ['license_text', 'shutdown_notice', 'repo_metadata', 'sale'].includes(e.evidence_type));
  out.push({
    role: 'LEGAL_SECURITY',
    stance: failed.length ? 'oppose' : unknown.length ? 'conditional' : 'support',
    summary: failed.length ? `ハードゲート不通過: ${failed.map((g) => g.reason).join(' / ')}` : unknown.length ? `未確認のゲート ${unknown.length}件（${unknown.map((g) => g.gate).join(', ')}）。デューデリジェンスで確認が必要` : 'ハードゲートは全て通過（一次判定）',
    evidence: legalEv.length ? legalEv : ev.slice(0, 1),
  });

  // CSO — market: separates past popularity and current demand
  const demand = crit(criteria, 'current_demand') ?? crit(criteria, 'market_demand');
  out.push({
    role: 'CSO',
    stance: demand?.points == null ? 'abstain' : demand.points >= demand.max * 0.6 ? 'support' : demand.points >= demand.max * 0.3 ? 'conditional' : 'oppose',
    summary: demand?.points == null ? '現在の需要を示す証拠がないため判断保留' : `過去の証拠${past.length}件・現在の証拠${current.length}件。${demand.label}: ${demand.points}/${demand.max}（${demand.reason}）`,
    evidence: current.length ? current : past,
  });

  // CFO — money claims must be labelled; self-reports are not facts
  const fEv = ev.filter((e) => ['revenue_disclosure', 'sale', 'package_downloads'].includes(e.evidence_type));
  const self = fin.filter((f) => f.claim_type === 'reported_by_operator').length;
  out.push({
    role: 'CFO',
    stance: fEv.length === 0 ? 'abstain' : self === fin.length ? 'conditional' : 'support',
    summary: fEv.length === 0 ? '公開された収益・売却情報なし（推測しない）' : `収益関連の主張 ${fin.length}件（うち運営者の自己申告 ${self}件・検証済み ${fin.filter((f) => f.claim_type === 'verified').length}件）`,
    evidence: fEv,
  });

  if (assetType === 'repository') {
    const q = crit(criteria, 'code_quality');
    const e2 = crit(criteria, 'rebuild_ease');
    const tEv = ev.filter((e) => ['repo_metadata', 'release', 'license_text'].includes(e.evidence_type));
    out.push({ role: 'CTO', stance: q?.points == null ? 'abstain' : (q.points ?? 0) + (e2?.points ?? 0) >= 12 ? 'support' : 'conditional', summary: `コード品質（代理指標）: ${q?.points ?? '未確認'}/10、再開発の容易さ: ${e2?.points ?? '未確認'}/10。${e2?.reason ?? ''}`, evidence: tEv });
    out.push({ role: 'OSS_SCOUT', stance: score == null ? 'abstain' : score >= 70 ? 'support' : 'conditional', summary: `OSS評価 ${score ?? '保留'}点。Forkは開発継続の手段であり正式譲渡ではない`, evidence: ev.slice(0, 3) });
  } else if (assetType === 'dataset') {
    out.push({ role: 'DATA_SCOUT', stance: crit(criteria, 'commercial_use')?.points == null ? 'conditional' : 'support', summary: `商用利用: ${crit(criteria, 'commercial_use')?.reason}、再配布: ${crit(criteria, 'redistribution')?.reason}`, evidence: ev.slice(0, 3) });
  } else if (assetType === 'acquisition') {
    out.push({ role: 'MA_SCOUT', stance: failed.length ? 'oppose' : 'conditional', summary: `取得ルートと譲渡権限は未確認（${gates.find((g) => g.gate === 'transfer_authority')?.reason ?? ''}）。外部連絡は承認ゲート対象`, evidence: ev.filter((e) => e.evidence_type === 'shutdown_notice' || e.evidence_type === 'sale').concat(ev.slice(0, 1)) });
  } else {
    out.push({ role: 'CPO', stance: 'conditional', summary: '製品体験の比較は手動レビューが必要（UX計測データ未取得）。模倣ではなく差別化要素の抽出に用いる', evidence: ev.slice(0, 2) });
  }

  // INDEPENDENT AUDITOR — checks the evaluation itself: evidence quality vs score
  const heuristic = criteria.filter((c) => c.basis === 'heuristic').reduce((s, c) => s + c.max, 0);
  const lowOnly = ev.length > 0 && ev.every((e) => e.confidence === 'low');
  out.push({
    role: 'AUDITOR',
    stance: ec === 'insufficient' || lowOnly ? 'oppose' : heuristic > 50 ? 'conditional' : 'support',
    summary: `証拠信頼度: ${ec}。推定(heuristic)配点 ${heuristic}/100。${lowOnly ? '全証拠が低信頼度（検索スニペット等）: スコアを実行判断に使わないこと。' : ''}${score != null && score >= 80 && ec !== 'high' ? '高スコアだが証拠信頼度が高ではない。' : ''}`,
    evidence: ev,
  });

  // CEO — synthesizes; never overrides gates
  const opp = out.filter((r) => r.stance === 'oppose').map((r) => r.role);
  out.push({
    role: 'CEO',
    stance: failed.length ? 'oppose' : opp.length ? 'conditional' : score != null && score >= 80 ? 'support' : 'conditional',
    summary: failed.length ? '実行対象外（ハードゲート不通過）。参考情報として保持' : opp.length ? `反対意見あり（${opp.join(', ')}）。追加証拠の取得を優先` : score != null && score >= 80 ? '深掘り調査の候補。外部操作はオーナー承認後' : '経過観察',
    evidence: ev.slice(0, 5),
  });
  return out;
}

export async function reviewAsset(db: Db, assetId: string, at: string): Promise<number> {
  const asset = await db.get<{ asset_type: string }>('SELECT asset_type FROM assets WHERE id=?', [assetId]);
  const e = await db.get<{ breakdown: string; hard_gates: string; score: number | null; evidence_confidence: string }>('SELECT breakdown, hard_gates, score, evidence_confidence FROM evaluations WHERE asset_id=? ORDER BY id DESC LIMIT 1', [assetId]);
  if (!asset || !e) return 0;
  const ev = await evidenceFor(db, assetId);
  const fin = await db.all<{ claim_type: string }>('SELECT claim_type FROM financial_claims WHERE asset_id=?', [assetId]);
  const reviews = buildReviews(asset.asset_type, (JSON.parse(e.breakdown) as { criteria: CriterionResult[] }).criteria, JSON.parse(e.hard_gates) as GateResult[], e.score, e.evidence_confidence, ev, fin);
  const rows = reviews.map((r) => ({ role: r.role, stance: r.evidence.length === 0 && r.stance !== 'abstain' ? 'abstain' : r.stance, summary: r.summary, evidence_ids: ids(r.evidence) })); // no evidence => cannot take a position
  // unchanged reviews are kept as they are (new row ids would be re-sent to the dashboard D1 as deletes + inserts)
  const cur = await db.all<{ role: string; stance: string; summary: string; evidence_ids: string }>("SELECT role, stance, summary, evidence_ids FROM agent_reviews WHERE asset_id=? AND engine='rules:v1' ORDER BY id", [assetId]);
  if (JSON.stringify(cur) === JSON.stringify(rows)) return 0;
  await db.run("DELETE FROM agent_reviews WHERE asset_id=? AND engine='rules:v1'", [assetId]);
  let n = 0;
  for (const r of rows) {
    await db.run('INSERT INTO agent_reviews(asset_id, role, engine, stance, summary, evidence_ids, created_at) VALUES (?,?,?,?,?,?,?)', [assetId, r.role, 'rules:v1', r.stance, r.summary, r.evidence_ids, at]);
    n++;
  }
  return n;
}
