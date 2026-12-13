// Approval gate. Every outward-facing or irreversible action requires an explicit owner approval
// bound to the exact payload (sha256 of stable JSON). AI/automation can REQUEST but never APPROVE.
import type { Db } from '../db/db.ts';
import { nowIso, sha256Hex, stableJson } from './util.ts';
import { appendAudit } from './audit.ts';

export const GATED_ACTIONS = {
  purchase_asset: 'サイト・ドメイン・事業の購入',
  domain_backorder: 'ドメインの取得予約（バックオーダー）',
  domain_bid: 'ドメインの入札',
  repo_transfer_request: 'リポジトリ譲渡申請',
  contact_operator: '外部運営者への連絡',
  transfer_negotiation: 'サイト・事業の譲渡交渉',
  run_third_party_code: '第三者のコードの実行',
  publish_restored_site: '復元・再生したサイトの公開',
  send_email: 'メール送信',
  external_issue_pr: 'Issue・PRの外部投稿',
  paid_api_contract: '有料API契約',
  create_paid_resource: '有料リソース作成',
  dns_change: 'DNS変更',
  production_deploy: '本番デプロイ',
  apply_to_existing_business: '既存事業へのコード反映',
  merge_to_main: 'GitHub mainへのマージ',
  publish_public_info: '公開情報の変更',
} as const;
export type GatedAction = keyof typeof GATED_ACTIONS;

export interface ApprovalRequest {
  action: GatedAction;
  target: string;
  payload: unknown;
  necessity: string;
  cost: string;
  effect: string;
  risk: string;
  alternatives: string;
  requestedBy: string;
}

export class ApprovalRequiredError extends Error {
  readonly action: string;
  readonly reason: string;
  constructor(action: string, reason: string) {
    super(`承認が必要です: ${action} (${reason})`);
    this.action = action;
    this.reason = reason;
  }
}

const AI_ACTORS = /^(ai|agent|rules|system|cron|pipeline|claude)/i;

export async function requestApproval(db: Db, req: ApprovalRequest): Promise<number> {
  if (!(req.action in GATED_ACTIONS)) throw new Error(`unknown gated action ${req.action}`);
  for (const k of ['necessity', 'cost', 'effect', 'risk', 'alternatives'] as const) {
    if (!req[k] || req[k].trim().length < 2) throw new Error(`承認依頼には ${k} の記載が必須です`);
  }
  const payloadJson = stableJson(req.payload);
  const hash = await sha256Hex(`${req.action}|${req.target}|${payloadJson}`);
  const existing = await db.get<{ id: number }>('SELECT id FROM approvals WHERE action=? AND payload_hash=?', [req.action, hash]);
  if (existing) return existing.id;
  const r = await db.run(
    `INSERT INTO approvals(action,target,payload_hash,payload,necessity,cost,effect,risk,alternatives,status,requested_by,requested_at)
     VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?)`,
    [req.action, req.target, hash, payloadJson, req.necessity, req.cost, req.effect, req.risk, req.alternatives, req.requestedBy, nowIso()],
  );
  await appendAudit(db, req.requestedBy, 'approval.requested', `${req.action}:${req.target}`, { id: r.lastId });
  return r.lastId ?? 0;
}

/** Only an authenticated human owner may decide. */
export async function decideApproval(db: Db, id: number, decision: 'approved' | 'rejected', owner: string): Promise<void> {
  if (!owner || AI_ACTORS.test(owner) || !owner.includes('@')) throw new Error('承認はオーナー本人（認証済みメール）のみ可能です');
  const row = await db.get<{ status: string }>('SELECT status FROM approvals WHERE id=?', [id]);
  if (!row) throw new Error('approval not found');
  if (row.status !== 'pending') throw new Error(`already ${row.status}`);
  await db.run('UPDATE approvals SET status=?, decided_by=?, decided_at=? WHERE id=? AND status=\'pending\'', [decision, owner, nowIso(), id]);
  await appendAudit(db, owner, `approval.${decision}`, String(id), null);
}

/**
 * Must be called immediately before executing any gated action. Throws unless an approval for
 * exactly this action+target+payload exists. Consumes the approval (one approval = one execution).
 */
export async function assertApproved(db: Db, action: GatedAction, target: string, payload: unknown): Promise<void> {
  const hash = await sha256Hex(`${action}|${target}|${stableJson(payload)}`);
  const row = await db.get<{ id: number; status: string }>('SELECT id, status FROM approvals WHERE action=? AND payload_hash=?', [action, hash]);
  if (!row) throw new ApprovalRequiredError(action, '承認依頼が存在しない');
  if (row.status !== 'approved') throw new ApprovalRequiredError(action, `状態: ${row.status}`);
  const r = await db.run("UPDATE approvals SET status='executed' WHERE id=? AND status='approved'", [row.id]);
  if (r.changes !== 1) throw new ApprovalRequiredError(action, '同時実行で消費済み');
  await appendAudit(db, 'system', 'approval.executed', `${action}:${target}`, { id: row.id });
}
