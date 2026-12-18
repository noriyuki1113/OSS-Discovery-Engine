# OPERATIONS（運用手順）

## ローカル実行

```bash
npm ci
npm run atlas -- init                    # DBの作成とマイグレーション、情報源・既存事業の登録
GITHUB_TOKEN=<任意> npm run atlas -- collect github --mode git --max-enrich 300   # 未補強→古い順のローテーション
npm run atlas -- verify web --limit 120  # Wayback CDX（4秒間隔）+ RDAP（1.5秒間隔）。それぞれ14日以内に確認済みならスキップ、失敗した方だけ翌日再試行
npm run atlas -- rebirth domains --limit 150  # DOMAIN REBIRTH: 休眠リポジトリの公式サイトのドメインを RDAP・Wayback で照合（docs/DOMAIN_REBIRTH.md）
npm run atlas -- rebirth sites               # FULL WEBSITE REBIRTH: 調査シード＋ATLAS の照合、Wayback・Common Crawl の保存状況（docs/SITE_REBIRTH.md）
npm run atlas -- collect datasets        # config/dataset-queries.json の検索（メタデータのみ）
npm run atlas -- collect seeds           # data/seeds/*.json（検索スニペット由来＝信頼度low）
npm run atlas -- collect ventures        # config/ventures.json（DB内の根拠資産に紐付くもののみ）
npm run atlas -- evaluate
npm run atlas -- apply                   # APPLY: 権利台帳 → 改善提案・実装プロンプト・新規事業の下書き（--per-project 10）。docs/RIGHTS_POLICY.md
npm run atlas -- report                  # data/reports/daily-YYYY-MM-DD.md
npm run atlas -- export                  # data/export/*.json, *.csv
npm run build:web && npm run serve       # http://127.0.0.1:8787（ループバック限定のローカル認証）
npm run atlas -- kill on                 # 停止スイッチ（全ジョブが開始時に停止する）
npm run atlas -- summary --since <ISO>  # 実行サマリー（GitHub 注釈形式）
npm run atlas -- candidates --since <ISO> --limit 10  # 上位候補（GitHub 注釈形式）
```

Claude Code のクラウドサンドボックス内での注意:

- Node の fetch は `HTTPS_PROXY` を使わない。npm script で `NODE_USE_ENV_PROXY=1` を付けているのはこのため。
- 注入されたダミーの `GITHUB_TOKEN` は 401 になるため、`GITHUB_TOKEN=`（空）で実行する。

## ジョブ制御（`src/core/jobs.ts`）

- **排他制御**: `lock_key` に部分ユニークインデックスを張り、同じジョブの同時実行を防ぐ。
- **再試行**: 指数バックオフで再試行し、待機中は状態を `waiting` にする。
- **失敗キュー**: `maxAttempts` を超えたジョブは `dead` になる。
- **再開**: 失敗したジョブのカーソルから再開する。
- **ロックの自動解放**: 3時間を超えて `running` のままのジョブは、プロセスが途中で終了したものとみなして `failed` に戻す（タイムアウトやキャンセルの後もジョブが永久に `locked` にならない）。
- **サーキットブレーカー**: 公開APIが連続で失敗したら、その実行ではそのAPIへのアクセスをやめる（Wayback/RDAP は5回、データカタログは2回）。
- **停止スイッチ**: `settings.kill_switch=on` の間は、ジョブを開始しない。
- **予算**: `budget_usd_month` を超える有料処理は開始しない。

## GitHub Actions

| ワークフロー | トリガー | 内容 |
|---|---|---|
| `ci.yml` | PR / main への push | 型チェック、Lint、テスト、ビルド、秘密情報スキャン、npm audit、ライセンス監査、Worker の dry-run、E2E（iPhone幅＋axe） |
| `atlas-daily.yml` | 毎日 21:05 UTC（06:05 JST）と手動実行 | GitHub 収集 → シード → Wayback/RDAP 検証 → データカタログ → 評価 → APPLY（権利台帳・改善提案・新規事業の下書き）→ 日次レポート → エクスポート → サマリー。収集の各ステップは失敗しても後続を止めない（`continue-on-error`）。結果を Artifact に保存 |

- **schedule は main に置かれて初めて動く。** つまり、この PR のマージ（承認ゲート「GitHub mainへのマージ」）が運用開始の承認になる。
- **DB の引き継ぎ**（2段構え）:
  1. Actions cache（`atlas-db-<run_id>`、前方一致で最新を復元）。7日間アクセスがないと消える。
  2. cache が無ければ、直近の完了済み実行の Artifact `atlas-db`（保持5日）を `gh run download` で復元する（`permissions: actions: read`）。
  3. どちらも無ければ新しい DB から再構築する（履歴は失われる）。
  - 復元元は実行の注釈 `ATLAS db` に `cache:<key>` / `artifact:run-<id>` / `fresh` で記録される。
  - 恒久的な保存には D1 との同期が必要（承認待ち）。
- **上位候補**: `Top candidates` ステップが、watch 以上の上位10件を1件ずつ注釈（`ATLAS candidate N`）に出す。名前、点数、帯、前回の帯、証拠信頼度、未通過ゲート、強み、未確認項目を含む。今回の実行で初めて候補帯に入った（または上がった）ものには `[NEW]` が付く。ルール評価の結果であり、AI の判断ではない。
- **実行結果の確認**: 実行ページの注釈（`ATLAS assets` / `ATLAS repos` / `ATLAS bands` / `ATLAS verification` / `ATLAS source runs` / `ATLAS steps`）とステップサマリー。失敗した情報源は `::warning` で表示される。
- Artifact の容量: DB は約20MB。`atlas-db` は保持5日なので最大約100MB、レポートは1回約0.5MB×30日。

## 本番ダッシュボード

- URL: `https://web-opportunity-atlas.noriyuki-ktm.workers.dev`（Cloudflare Access アプリ「WEB OPPORTUNITY ATLAS」でオーナーのメールのみ許可）。
- Worker 自身も Access の JWT を検証する（二重の保護）。`OWNER_EMAILS` は Worker のシークレット。未設定なら全 API が 503 で閉じる。
- D1: `web-opportunity-atlas`（2026-12-13 作成。マイグレーション 0001–0002 適用済み）。
- **デプロイは手動のみ**: Actions の「Deploy dashboard」を Run workflow したときだけ実行される（本番デプロイ＝承認ゲート）。マイグレーション適用 → デプロイ → 未ログインで `/api/summary` が拒否されることを確認する。
- 必要な GitHub Secrets: `CLOUDFLARE_API_TOKEN`（アカウント権限「Workers スクリプト: 編集」「D1: 編集」のみ）、`CLOUDFLARE_ACCOUNT_ID`。

### D1 との同期（`src/sync/d1.ts`）

| 方向 | 内容 |
|---|---|
| D1 → Actions（実行の最初） | 設定（停止スイッチ・予算）、オーナーが決めた資産の状態（保留・却下など）・お気に入り・承認状態、優先再調査の依頼（`deep_dive:<資産ID>`、最大50件）。値は形式を検査してから反映する |
| Actions → D1（実行の最後） | 収集・評価したデータ。前回送った内容とのハッシュ比較で**変わった行だけ**を送る（D1 無料枠の書き込み 10万行/日に収める。1回の上限 6万行、残りは翌日） |
| Actions → D1（優先再調査の結果） | 再評価が済んだ依頼は D1 の jobs 行を `ok`（結果メモ付き）に、3回の実行で再評価されなかった依頼は `failed` に更新する |
| D1 のみ | 承認依頼、取得計画、ダッシュボードの監査ログ |

- オーナーがダッシュボードで決めた状態は、パイプラインの更新で上書きしない。
- 生の取得データ（asset_snapshots）は送らない（履歴行のみ）。
- Secrets が無ければ同期は何もしない（注釈に skipped と出る）。

### D1 の書き込み量（無料枠はアカウント全体で 1日 100,000 行）
- 無料枠は同じアカウントの D1 全体で共有している（Omoino などの DB も含む）。枠を超えると、翌日 9:00 JST（UTC の日付が変わる時刻）まで、アカウント内のすべての DB で書き込みが止まる。
- D1 はインデックスの更新も行数に数える。2026-12-13 の実測では、1文あたり 2.8〜3.5 行の書き込みになった。
- 2026-12-13 には合計 96,695 行（枠の 97%）を書き込んだ。内訳は次の3回の手動実行で、Worker からの書き込みは1時間あたり数十行だった。
  - 03:33（UTC）の初回の全件同期: 15,290文、53,652行
  - 10:05 の手動実行: 7,136文、20,585行
  - 14:26 の手動実行: 7,927文、22,415行
- 対策（`src/sync/d1.ts`）:
  - **1日（UTC）の上限**: `DAILY_STATEMENT_CAP` = 10,000文（約35,000行。枠の約1/3）。同じ日に何度実行しても合計はこれを超えない。入りきらない分は翌日以降に送る（`::warning title=ATLAS d1 budget`）。`--daily-cap` で変更できる。
  - **小さい実行状態テーブルを先に送る**: reports / source_runs / cost_logs は sources の直後（大きな履歴テーブル群より前）に送る。上限に達しても後日に回るのは大きな履歴側だけになり、ダッシュボードの最終実行・最新レポート・費用の表示が遅れない。
  - **確認日時だけの変更は送らない**: 資産の最終確認日、証拠の取得日、補強日、ライセンスの確認日、提案の更新日（`volatile`）。ほかの列が変わったときは最新の値をまとめて送るため、ダッシュボード上のこれらの日付は遅れることがある。権利台帳の確認日時は、変わったときに送る。
  - **内容が変わらない役割レビューを書き直さない**: 以前は削除と再挿入を毎回行っていた（毎回約830文）。
  - **権利台帳**: 内容が変わらない行は更新しない。

### 改善提案・新規事業候補へのオーナーの判断
- ダッシュボードの「改善提案」で 採用 / 見送り / 完了 を記録できる（監査ログに記録）。「新規事業候補」では 採用 / 見送り。
- 判断は D1 に保存され、次の日次実行の同期で手元の DB に取り込まれる。APPLY エンジンは判断済みの提案を書き換えず、置き換えもしない。
- APPLY が作り直さなかった古い自動提案は `superseded` になり、ダッシュボードには表示しない。
- 「実装の承認依頼」は承認ゲート「既存事業へのコード反映」の依頼を作るだけで、コードは変更しない。
- 移行期の扱い: 新しい列（マイグレーション 0007）が D1 にまだない間は、同期はそのテーブルを飛ばして処理を続ける（`skippedTables`）。main へのマージ後に「Deploy dashboard」を実行すると、マイグレーションが適用されて同期が再開する。

### 優先再調査（資産ページの「優先再調査」ボタン）

1. ダッシュボードで押すと D1 の jobs に `deep_dive:<資産ID>` が `queued` で入る（同じ資産の待機中依頼は1件まで）。
2. 次の日次実行の最初（Pull dashboard decisions）で取り込む。
3. リポジトリは日次ローテーションより先に再取得する（その日の検索に出なくても `GET /repos/{owner}/{repo}` で取得。タグは保持）。Webサイト・ドメイン・取得候補は 14日の再確認間隔を無視して Wayback / RDAP を再確認する。事業事例・データセットは再評価のみ。
4. 評価のあと（Push to D1 の直前）、依頼後の評価があれば完了にして D1 に結果を書き戻す。
- 外部への連絡・投稿は一切しない。進捗は資産ページと「自動化の状況」ページに出る。

### 自動化の状況ページ（`/automation`）と「今すぐ実行」

- 最終実行・次回予定（毎日 06:05 JST）・26時間以上未実行の警告・取得元ごとの最新状況・優先再調査キュー・直近のワークフロー実行を表示する。
- 「今すぐ実行」は任意機能。Worker シークレット `GITHUB_DISPATCH_TOKEN` があるときだけ表示される。
  - トークン: GitHub の fine-grained personal access token。対象リポジトリはこのリポジトリのみ、権限は **Actions: Read and write** だけ。
  - 設定: `npx wrangler secret put GITHUB_DISPATCH_TOKEN`（または Cloudflare ダッシュボードの Worker → 設定 → 変数とシークレット）。
  - 動作: `atlas-daily.yml` を `main` で workflow_dispatch する。停止スイッチが有効なら拒否、30分以内の再実行も拒否、実行のたびに監査ログ（`run.dispatch`）を残す。
  - 定時実行と同じパイプラインが走るだけで、承認ゲート・予算・停止スイッチはそのまま適用される。

### プッシュ通知（Web Push）

- 設定場所: 「自動化の状況」→「通知」。iPhone はホーム画面に追加したアプリ（iOS 16.4 以降）からのみ。「通知を有効にする」→ 許可 →「テスト通知を送る」で確認できる。
- 毎朝の日次実行の最後（Notify owner devices）に「朝のまとめ」を送る: 検討候補以上の件数・新たに上位入りした件数・承認待ち・優先再調査の完了・取得に失敗した情報源・1位の候補。数値はすべて DB の実測値。停止スイッチが有効なら「停止中」を送る。
- 通知をタップすると、新たな上位入りがあれば「検討候補以上」、なければ概況を開く。アプリアイコンのバッジは承認待ちの件数に更新する。
- 鍵: VAPID 鍵は最初に通知を設定したとき Worker が自動生成し、D1 の settings（`secret_vapid`、API では一覧に出さない）に保存する。追加のシークレット設定は不要。
- 端末の登録は D1 の `push_subscriptions`（Actions からは送らない、ダッシュボード側の表）。受け付ける送信先は Apple / Google / Mozilla / Microsoft の公式プッシュサービスのみ。期限切れ（404/410）や5回連続失敗の端末は自動で削除する。
- 通知の中身は暗号化（RFC 8291）され、プッシュサービスは本文を読めない。VAPID の連絡先にはメールアドレスではなくサービスの URL を使う。
- オーナー自身の端末への通知のみ。外部への連絡には使わない。

### PWA（iPhone のホーム画面に追加）

- Safari で本番 URL を開き、共有 →「ホーム画面に追加」。アイコン（PNG）・名前「ATLAS」・全画面表示で起動する。
- ホーム画面アイコンを長押しすると「承認待ち」「検討候補」「自動化の状況」「最新レポート」に直接移動できる（対応端末のみ）。
- アプリアイコンのバッジ = 承認待ちの件数（iOS 16.4 以降のホーム画面アプリ。通知の許可は求めない）。
- Service Worker は画面の部品（HTML/JS/CSS/アイコン）だけをキャッシュする。**API のデータは端末に保存しない**。オフライン時はその旨を表示する。
- デプロイで画面が更新されると、新しい Service Worker がすぐ有効になり、次に開いたとき（または開いている画面の自動再読み込みで）新しい画面になる。入力中のときは再読み込みせず「新しいバージョンに更新しました」と表示する。
- Cloudflare Access のログインが切れたときは「ログインが必要です」を表示し、「再ログイン」でログイン画面に移る。
- 前回開いたとき以降に見つかった資産の件数をダッシュボードに表示する（前回時刻は端末の localStorage のみに保存）。
- アイコンを変えたときは `node scripts/gen-icons.mjs` で PNG を作り直す。

## COMMAND CENTER（development-os）との関係

- ATLAS は**別リポジトリ・別 Worker** として作った。既存事業は変更していない。
- Access JWT の検証、承認ゲート、ハッシュチェーンの監査ログは、COMMAND CENTER と同じ設計を TypeScript に移植した。
- 連携する場合の候補（いずれも「既存事業へのコード反映」の承認が必要）:
  - COMMAND CENTER のダッシュボードから ATLAS の `/api/summary` を参照する。
  - 承認依頼を COMMAND CENTER の承認キューに集約する。
