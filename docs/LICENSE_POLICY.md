# LICENSE POLICY（ライセンス方針）

実装: `src/core/license.ts`。依存ライセンス監査: `scripts/license-audit.ts`。

コード・データ・文章・画像・商標の権利を個別に記録する**権利台帳**と、その利用区分（そのまま利用／条件付き／研究のみ／利用しない）は RIGHTS_POLICY.md を参照。

## 対象OSSのライセンス判定

| 区分 | 例 | 再利用の扱い |
|---|---|---|
| permissive | MIT, BSD, Apache-2.0, ISC | 再利用可（表示義務あり） |
| public_domain | CC0, Unlicense | 再利用可 |
| weak copyleft | LGPL, MPL, EPL | 改変ファイルの公開義務に注意 |
| strong copyleft | GPL | 頒布時にソース公開義務 |
| network copyleft | AGPL | SaaS提供時もソース公開義務 |
| source_available | BUSL, SSPL, Elastic, PolyForm, FSL, Commons Clause | **商用利用制限あり（ハードゲート）** |
| none | ライセンスファイルなし | **再利用不可（著作権は作者に残る）** |
| unknown / multiple | 判定不能・複数ライセンス | 人手確認 |

- 本文中の「non-commercial」「Commons Clause」などの文言や、`LICENSE-EE` のような追加ライセンスファイル（オープンコア型）も検出する。
- **判定はリポジトリのルートにあるLICENSEに対するもの**である。サブディレクトリ、依存パッケージ、画像、フォント、商標は対象外。全判定にこの注記（`SCOPE_NOTE`）を付ける。
- **フォークは正式な譲渡ではない。** 名称、ロゴ、ドメイン、パッケージ名（npm/PyPI）は別の権利であり、フォークしても引き継げない。
- リポジトリ譲渡申請、パッケージ名の譲渡申請、メンテナへの連絡は、すべて承認ゲートの対象（`repo_transfer_request`、`contact_operator`）である。

## ATLAS自身の依存ライセンス

- **実行時の依存**: 許可リスト（MIT/ISC/BSD/Apache-2.0/0BSD/CC0 など）に含まれないものがあればCIを失敗させる。
- **開発時のみの依存**: 結果を報告する（CIは失敗させない）。2026-12-13 時点で8パッケージが要確認だが、いずれもビルド・テスト用で、成果物には同梱されない。
  - sharp-libvips 系（LGPL-3.0。wrangler 経由）
  - lightningcss 系（MPL-2.0）
  - axe-core と @axe-core/playwright（MPL-2.0。E2E のアクセシビリティ検査のみで使用）