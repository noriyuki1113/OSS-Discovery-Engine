# SOURCE REGISTRY（情報源台帳）

実体はDBの `sources` テーブル（`config/sources.json` と `data/seeds/marketplaces.json` から登録）。画面: `/sources`。

**原則**: 公式API、RSS、公開データを優先する。ログイン制限、CAPTCHA、レート制限は迂回しない。規約が不明な情報源は `manual_only` とする。全証拠に URL・取得日時・種別・信頼度を付与する。

**サンドボックスでの実測状況（2026-12-12）**: このクラウドセッションの通信許可で到達できたのは GitHub（検索API・匿名 git clone・Issue検索）と npm レジストリだけだった。GitHub REST の個別リポジトリ用エンドポイントは 403（このセッションでは無効）。それ以外の公開APIはテストデータ（fixture）による単体テストのみで、実際の取得は GitHub Actions 上で行う設計。

## 自動・API系

| ID | 名称 | 種別 | API | 認証 | アクセス方式 | 備考 |
|---|---|---|---|---|---|---|
| github-api | GitHub REST API (search/repos) | api | yes | token | automated | 検索APIとIssue検索APIは本セッションで実測取得済み。個別リポジトリREST（license/readme/commits等）はサンドボックスで403のため、匿名 git clone（blobless）で代替取得 |
| github-advisories | GitHub Advisory Database API | api | yes | token | automated | サンドボックスでは403で未取得。GitHub Actions（トークン付き）で取得する設計。git代替モードでは「セキュリティ未確認」と明記 |
| github-trending | GitHub Trending (HTML) | manual | no | none | manual_only | 公式APIなし。HTMLスクレイピングは行わず、Search APIの『作成60日以内×スター数』で代替 |
| npm-registry | npm registry | api | yes | none | automated | 本セッションで到達確認済み |
| npm-downloads | npm downloads API | api | yes | none | automated | クラウドサンドボックスでは遮断。GitHub Actionsで実行 |
| pypi | PyPI JSON API | api | yes | none | automated | 本セッションで到達確認済み |
| hn-algolia | Hacker News (Algolia Search API) | api | yes | none | automated | サンドボックスでは遮断。Actionsで実行 |
| product-hunt | Product Hunt | api | yes | oauth | manual_only | OAuthトークン未設定。商用条件確認まで手動 |
| indie-hackers | Indie Hackers | manual | no | none | manual_only | 公式APIなし。運営者の自己申告収益は reported_by_operator として手動登録 |
| reddit | Reddit Data API | api | partial | oauth | manual_only | 商用ライセンスなしでは自動取得しない |
| wayback-cdx | Wayback Machine CDX API | api | yes | none | automated | 実在・運営期間の証拠（存在の証拠。事業実績ではない）。日次で最大120件、4秒間隔（接続拒否を避けるため）、月単位に集約して取得。サンドボックスでは遮断 |
| common-crawl | Common Crawl Index | dataset | yes | none | disabled | 大規模。Phase 4で必要性を検証してから採用 |
| rdap | RDAP (rdap.org bootstrap) | api | yes | none | automated | ドメインの登録日・期限・状態。ルートURLの資産のみ、登録ドメイン単位で1回。404は「未登録の可能性・要確認」（信頼度medium）。ドメイン取得で旧サイトの著作権は得られない。サンドボックスでは遮断 |
| expireddomains | ExpiredDomains.net | manual | no | login | manual_only | ログイン必須・自動取得しない |
| dropcatch | DropCatch | marketplace | yes | api_key | manual_only | API利用はアカウント契約が前提（承認ゲート：有料API契約） |
| openalex | OpenAlex | api | yes | api_key | disabled | 必要時に有効化 |
| zenodo | Zenodo REST API | api | yes | none | automated | サンドボックスでは遮断 |
| huggingface | Hugging Face Hub API | api | yes | none | automated | サンドボックスでは遮断 |
| wikidata | Wikidata API / SPARQL | api | yes | none | automated | サンドボックスでは遮断 |
| data-gov-ckan | data.gov (CKAN API) | api | yes | none | disabled | 停止中。2026-12-13 の Actions 実行で HTTP 404（data.gov のカタログ刷新で旧APIが移動したとみられる）。新しい Catalog API を確認してから再開 |
| data-europa | data.europa.eu Search API | api | yes | none | automated | サンドボックスでは遮断 |
| e-stat | e-Stat API | api | yes | api_key | disabled | アプリケーションID未取得 |
| google-trends | Google Trends | manual | partial | none | manual_only | 公式APIはアルファ（限定提供）。非公式ライブラリは使わない |
| web-search-session | Web検索（Claudeセッション内調査） | manual | no | none | manual_only | 初期シード（websites/datasets/dormant/competitors）の取得経路。検索スニペット由来のため信頼度low。Firecrawlはクレジット枯渇で未使用 |

## マーケットプレイス（すべて manual_only。自動取得しない）

| 名称 | URL | API | ログイン必須 | 取得方針 |
|---|---|---|---|---|
| Acquire.com | https://acquire.com | no | いいえ/不明 | Buyer FAQ says use of info outside Acquire.com may breach the Buyer and Seller Terms of Use; explicit scraping clause not confirmed. Source: https://help.acquir |
| Flippa | https://flippa.com | no | いいえ/不明 | Terms (last updated 22 Oct 2026): may not 'utilize any data mining, robots, or similar data gathering and extraction tools to extract ... any substantial parts  |
| Microns | https://microns.io | unknown | いいえ/不明 | Terms not found in search results. Verified only via web-search index snippets on 2026-12-12 (direct fetch blocked); re-check terms page directly. |
| Empire Flippers | https://empireflippers.com | yes | いいえ/不明 | Use the official API rather than scraping; API terms text not retrieved. Verified only via web-search index snippets on 2026-12-12 (direct fetch blocked); re-ch |
| ラッコM&A (Rakko M&A) | https://rakkoma.com | unknown | いいえ/不明 | Terms not found in search results. Verified only via web-search index snippets on 2026-12-12 (direct fetch blocked); re-check terms page directly. |
| TRANBI | https://www.tranbi.com | unknown | いいえ/不明 | Terms/prohibited-acts clause not found in search results. Verified only via web-search index snippets on 2026-12-12 (direct fetch blocked); re-check terms page  |
| BATONZ | https://batonz.jp | unknown | いいえ/不明 | Terms pages exist (versioned, latest 2026-06-30 onward); automated-access clause not confirmed. Verified only via web-search index snippets on 2026-12-12 (direc |
| ExpiredDomains.net | https://www.expireddomains.net | no | いいえ/不明 | Own ToS text not retrieved; third parties advise respecting site terms and robots.txt. Verified only via web-search index snippets on 2026-12-12 (direct fetch b |
| DropCatch | https://www.dropcatch.com | yes | いいえ/不明 | Use the official API; DropCatch-specific API terms not found. Verified only via web-search index snippets on 2026-12-12 (direct fetch blocked); re-check terms p |

## 証拠の種別と既定信頼度

`src/core/evidence.ts` の `EVIDENCE_TYPES` と `defaultConfidence` を参照。検索スニペット（`search_snippet`）と運営者の自己申告は **low** とし、それだけでは評価しない（保留）。
