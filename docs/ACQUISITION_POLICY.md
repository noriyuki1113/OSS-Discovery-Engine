# ACQUISITION POLICY（取得方針）

## 取得ルート（DIGITAL TREASURE）

| ルート | 内容 | 権利の扱い |
|---|---|---|
| A | 正式な売却掲載・譲渡（マーケットプレイス、運営者による売却告知） | 譲渡範囲（ドメイン・コード・コンテンツ・商標・顧客データ）を契約書で確認する |
| B | 運営者への直接交渉（休眠しているが売却告知はない） | 外部連絡は承認ゲートの対象 |
| C | 期限切れドメインの取得 | **ドメインだけを取得する。旧サイトの著作権・商標・顧客は取得できない** |
| D | 終了サービスの「アイデア」を再構築する（コード・コンテンツは使わない） | 独自に実装し、商標・デザインは流用しない |
| E | OSSの再生（フォーク、メンテナ引き継ぎ） | フォークは正式な譲渡ではない。名称・パッケージ名は別に申請する |

## ワークフロー（`acquisition_workflows.stage`）

`DISCOVERED → VERIFIED → EVALUATED → SHORTLISTED → DUE_DILIGENCE → OWNER_APPROVAL → CONTACT → NEGOTIATION → CONTRACT → TRANSFER → MIGRATION → RELAUNCH → MONETIZATION`

- `OWNER_APPROVAL` から先はすべて承認ゲートの対象である。
  - 対象の操作: `contact_operator`、`purchase_asset`、`dns_change`、`production_deploy` など。
- ATLASが自動で進めるのは `EVALUATED` まで。
- `SHORTLISTED` へはオーナーが画面の「保存」「取得計画」操作で進める。

## 取得計画（`src/server/generators.ts` の `acquisitionPlan`）

- 費用の項目: 取得額、移転費用、エスクロー、法務確認、再構築、ホスティング、マーケティング、維持費。
- **数値の出典**: 売り手の提示額などの資料にある数値だけを使い、「未確認」と明記する。数値を作らない。
- **3シナリオ**（悲観・標準・楽観）: 収益の主張が存在する場合に限り、その10%/30%/60%を「仮定」として示す。主張がなければシナリオは空欄にする。
- 自己申告の売上・トラフィックは `financial_claims.claim_type = reported_by_operator` として保存する。実測値とは混同しない。

## 禁止事項

- 架空の売上・アクセス数を生成しない。
- ログイン制限、CAPTCHA、アクセス制限、レート制限を迂回しない。
- マーケットプレイスの掲載情報を、規約で許可されていない方法で自動取得しない。現状、各マーケットプレイスは `manual_only`。
