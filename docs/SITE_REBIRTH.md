# FULL WEBSITE REBIRTH ENGINE

過去に価値を生み出した Web 事業そのものを、権利を確認したうえで**適法に継承**し、現代の技術で作り直すための専門エンジンです。中古ドメインを集めるためのものではありません。

## 守ること

- 復元可能性（技術的に残っているか）と、法的な再利用可能性（使ってよいか）を**別々に**評価します。Wayback・Common Crawl に保存されていても、再利用の権利はありません。
- 権利者の許諾、または適切なライセンスが確認できた資産だけを、復元・再利用の対象（`reuseTarget`）にします。
- 実在し、出典がある候補だけを登録します。件数は水増ししません。目標件数に届かない場合は、届かない実数を表示します。
- 予算（取得費用 0〜5万円）は検索条件で、購入の承認ではありません。
- 次の操作は承認制です。ATLAS はどれも実行しません（承認依頼を作るだけです）。
  - 購入（`purchase_asset`）
  - 外部連絡（`contact_operator`）
  - 譲渡交渉（`transfer_negotiation`）
  - 第三者のコード実行（`run_third_party_code`）
  - 復元サイトの公開（`publish_restored_site`）
- 旧サービスの無断復元、なりすまし、検索順位操作を目的とした期限切れドメインの利用は禁止です（DOMAIN REBIRTH と共通）。
- マーケットプレイスは自動収集しません（`manual_only`）。登録されている格安売却の候補は、検索結果から確認できた公開情報だけです。

## 発見の対象

| 分類 | 内容 | 発見方法 |
|---|---|---|
| `shut_down_service` | 運営終了したWebサービス | 調査シード |
| `stale_site` | 長期間更新されていないサイト | 調査シード |
| `seeking_successor` | 後継者を募集しているサイト | 調査シード、メンテナー募集の記載があり独自ドメインを持つリポジトリ |
| `free_transfer` | 無償譲渡を希望するサイト | 調査シード（現時点で 0 件） |
| `cheap_sale` | 格安で売却されている Web 事業 | 調査シード（公開情報のみ） |
| `oss_full_site` | サイト全体が OSS のプロジェクト | 調査シード、Web アプリ系トピックとサーバー側言語を持ち独自ドメインがある OSS |
| `closed_site_code_on_github` | 公式サイトが閉鎖され、コードが GitHub に残っている | 調査シード、DOMAIN REBIRTH でドメインが失効・削除待ち、または1年以上更新のないリポジトリ |

GitHub の日次検索に、サイト再生用の検索条件を6件追加しました（`config/github-queries.json` の `purpose: site_rebirth`）。

## 資産ごとの判定（13区分）

ドメイン、フロントエンド、バックエンド、データベース、記事、画像、デザイン素材、ソースコード、GitHub リポジトリ（名義）、商標・ブランド、運営マニュアル、過去のアクセス実績、過去の収益実績。それぞれについて、次の6点を記録します。

| 項目 | 内容 |
|---|---|
| 取得可否 | 取得可・条件付き・取得不可・未確認 |
| 取得方法 | フォーク、譲渡契約、一般登録など |
| 権利 | 誰が権利を持つか |
| 費用 | 判明している範囲で記載 |
| 復元可能性（技術） | 完全・一部・不可・未確認と、その根拠 |
| 再利用可否（法的） | 再利用可・許諾が必要・再利用不可・未確認 |

固定の規則:

- データベースは、利用者の個人情報を含むため、常に再利用の対象外です（譲渡契約と本人の同意が前提）。
- 商標は自動では確認しません。ドメインを取得しても、旧サイトの著作権・商標は移りません。
- サブドメインで運営されていたサイト（例: send.firefox.com）は、ドメインを単独では取得できないものとして扱います。
- NC・ND 付きのライセンスは、再利用の対象外です。

## 復元可能性の調査（技術）

| 情報源 | 頻度 | 保存する内容 |
|---|---|---|
| Wayback CDX | 1回の実行で最大40サイト・各サイト30日に1回・4秒間隔 | 種類別（HTML・画像・CSS・JS）の固有URL数と期間 |
| Common Crawl Index | 1回の実行で最大10サイト・各サイト90日に1回 | 直近クロールのページ数のみ |
| GitHub | 日次収集・調査時の実測 | 主要言語・トピック・ルートのファイル（フロントエンド・サーバー・DB の有無の推定） |

保存ページの本文は取得しません。

## スコア（100点・推定値）

| 項目 | 配点 |
|---|---|
| 過去の実績 | 25 |
| 現在の需要 | 15 |
| 取得しやすさ | 20 |
| 権利の明確さ | 15 |
| 復元可能性 | 10 |
| 取得・再生費用の低さ | 10 |
| 既存事業との相乗効果 | 5 |

再利用できる資産も譲渡の申し出もない候補は「対象外」です。

## 層の付け方

| 層 | 条件 |
|---|---|
| サイト全体を取得可（`whole_site`） | コードと、画面または記事を取得でき、さらにドメインの取得経路、または運営者の譲渡・引き継ぎの申し出がある。元のサイトが運営中のものは除く |
| 無償・低価格（`low_cost`） | 取得費用の上限が5万円以下（1USD=150円の概算） |
| サイト全体が OSS（`oss_full`） | フロントエンドとバックエンドの両方がライセンス上再利用できる |
| 詳細調査候補（`deep`） | 出典のある候補のうち上位20件 |
| 買収提案候補（`top`・低優先度） | 詳細調査候補の中で、正式な譲渡経路（無償譲渡・売却中・メンテナー募集）があり、法的リスクがなく、低価格かつ55点以上の上位5件 |

`deep`・`top` に入れない候補:

- 元のサイトが運営中のもの（事業は継承できず、コードを参考にするだけのため）。`deep`・`top` のどちらにも入りません。
- 規約・法的リスクが「高」のもの（他社サイトの非公式フロントエンド、停止要求の報道があるものなど）。`deep`・`top` のどちらにも入りません。
- 規約・法的リスクが「中」のもの。`top` だけに入りません。

## 再生計画（テンプレート・LLM 不使用）

パスポートの「再生計画を作る」で、次の12項目のドラフトを作ります。売上やアクセス数は推測しません。

1. 機能分析
2. 現在の市場需要
3. 競合分析
4. 技術スタック刷新
5. DB再構築
6. セキュリティ改善
7. UI/UX改善
8. モバイル対応
9. SEO改善（独自コンテンツのみ。旧サイトの被リンクの流用や旧サービスを装うことはしない）
10. AIによる自動運営
11. 収益化戦略
12. 将来的な売却戦略

## 使い方

- 画面: メニュー →「サイト再生」（`/site-rebirth`）。各候補のパスポートに、資産ごとの判定表、出典、再生計画、承認依頼があります。
- CLI: `npm run atlas -- rebirth sites [--archive-limit 40] [--crawl-limit 10]`
- 日次: `atlas-daily.yml` の DOMAIN REBIRTH の次に実行します（`continue-on-error`）。
- 候補の追加: `data/seeds/site_rebirth.json` に追記します。`sources`（1件以上）と `status_source_url` は必須です。

## 初回調査の結果（2026-12-13）

### 目標件数と実数

| 区分 | 目標 | 実数 |
|---|---|---|
| サイト全体を取得できる候補 | 100件 | 1件 |
| 無償・低価格（0〜5万円） | 30件 | 39件 |
| サイト全体が OSS | 50件 | 27件 |
| 詳細調査候補 | 20件 | 20件 |
| 買収提案候補 | 最大5件 | 5件 |

### 調査範囲

- 登録した候補: 41件。すべて実在し、出典があります。
  - 対象外: 2件（Skiff は CC BY-NC-SA で非商用限定、TweetFeast はコード・ライセンスを確認できず）。
  - 元のサイトが運営中: 12件。コードの参考で、事業は継承できません。
- 「サイト全体を取得できる候補」が1件しかない理由: ドメイン・利用者・データまで含めて譲り受けられる確証がある候補が、まだ見つかっていません。
  - 無償譲渡の申し出: 0件。
  - ドメインの登録状態（RDAP）は GitHub Actions でのみ確認でき、まだ確認していません。
- 各候補のライセンスは、2026-12-13 に GitHub 上の LICENSE ファイル（または README の記載）を実際に取得して照合しました。言語・スター数・ルートのファイルも同日に実測しました。
- 終了日・利用者数・価格のうち、出典ページを開けず検索結果の抜粋だけで確認したものは、出典に「検索結果の抜粋のみ」と表示します。
- 調査中に確認できなかったこと:
  - Firecrawl のクレジット切れ。
  - サンドボックスから reddit・Hacker News・Indie Hackers・archive.org に接続できない。
  - そのため、無償譲渡の募集投稿、Spectrum の正確な終了日、kbin の公式終了告知は未確認です。

### 候補一覧

以下は ATLAS の規則（`site-rebirth:v1`）による結果です。日次実行で Wayback・Common Crawl・RDAP の確認が進むと、復元可能範囲と層が更新されます。

| # | 候補 | 分類 | 現状 | 過去実績（出典あり） | 取得方法 | 取得費用 | 復元可能範囲（技術） | 再利用できる資産（権利） | 再生費用（推定） | 層 | スコア |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | [Gratipay](https://gratipay.com) / [コード](https://github.com/gratipay/gratipay.com) | 閉鎖・コード残存 | 運営終了 | revenue $1.1 million moved to open source projects | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細・最優先 | 66 |
| 2 | [Kite](https://www.kite.com) / [コード](https://github.com/kiteco/kiteco-public) | 運営終了 | 運営終了 | users 500k developers | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件（規約・法的リスク: 中） | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 65 |
| 3 | [gpodder.net](https://gpodder.net) / [コード](https://github.com/gpodder/mygpo) | 後継者募集 | 後継者募集 | GitHub ★314（実測） | メンテナー引き継ぎ | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 全体取得・低価格・全体OSS・詳細・最優先 | 57 |
| 4 | [Fathom Lite](https://github.com/usefathom/fathom) | 全体OSS | 更新停止 | GitHub ★8,037（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細・最優先 | 56 |
| 5 | [Firefox Send](https://send.firefox.com) / [コード](https://github.com/mozilla/send) | 閉鎖・コード残存 | 運営終了 | GitHub ★13,229（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細・最優先 | 56 |
| 6 | [Libreddit](https://github.com/libreddit/libreddit) | 閉鎖・コード残存 | 運営終了 | GitHub ★5,198（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件（規約・法的リスク: 高） | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 56 |
| 7 | [Omnivore](https://omnivore.app) / [コード](https://github.com/omnivore-app/omnivore) | 運営終了 | 運営終了 | GitHub ★16,459（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細・最優先 | 56 |
| 8 | [Whoogle Search](https://github.com/benbusby/whoogle-search) | 全体OSS | 運営終了 | GitHub ★11,545（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件（規約・法的リスク: 中） | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 56 |
| 9 | [searx](https://github.com/searx/searx) | 全体OSS | 更新停止 | GitHub ★13,568（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件（規約・法的リスク: 中） | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 56 |
| 10 | [Hackpad](https://hackpad.com) / [コード](https://github.com/dropbox/hackpad) | 閉鎖・コード残存 | 運営終了 | GitHub ★3,573（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 55 |
| 11 | [Konfig](https://konfigthis.com) / [コード](https://github.com/konfig-dev/konfig) | 閉鎖・コード残存 | 運営終了 | GitHub ★1,523（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 55 |
| 12 | [Pinafore](https://pinafore.social) / [コード](https://github.com/nolanlawson/pinafore) | 運営終了 | 運営終了 | GitHub ★1,030（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 55 |
| 13 | [/kbin (kbin.social)](https://kbin.social) / [コード](https://github.com/ernestwisniewski/kbin) | 運営終了 | 運営終了 | GitHub ★805（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 54 |
| 14 | [Bountysource](https://www.bountysource.com) / [コード](https://github.com/bountysource/core) | 運営終了 | 運営終了 | GitHub ★643（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 54 |
| 15 | [Firefox Screenshots (server)](https://screenshots.firefox.com) / [コード](https://github.com/mozilla-services/screenshots) | 閉鎖・コード残存 | 運営終了 | GitHub ★616（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 54 |
| 16 | [OpenBazaar](https://openbazaar.org) / [コード](https://github.com/OpenBazaar/openbazaar-go) | 運営終了 | 運営終了 | GitHub ★988（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 54 |
| 17 | [Tiny Tiny RSS (tt-rss.org)](https://tt-rss.org) / [コード](https://github.com/tt-rss/tt-rss) | 運営終了 | 運営終了 | GitHub ★905（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件（規約・法的リスク: 中） | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 54 |
| 18 | [Deadpendency](https://deadpendency.com) / [コード](https://github.com/deadpendency/deadpendency) | 閉鎖・コード残存 | 運営終了 | GitHub ★26（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS・詳細 | 52 |
| 19 | [Spectrum](https://spectrum.chat) / [コード](https://github.com/withspectrum/spectrum) | 閉鎖・コード残存 | 運営終了 | GitHub ★10,807（実測） | OSS フォーク | 約0円 | 中（完全 2・一部 0） | 再利用可 4件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・詳細 | 52 |
| 20 | [Mozilla Thimble](https://thimble.mozilla.org) / [コード](https://github.com/mozilla/thimble.mozilla.org) | 閉鎖・コード残存 | 運営終了 | GitHub ★1,425（実測） | OSS フォーク | 約0円 | 中（完全 2・一部 0） | 再利用可 4件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・詳細 | 51 |
| 21 | [Firefox Notes](https://github.com/mozilla/notes) | 閉鎖・コード残存 | 運営終了 | GitHub ★499（実測） | OSS フォーク | 約0円 | 中（完全 2・一部 0） | 再利用可 4件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・詳細 | 50 |
| 22 | [Quetre](https://github.com/zyachel/quetre) | 全体OSS | 運営中 | GitHub ★503（実測） | メンテナー引き継ぎ | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件（規約・法的リスク: 高） | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 46 |
| 23 | [DevDocs](https://devdocs.io) / [コード](https://github.com/freeCodeCamp/devdocs) | 全体OSS | 運営中 | GitHub ★39,716（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 44 |
| 24 | [Forem (DEV Community)](https://dev.to) / [コード](https://github.com/forem/forem) | 全体OSS | 運営中 | GitHub ★22,848（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 44 |
| 25 | [Lichess](https://lichess.org) / [コード](https://github.com/lichess-org/lila) | 全体OSS | 運営中 | GitHub ★19,116（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 44 |
| 26 | [Lobsters](https://lobste.rs) / [コード](https://github.com/lobsters/lobsters) | 全体OSS | 運営中 | GitHub ★4,869（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 44 |
| 27 | [Nitter](https://nitter.net) / [コード](https://github.com/zedeus/nitter) | 全体OSS | 運営中 | GitHub ★14,444（実測） | なし | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件（規約・法的リスク: 高） | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 44 |
| 28 | [Liberapay](https://liberapay.com) / [コード](https://github.com/liberapay/liberapay.com) | 全体OSS | 運営中 | GitHub ★2,039（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 43 |
| 29 | [Libraries.io](https://libraries.io) / [コード](https://github.com/librariesio/libraries.io) | 全体OSS | 運営中 | GitHub ★1,163（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 1） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 43 |
| 30 | [Open Collective (frontend)](https://opencollective.com) / [コード](https://github.com/opencollective/opencollective-frontend) | 全体OSS | 運営中 | GitHub ★901（実測） | OSS フォーク | 約0円 | 高（完全 3・一部 0） | 再利用可 5件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格・全体OSS | 42 |
| 31 | [freeCodeCamp](https://www.freecodecamp.org) / [コード](https://github.com/freeCodeCamp/freeCodeCamp) | 全体OSS | 運営中 | GitHub ★460,223（実測） | OSS フォーク | 約0円 | 中（完全 2・一部 0） | 再利用可 4件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格 | 40 |
| 32 | [Open Food Facts](https://world.openfoodfacts.org) / [コード](https://github.com/openfoodfacts/openfoodfacts-server) | 全体OSS | 運営中 | GitHub ★1,228（実測） | OSS フォーク | 約0円 | 中（完全 2・一部 0） | 再利用可 4件／許諾が必要 2件 | 小〜中（自社開発で約2〜4週間） | 低価格 | 39 |
| 33 | [Commento](https://commento.io) / [コード](https://gitlab.com/commento/commento) | 更新停止 | 更新停止 | 公開数値なし | OSS フォーク | 約0円 | 中（完全 1・一部 0） | 再利用可 2件／許諾が必要 3件 | 中（自社開発で約1〜3か月） | 低価格 | 38 |
| 34 | [Mozilla Hubs](https://hubs.mozilla.com) / [コード](https://github.com/mozilla/hubs) | 運営終了 | 運営終了 | 公開数値なし | OSS フォーク | 約0円 | 中（完全 1・一部 0） | 再利用可 2件／許諾が必要 3件 | 中（自社開発で約1〜3か月） | 低価格 | 38 |
| 35 | [Backyard chicken starter website (Flippa #13692932)](https://flippa.com/13692932-starter-website-in-the-backyard-chicken-niche-clean-design-blog-content-included) | 格安売却 | 売却中 | 公開数値なし | 購入（USD 250） | 約37,500円 | 未調査 | ライセンス確認済みの資産なし／許諾が必要 4件 | 大（自社開発で約3か月以上） | 低価格 | 29 |
| 36 | [Beginner-friendly low-competition niche site (Flippa #10889375)](https://flippa.com/10889375-beginner-friendly-super-low-competitive-niche-with-high-volume-niche) | 格安売却 | 売却中 | 公開数値なし | 購入（USD 1 (starting bid, no bids)） | 約150円 | 未調査 | ライセンス確認済みの資産なし／許諾が必要 4件 | 大（自社開発で約3か月以上） | 低価格 | 29 |
| 37 | [Parenting niche starter website (Flippa #13911164)](https://flippa.com/13911164-starter-website-in-the-parenting-niche-clean-design-blog-content-included-beginner-friendly-website) | 格安売却 | 売却中 | 公開数値なし | 購入（USD 300） | 約45,000円 | 未調査 | ライセンス確認済みの資産なし／許諾が必要 4件 | 大（自社開発で約3か月以上） | 低価格 | 29 |
| 38 | [Smart home starter website (Flippa #14460008)](https://flippa.com/fr/14460008-smart-home-starter-website-with-interactive-budget-calculator-ecosystem-quiz-source-code) | 格安売却 | 売却中 | 公開数値なし | 購入（USD 300） | 約45,000円 | 未調査 | ライセンス確認済みの資産なし／許諾が必要 4件 | 大（自社開発で約3か月以上） | 低価格 | 29 |
| 39 | [Tildes](https://tildes.net) / [コード](https://gitlab.com/tildes/tildes) | 全体OSS | 運営中 | 公開数値なし | OSS フォーク | 約0円 | 中（完全 1・一部 0） | 再利用可 2件／許諾が必要 3件 | 中（自社開発で約1〜3か月） | 低価格 | 26 |
| 40 | [Skiff](https://skiff.com) / [コード](https://github.com/skiff-org/skiff-apps) | 運営終了 | 運営終了 | GitHub ★1,015（実測） | OSS フォーク | 未確認 | 未調査 | 対象外: 権利上、継承・再利用できる資産がない（ライセンスも譲渡の申し出もない） | 大（自社開発で約3か月以上） |  | — |
| 41 | [TweetFeast](https://www.indiehackers.com/post/friends-come-warm-yourselves-by-the-flaming-wreckage-of-my-micro-saas-93d393b07f) | 運営終了 | 運営終了 | 公開数値なし | OSS フォーク | 未確認 | 未調査 | 対象外: 権利上、継承・再利用できる資産がない（ライセンスも譲渡の申し出もない） | 大（自社開発で約3か月以上） |  | — |

「再生費用（推定）」は自社開発の工数の目安で、外注費は見積もっていません。「過去実績」は運営者の自己申告・第三者の推定を含みます（パスポートに区分を表示）。
