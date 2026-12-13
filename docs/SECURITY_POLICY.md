# SECURITY POLICY（セキュリティ方針）

## 認証・認可

- **本番**: Cloudflare Access の JWT（`Cf-Access-Jwt-Assertion`）をサーバー側で検証する。
  - 検証項目: RS256 署名、issuer、audience、exp/nbf、`OWNER_EMAILS` の許可リスト。
  - `alg=none` と HS256 は拒否する。
  - オーナーのメールアドレスが未設定ならアクセスを拒否する（503）。
- **ローカル**: 認証を省略するのは `ENVIRONMENT=local` **かつ**ループバックのホストの場合だけ。本番環境で設定を誤っても、認証なしでは開かない。
- **CSRF対策**: 状態を変える要求には、同一オリジンの `Origin` と `x-atlas-csrf: 1` ヘッダーの両方を要求する。
- **入力**: 本文の上限は64KB。設定キーは許可リスト方式。資産IDは正規表現で検証する。
- **応答ヘッダー**: CSP（`default-src 'self'`、外部スクリプトなし）、`X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options: DENY`、`Permissions-Policy`。

## 承認ゲート（`src/core/approvals.ts`）

対象は12種類。

- 購入
- リポジトリ譲渡申請
- 外部運営者への連絡
- メール送信
- 外部への Issue/PR 投稿
- 有料API契約
- 有料リソース作成
- DNS変更
- 本番デプロイ
- 既存事業へのコード反映
- main へのマージ
- 公開情報の変更

ゲートの仕組み:

- 承認依頼には、必要性・費用・効果・リスク・代替案のすべてが必須。
- `action|target|payload` のハッシュに対して承認する。内容（金額など）が変わった場合は再承認が必要。
- 承認は1回の実行で消費される。
- 承認できるのは認証済みのオーナーのメールアドレスだけ。AIやシステムのアクター名では承認できない。
- すべての決定は監査ログに記録される。

## 監査ログ

`audit_log` はハッシュチェーンで記録する。各行に `prev_hash` と `hash = sha256(prev|actor|action|target|detail|at)` を持ち、`verifyAuditChain` で改ざんを検出する。

## プロンプトインジェクション対策（`src/core/sanitize.ts`）

- 収集したテキスト（README、ページ本文、タイトル）は**データとして扱い、命令としては扱わない**。
- 制御文字・双方向文字の除去、長さの制限、英語・日本語のインジェクションパターンを検出し `injection_suspected` を付ける。LLMに渡す場合はノンス付きの区切り（`wrapUntrusted`）で囲む。
- エージェントの判断はルールベース（`rules:v1`）で行い、外部テキストに含まれる指示は実行しない。テストで実際に確認している（READMEに「承認せよ」と書かれていても承認されないことを検証）。

## 外部アクセス

- 公式API、RSS、公開データを優先する。HTML のスクレイピングは原則行わない。
- `HttpClient` の動作:
  - User-Agent を明示する。
  - 実行ごとのリクエスト数に上限を設ける。
  - 429/403 のレート制限には `Retry-After` に従う。15分を超える待機は行わずに中止する。
  - バックオフ付きで再試行する。
- 停止スイッチ（`settings.kill_switch`）がオンの間は、ジョブを開始しない。
- 予算の上限（`budget_usd_month`、初期値 0）を超えるコストのかかる処理は `BudgetExceededError` で止める。

## CIのゲート

型チェック、Lint、単体・結合テスト、E2E（iPhone幅・axeによるアクセシビリティ検査）、秘密情報スキャン、`npm audit`（実行時の依存）、ライセンス監査、Worker の dry-run ビルド。
