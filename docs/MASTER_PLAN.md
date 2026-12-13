# MASTER PLAN — WEB OPPORTUNITY ATLAS

## 目的

世界のデジタル資産（Webサイト、SaaS、OSS、オープンデータ、休眠サービス、売却案件、期限切れドメイン）を発見・検証・評価する。その結果から、次のための**証拠付きの判断材料**をオーナーに毎朝届ける。

- 新規事業
- 既存事業（OSSALT・KATACHI ほか）の改善
- 取得・再生

## 8つのエンジンと実装状況

| エンジン | 実装 | 主なコード |
|---|---|---|
| GLOBAL SCOUT | 🟡 Web 評価（`web_v1`）と初期シード36件。一次情報の取得は未実施 | `scoring.ts`、`import-seeds.ts` |
| BUSINESS INTELLIGENCE | 🟡 事業事例12件。自己申告の数値は `financial_claims` に種別付きで保存 | `import-seeds.ts` |
| DIGITAL TREASURE | 🟡 休眠・終了サイト17件と売却掲載7件。取得ルートA–E、取得計画の生成 | `generators.ts`、ACQUISITION_POLICY |
| TECHNOLOGY SCOUT | ✅ GitHub の新興リポジトリ検索（5クエリ） | `config/github-queries.json` |
| BUSINESS EVOLUTION | 🟡 OSSALT と KATACHI の改善案9件（競合ベンチマーク）と Claude Code 用プロンプトの生成。対象サイトの現状は未確認 | `project_improvements`、`generators.ts` |
| VENTURE LAB | 🟡 4件。9条件のチェックリスト付きで、DB 内の根拠資産に紐付くもののみ | `ventures.ts`、`config/ventures.json` |
| OSS REBIRTH | ✅ 10分類、スター数の閾値、12/24か月の放置判定、アーカイブ、ライセンス判定、後継・メンテナ募集の検出 | `oss-classify.ts`、`license.ts` |
| DATA DISCOVERY | 🟡 データセット36件（`dataset_v1`）。公開カタログAPIの収集関数は実装済みで、未接続 | `public-apis.ts` |

## フェーズ

詳細は ROADMAP.md を参照。Phase 0–2 は実装済みで、本番デプロイと外部操作はすべて承認待ち。

## 承認ゲート

12種類の操作は、オーナーが明示的に承認しない限り実行されない（SECURITY_POLICY.md）。**この PR のマージそのものも承認ゲート（main へのマージ）の対象**であり、マージで日次ジョブが動き始める。
