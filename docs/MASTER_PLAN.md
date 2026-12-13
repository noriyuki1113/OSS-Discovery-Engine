# MASTER PLAN — WEB OPPORTUNITY ATLAS

## 目的（2026-12 方針変更）

**世界中の優れた知識と技術を適法に活用し、自分自身の事業資産を形成する。** 他者のデジタル資産を所有することは目的にしない。

休眠 Web サイトの買収・復元を主目的とする方針は、権利関係・取得費用・法的リスク・運営負担を考えて改めた。今後は次の順で取り組む。

1. 世界中の優良 Web サイトを発掘する
2. 成功している事業の収益モデルを分析する
3. 現役および休眠中の OSS を発掘する
4. 商用利用できるオープンデータを発掘する
5. OSSALT の競争力を高める
6. KATACHI の競争力を高める
7. 独自性の高い新規事業をつくる

情報を集めて終わりにしない。毎朝の成果物は、次の3つである。

- **既存事業の具体的な改善提案**: OSSALT・KATACHI を優先し、その他の事業にも作る
- **新規事業計画の下書き**
- **Claude Code 向けの実装プロンプト**

## 処理の流れ

```
発掘（GLOBAL SCOUT / TECHNOLOGY SCOUT / OSS REBIRTH / DATA DISCOVERY / BUSINESS INTELLIGENCE）
  → 検証・評価（web_v1 / oss_v1 / dataset_v1、証拠信頼度、ハードゲート）
  → 権利台帳（rights:v1。コード・データ・文章・画像・商標を個別に記録）
  → APPLY（apply:v1。改善提案・新規事業の下書き・実装プロンプト）
  → オーナーの判断（採用・見送り・完了／実装の承認依頼）
```

- 権利が不明な資産、または利用が認められない資産は、APPLY では使わない。
- 他社のサイトや事業は**研究の対象**であり、文章・デザイン・コードは複製しない。機能と事業モデルを研究し、独自に実装する。
- 権利の扱いは RIGHTS_POLICY.md、評価方法は SCORING_POLICY.md の `apply_v1` を参照。

## エンジンと実装状況

| エンジン | 優先度 | 実装 | 主なコード |
|---|---|---|---|
| **APPLY**（活用） | 最優先 | ✅ 権利台帳の作成、事業ごとの改善提案と実装プロンプト、新規事業の下書きを日次で生成。オーナーの判断は上書きしない | `core/rights.ts`、`core/apply.ts`、`pipeline/apply.ts` |
| GLOBAL SCOUT | 高 | 🟡 Web 評価（`web_v1`）と初期シード。一次情報の取得は未実施 | `scoring.ts`、`import-seeds.ts` |
| BUSINESS INTELLIGENCE | 高 | 🟡 事業事例。自己申告の数値は `financial_claims` に種別付きで保存 | `import-seeds.ts` |
| TECHNOLOGY SCOUT | 高 | ✅ GitHub の新興リポジトリ検索 | `config/github-queries.json` |
| OSS REBIRTH | 高 | ✅ 10分類、放置判定、ライセンス判定、後継・メンテナー募集の検出、再生スコア | `oss-classify.ts`、`license.ts` |
| DATA DISCOVERY | 高 | 🟡 公開カタログの公式 API からメタデータを収集（商用利用の可否を記録） | `public-apis.ts` |
| BUSINESS EVOLUTION | 高 | ✅ 調査ベースの改善案に加え、APPLY が毎日自動提案を追加 | `project_improvements` |
| VENTURE LAB | 高 | ✅ 設定ファイルの事業案に加え、APPLY が未使用の商用利用可能データから下書きを作る（未検証と明記） | `ventures.ts`、`pipeline/apply.ts` |
| DIGITAL TREASURE / DOMAIN REBIRTH / FULL WEBSITE REBIRTH | **低（調査のみ）** | ✅ 機能は削除せず残す。正式な譲渡が可能で、権利が明確で、事業価値が高い場合に限り「買収提案候補」とする | ACQUISITION_POLICY、SITE_REBIRTH、DOMAIN_REBIRTH |

## 買収・譲渡の扱い（低優先度）

- 買収候補を探す機能は削除せず、低優先度の調査機能として残す。ダッシュボードではメニューの「低優先度：買収・譲渡の調査」にまとめた。
- 「買収提案候補」にするのは、次の条件をすべて満たすものだけである。
  - 正式な譲渡経路がある（無償譲渡・売却中・メンテナー募集）
  - 法的リスクの記録がない
  - 低価格で取得できる
  - 評価が55点以上
- 購入・入札・外部連絡・譲渡交渉は、これまでどおりオーナーの承認制とする。

## 承認ゲート

外部への操作は、オーナーが明示的に承認しない限り実行されない（SECURITY_POLICY.md）。

- 改善提案の「実装の承認依頼」は、承認ゲート「既存事業へのコード反映」の依頼を作るだけである。承認されても ATLAS はコードを変更しない。
- 実装は、オーナーが承認後に Claude Code で行う。別ブランチで作業し、Draft PR として出す。
- main へのマージは、さらに別の承認対象である。

## フェーズ

詳細は ROADMAP.md を参照。
