// VENTURE LAB proposals. Each must state customer, problem, competitors, revenue model, differentiation,
// validation, and reference at least one stored asset (by URL) as its basis. Proposals that cannot be
// linked to stored evidence are rejected (no free-floating ideas).
import { existsSync, readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Db } from '../db/db.ts';
import { canonicalUrl } from '../core/url.ts';
import { nowIso } from '../core/util.ts';

export const VENTURE_CONDITIONS = ['競合が比較的少ない', '継続需要が存在する', '独自データを蓄積できる', '個人でも運営可能', '世界市場へ展開可能', 'AIで自動化可能', '低コストで検証可能', '継続収益が期待できる', '将来的な売却価値がある'] as const;

const Venture = z.object({
  title: z.string().min(3),
  customer: z.string().min(3),
  problem: z.string().min(3),
  competitors: z.array(z.string()).min(1),
  revenue_model: z.string().min(3),
  differentiation: z.string().min(3),
  validation: z.string().min(3),
  based_on_urls: z.array(z.string()).min(1),
  checklist: z.record(z.string(), z.object({ ok: z.boolean().nullable(), note: z.string() })),
});

export async function importVentures(db: Db, file: string): Promise<{ imported: number; rejected: string[] }> {
  if (!existsSync(file)) return { imported: 0, rejected: [] };
  const list = z.object({ ventures: z.array(z.unknown()) }).parse(JSON.parse(readFileSync(file, 'utf8'))).ventures;
  const rejected: string[] = [];
  let imported = 0;
  for (const raw of list) {
    const p = Venture.safeParse(raw);
    if (!p.success) { rejected.push(`invalid: ${p.error.issues[0]?.message}`); continue; }
    const v = p.data;
    const ids: string[] = [];
    for (const u of v.based_on_urls) {
      const row = await db.get<{ id: string }>('SELECT id FROM assets WHERE canonical_key=? OR url=?', [canonicalUrl(u), u]);
      if (row) ids.push(row.id);
    }
    if (!ids.length) { rejected.push(`${v.title}: 根拠資産がDBに存在しない`); continue; }
    const missing = VENTURE_CONDITIONS.filter((c) => !(c in v.checklist));
    if (missing.length) { rejected.push(`${v.title}: チェック項目不足 ${missing.join(',')}`); continue; }
    await db.run(
      `INSERT INTO venture_proposals(title, customer, problem, competitors, revenue_model, differentiation, validation, based_on_assets, checklist, status, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,'proposed',?) ON CONFLICT(title) DO UPDATE SET customer=excluded.customer, problem=excluded.problem, competitors=excluded.competitors,
       revenue_model=excluded.revenue_model, differentiation=excluded.differentiation, validation=excluded.validation, based_on_assets=excluded.based_on_assets, checklist=excluded.checklist`,
      [v.title, v.customer, v.problem, JSON.stringify(v.competitors), v.revenue_model, v.differentiation, v.validation, JSON.stringify(ids), JSON.stringify(v.checklist), nowIso()],
    );
    imported++;
  }
  return { imported, rejected };
}
