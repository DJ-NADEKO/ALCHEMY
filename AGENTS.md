# AGENTS.md — ALCHEMY

## Mission
ALCHEMY v0.2を実装する。V0.2_IMPLEMENTATION.md を必読とする。REQUIREMENTS.md と ARCHITECTURE.md を参照し、矛盾・未確定事項を報告する。既存リポジトリがあれば先に調査し、ユーザーの変更を保持する。

## Scope
Next.js / TypeScript / Tailwind / shadcn/ui / Supabase。既存市場機能と読み取り専用Private APIによる現物資産管理。AI API、実注文、取引所での資金移動は実装・実行しない。架空データはテストまたは明示されたデモ専用。

## v0.1 Implementation order（回帰確認用）
1. 既存構成を確認し、README、環境変数例、lint/typecheck/test/buildを整備。
2. GMO公式API仕様を確認し、対応銘柄・足種・日付指定・エラー形式を記録。型付きDataProviderとモックを実装。
3. Supabase migration、RLS、単一管理者認証、サーバー側クライアントを実装。
4. 市場API、キャッシュ、タイムアウト、リトライ、ローソク足upsertを実装。
5. DashboardとMarket画面を実装。ダークネイビー＋ゴールド、日本語、レスポンシブ。未実装ページは明示する。
6. テストを実行し、セットアップ手順と検証結果をREADMEへ追記。

## Rules
- TypeScript strict。外部入力をランタイム検証。金額・数量はdecimalで扱う。
- APIキー・サービスロール・個人情報をコミット、ログ出力、クライアント公開しない。
- `.env.example` はプレースホルダーのみ。必要な変数は NEXT_PUBLIC_SUPABASE_URL、NEXT_PUBLIC_SUPABASE_ANON_KEY（または現行publishable key）、SUPABASE_SERVICE_ROLE_KEY（サーバー限定）。実環境のキーはユーザーが設定。
- 公開サインアップは無効化する方針。RLSとサーバー側認証をテストする。
- 外部API障害時は古い値を明示し、ゼロや架空値で埋めない。
- 過剰な依存追加・無断デプロイ・破壊的DB変更を避ける。
- 将来の実注文経路は既定で無効。AIから注文APIを直接呼ばない。

## Definition of Done
M01〜M08およびP01〜P10の受入条件を満たし、lint/typecheck/test/buildが成功。実APIで確認した事項とモックのみの事項を区別する。認証やSupabaseの実環境が未設定なら未検証と明記する。

## Final report
変更ファイル、実装済み要件、実行コマンドと結果、未検証事項、起動方法、次の作業を日本語で報告。API仕様や依存関係の推測を事実として扱わない。

## v0.2 追加ルール
- develop/v0.2で作業。既存コード、README、migration、環境変数名を先に調査。既存001を変更しない。
- 実装順序は V0.2_IMPLEMENTATION.md に従う。既存構造を無断で再編しない。
- GMO_API_KEY / GMO_API_SECRET はサーバー限定の追加候補。実キーを要求・生成・表示しない。GMOへの通信は許可されたGETのみ。
- 本番DB適用、push、deploy、実キーでの疎通はユーザー承認なしに行わない。
- 履歴不足や未割当を隠さない。資産残高・損益をログやテストfixtureに転記しない。
- 仕様矛盾や公式APIで取得不能な項目は報告し、推測で補わない。
