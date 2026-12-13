// Rights ledger rules (pure). Every asset gets one record per right kind — code, data, content, image, trademark —
// with status, licence, scope, conditions, source and check date. What the APPLY engine may do with an asset follows
// from these records:
//   reuse                 commercially usable licence confirmed (full text or official metadata) → may use, with attribution
//   reuse_with_conditions usable, but with obligations (copyleft source disclosure, attribution, share-alike)
//   reference_only        nothing is copied: features / business model are studied and implemented independently
//   excluded              rights unknown or prohibited → not used at all (権利不明の資産は利用しない)
import type { LicenseCategory } from './license.ts';

export const RIGHTS_RULES = 'rights:v1';

export type RightKind = 'code' | 'data' | 'content' | 'image' | 'trademark';
export type RightStatus = 'allowed' | 'conditional' | 'reference_only' | 'prohibited' | 'unknown';
export type UseMode = 'reuse' | 'reuse_with_conditions' | 'reference_only' | 'excluded';

export const RIGHT_KIND_JA: Record<RightKind, string> = { code: 'コード', data: 'データ', content: '文章・コンテンツ', image: '画像・デザイン', trademark: '商標・名称' };
export const RIGHT_STATUS_JA: Record<RightStatus, string> = { allowed: '利用可', conditional: '条件付きで利用可', reference_only: '研究のみ（複製しない）', prohibited: '利用不可', unknown: '権利不明（利用しない）' };
export const USE_MODE_JA: Record<UseMode, string> = { reuse: 'そのまま利用（表示義務を守る）', reuse_with_conditions: '条件付きで利用', reference_only: '研究して独自実装', excluded: '利用しない' };

export interface RightRecord {
  kind: RightKind;
  status: RightStatus;
  license: string | null;
  scope: string;
  conditions: string;
  sourceUrl: string | null;
  checkedAt: string | null;
  basis: string;
}

export interface RepoRights { url: string; spdx: string | null; category: LicenseCategory | null; licensePath: string | null; hasFullText: boolean; checkedAt: string | null; scopeNote: string | null }
export interface DatasetRights { url: string; license: string | null; licenseUrl: string | null; commercialUse: string | null; redistribution: string | null; attributionRequired: boolean | null; checkedAt: string | null }

const TRADEMARK = (url: string | null): RightRecord => ({
  kind: 'trademark', status: 'reference_only', license: null, scope: '名称・ロゴ・ブランド',
  conditions: '名称・ロゴは使わない。新しい名称で独自に展開する（商標は自動確認していない）', sourceUrl: url, checkedAt: null, basis: '固定規則',
});

export function repoRights(r: RepoRights): RightRecord[] {
  const c = r.category;
  const src = r.licensePath ? `${r.url.replace(/\/+$/, '')}/blob/HEAD/${r.licensePath}` : r.url;
  const full = r.hasFullText ? 'ライセンス全文を取得して判定' : 'GitHub のライセンス情報のみで判定（全文未取得）';
  let status: RightStatus;
  let conditions: string;
  if (c === 'permissive' || c === 'public_domain') {
    status = r.hasFullText ? 'allowed' : 'conditional';
    conditions = c === 'public_domain' ? '制約なし（念のため出典を記録）' : '著作権表示とライセンス文を同梱する';
    if (!r.hasFullText) conditions += '。全文を確認してから利用する';
  } else if (c === 'weak_copyleft') { status = 'conditional'; conditions = '改変したファイルのソースを公開する（MPL/LGPL 等）。著作権表示を残す'; }
  else if (c === 'strong_copyleft') { status = 'conditional'; conditions = '頒布する場合は派生物全体を同じライセンスで公開する。自社コードと混ぜない設計にする'; }
  else if (c === 'network_copyleft') { status = 'conditional'; conditions = 'Web サービスとして提供する場合も派生物のソースを公開する（AGPL）'; }
  else if (c === 'source_available') { status = 'reference_only'; conditions = '商用利用に制限あり。コードは使わず、公開されている機能説明だけを研究して独自実装する'; }
  else if (c === 'none') { status = 'unknown'; conditions = 'ライセンスなし＝著作権は作者に留保。コードは読まず、使わない'; }
  else { status = 'unknown'; conditions = 'ライセンスを判定できない（複数・不明）。人手で全文を確認するまで使わない'; }
  return [
    { kind: 'code', status, license: r.spdx ?? c ?? null, scope: r.scopeNote ?? 'リポジトリのルートの LICENSE のみ。サブディレクトリ・依存・画像・フォントは対象外', conditions, sourceUrl: src, checkedAt: r.checkedAt, basis: full },
    { kind: 'image', status: 'unknown', license: null, scope: 'リポジトリ内の画像・アイコン・フォント', conditions: 'コードのライセンスと別の場合がある。個別に確認するまで使わない', sourceUrl: r.url, checkedAt: null, basis: '固定規則' },
    TRADEMARK(r.url),
  ];
}

export function datasetRights(d: DatasetRights): RightRecord[] {
  const cu = d.commercialUse ?? 'unclear';
  const status: RightStatus = cu === 'allowed' ? 'allowed' : cu === 'allowed_with_conditions' ? 'conditional' : cu === 'prohibited' || cu === 'restricted' ? 'prohibited' : 'unknown';
  const parts = [
    d.attributionRequired ? '出典表示が必要' : null,
    d.redistribution === 'prohibited' ? '再配布不可（加工結果の公開範囲に注意）' : d.redistribution === 'allowed_with_conditions' ? '再配布は条件付き' : null,
    /SA/i.test(d.license ?? '') ? '継承（SA）: 派生データを同じライセンスで公開' : null,
    status === 'unknown' ? '商用利用の可否が不明。利用条件を確認するまで使わない' : null,
    status === 'prohibited' ? '商用利用不可' : null,
  ].filter(Boolean);
  return [
    { kind: 'data', status, license: d.license, scope: 'データ本体（メタデータの記載に基づく）', conditions: parts.join('。') || '制約の記載なし（出典を記録する）', sourceUrl: d.licenseUrl ?? d.url, checkedAt: d.checkedAt, basis: d.licenseUrl ? '公式の利用条件ページ・メタデータ' : 'カタログのメタデータ' },
    TRADEMARK(d.url),
  ];
}

/** websites, business cases, listings: nothing is copied; features and business models are studied */
export function siteRights(url: string | null): RightRecord[] {
  return [
    { kind: 'content', status: 'reference_only', license: null, scope: '文章・デザイン・コード・データ', conditions: '複製・転載・復元はしない。機能と事業モデルを研究し、独自に実装する', sourceUrl: url, checkedAt: null, basis: '固定規則（他社サイトの著作権は運営者にある）' },
    TRADEMARK(url),
  ];
}

/** how an asset may be used, from its main right (code for repositories, data for datasets, content otherwise) */
export function useModeOf(records: Array<Pick<RightRecord, 'kind' | 'status'>>, assetType: string): UseMode {
  const main = records.find((r) => r.kind === (assetType === 'repository' ? 'code' : assetType === 'dataset' ? 'data' : 'content'));
  if (!main) return 'excluded';
  return main.status === 'allowed' ? 'reuse' : main.status === 'conditional' ? 'reuse_with_conditions' : main.status === 'reference_only' ? 'reference_only' : 'excluded';
}
