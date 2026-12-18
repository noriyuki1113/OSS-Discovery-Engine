// Daily report (Japanese). Lists only what qualifies — never pads to reach a count.
import type { Db } from '../db/db.ts';
import { nowIso, parseJsonArray } from '../core/util.ts';
import { BAND_LABEL_JA } from '../core/scoring.ts';
import { OSS_CLASS_LABEL_JA, type OssClass } from '../core/oss-classify.ts';
import { loadSiteTreasure } from './site-treasure.ts';

interface Cand { id: string; name: string; url: string | null; asset_type: string; current_state: string | null; summary: string | null; score: number | null; measured: number; band: string; gate_status: string; ec: string; first_seen_at: string; tags: string | null }

const LATEST = `SELECT a.id, a.name, a.url, a.asset_type, a.current_state, a.summary, a.first_seen_at, a.tags, e.score, e.band, e.gate_status, e.evidence_confidence ec,
  CAST(json_extract(e.breakdown,'$.measuredScore') AS INTEGER) measured
  FROM assets a JOIN evaluations e ON e.id = (SELECT MAX(id) FROM evaluations WHERE asset_id=a.id)
  WHERE a.status NOT IN ('REJECTED')`;

export async function candidates(db: Db, type: string, extraWhere = '', limit = 10): Promise<Cand[]> {
  return db.all<Cand>(`${LATEST} AND a.asset_type=? ${extraWhere} ORDER BY COALESCE(e.score, -1) DESC, measured DESC LIMIT ?`, [type, limit]);
}

const DORMANT_CLASSES = ['DORMANT', 'ABANDONED', 'ARCHIVED', 'MAINTAINER_WANTED', 'SUCCESSOR_EXISTS', 'LOW_ACTIVITY'];
const ECJ: Record<string, string> = { high: '高', medium: '中', low: '低', insufficient: '不足' };
const GJ: Record<string, string> = { pass: '通過', fail: '不通過', unknown: '未確認あり' };

const fmt = (c: Cand) => {
  const sc = c.score === null ? `保留（実測分 ${c.measured}点）` : `${c.score}点`;
  return `**${c.name}** — ${sc}・証拠信頼度:${ECJ[c.ec] ?? c.ec}・ゲート:${GJ[c.gate_status] ?? c.gate_status}${c.url ? ` — ${c.url}` : ''}`;
};

export interface ReportData { generatedAt: string; sections: Record<string, unknown>; counts: Record<string, number> }

export async function buildDailyReport(db: Db, now = new Date()): Promise<{ markdown: string; data: ReportData; period: string }> {
  const period = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10); // JST date
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const counts: Record<string, number> = {};
  for (const r of await db.all<{ asset_type: string; n: number }>('SELECT asset_type, COUNT(*) n FROM assets GROUP BY asset_type')) counts[r.asset_type] = r.n;

  const web = await candidates(db, 'website', '', 10);
  const oss = await candidates(db, 'repository', `AND a.current_state IN (${DORMANT_CLASSES.map((c) => `'${c}'`).join(',')}) AND e.gate_status != 'fail'`, 5);
  const tech = await db.all<Cand>(`${LATEST} AND a.asset_type='repository' AND a.tags LIKE '%technology_scout%' ORDER BY measured DESC LIMIT 5`);
  const acq = await candidates(db, 'acquisition', "AND e.gate_status != 'fail'", 5);
  const data = await candidates(db, 'dataset', "AND e.gate_status != 'fail'", 5);
  const ventures = await db.all<{ title: string; customer: string; problem: string; revenue_model: string; validation: string; status: string }>("SELECT title, customer, problem, revenue_model, validation, status FROM venture_proposals WHERE status IN ('approved','proposed','draft') ORDER BY CASE status WHEN 'approved' THEN 0 WHEN 'proposed' THEN 1 ELSE 2 END, id LIMIT 5");
  const imp = async (p: string) => db.all<{ title: string; feature: string; priority: number; difficulty: string; estimated_cost: string; current_issue: string; origin: string | null }>("SELECT title, feature, priority, difficulty, estimated_cost, current_issue, origin FROM project_improvements WHERE project_id=? AND status='proposed' ORDER BY priority, COALESCE(apply_score, 0) DESC, id LIMIT 3", [p]);
  const applied = (await db.get<{ n: number; fresh: number }>("SELECT COUNT(*) n, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) fresh FROM project_improvements WHERE origin='apply:v1' AND status='proposed'", [since]).catch(() => null)) ?? { n: 0, fresh: 0 };
  const ossalt = await imp('ossalt');
  const katachi = await imp('katachi');
  const others = await db.all<{ name: string; hits: string; asset: string; url: string | null }>(
    `SELECT p.name, p.keywords hits, a.name asset, a.url FROM portfolio_projects p JOIN assets a ON a.asset_type IN ('repository','dataset')
     WHERE p.priority > 1 AND EXISTS (SELECT 1 FROM json_each(p.keywords) k WHERE lower(a.name || ' ' || COALESCE(a.summary,'')) LIKE '%' || lower(k.value) || '%')
     LIMIT 8`,
  );
  const newAssets = await db.all<{ asset_type: string; n: number }>('SELECT asset_type, COUNT(*) n FROM assets WHERE first_seen_at >= ? GROUP BY asset_type', [since]);
  const changed = await db.all<{ name: string; band: string; prev: string | null }>(
    `SELECT a.name, e.band, (SELECT band FROM evaluations p WHERE p.asset_id=e.asset_id AND p.id<e.id ORDER BY p.id DESC LIMIT 1) prev
     FROM evaluations e JOIN assets a ON a.id=e.asset_id WHERE e.evaluated_at >= ? AND prev IS NOT NULL AND prev != e.band LIMIT 10`,
    [since],
  );
  const approvals = await db.all<{ id: number; action: string; target: string }>("SELECT id, action, target FROM approvals WHERE status='pending' ORDER BY id");
  const blocked = await db.all<{ name: string; notes: string | null }>("SELECT name, notes FROM sources WHERE access_mode='manual_only' OR status IN ('degraded','blocked') ORDER BY name LIMIT 12");
  const treasure = await db.all<{ name: string; url: string | null; stars: number | null; treasure: string }>(
    `SELECT a.name, a.url, r.stars, json_extract(e.breakdown,'$.treasure') treasure FROM assets a
     JOIN evaluations e ON e.id = (SELECT MAX(id) FROM evaluations WHERE asset_id=a.id) LEFT JOIN repositories r ON r.asset_id=a.id
     WHERE a.status <> 'REJECTED' AND json_extract(e.breakdown,'$.treasure.status')='candidate'
     ORDER BY CAST(json_extract(e.breakdown,'$.treasure.score') AS INTEGER) DESC LIMIT 3`).catch(() => []);
  const held = (await db.get<{ n: number }>(`SELECT COUNT(*) n FROM (${LATEST}) WHERE score IS NULL`))?.n ?? 0;
  // site-treasure:v1 — sheets are generated from stored facts at report time (same source as the dashboard)
  const siteTreasureResult = await loadSiteTreasure(db, 3).catch(() => null);

  const L: string[] = [];
  const section = (title: string, items: string[], want: number, emptyNote: string) => {
    L.push(`\n## ${title}`);
    if (!items.length) L.push(`- 該当なし — ${emptyNote}`);
    else items.forEach((s, i) => L.push(`${i + 1}. ${s}`));
    if (items.length && items.length < want) L.push(`\n> 基準を満たす候補は ${items.length} 件のみ（水増ししない）。`);
  };

  L.push(`# WEB OPPORTUNITY ATLAS 日次レポート ${period}`);
  L.push(`\n生成: ${nowIso(now)}（rules:v1。スコアは優先順位付けの補助であり成功確率ではない）`);
  L.push(`\n資産数: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' / ')}・評価保留 ${held}件`);

  const impLine = (x: { title: string; priority: number; difficulty: string; estimated_cost: string; feature: string; current_issue: string; origin: string | null }) =>
    `**${x.title}**（${x.origin === 'apply:v1' ? '自動提案' : '調査'}・優先度${x.priority}・難易度${x.difficulty}・費用${x.estimated_cost}）\n   - ${x.feature}\n   - 現状: ${x.current_issue}`;
  L.push(`\n活用の成果: 自動改善提案 ${applied.n ?? 0}件（直近24時間の新規 ${applied.fresh ?? 0}件）。実装プロンプトはダッシュボードの「改善提案」から取得できます。期待効果は未検証の仮説です。`);
  section('0. 今日見る価値があるお宝（最大3件）', treasure.map((x) => {
    const t = JSON.parse(x.treasure) as Record<string, unknown>;
    const rs = t.research as { verdict: string; verdictReason: string; routes: Array<{ method: string; cost: string; approval: string }>; uses: Array<{ target: string; how: string; validation: string }>; unknowns: string[] } | null;
    const head = `**${x.name}**（お宝 ${t.score}点・★${(x.stars ?? 0).toLocaleString()}）${x.url ? ` — ${x.url}` : ''}\n   - なぜ: ${t.reason}\n   - 権利: ${t.rights} / 入口: ${t.entrance} / 収益: ${t.revenueEvidence}\n   - 次の一手: ${t.nextStep}\n   - やめる条件: ${t.killCondition}`;
    if (!rs) return head;
    return `${head}\n   - 調査シート（treasure-research:v1）判定: ${rs.verdict} — ${rs.verdictReason}\n   - 取得ルート: ${rs.routes.map((r) => `${r.method}（費用: ${r.cost}／承認: ${r.approval}）`).join(' ／ ')}\n   - 活用方法: ${rs.uses.map((u) => `${u.target}: ${u.how}（検証: ${u.validation}）`).join(' ／ ')}\n   - 未確認: ${rs.unknowns.join(' / ')}`;
  }), 3, '今日は0件。基準を満たす候補なし（水増ししない）');
  section('0b. 休眠サイトのお宝（最大3件）', (siteTreasureResult?.candidates ?? []).map((c) => {
    const sh = c.sheet;
    const state = sh.stateCheck.map((x) => `${x.label}: ${x.value}`).join(' / ');
    return `**${c.name}**（優先度 ${c.priority}・${c.origin === 'rebirth_seed' ? 'サイト再生' : '休眠サイト'}）${c.url ? ` — ${c.url}` : ''}\n   - なぜ: ${c.reason}\n   - 調査シート（site-treasure-research:v1）判定: ${sh.verdict} — ${sh.verdictReason}\n   - 状態確認: ${state}\n   - 需要の証拠: ${sh.demandEvidence.map((e) => e.length > 220 ? `${e.slice(0, 220)}…` : e).join(' ／ ')}\n   - 取得ルート: ${sh.routes.map((r) => `${r.method}（費用: ${r.cost}／承認: ${r.approval}）`).join(' ／ ')}\n   - 活用方法: ${sh.uses.map((u) => `${u.target}: ${u.how}（検証: ${u.validation}）`).join(' ／ ')}\n   - 収益化: ${sh.monetization}\n   - 未確認: ${sh.unknowns.join(' / ')}`;
  }), 3, `今日は0件。基準を満たす候補なし（対象 ${siteTreasureResult?.targets ?? 0}件・水増ししない）`);
  section('1. OSSALT 改善提案 TOP3', ossalt.map(impLine), 3, '提案なし');
  section('2. KATACHI 改善提案 TOP3', katachi.map(impLine), 3, '提案なし');
  section('3. 新規事業候補 TOP5', ventures.map((v) => `${v.status === 'draft' ? '［下書き・未検証］' : ''}**${v.title}** — 顧客: ${v.customer} / 課題: ${v.problem} / 収益: ${v.revenue_model}\n   - 需要検証: ${v.validation}`), 5, '提案なし');
  section('4. 世界の注目Webサービス TOP10（事業モデル研究の対象）', web.map((c) => `${fmt(c)}${c.summary ? `\n   - ${c.summary.slice(0, 160)}` : ''}`), 10, 'Webサイトの登録なし');
  section('5. 休眠OSS 活用・研究候補 TOP5', oss.map((c) => `${fmt(c)}・分類:${OSS_CLASS_LABEL_JA[c.current_state as OssClass] ?? c.current_state}`), 5, '休眠系分類でゲート不通過でない候補なし');
  section('5b. 技術スカウト（新興リポジトリ）', tech.map((c) => `${fmt(c)}${c.summary ? ` — ${c.summary.slice(0, 120)}` : ''}`), 5, '該当なし');
  section('6. 注目オープンデータ TOP5', data.map((c) => `${fmt(c)}・商用:${c.current_state}`), 5, '候補なし');
  section('7. その他既存事業の改善案（キーワード一致の活用候補）', others.map((o) => `${o.name} ← ${o.asset}${o.url ? ` (${o.url})` : ''}`), 1, '一致なし');
  section('8. 【低優先度】正式な譲渡が可能な候補 TOP5', acq.map((c) => `${fmt(c)}・状態:${c.current_state ?? '不明'}・ルート:${parseJsonArray(c.tags).find((t) => t.startsWith('route_'))?.slice(6) ?? '?'}`), 5, '候補なし（購入・連絡・交渉は承認制）');
  L.push('\n## 9. 前日からの変化');
  L.push(newAssets.length ? `- 新規資産: ${newAssets.map((r) => `${r.asset_type} ${r.n}件`).join(' / ')}` : '- 新規資産なし');
  L.push(changed.length ? changed.map((c) => `- 評価区分の変化: ${c.name} ${BAND_LABEL_JA[c.prev as keyof typeof BAND_LABEL_JA] ?? c.prev} → ${BAND_LABEL_JA[c.band as keyof typeof BAND_LABEL_JA] ?? c.band}`).join('\n') : '- 評価区分の変化なし（または初回）');
  L.push('\n## 10. オーナーが判断すべき事項');
  if (approvals.length) approvals.forEach((a) => L.push(`- [承認待ち #${a.id}] ${a.action}: ${a.target}`));
  else L.push('- 承認待ちの外部操作なし');
  L.push(`- 証拠不足で評価保留 ${held}件: 一次情報の取得経路（ネットワーク許可・Firecrawl等）を判断してください`);
  if (blocked.length) L.push(`- 手動確認・停止中の情報源: ${blocked.map((b) => b.name).join('、')}`);

  const markdown = L.join('\n') + '\n';
  return { markdown, period, data: { generatedAt: nowIso(now), counts, sections: { web: web.map((c) => c.id), oss: oss.map((c) => c.id), acq: acq.map((c) => c.id), data: data.map((c) => c.id), tech: tech.map((c) => c.id), siteTreasure: (siteTreasureResult?.candidates ?? []).map((c) => c.id) } } };
}

export async function saveReport(db: Db, kind: string, period: string, markdown: string, data: unknown): Promise<void> {
  await db.run('INSERT INTO reports(kind, period, markdown, data, created_at) VALUES (?,?,?,?,?) ON CONFLICT(kind, period) DO UPDATE SET markdown=excluded.markdown, data=excluded.data, created_at=excluded.created_at', [kind, period, markdown, JSON.stringify(data), nowIso()]);
}
