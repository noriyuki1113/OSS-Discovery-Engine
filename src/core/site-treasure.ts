// Site treasure (site-treasure:v1) + research sheet (site-treasure-research:v1) — pure rules, no I/O.
//
// The repository axis (treasure:v2) asks "a project whose activity stopped while measured demand
// remains". The site axis asks the same question for websites, with one owner decision on top
// (2026-12-18): a site treasure is not the site itself but "a theme whose supply stopped while
// demand remains". The main route is therefore to rebuild the theme lawfully — never to copy the
// old site's text, images, design or name (copyright and trademark do not lapse when operation
// stops, and buying a domain transfers neither). Acquisition of the domain is the exception, a
// transfer of the whole site is a further exception, and both stay owner-approved.
//
// Targets are the researched seed sets only: dormant-site acquisitions (dormant_sites.json) and
// site-rebirth seeds (site_rebirth.json). Cross-matched / discovered rows are NOT targets here —
// their facts are derived and thin. Sheets are generated deterministically from stored facts at
// read time (dashboard summary + daily report), so no migration or sync change is needed and the
// newest verification results (RDAP / Wayback) are always reflected.
//
// Honesty rules, same as treasure:v2:
// - Demand is evidence, not a guess: past traction claims carry their claim type and source, and
//   the seeds' remaining-demand notes are labelled analysis, not measurement. Search volume,
//   backlinks and contact availability are not collected, so they stay 未計測 / 未確認.
// - Costs are never invented: a stated asking price is quoted with its source; anything else is 未確認.
// - A candidate needs a stopped state AND recorded demand evidence. A famous codebase with no
//   recorded demand is a research-sheet subject, not a candidate.
import { clamp } from './util.ts';
import { judgeLicense } from './license.ts';
import { AVAILABILITY_JA, type AvailabilityState } from './domain-rebirth.ts';
import type { TreasureRoute, TreasureUse } from './scoring.ts';

export const SITE_TREASURE_RULES = 'site-treasure:v1';
/** priority is an ordering key built from labelled evidence parts (below), not a success probability */
export const SITE_TREASURE_THRESHOLD = 40;

export interface SiteTractionClaim { metric: string; value: string; claimType: string; sourceUrl: string | null }

export interface SiteDomainFacts {
  host: string | null;
  availability: string | null; // domain_rebirth availability (AVAILABILITY_JA keys)
  availabilityReason: string | null;
  spamStatus: string | null; // domain_rebirth spam_status ('spam' disqualifies)
  expiresAt: string | null; // RDAP, measured
  registrar: string | null;
  rdapStatus: string[];
  referencePrice: string | null; // registration reference price as recorded by domain-rebirth (never invented here)
  waybackFirst: string | null;
  waybackLast: string | null;
  waybackCaptures: number | null;
}

export interface SiteTreasureFacts {
  id: string;
  name: string;
  url: string | null;
  origin: 'dormant_seed' | 'rebirth_seed';
  /** seed status: shut_down | shutting_down | for_sale | seeking_maintainer | seeking_successor | stale | active | active_oss | null */
  status: string | null;
  statusDate: string | null;
  statusSourceUrl: string | null;
  pastOperation: string | null;
  operatingPeriod: string | null;
  reasonStopped: string | null;
  /** dormant seeds only: the seed's own remaining-demand analysis (labelled analysis, not measurement) */
  remainingDemand: string | null;
  traction: SiteTractionClaim[];
  acquisitionRoute: 'A' | 'B' | 'C' | 'D' | 'E' | null; // dormant seeds (docs/ACQUISITION_POLICY.md)
  routeRationale: string | null;
  rightsNotes: string | null;
  rebuildIdea: string | null;
  monetizationAfter: string | null;
  askingPrice: string | null;
  transferOffer: string | null; // rebirth seeds: free | for_sale | seeking_maintainer | open_source_only | none | unknown
  includes: string[];
  category: string | null; // rebirth category
  repoUrl: string | null;
  codeLicense: string | null;
  contentLicense: string | null;
  repoStars: number | null;
  legalRisk: 'high' | 'medium' | null;
  rebirthScore: number | null; // site-rebirth:v1 score, reference only (not the treasure priority)
  rebirthExcluded: string | null;
  domain: SiteDomainFacts;
  checkedAt: string | null;
}

export type SiteVerdict = '作り直せる' | 'ドメイン取得を検討' | '譲渡のみ意味がある' | '参考のみ' | '使えない' | '未確認';

/** site-treasure-research:v1 — deterministic research sheet, generated for every target. */
export interface SiteResearchSheet {
  verdict: SiteVerdict;
  verdictReason: string;
  stateCheck: Array<{ label: string; value: string }>;
  demandEvidence: string[];
  routes: TreasureRoute[];
  uses: TreasureUse[];
  monetization: string;
  unknowns: string[];
  evidence: Array<{ label: string; url: string }>;
}

export interface SitePriorityPart { label: string; max: number; points: number; reason: string }

export interface SiteTreasureIndex {
  eligible: boolean;
  /** true when it may be shown as a candidate (eligible and priority at/over the threshold) */
  candidate: boolean;
  priority: number;
  parts: SitePriorityPart[];
  reason: string;
  sheet: SiteResearchSheet;
}

const STOPPED_STATUSES = new Set(['shut_down', 'shutting_down', 'for_sale', 'seeking_maintainer', 'seeking_successor', 'stale']);
const STRONG_CLAIMS = new Set(['verified', 'reported_by_operator', 'third_party_estimate']);
const CLAIM_JA: Record<string, string> = { verified: '確認済み', reported_by_operator: '運営者の申告', third_party_estimate: '第三者推定', unverified: '未検証', measured: '実測' };
const STATUS_JA: Record<string, string> = {
  shut_down: '終了', shutting_down: '終了手続き中', for_sale: '売却中', seeking_maintainer: 'メンテナー募集',
  seeking_successor: '後継者募集', stale: '長期更新なし', active: '運営中', active_oss: '運営中（コードは公開）', unknown: '未確認',
};
const ROUTE_JA: Record<string, string> = { A: 'A（正式な譲渡）', B: 'B（運営者への直接交渉）', C: 'C（ドメインのみ）', D: 'D（独自に再構築）', E: 'E（OSSの再生）' };
const ACQUIRABLE = new Set(['available_maybe', 'pending_delete', 'redemption', 'expired_grace']);

const openCode = (spdx: string | null): boolean => {
  if (!spdx) return false;
  return ['permissive', 'public_domain', 'weak_copyleft', 'strong_copyleft', 'network_copyleft'].includes(judgeLicense({ spdx }).category);
};

export function siteTreasure(f: SiteTreasureFacts): SiteTreasureIndex {
  const d = f.domain;
  const operating = f.status === 'active' || f.status === 'active_oss';
  const stopped = !operating && (f.status ? STOPPED_STATUSES.has(f.status) : f.origin === 'rebirth_seed' ? f.category !== 'oss_full_site' : false);
  const strong = f.traction.filter((t) => STRONG_CLAIMS.has(t.claimType));
  const weak = f.traction.filter((t) => !STRONG_CLAIMS.has(t.claimType));
  const hasDemand = f.traction.length > 0 || !!f.remainingDemand;
  const spam = d.spamStatus === 'spam';
  const rebuildText = f.rebuildIdea && !/^not a rebuild/i.test(f.rebuildIdea.trim()) ? f.rebuildIdea : null;
  const codeOpen = openCode(f.codeLicense);
  const rebuildPath = !!rebuildText || codeOpen;
  const transferPath = f.acquisitionRoute === 'A' || f.acquisitionRoute === 'B'
    || f.transferOffer === 'for_sale' || f.transferOffer === 'free' || f.transferOffer === 'seeking_maintainer';
  const domainAcquirable = !!d.availability && ACQUIRABLE.has(d.availability);

  // ---- priority: labelled parts from recorded facts only (an ordering key, not a probability)
  const parts: SitePriorityPart[] = [];
  parts.push({
    label: '過去の実績の証拠', max: 35, points: clamp(strong.length * 12 + weak.length * 6, 0, 35),
    reason: f.traction.length
      ? `出典つきの実績 ${f.traction.length}件（申告・推定を含む）: ${f.traction.map((t) => `${t.metric}: ${t.value}`).join(' / ')}`
      : '過去の実績の記録なし',
  });
  parts.push({
    label: '残存需要の根拠', max: 25, points: f.remainingDemand ? 25 : 0,
    reason: f.remainingDemand ? '種データに残存需要の分析記録あり（分析であり実測ではない）' : '残存需要の分析記録なし',
  });
  const routePts = f.acquisitionRoute
    ? { A: 20, B: 12, C: 10, D: 16, E: 16 }[f.acquisitionRoute]
    : { free: 20, for_sale: 20, seeking_maintainer: 16, open_source_only: 14, unknown: 6, none: 4 }[f.transferOffer ?? ''] ?? 4;
  parts.push({
    label: '取得ルートの具体性', max: 20, points: routePts,
    reason: f.acquisitionRoute ? `取得ルート ${ROUTE_JA[f.acquisitionRoute]}${f.routeRationale ? `: ${f.routeRationale}` : ''}`
      : f.transferOffer ? `譲渡の申し出: ${f.transferOffer}${f.askingPrice ? `（提示 ${f.askingPrice}）` : ''}` : '取得ルートの記録なし',
  });
  const certainty = (f.statusSourceUrl ? 8 : 0) + (f.statusDate ? 4 : 0) + (d.expiresAt || d.registrar ? 4 : 0) + (d.waybackLast || d.waybackCaptures ? 4 : 0);
  parts.push({
    label: '状態確認の確実さ', max: 20, points: certainty,
    reason: `状態の出典 ${f.statusSourceUrl ? 'あり' : 'なし'}／状態日 ${f.statusDate ?? 'なし'}／RDAP ${d.expiresAt || d.registrar ? '検証あり' : '未検証'}／Wayback ${d.waybackLast ? `最終 ${d.waybackLast}` : '未確認'}`,
  });
  const priority = parts.reduce((s, p) => s + p.points, 0);

  const eligible = stopped && hasDemand && !spam && f.legalRisk !== 'high' && !f.rebirthExcluded;
  const candidate = eligible && priority >= SITE_TREASURE_THRESHOLD;
  const reason = spam ? 'ドメインにスパム利用の履歴があるため候補にしない'
    : operating ? '運営中のため候補にしない（拾う対象は止まったサイトだけ。公開コードの利用は別）'
    : f.rebirthExcluded ? `サイト再生の評価で除外（${f.rebirthExcluded}）`
    : f.legalRisk === 'high' ? '法的リスク高の記録があるため候補にしない'
    : !stopped ? '停止状態が確認できないため候補にしない'
    : !hasDemand ? '需要の証拠が記録されていないため候補にしない（実績の主張も残存需要の分析もない）'
    : candidate ? `供給は止まっている（${STATUS_JA[f.status ?? ''] ?? f.status ?? '状態未確認'}）のに、需要の証拠が記録に残っている`
    : `候補の基準（優先度 ${SITE_TREASURE_THRESHOLD}）に届かない`;

  // ---- verdict (spec order: disqualifiers first, then the strongest lawful path)
  let verdict: SiteVerdict;
  let verdictReason: string;
  if (spam) { verdict = '使えない'; verdictReason = 'ドメインにスパム利用の履歴がある。検索・ブランドの毀損リスクが高く、取得・再生の対象にしない'; }
  else if (operating) { verdict = '参考のみ'; verdictReason = 'サイトは運営中。事業として拾う対象ではなく、公開コードの利用だけが選択肢になる'; }
  else if (f.legalRisk === 'high') { verdict = '参考のみ'; verdictReason = '法的リスク高の記録があるため、取得・再生の対象にしない（詳細はサイト再生の評価）'; }
  else if (!hasDemand) { verdict = '未確認'; verdictReason = '需要の証拠が不足している。過去の実績の主張も残存需要の分析も記録がなく、「需要が残っている」とは言えない'; }
  else if (transferPath && !rebuildPath && (f.acquisitionRoute === 'A' || f.transferOffer === 'for_sale' || f.transferOffer === 'free')) {
    verdict = '譲渡のみ意味がある';
    verdictReason = '価値はサイトそのもの（ブランド・流入・利用者）にあり、作り直しでは再現できない。正式な譲渡の申し出があるため、進めるなら譲渡のみ';
  } else if (domainAcquirable && !rebuildPath && !transferPath) {
    verdict = 'ドメイン取得を検討';
    verdictReason = `ドメインが${AVAILABILITY_JA[f.domain.availability as AvailabilityState] ?? f.domain.availability}で取得の余地がある。ただしドメインで得られるのは登録権だけ（中身の権利は移らない）`;
  } else if (rebuildPath) {
    verdict = '作り直せる';
    verdictReason = codeOpen && !rebuildText
      ? `コードが ${f.codeLicense} で公開されており、需要の証拠も記録にある。テーマを拾って作り直す（コードはライセンスの範囲で再利用可）`
      : '需要の証拠が記録にあり、作り直しの案も種データにある。旧サイトの中身は使わず、テーマと機能だけを独自に作り直す';
  } else { verdict = '未確認'; verdictReason = '作り直し・ドメイン取得・譲渡のどのルートも、記録だけでは成立すると言えない（不足項目は未確認欄）'; }

  // ---- state check
  const stateCheck: SiteResearchSheet['stateCheck'] = [
    { label: 'サイトの状態', value: `${STATUS_JA[f.status ?? ''] ?? f.status ?? '未確認'}${f.statusDate ? `（${f.statusDate}）` : ''}${f.operatingPeriod ? `／運営期間 ${f.operatingPeriod}` : ''}` },
    { label: 'ドメイン登録', value: d.expiresAt ? `有効期限 ${d.expiresAt}${d.registrar ? `／レジストラ ${d.registrar}` : ''}${d.rdapStatus.length ? `／状態 ${d.rdapStatus.join(', ')}` : ''}（RDAP実測）` : d.registrar ? `レジストラ ${d.registrar}（RDAP）` : '未確認（RDAPの検証結果が記録されていない）' },
    { label: 'ドメインの取得可能性', value: d.availability ? `${AVAILABILITY_JA[d.availability as AvailabilityState] ?? d.availability}${d.availabilityReason ? `: ${d.availabilityReason}` : ''}` : '未確認（ドメイン再生の評価なし）' },
    { label: 'Wayback最終スナップショット', value: d.waybackLast ? `${d.waybackLast}${d.waybackCaptures ? `（保存 ${d.waybackCaptures}件）` : ''} ※保存の頻度は人気の証拠にしない` : '未確認（保存の確認記録なし）' },
    { label: '運営者の連絡先', value: '未確認（公開連絡先の有無は自動確認していない）' },
    { label: '商標', value: '未確認（自動確認していない。旧名称・ロゴは使わない前提）' },
  ];

  // ---- demand evidence (recorded facts only, each with its claim type)
  const demandEvidence: string[] = f.traction.map((t) => `${t.metric}: ${t.value}（${CLAIM_JA[t.claimType] ?? t.claimType}${t.sourceUrl ? '／出典あり' : ''}）`);
  if (f.remainingDemand) demandEvidence.push(`残存需要の分析（種データの記録。実測ではない）: ${f.remainingDemand}`);
  if (!demandEvidence.length) demandEvidence.push('需要の証拠は記録されていない（未計測）');

  // ---- routes (all that can apply, compared — never just one)
  const routes: TreasureRoute[] = [];
  if (rebuildPath) routes.push({
    method: 'テーマを拾って作り直す（主軸）',
    steps: rebuildText ?? `「${f.pastOperation ?? f.name}」の機能と需要だけを参考に、新しい名称で独自に実装する`,
    cost: '取得費用 ¥0（自前で作り直す場合。開発工数は未見積）',
    rightsDuty: f.rightsNotes ?? '旧サイトの文章・画像・デザイン・名称・ロゴは使わない（運営が止まっても著作権は消えず、ドメイン取得でも移らない）',
    approval: '不要（公開・販売の開始はオーナー判断）',
  });
  if (f.repoUrl && f.codeLicense && codeOpen) routes.push({
    method: '公開コードを再利用する',
    steps: `${f.repoUrl} をフォークし、ライセンスの条件の範囲で再構築する`,
    cost: '0円',
    rightsDuty: `${f.codeLicense} の条件を守る。サイトのコンテンツ・商標・利用者データはコードのライセンスに含まれない`,
    approval: '不要（復元サイトの公開は承認ゲート）',
  });
  if (d.host) routes.push({
    method: 'ドメインを取得する（例外）',
    steps: domainAcquirable ? '失効・削除のタイミングで登録する。実行前に RDAP の状態を再確認する'
      : d.availability === 'registered' ? '登録が続いている間は、所有者の合意による移管のみ。期限と状態の変化を監視する'
      : 'ドメインの状態（RDAP・取得可能性）が確定してから判断する',
    cost: d.referencePrice ?? '未確認（登録価格はドメインごとにレジストラで確認）',
    rightsDuty: 'ドメインの取得で旧サイトの著作権・商標・顧客は移らない。中身は別途作り直す前提',
    approval: '必要（購入・登録はオーナー承認制）',
  });
  if (transferPath) routes.push({
    method: 'サイトごと譲渡してもらう（例外）',
    steps: '運営者への連絡文の下書きを作る（送信はしない）。譲渡範囲を契約書で確認してから進める',
    cost: f.askingPrice ? `売り手の提示 ${f.askingPrice}（出典は根拠欄）` : '未確認（提示価格の記録なし。交渉前）',
    rightsDuty: f.rightsNotes ?? '譲渡範囲（ドメイン・コード・コンテンツ・商標・顧客データ）を契約書で確認する',
    approval: '必要（外部への連絡・交渉はオーナー承認制。下書きまで）',
  });

  // ---- uses
  const uses: TreasureUse[] = [{
    target: '作り直しの受け皿',
    how: rebuildText ? `種データの作り直し案: ${rebuildText}` : `「${f.pastOperation ?? f.name}」を新しい名称・独自実装で再提供する`,
    entrance: f.remainingDemand ? '旧サービスの代替を探す検索需要（種データの残存需要分析が根拠。検索量そのものは未計測）'
      : f.traction.length ? '過去の利用者層の代替探し（実績の出典あり。現在の検索量は未計測）' : '入口は未確認',
    validation: '¥0・30日以内: 代替を探す人向けの小さな受け皿（紹介ページ・待機登録）だけを作り、検索流入と登録数を実測する（本体は作らない）',
    killCondition: f.reasonStopped ? `止まった理由「${f.reasonStopped}」が解消できない／30日で需要の反応が実測できなければ終了` : '30日で需要の反応が実測できなければ終了',
  }];

  const revenueClaims = f.traction.filter((t) => /revenue|mrr|arr|profit|売上|収益/i.test(t.metric));
  const monetization = f.monetizationAfter
    ? `仮説: ${f.monetizationAfter}（種データの記録。収益の実測ではない）`
    : revenueClaims.length ? `過去の収益実績の記録あり: ${revenueClaims.map((t) => `${t.metric}: ${t.value}`).join(' / ')}（${revenueClaims.map((t) => CLAIM_JA[t.claimType] ?? t.claimType).join('・')}。実測ではない）`
    : '未計測（収益化を裏付ける証拠なし）';

  const unknowns: string[] = [
    '商標（旧名称・ロゴの登録状況は未確認）',
    '運営者の公開連絡先（自動確認していない）',
    '検索需要の実測（検索量・サジェストは未取得）',
    '被リンクの残存（未計測）',
  ];
  if (!d.expiresAt) unknowns.push('ドメインの有効期限（RDAP未検証）');
  if (f.traction.length && strong.every((t) => t.claimType !== 'verified')) unknowns.push('収益・利用者数の実測（記録は申告・推定ベース）');
  if (f.codeLicense && !codeOpen) unknowns.push(`コードのライセンス（${f.codeLicense}）は商用再利用が条件付き・不可の可能性`);
  if (f.legalRisk === 'medium') unknowns.push('法的リスク medium の記録あり（詳細はサイト再生の評価を参照）');
  if (f.contentLicense == null && f.origin === 'rebirth_seed') unknowns.push('サイトコンテンツのライセンス（明示なし。転載はしない）');

  const evidence: SiteResearchSheet['evidence'] = [];
  if (f.statusSourceUrl) evidence.push({ label: '状態の出典', url: f.statusSourceUrl });
  for (const t of f.traction) if (t.sourceUrl) evidence.push({ label: `実績: ${t.metric}`, url: t.sourceUrl });
  if (f.repoUrl) evidence.push({ label: '公開コード', url: f.repoUrl });

  return { eligible, candidate, priority, parts, reason, sheet: { verdict, verdictReason, stateCheck, demandEvidence, routes, uses, monetization, unknowns, evidence } };
}
