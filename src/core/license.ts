// First-pass license judgement. This is NOT legal advice and NOT a whole-product judgement:
// GitHub's detected license covers the main LICENSE file only. Bundled assets, trademarks, logos,
// data, vendored code and per-directory licenses may differ. Every result carries that scope note.

export type LicenseCategory =
  | 'permissive'
  | 'public_domain'
  | 'weak_copyleft'
  | 'strong_copyleft'
  | 'network_copyleft'
  | 'source_available'
  | 'none'
  | 'unknown'
  | 'multiple';

export type CommercialUse = 'allowed' | 'allowed_with_conditions' | 'restricted' | 'unclear';

const PERMISSIVE = new Set(['MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', 'Zlib', 'BSL-1.0', 'X11', 'PostgreSQL', 'NCSA', 'BSD-3-Clause-Clear', 'UPL-1.0', 'MIT-CMU', 'Python-2.0', 'Artistic-2.0']);
const PUBLIC_DOMAIN = new Set(['Unlicense', 'CC0-1.0', '0BSD', 'WTFPL']);
const WEAK = new Set(['LGPL-2.1', 'LGPL-2.1-only', 'LGPL-2.1-or-later', 'LGPL-3.0', 'LGPL-3.0-only', 'LGPL-3.0-or-later', 'MPL-2.0', 'EPL-1.0', 'EPL-2.0', 'CDDL-1.0', 'CDDL-1.1', 'OSL-3.0', 'MS-RL', 'CPL-1.0']);
const STRONG = new Set(['GPL-2.0', 'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-3.0', 'GPL-3.0-only', 'GPL-3.0-or-later', 'EUPL-1.1', 'EUPL-1.2', 'CC-BY-SA-4.0']);
const NETWORK = new Set(['AGPL-3.0', 'AGPL-3.0-only', 'AGPL-3.0-or-later', 'SSPL-1.0', 'OSL-3.0']);
// Licenses that look open but restrict use (not OSI-approved).
const SOURCE_AVAILABLE = new Set(['BUSL-1.1', 'SSPL-1.0', 'Elastic-2.0', 'PolyForm-Noncommercial-1.0.0', 'PolyForm-Shield-1.0.0', 'PolyForm-Small-Business-1.0.0', 'CC-BY-NC-4.0', 'CC-BY-NC-SA-4.0', 'CC-BY-NC-ND-4.0', 'Commons-Clause', 'FSL-1.1-MIT', 'FSL-1.1-Apache-2.0']);

const TEXT_MARKERS: Array<[RegExp, LicenseCategory, string]> = [
  [/commons clause/i, 'source_available', 'Commons Clause が付帯（販売制限）'],
  [/business source license/i, 'source_available', 'Business Source License（一定期間は本番利用等に制限）'],
  [/server side public license/i, 'source_available', 'SSPL（OSI非承認・サービス提供に強い条件）'],
  [/elastic license/i, 'source_available', 'Elastic License（マネージドサービス提供の制限）'],
  [/polyform/i, 'source_available', 'PolyForm（用途制限）'],
  [/functional source license/i, 'source_available', 'Functional Source License（競合用途の制限）'],
  // GPL-2.0 §3(c) "noncommercial distribution" and GPL-3.0/AGPL-3.0 §6(c) "noncommercially" are NOT restrictions.
  [/\bnon-?commercial\b(?! distribution)|not (be )?used for (any )?commercial|commercial use (is )?(strictly )?(not permitted|prohibited|forbidden)|no commercial use/i, 'source_available', '非商用条項の記載'],
];

export interface LicenseInput {
  spdx: string | null | undefined; // GitHub license.spdx_id (may be 'NOASSERTION')
  text?: string | null; // full LICENSE text when fetched
  extraLicenseFiles?: string[]; // e.g. ['LICENSE-APACHE', 'LICENSE-MIT', 'ee/LICENSE']
}

export interface LicenseJudgement {
  category: LicenseCategory;
  commercialUse: CommercialUse;
  forkable: boolean; // may a third party legally fork & modify?
  notes: string[];
  scopeNote: string;
}

export const SCOPE_NOTE =
  'GitHubの検出ライセンスはルートのLICENSEファイルの一次判定であり、製品全体（同梱アセット・ロゴ・商標・データ・サブディレクトリ別ライセンス・依存物）のライセンスを保証しない。採用前に全文と例外を確認すること。';

function categoryOf(spdx: string): LicenseCategory {
  if (SOURCE_AVAILABLE.has(spdx)) return 'source_available';
  if (NETWORK.has(spdx)) return 'network_copyleft';
  if (STRONG.has(spdx)) return 'strong_copyleft';
  if (WEAK.has(spdx)) return 'weak_copyleft';
  if (PUBLIC_DOMAIN.has(spdx)) return 'public_domain';
  if (PERMISSIVE.has(spdx)) return 'permissive';
  return 'unknown';
}

export function judgeLicense(input: LicenseInput): LicenseJudgement {
  const notes: string[] = [];
  const spdx = (input.spdx ?? '').trim();
  let category: LicenseCategory;

  if (!spdx) {
    category = 'none';
    notes.push('ライセンス未検出: 既定では全著作権留保。Fork・改変・再配布は権利者の許諾なしに不可。');
  } else if (spdx === 'NOASSERTION' || spdx === 'other') {
    category = 'unknown';
    notes.push('GitHubが判定不能（NOASSERTION）: 独自・改変ライセンスや複数ライセンスの可能性。全文確認が必要。');
  } else {
    category = categoryOf(spdx);
    if (category === 'unknown') notes.push(`未分類のSPDX ID: ${spdx}`);
  }

  if (input.text) {
    for (const [re, cat, why] of TEXT_MARKERS) {
      if (re.test(input.text)) {
        if (category !== 'source_available') notes.push(`本文に制限条項を検出: ${why}`);
        category = cat;
      }
    }
  }

  const extras = (input.extraLicenseFiles ?? []).filter(Boolean);
  if (extras.length > 0) {
    notes.push(`追加のライセンスファイルあり: ${extras.join(', ')}（デュアル/部分ライセンスの可能性）`);
    if (extras.some((f) => /(^|\/)(ee|enterprise|premium|pro)\//i.test(f))) {
      notes.push('enterprise/ee ディレクトリ等に別ライセンス（オープンコア）の可能性');
    }
    if (category !== 'none' && category !== 'source_available') category = 'multiple';
  }

  const commercialUse: CommercialUse =
    category === 'permissive' || category === 'public_domain'
      ? 'allowed'
      : category === 'weak_copyleft' || category === 'strong_copyleft' || category === 'network_copyleft'
        ? 'allowed_with_conditions'
        : category === 'source_available' || category === 'none'
          ? 'restricted'
          : 'unclear';

  if (category === 'network_copyleft') notes.push('ネットワーク越しの提供でもソース開示義務（SaaS化時に注意）');
  if (category === 'strong_copyleft') notes.push('派生物の配布時に同一ライセンスでのソース開示義務');

  const forkable = category !== 'none' && category !== 'source_available' && category !== 'unknown';
  return { category, commercialUse, forkable, notes, scopeNote: SCOPE_NOTE };
}

/** 0..15 points for the OSS rubric's "license fitness" criterion. */
export function licenseFitnessPoints(category: LicenseCategory): number {
  switch (category) {
    case 'permissive':
    case 'public_domain':
      return 15;
    case 'weak_copyleft':
      return 11;
    case 'multiple':
      return 8;
    case 'strong_copyleft':
      return 7;
    case 'network_copyleft':
      return 5;
    case 'source_available':
      return 2;
    default:
      return 0;
  }
}

// Full-text check: does the LICENSE text actually contain the standard wording of the detected SPDX license?
const TEXT_SIGNATURE: Array<[RegExp, RegExp]> = [
  [/^MIT(-0)?$/, /permission is hereby granted, free of charge/i],
  [/^Apache-2\.0$/, /apache license[\s\S]{0,40}version 2\.0/i],
  [/^BSD-[23]-Clause/, /redistribution and use in source and binary forms/i],
  [/^ISC$/, /permission to use, copy, modify, and(\/or)? distribute this software/i],
  [/^(A|L)?GPL-[23]\.0/, /gnu (affero |lesser |library )?general public license/i],
  [/^MPL-2\.0$/, /mozilla public license[\s\S]{0,20}(version )?2\.0/i],
  [/^Unlicense$/, /this is free and unencumbered software released into the public domain/i],
  [/^CC0-1\.0$/, /cc0 1\.0 universal|creative commons[\s\S]{0,40}cc0/i],
  [/^BSL-1\.0$/, /boost software license/i],
  [/^EPL-2\.0$/, /eclipse public license[\s\S]{0,20}v(ersion)? ?2\.0/i],
];
export interface LicenseTextCheck { status: 'match' | 'mismatch' | 'no_text' | 'not_checked'; note: string }
export function verifyLicenseText(spdx: string | null | undefined, text: string | null | undefined): LicenseTextCheck {
  if (!text) return { status: 'no_text', note: 'LICENSE 全文は未取得' };
  const id = (spdx ?? '').trim();
  const sig = TEXT_SIGNATURE.find(([re]) => re.test(id));
  if (!sig) return { status: 'not_checked', note: `LICENSE 全文あり（${id || 'SPDX不明'} は定型文の照合対象外。目視で確認）` };
  return sig[1].test(text)
    ? { status: 'match', note: `LICENSE 全文が ${id} の定型文と一致` }
    : { status: 'mismatch', note: `LICENSE 全文に ${id} の定型文が見当たらない（改変・独自ライセンスの可能性。全文を確認）` };
}
