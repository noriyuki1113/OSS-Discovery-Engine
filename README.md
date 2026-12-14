# WEB OPPORTUNITY ATLAS

世界中の優良 Web 事業・OSS・オープンデータ・成功モデルを発掘し、権利を確認したうえで自分の事業（OSSALT・KATACHI ほか）の改善提案・新規事業計画・Claude Code 向け実装プロンプトに変える、オーナー専用のプラットフォーム（日本語・iPhone 優先）。

- **権利を個別に管理する**: コード・データ・文章・画像・商標を別々に記録し、権利不明の資産は使わない。他社サイトは複製せず、研究して独自に実装する（docs/RIGHTS_POLICY.md）。

- **事実と推測を分ける**: すべての証拠に URL・取得日時・種別・信頼度を付ける。未確認の項目は「未確認」と表示し、点数は付けない。
- **スコアと証拠信頼度を別々に表示する**: 証拠が足りない資産は評価を保留する。
- **外部への操作（購入、連絡、投稿、DNS、デプロイ、マージなど12種類）はすべてオーナーの承認制**。AI は承認できない。
- **既存事業は変更しない**: 読み取りと提案のみ。

## クイックスタート

```bash
npm ci
npm run atlas -- init
GITHUB_TOKEN=<token> npm run atlas -- collect github --mode git --max-enrich 300
npm run atlas -- collect seeds && npm run atlas -- collect ventures
npm run atlas -- evaluate && npm run atlas -- apply && npm run atlas -- report && npm run atlas -- export
npm run build:web && npm run serve   # http://127.0.0.1:8787
```

品質ゲート: `npm run ci`（型チェック、Lint、テスト、ビルド、秘密情報スキャン、ライセンス監査）と `npm run test:e2e`。

## 構成

| パス | 内容 |
|---|---|
| `src/core` | 評価・分類・ライセンス・証拠・承認・監査・ジョブ（純粋なロジック） |
| `src/collectors` | GitHub（REST / git）と公開API |
| `src/pipeline` | 収集 → 保存 → 評価 → レビュー → レポート |
| `src/server`, `src/worker` | API（ローカルは Node、本番は Cloudflare Worker） |
| `src/web` | ダッシュボード（SPA） |
| `migrations` | D1 互換のスキーマ |
| `config` | 検索クエリ、情報源、既存事業、スケジュール、VENTURE LAB |
| `data/seeds` | 初期調査の記録（検索スニペット由来・信頼度 low） |
| `data/reports`, `data/export` | 実データでのレポートとエクスポート |
| `docs` | 方針・設計・運用・監査 |

## ドキュメント

MASTER_PLAN / ARCHITECTURE / SOURCE_REGISTRY / SCORING_POLICY / RIGHTS_POLICY / LICENSE_POLICY / ACQUISITION_POLICY / SECURITY_POLICY / COST_ESTIMATE / OPERATIONS / ROADMAP / AUDIT_REPORT / INITIAL_RESEARCH_REPORT（すべて `docs/` 配下）

## 状態

Phase 0–2 を実装した。本番デプロイ、D1 の作成、外部への連絡、main へのマージはいずれも**未実施で、承認待ち**。詳細は `docs/AUDIT_REPORT.md` を参照。
