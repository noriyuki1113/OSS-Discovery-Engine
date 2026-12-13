# OPERATIONS（運用手順）

## ローカル実行

```bash
npm ci
npm run atlas -- init                    # DBの作成とマイグレーション、情報源・既存事業の登録
GITHUB_TOKEN=<任意> npm run atlas -- collect github --mode git --max-enrich 300   # 未補強→古い順のローテーション
npm run atlas -- verify web --limit 120  # Wayback CDX（4秒間隔）+ RDAP（1.5秒間隔）。それぞれ14日以内に確認済みならスキップ、失敗した方だけ翌日再試行
npm run atlas -- collect datasets        # config/dataset-queries.json の検索（メタデータのみ）
npm run atlas -- collect seeds           # data/seeds/*.json（検索スニペット由来＝信頼度low）
npm run atlas -- collect ventures        # config/ventures.json（DB内の根拠資産に紐付くもののみ）
npm run atlas -- evaluate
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
| `atlas-daily.yml` | 毎日 21:05 UTC（06:05 JST）と手動実行 | GitHub 収集 → シード → Wayback/RDAP 検証 → データカタログ → 評価 → 日次レポート → エクスポート → サマリー。収集の各ステップは失敗しても後続を止めない（`continue-on-error`）。結果を Artifact に保存 |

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

## 本番デプロイ（未実施。承認が必要）

1. D1 の確保。COST_ESTIMATE に書いた (a)/(b)/(c) のいずれかを選ぶ。
2. `wrangler d1 create web-opportunity-atlas` を実行し、`wrangler.jsonc` の `database_id` を更新する。
3. `wrangler d1 migrations apply web-opportunity-atlas --remote` を実行する。
4. Cloudflare Access のアプリケーションを作り、`TEAM_DOMAIN` と `POLICY_AUD` を設定する。`OWNER_EMAILS` はシークレットまたは vars で設定する。
5. `workers_dev: false` のまま、カスタムドメイン（または Access で保護したルート）に `wrangler deploy` する。

## COMMAND CENTER（development-os）との関係

- ATLAS は**別リポジトリ・別 Worker** として作った。既存事業は変更していない。
- Access JWT の検証、承認ゲート、ハッシュチェーンの監査ログは、COMMAND CENTER と同じ設計を TypeScript に移植した。
- 連携する場合の候補（いずれも「既存事業へのコード反映」の承認が必要）:
  - COMMAND CENTER のダッシュボードから ATLAS の `/api/summary` を参照する。
  - 承認依頼を COMMAND CENTER の承認キューに集約する。
