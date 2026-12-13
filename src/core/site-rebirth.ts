// FULL WEBSITE REBIRTH ENGINE — pure rules (no I/O).
// Goal: inherit a past web business as a whole, lawfully, and rebuild it with current technology.
// Every component of a site (domain, frontend, backend, database, articles, images, design, source code, GitHub
// repository, trademark, operations manual, past traffic, past revenue) is judged on its own:
//   obtainable  — can we get it at all, and how (license, transfer agreement, registration)
//   restorable  — technically, how much survives (Wayback / Common Crawl / GitHub) — says nothing about rights
//   reuse       — legally, may it be reused; only 'allowed' (license or the right holder's offer) is a reuse target
import type { LicenseCategory } from './license.ts';

export const SITE_RULES_VERSION = 'site-rebirth:v1';
export const JPY_PER_USD = 150; // fixed conversion for budget filtering only (approximate; shown as such)
export const LOW_COST_JPY = 50_000;

export const SITE_CATEGORIES = {
  shut_down_service: '運営終了したWebサービス',
  stale_site: '長期間更新されていないサイト',
  seeking_successor: '後継者を募集しているサイト',
  free_transfer: '無償譲渡を希望するサイト',
  cheap_sale: '格安で売却されているWeb事業',
  oss_full_site: 'サイト全体がOSSのプロジェクト',
  closed_site_code_on_github: '公式サイト閉鎖・GitHubにコードあり',
} as const;
export type SiteCategory = keyof typeof SITE_CATEGORIES;

export const TIERS = {
  top: { label: '買収提案候補（正式譲渡あり・低優先度）', target: 5 },
  deep: { label: '詳細調査候補', target: 20 },
  low_cost: { label: '無償・低価格（0〜5万円）', target: 30 },
  oss_full: { label: 'サイト全体がOSS', target: 50 },
  whole_site: { label: 'サイト全体を取得できる候補', target: 100 },
} as const;
export type Tier = keyof typeof TIERS;

export type TransferOffer = 'free' | 'for_sale' | 'seeking_maintainer' | 'open_source_only' | 'none' | 'unknown';
export type Obtainable = 'yes' | 'conditional' | 'no' | 'unknown';
export type Restorable = 'full' | 'partial' | 'none' | 'unknown';
export type Reuse = 'allowed' | 'permission_required' | 'prohibited' | 'unknown';
export const OBTAINABLE_JA: Record<Obtainable, string> = { yes: '取得可', conditional: '条件付き', no: '取得不可', unknown: '未確認' };
export const RESTORABLE_JA: Record<Restorable, string> = { full: '復元可能', partial: '一部復元可能', none: '復元不可', unknown: '未確認' };
export const REUSE_JA: Record<Reuse, string> = { allowed: '再利用可', permission_required: '許諾が必要', prohibited: '再利用不可', unknown: '未確認' };

export interface Component {
  key: string;
  label: string;
  obtainable: Obtainable;
  method: string;
  rights: string;
  cost: string;
  restorable: Restorable;
  restoreBasis: string;
  reuse: Reuse;
  /** true only when a license or the right holder's own offer allows reuse (the only things that may be restored / reused) */
  reuseTarget: boolean;
}

/** which layers the public code contains (derived from languages/topics, or from the operator's description) */
export interface Stack { frontend: boolean; backend: boolean; database: boolean; basis: string }
export interface ArchiveCoverage { html: number; images: number; styles: number; scripts: number; other: number; capped: boolean; first: string | null; last: string | null }

export interface SiteFacts {
  category: SiteCategory;
  transferOffer: TransferOffer;
  includes: string[]; // what the operator explicitly said is included in a transfer
  askingPrice: string | null; // as stated
  repo: { fullName: string; licenseCategory: LicenseCategory | null; spdx: string | null; stack: Stack | null; hasDocs: boolean | null } | null;
  contentLicense: string | null; // explicit license of site content (e.g. CC-BY-SA-4.0)
  domainState: string | null; // DOMAIN REBIRTH availability state, if known
  subdomainOf?: string | null;
  /** the original site is still operating: only its open code can be reused, the business itself cannot be inherited */
  operating?: boolean; // the site lived on a subdomain of this (still separately owned) domain
  domainPriceUsd: number | null; // reference registration price
  wayback: ArchiveCoverage | null;
  commonCrawl: { pages: number; indexes: string[] } | null;
  traction: Array<{ metric: string; value: string; claim_type: string; source_url: string }>;
}

const OSI_OK = new Set<LicenseCategory>(['permissive', 'public_domain', 'weak_copyleft', 'strong_copyleft', 'network_copyleft']);

/** "Free", "$150", "¥30,000", "USD 200", "0" → JPY (approximate); null when not a clear single price */
export function priceToJpy(price: string | null | undefined): number | null {
  if (!price) return null;
  const s = price.replace(/,/g, '').trim();
  if (/^(free|無料|0)$/i.test(s) || /\bfree\b|無償/i.test(s)) return 0;
  const usd = /(?:US\$|\$|USD\s*)(\d+(?:\.\d+)?)(k)?/i.exec(s);
  if (usd) return Math.round(Number(usd[1]) * (usd[2] ? 1000 : 1) * JPY_PER_USD);
  const jpy = /(?:¥|JPY\s*|円)?\s*(\d+(?:\.\d+)?)\s*(万)?\s*円/.exec(s) ?? /(?:¥|JPY\s*)(\d+(?:\.\d+)?)(万)?/.exec(s);
  if (jpy) return Math.round(Number(jpy[1]) * (jpy[2] ? 10_000 : 1));
  const eur = /(?:€|EUR\s*)(\d+(?:\.\d+)?)/i.exec(s);
  if (eur) return Math.round(Number(eur[1]) * JPY_PER_USD * 1.08);
  return null;
}

export function assessComponents(f: SiteFacts): Component[] {
  const inc = new Set(f.includes.map((x) => x.toLowerCase()));
  const offer = f.transferOffer;
  const viaTransfer = offer === 'free' || offer === 'for_sale' || offer === 'seeking_maintainer';
  const transferCost = offer === 'free' ? '0円（無償の申し出。名義変更・移管の実費は別）' : offer === 'for_sale' ? `売り手の提示価格 ${f.askingPrice ?? '未確認'}（総額に含まれる）` : '交渉次第（未確認）';
  const lic = f.repo?.licenseCategory ?? null;
  const codeOpen = !!lic && OSI_OK.has(lic);
  const codeRights = !f.repo ? '公開コードなし。著作権は運営者' : codeOpen ? `${f.repo.spdx ?? lic}（ライセンスの条件を守れば利用可）` : lic === 'none' ? 'ライセンスなし＝著作権は作者に留保' : lic === 'source_available' ? 'ソース公開型（用途制限あり）' : 'ライセンス未判定';
  const st = f.repo?.stack ?? null;
  const front = st?.frontend ? 1 : 0;
  const back = st?.backend ? 1 : 0;
  const db = st?.database ? 1 : 0;
  const wb = f.wayback;
  const cc = f.commonCrawl;
  const contentLicensed = !!f.contentLicense && /^(CC-BY|CC0|CC-BY-SA|PDDL|ODbL|Unlicense|MIT|Apache)/i.test(f.contentLicense) && !/NC|ND/.test(f.contentLicense);
  const contentReuse: Reuse = contentLicensed ? 'allowed' : viaTransfer && (inc.has('content') || inc.has('all')) ? 'permission_required' : 'permission_required';
  const contentObt: Obtainable = contentLicensed ? 'yes' : viaTransfer && (inc.has('content') || inc.has('all')) ? 'conditional' : viaTransfer ? 'unknown' : 'no';
  const contentMethod = contentLicensed ? `コンテンツのライセンス（${f.contentLicense}）に従い、表示義務を守って利用` : viaTransfer ? '譲渡契約で著作権の譲渡または利用許諾を受ける' : '権利者の許諾が必要（ドメイン取得や Wayback では権利は得られない）';
  const archived = (n: number | undefined, label: string): [Restorable, string] =>
    n == null ? ['unknown', `${label}: 未調査`] : n === 0 ? ['none', `${label}: Wayback に保存なし`] : [n >= 50 ? 'partial' : 'partial', `${label}: Wayback に ${n}${wb?.capped ? '+' : ''}件の保存（構成の確認用。権利とは別）`];

  const domainObt: Obtainable = inc.has('domain') && viaTransfer ? 'conditional' : f.domainState === 'available_maybe' || f.domainState === 'pending_delete' ? 'conditional' : f.domainState === 'registered' || f.domainState === 'expiring_soon' ? (viaTransfer ? 'conditional' : 'no') : 'unknown';
  const out: Component[] = [
    f.subdomainOf ? {
      key: 'domain', label: 'ドメイン', obtainable: 'no', method: `サブドメインのため単独では取得できない（親ドメイン ${f.subdomainOf} は別に運営されている）。新しいドメインで再生する`,
      rights: `${f.subdomainOf} の登録者`, cost: '新ドメイン 約1,500〜3,000円/年（一般的な .com 等の参考）', restorable: 'unknown', restoreBasis: '対象外（登録状態の問題）', reuse: 'prohibited', reuseTarget: false,
    } : {
      key: 'domain', label: 'ドメイン', obtainable: domainObt,
      method: inc.has('domain') && viaTransfer ? '譲渡契約でレジストラ間の移管（承認が必要）' : f.domainState === 'available_maybe' || f.domainState === 'pending_delete' ? '失効後の一般登録・取得予約（承認が必要）' : '登録者の合意による移管のみ',
      rights: 'ドメイン名の登録権のみ。旧サイトの著作権・商標は含まない', cost: inc.has('domain') && viaTransfer ? transferCost : f.domainPriceUsd != null ? `約${Math.round(f.domainPriceUsd * JPY_PER_USD).toLocaleString()}円/年（参考価格）` : '未確認',
      restorable: 'unknown', restoreBasis: '対象外（登録状態の問題）', reuse: domainObt === 'no' ? 'prohibited' : 'unknown', reuseTarget: false,
    },
    {
      key: 'frontend', label: 'フロントエンド', obtainable: codeOpen && front > 0 ? 'yes' : viaTransfer && inc.has('code') ? 'conditional' : f.repo ? 'no' : 'unknown',
      method: codeOpen && front > 0 ? `${f.repo!.fullName} をフォーク` : viaTransfer && inc.has('code') ? '譲渡契約でコード一式を受領' : '取得手段なし（Wayback の HTML はコードの利用許諾ではない）',
      rights: codeRights, cost: codeOpen ? '0円' : viaTransfer && inc.has('code') ? transferCost : '—',
      restorable: codeOpen && front > 0 ? 'full' : archived(wb ? wb.styles + wb.scripts : undefined, '画面の HTML/CSS/JS')[0],
      restoreBasis: codeOpen && front > 0 ? `リポジトリにフロントエンドあり（${st?.basis ?? ''}）` : archived(wb ? wb.styles + wb.scripts : undefined, '画面の HTML/CSS/JS')[1],
      reuse: codeOpen ? 'allowed' : viaTransfer && inc.has('code') ? 'permission_required' : 'prohibited', reuseTarget: codeOpen && front > 0,
    },
    {
      key: 'backend', label: 'バックエンド', obtainable: codeOpen && back > 0 ? 'yes' : viaTransfer && inc.has('code') ? 'conditional' : 'no',
      method: codeOpen && back > 0 ? `${f.repo!.fullName} をフォーク` : viaTransfer && inc.has('code') ? '譲渡契約でコード一式を受領' : 'サーバー側のコードは公開保存されない。独自実装が必要',
      rights: codeRights, cost: codeOpen && back > 0 ? '0円' : viaTransfer && inc.has('code') ? transferCost : '—',
      restorable: codeOpen && back > 0 ? 'full' : 'none', restoreBasis: codeOpen && back > 0 ? `リポジトリにサーバー側コードあり（${st?.basis ?? ''}）` : 'Wayback・Common Crawl はサーバー側のコードを保存しない',
      reuse: codeOpen && back > 0 ? 'allowed' : viaTransfer && inc.has('code') ? 'permission_required' : 'prohibited', reuseTarget: codeOpen && back > 0,
    },
    {
      key: 'database', label: 'データベース', obtainable: viaTransfer && (inc.has('database') || inc.has('users')) ? 'conditional' : 'no',
      method: viaTransfer && (inc.has('database') || inc.has('users')) ? '譲渡契約で受領。利用者の個人情報は本人の同意・プライバシーポリシーの範囲でのみ移転可' : codeOpen && db > 0 ? 'スキーマのみリポジトリから再構築（データは含まれない）' : '取得手段なし。新しく作り直す',
      rights: '運営者と利用者。個人情報は個人情報保護法・GDPR 等の対象', cost: viaTransfer && inc.has('database') ? transferCost : '—',
      restorable: codeOpen && db > 0 ? 'partial' : 'none', restoreBasis: codeOpen && db > 0 ? 'SQL・マイグレーションからスキーマのみ' : 'データは公開保存されない',
      reuse: viaTransfer && inc.has('database') ? 'permission_required' : 'prohibited', reuseTarget: false,
    },
    {
      key: 'articles', label: '記事・文章', obtainable: contentObt, method: contentMethod, rights: f.contentLicense ? `明示ライセンス: ${f.contentLicense}` : '著作権は執筆者・運営者', cost: contentLicensed ? '0円' : viaTransfer ? transferCost : '—',
      restorable: archived(wb?.html, 'ページ')[0], restoreBasis: `${archived(wb?.html, 'ページ')[1]}${cc ? `、Common Crawl に ${cc.pages}件` : ''}`, reuse: contentReuse, reuseTarget: contentLicensed,
    },
    {
      key: 'images', label: '画像', obtainable: contentLicensed ? 'conditional' : contentObt, method: contentLicensed ? 'コンテンツのライセンスに従う。第三者の写真・素材は個別に確認' : contentMethod,
      rights: '撮影者・制作者。ストック素材は元の利用規約に従う', cost: contentLicensed ? '0円' : viaTransfer ? transferCost : '—',
      restorable: archived(wb?.images, '画像')[0], restoreBasis: archived(wb?.images, '画像')[1], reuse: contentLicensed ? 'allowed' : 'permission_required', reuseTarget: contentLicensed,
    },
    {
      key: 'design', label: 'デザイン素材', obtainable: codeOpen && front > 0 ? 'conditional' : contentObt, method: codeOpen && front > 0 ? 'リポジトリ内の CSS・アイコン等はリポジトリのライセンスに従う。ロゴは商標として別扱い' : contentMethod,
      rights: 'デザイナー・運営者。ロゴは商標', cost: codeOpen ? '0円' : viaTransfer ? transferCost : '—',
      restorable: archived(wb?.styles, 'スタイルシート')[0], restoreBasis: archived(wb?.styles, 'スタイルシート')[1], reuse: codeOpen && front > 0 ? 'allowed' : 'permission_required', reuseTarget: codeOpen && front > 0,
    },
    {
      key: 'source', label: 'ソースコード', obtainable: codeOpen ? 'yes' : viaTransfer && inc.has('code') ? 'conditional' : 'no',
      method: codeOpen ? 'フォーク（ライセンス・著作権表示を保持）' : viaTransfer && inc.has('code') ? '譲渡契約で受領' : '取得手段なし', rights: codeRights, cost: codeOpen ? '0円' : viaTransfer && inc.has('code') ? transferCost : '—',
      restorable: codeOpen ? 'full' : 'none', restoreBasis: f.repo ? `GitHub: ${f.repo.fullName}` : '公開コードなし', reuse: codeOpen ? 'allowed' : viaTransfer && inc.has('code') ? 'permission_required' : 'prohibited', reuseTarget: codeOpen,
    },
    {
      key: 'repository', label: 'GitHubリポジトリ（名義）', obtainable: f.repo ? (offer === 'seeking_maintainer' || offer === 'free' ? 'conditional' : 'no') : 'unknown',
      method: f.repo ? (offer === 'seeking_maintainer' || offer === 'free' ? '所有者による譲渡（Transfer）またはメンテナー権限の付与。交渉は承認が必要' : '名義の譲渡は所有者の合意が必要。フォークで継続は可能') : 'リポジトリなし',
      rights: 'リポジトリ所有者', cost: '0円（GitHub の譲渡手数料なし）', restorable: f.repo ? 'full' : 'unknown', restoreBasis: f.repo ? 'Issue・履歴を含めて GitHub に現存' : '—', reuse: f.repo && codeOpen ? 'allowed' : 'unknown', reuseTarget: false,
    },
    {
      key: 'trademark', label: '商標・ブランド', obtainable: viaTransfer && inc.has('trademark') ? 'conditional' : 'unknown',
      method: viaTransfer && inc.has('trademark') ? '譲渡契約で商標権・名称の使用を譲り受ける（登録の有無は要確認）' : '自動確認していない。旧名称は使わず新しい名称で再生する前提',
      rights: '旧運営者（登録があれば商標権者）', cost: '未確認', restorable: 'unknown', restoreBasis: '対象外', reuse: viaTransfer && inc.has('trademark') ? 'permission_required' : 'unknown', reuseTarget: false,
    },
    {
      key: 'manual', label: '運営マニュアル', obtainable: f.repo?.hasDocs && codeOpen ? 'yes' : viaTransfer ? 'conditional' : 'no',
      method: f.repo?.hasDocs && codeOpen ? 'リポジトリのドキュメント（docs/・README）をライセンスの範囲で利用' : viaTransfer ? '譲渡時に引き継ぎ資料として受け取る' : '取得手段なし', rights: '運営者', cost: '0円',
      restorable: f.repo?.hasDocs ? 'partial' : 'none', restoreBasis: f.repo?.hasDocs ? 'リポジトリのドキュメント' : '非公開', reuse: f.repo?.hasDocs && codeOpen ? 'allowed' : viaTransfer ? 'permission_required' : 'prohibited', reuseTarget: !!(f.repo?.hasDocs && codeOpen),
    },
  ];
  const traffic = f.traction.filter((t) => /visit|pageview|traffic|users|MAU|DAU|利用者|アクセス/i.test(t.metric));
  const revenue = f.traction.filter((t) => /revenue|MRR|ARR|profit|売上|収益/i.test(t.metric));
  const factRow = (key: string, label: string, rows: typeof traffic): Component => ({
    key, label, obtainable: rows.length ? 'yes' : viaTransfer ? 'conditional' : 'unknown',
    method: rows.length ? '公開情報（下記の出典）。検証済みの数値ではない' : viaTransfer ? '譲渡交渉時に解析・会計データの開示を求める' : '公開情報なし',
    rights: '事実情報（数値そのものに著作権はない）', cost: '0円',
    restorable: 'unknown', restoreBasis: rows.length ? rows.map((t) => `${t.metric}: ${t.value}（${t.claim_type === 'reported_by_operator' ? '運営者の自己申告' : t.claim_type === 'measured' ? '実測' : '第三者推定'}）`).join(' / ') : '公開された数値なし',
    reuse: 'unknown', reuseTarget: false,
  });
  out.push(factRow('traffic', '過去のアクセス実績', traffic), factRow('revenue', '過去の収益実績', revenue));
  return out;
}

export interface CostEstimate { acquisitionJpyMin: number | null; acquisitionJpyMax: number | null; basis: string; rebuild: string; rebuildJpy: string }

export function estimateCost(f: SiteFacts, comps: Component[]): CostEstimate {
  const price = priceToJpy(f.askingPrice);
  const domainJpy = f.domainPriceUsd != null ? Math.round(f.domainPriceUsd * JPY_PER_USD) : null;
  let min: number | null = null;
  let max: number | null = null;
  let basis = '';
  if (f.transferOffer === 'free') { min = 0; max = domainJpy ?? 0; basis = '無償譲渡の申し出（ドメイン移管・更新の実費のみ）'; }
  else if (f.transferOffer === 'for_sale' && price != null) { min = price; max = price; basis = `売り手の提示価格 ${f.askingPrice}（1USD=${JPY_PER_USD}円で概算）。仲介手数料・エスクロー費用は別途未確認`; }
  else if (f.repo && comps.find((c) => c.key === 'source')?.obtainable === 'yes') {
    min = 0;
    max = f.domainState === 'available_maybe' || f.domainState === 'pending_delete' ? domainJpy : 0;
    basis = f.domainState === 'available_maybe' || f.domainState === 'pending_delete' ? 'OSS のフォーク（0円）＋旧ドメインの登録費（参考価格）' : 'OSS のフォーク（0円）。旧ドメインは取得できない前提で新ドメイン（数千円/年）';
  } else basis = '取得費用は未確認（交渉前）';
  const codeReady = comps.filter((c) => ['frontend', 'backend', 'source'].includes(c.key) && c.reuseTarget).length;
  const rebuild = codeReady >= 2 ? '小〜中: 既存コードを最新化（依存更新・セキュリティ修正・デプロイ先の刷新）' : codeReady === 1 ? '中: 一部のコードを流用し、残りを新規実装' : '大: 機能を分析して新規に実装';
  const rebuildJpy = codeReady >= 2 ? '自社開発で約2〜4週間（推定・外注なら未見積）' : codeReady === 1 ? '自社開発で約1〜3か月（推定）' : '自社開発で約3か月以上（推定）';
  return { acquisitionJpyMin: min, acquisitionJpyMax: max, basis, rebuild, rebuildJpy };
}

export interface SitePart { label: string; max: number; points: number; reason: string }
export interface SiteScore { rules: string; score: number | null; excluded: string | null; parts: SitePart[]; tiers: Tier[] }

export function scoreSite(f: SiteFacts, comps: Component[], cost: CostEstimate, extra: { demandRatio: number | null; stars: number | null; synergyRatio: number | null; spam: string | null }): SiteScore {
  const reusable = comps.filter((c) => c.reuseTarget).map((c) => c.key);
  const anyPath = reusable.length > 0 || ['free', 'for_sale', 'seeking_maintainer'].includes(f.transferOffer);
  if (extra.spam === 'spam') return { rules: SITE_RULES_VERSION, score: null, excluded: 'ドメインにスパム利用の履歴がある', parts: [], tiers: [] };
  if (!anyPath) return { rules: SITE_RULES_VERSION, score: null, excluded: '権利上、継承・再利用できる資産がない（ライセンスも譲渡の申し出もない）', parts: [], tiers: [] };
  const parts: SitePart[] = [];
  const traction = f.traction.length;
  const years = f.wayback ? Math.max(0, (Date.parse(f.wayback.last ?? '') - Date.parse(f.wayback.first ?? '')) / (365 * 86_400_000)) : 0;
  const pastPts = Math.min(25, (traction ? 8 + Math.min(7, traction * 3) : 0) + Math.min(6, Math.round(Math.log10(Math.max(1, extra.stars ?? 0)) * 1.5)) + Math.min(4, Math.round(years || 0)));
  parts.push({ label: '過去の実績', max: 25, points: pastPts, reason: `公開された実績 ${traction}件${extra.stars != null ? `・スター ${extra.stars}` : ''}${years ? `・Wayback 上の運営 約${Math.round(years)}年` : ''}` });
  parts.push({ label: '現在の需要', max: 15, points: extra.demandRatio != null ? Math.round(extra.demandRatio * 15) : 4, reason: extra.demandRatio != null ? `関連リポジトリの現在の需要 ${Math.round(extra.demandRatio * 100)}%` : '直接の指標なし（推定 4点）' });
  const access: Record<TransferOffer, number> = { free: 20, open_source_only: 16, seeking_maintainer: 15, for_sale: 10, unknown: 5, none: 4 };
  const accessPts = f.operating ? (f.transferOffer === 'seeking_maintainer' ? 8 : 4) : Math.min(20, access[f.transferOffer] + (f.transferOffer === 'for_sale' && cost.acquisitionJpyMax != null && cost.acquisitionJpyMax <= LOW_COST_JPY ? 6 : 0) + (f.transferOffer !== 'open_source_only' && reusable.includes('source') ? 4 : 0));
  parts.push({ label: '取得しやすさ', max: 20, points: accessPts, reason: f.operating ? '元のサイトは運営中のため事業そのものは継承できない（公開コードの再利用のみ）' : { free: '無償譲渡の申し出', open_source_only: 'コードが OSS として公開', seeking_maintainer: '後継者・メンテナーを募集', for_sale: `売却中（${f.askingPrice ?? '価格未確認'}）`, unknown: '取得経路が未確認', none: '譲渡の申し出なし' }[f.transferOffer] });
  parts.push({ label: '権利の明確さ', max: 15, points: Math.min(15, reusable.length * 2 + (f.transferOffer === 'free' || f.transferOffer === 'for_sale' ? 4 : 0)), reason: reusable.length ? `再利用できる資産: ${reusable.length}件` : '再利用できる資産は譲渡契約次第' });
  const restorable = comps.filter((c) => c.restorable === 'full' || c.restorable === 'partial').length;
  parts.push({ label: '復元可能性', max: 10, points: Math.min(10, restorable * 2), reason: `技術的に復元できる資産 ${restorable}件（権利とは別）` });
  const c = cost.acquisitionJpyMax;
  parts.push({ label: '取得・再生費用の低さ', max: 10, points: (c == null ? 2 : c === 0 ? 6 : c <= LOW_COST_JPY ? 5 : c <= 500_000 ? 2 : 0) + (cost.rebuild.startsWith('小') ? 4 : cost.rebuild.startsWith('中') ? 2 : 0), reason: `${c == null ? '取得費用未確認' : `取得 約${c.toLocaleString()}円`}・再生 ${cost.rebuild.split(':')[0]}` });
  parts.push({ label: '既存事業との相乗効果', max: 5, points: extra.synergyRatio != null ? Math.round(extra.synergyRatio * 5) : 0, reason: extra.synergyRatio != null ? `${Math.round(extra.synergyRatio * 100)}%` : '未評価' });
  const score = parts.reduce((s, p) => s + p.points, 0);
  const tiers: Tier[] = [];
  const get = (k: string) => comps.find((x) => x.key === k)!;
  const has = (k: string) => get(k).obtainable === 'yes' || get(k).obtainable === 'conditional';
  if (!f.operating && has('source') && (has('articles') || has('frontend')) && (has('domain') || f.transferOffer === 'free' || f.transferOffer === 'for_sale' || f.transferOffer === 'seeking_maintainer')) tiers.push('whole_site');
  if (cost.acquisitionJpyMax != null && cost.acquisitionJpyMax <= LOW_COST_JPY) tiers.push('low_cost');
  if (get('frontend').reuseTarget && get('backend').reuseTarget) tiers.push('oss_full');
  return { rules: SITE_RULES_VERSION, score, excluded: null, parts, tiers };
}

/** deep (top 20) and top (max 5) are relative: chosen across all candidates after scoring */
export function assignRankTiers(rows: Array<{ id: string; score: number | null; tiers: Tier[]; sourced: boolean; operating?: boolean; legalRisk?: 'high' | 'medium' | null; stars?: number | null; name?: string; formalTransfer?: boolean }>): Map<string, Tier[]> {
  const out = new Map<string, Tier[]>(rows.map((r) => [r.id, r.tiers.filter((t) => t !== 'deep' && t !== 'top')]));
  // a still-operating site is a code reference, not an acquisition target: never a deep-dive / top candidate
  // a high terms/legal risk (e.g. an unofficial front-end of another company's site) keeps a candidate out of both;
  // a medium risk keeps it out of the top candidates only
  const ranked = rows.filter((r) => r.score != null && r.sourced && !r.operating && r.legalRisk !== 'high')
    .sort((a, b) => b.score! - a.score! || (b.stars ?? 0) - (a.stars ?? 0) || (a.name ?? a.id).localeCompare(b.name ?? b.id));
  ranked.slice(0, TIERS.deep.target).forEach((r) => out.get(r.id)!.push('deep'));
  // top (an acquisition proposal, low priority since the pivot): only a formal transfer path (free / for sale /
  // maintainer wanted), clear rights (no legal risk), a confirmed low-cost path and a high value score
  ranked.filter((r) => r.formalTransfer && r.tiers.includes('low_cost') && r.score! >= 55 && !r.legalRisk).slice(0, TIERS.top.target).forEach((r) => out.get(r.id)!.push('top'));
  return out;
}

const FRONT_LANGS = new Set(['JavaScript', 'TypeScript', 'HTML', 'CSS', 'SCSS', 'Vue', 'Svelte', 'Astro', 'Elm', 'Dart']);
const BACK_LANGS = new Set(['Python', 'Ruby', 'PHP', 'Go', 'Java', 'Kotlin', 'Elixir', 'Rust', 'C#', 'Scala', 'Clojure', 'Erlang', 'Perl', 'Haskell', 'Crystal']);
const SITE_TOPICS = /^(website|webapp|web-app|web-application|self-hosted|selfhosted|cms|blog|blog-engine|forum|community|saas|wiki|social-network|fullstack|full-stack|web-platform|e-commerce|ecommerce|webapplication)$/;
const FRONT_TOPICS = /^(react|vue|vuejs|svelte|angular|nextjs|nuxt|frontend|tailwindcss|bootstrap|jquery|single-page-app|spa)$/;
const BACK_TOPICS = /^(django|rails|ruby-on-rails|laravel|flask|express|nodejs|node|fastapi|phoenix|spring|backend|api|graphql|rest-api)$/;
const DB_TOPICS = /^(postgresql|postgres|mysql|sqlite|mongodb|redis|database|prisma|orm)$/;

/** Rough layer detection from GitHub's primary language and topics (an estimate; shown as such). */
export function stackFromRepo(language: string | null, topics: string[]): Stack & { siteLike: boolean } {
  const t = topics.map((x) => x.toLowerCase());
  const siteLike = t.some((x) => SITE_TOPICS.test(x));
  const backend = (!!language && BACK_LANGS.has(language)) || t.some((x) => BACK_TOPICS.test(x));
  const frontend = (!!language && FRONT_LANGS.has(language)) || t.some((x) => FRONT_TOPICS.test(x)) || (siteLike && backend);
  const database = t.some((x) => DB_TOPICS.test(x)) || (siteLike && backend);
  return { frontend, backend, database, siteLike, basis: `推定: 主要言語 ${language ?? '不明'}${t.length ? `・トピック ${t.slice(0, 5).join(', ')}` : ''}` };
}

export function summarize(comps: Component[]): { restorability: string; legalReuse: string } {
  const body = comps.filter((c) => ['frontend', 'backend', 'database', 'articles', 'images', 'design', 'source'].includes(c.key));
  const full = body.filter((c) => c.restorable === 'full').length;
  const part = body.filter((c) => c.restorable === 'partial').length;
  const unknown = body.filter((c) => c.restorable === 'unknown').length;
  const restorability = full + part === 0 ? (unknown ? '未調査' : '低') : full >= 3 ? `高（完全 ${full}・一部 ${part}）` : `中（完全 ${full}・一部 ${part}）`;
  const ok = comps.filter((c) => c.reuseTarget).map((c) => c.label);
  const perm = comps.filter((c) => c.reuse === 'permission_required').length;
  const legalReuse = ok.length ? `再利用可 ${ok.length}件（${ok.slice(0, 4).join('・')}${ok.length > 4 ? '…' : ''}）／許諾が必要 ${perm}件` : `ライセンス確認済みの資産なし／許諾が必要 ${perm}件`;
  return { restorability, legalReuse };
}
