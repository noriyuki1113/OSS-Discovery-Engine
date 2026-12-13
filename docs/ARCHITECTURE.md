# ARCHITECTURE（構成）

```
GitHub Actions (cron) ──► src/cli.ts ──► collectors ──► store (SQLite / D1 互換スキーマ)
                                │            │                 │
                                │            ├ github.ts       ├ assets / asset_snapshots（履歴）
                                │            ├ github-git.ts   ├ historical_evidence（URL・取得日時・種別・信頼度）
                                │            ├ public-apis.ts  ├ repositories / websites / datasets / acquisitions
                                │            └ http.ts         ├ evaluations / agent_reviews
                                │                              ├ approvals / audit_log（ハッシュチェーン）
                                ├─► pipeline/evaluate.ts       └ jobs / cost_ledger / settings
                                ├─► pipeline/report.ts ──► data/reports/*.md
                                └─► export ──► data/export/*.json|csv

Browser (iPhone) ──► Cloudflare Access ──► Worker (src/worker/index.ts)
                                            ├ /api/* ─► src/server/app.ts（認証・CSRF・承認・監査）
                                            └ static ─► dist/web（vanilla TS SPA、innerHTML 不使用）
ローカル: src/server/dev-server.ts（同じ handleApi ＋ node:sqlite）
```

## 層

| 層 | ディレクトリ | 役割 |
|---|---|---|
| core | `src/core/` | 純粋関数。URL 正規化、サニタイズ、ライセンス判定、OSS 分類、証拠信頼度、スコアリング、承認、監査、ジョブ |
| db | `src/db/` | `Db` インターフェース（非同期）。node:sqlite のアダプタと D1 のアダプタ |
| collectors | `src/collectors/` | 外部API。読み取り専用、リクエスト上限、レート制限の尊重 |
| pipeline | `src/pipeline/` | 収集・保存・評価・レビュー・レポート・シードの取り込み |
| server | `src/server/` | API、クエリ、生成器（Claude Code 用プロンプト、活用案、事業計画、取得計画） |
| web | `src/web/` | iPhone を優先したダッシュボード（16ルート＋比較・メニュー＋資産パスポート） |

## 主要な設計判断

- **TypeScript をそのまま実行する**: `node --experimental-strip-types`（Node 22）を使う。ビルド工程は Web の esbuild だけ。
- **SQLite と D1 の両対応**: 同じ SQL のマイグレーション（`migrations/0001_init.sql`）を使う。ローカルと Actions では node:sqlite、本番では D1。
- **重複排除**: `assets(asset_type, canonical_key)`、スナップショットの内容ハッシュ、証拠の (asset, type, url, claim) にユニーク制約を張る。
- **履歴**: 資産の変化はすべて `asset_snapshots` に追記する。評価は内容が変わった時だけ行を追加する。
- **GitHub 補強の2つのモード**:
  - REST（Actions）: 完全な補強ができる。
  - git（サンドボックス）: `git clone --filter=blob:none --no-checkout` で LICENSE、README、package.json、最終コミットを取得する。
    - リリース、貢献者数、セキュリティアドバイザリは取得できないため「未確認」とする。
    - `security_checked=0` を保存し、画面にも表示する。
- **DIGITAL ASSET PASSPORT**: `GET /api/assets/:id` の結果。基本情報、スナップショット、証拠（過去と現在を分けて表示）、評価の内訳、ゲート、役割レビュー、ライセンス、セキュリティ、財務上の主張（種別付き）、ワークフロー、生成物をまとめて返す。
