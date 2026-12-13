// Tamper-evident audit log: each row's hash covers the previous row's hash.
import type { Db } from '../db/db.ts';
import { nowIso, sha256Hex, stableJson } from './util.ts';

const GENESIS = '0'.repeat(64);

export async function appendAudit(db: Db, actor: string, action: string, target: string | null, detail: unknown): Promise<void> {
  const prev = await db.get<{ hash: string }>('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1');
  const prevHash = prev?.hash ?? GENESIS;
  const at = nowIso();
  const d = detail == null ? null : stableJson(detail);
  const hash = await sha256Hex([prevHash, actor, action, target ?? '', d ?? '', at].join('|'));
  await db.run('INSERT INTO audit_logs(actor,action,target,detail,prev_hash,hash,at) VALUES (?,?,?,?,?,?,?)', [actor, action, target, d, prevHash, hash, at]);
}

export async function verifyAuditChain(db: Db): Promise<{ ok: boolean; brokenAt: number | null; count: number }> {
  const rows = await db.all<{ id: number; actor: string; action: string; target: string | null; detail: string | null; prev_hash: string; hash: string; at: string }>(
    'SELECT * FROM audit_logs ORDER BY id',
  );
  let prev = GENESIS;
  for (const r of rows) {
    const h = await sha256Hex([prev, r.actor, r.action, r.target ?? '', r.detail ?? '', r.at].join('|'));
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, brokenAt: r.id, count: rows.length };
    prev = r.hash;
  }
  return { ok: true, brokenAt: null, count: rows.length };
}
