# ALCHEMY 技術設計書 v0.2-draft

## 1. 構成
Next.js App Router / TypeScript / Tailwind CSS / shadcn/ui / Lightweight Charts / Supabase PostgreSQL・Auth / Vercel / GitHub。バージョンは実装開始時の安定版を選びlockfileで固定。将来は固定IP VPS上のGo常駐エンジンを追加する。v0.1はWebアプリのみ。

```mermaid
flowchart TD
  G[GMO Public API] --> D[Data Provider]
  D --> A[Next.js server API]
  A --> U[Dashboard / Market]
  A --> DB[(Supabase)]
  DB -. future .-> AI[Analysis Engine]
  AI --> S[Strategy Engine]
  S --> R[Risk Manager]
  R --> E[Execution Adapter]
  E --> P[Paper / Backtest]
  E --> L[Live Go Engine - disabled]
```

## 2. リポジトリ構成案
```text
alchemy/
  apps/web/
    src/app/
    src/components/
    src/lib/market/
    src/lib/supabase/
    src/lib/validation/
  packages/domain/
  supabase/migrations/
  services/trader/    # 将来
  tests/
  docs/
  AGENTS.md
  .env.example
```
単一リポジトリ。初期はnpm workspacesを候補とし、不要なサービスは生成しない。

## 3. GMO接続
公式仕様: https://api.coin.z.com/docs/ 。実装前に現行仕様を確認すること。Public APIのベースURL候補は `https://api.coin.z.com/public`。`/v1/ticker`、`/v1/klines`、`/v1/symbols`、`/v1/status` を候補とする。パラメータ、時間足、日付境界、レスポンス形式は公式仕様に合わせる。外部データはZod等で検証し、内部型に変換。価格・数量はdecimal文字列で扱い、表示時のみ丸める。タイムアウト、上限付き指数バックオフ、429対応、キャッシュとリクエスト集約を実装。v0.1ではポーリングのみ。

## 4. 内部API案
| Method | Path | 用途 |
|---|---|---|
| GET | /api/market/symbols | 現物銘柄一覧 |
| GET | /api/market/tickers | ティッカー一覧 |
| GET | /api/market/candles?symbol=BTC&interval=1day&date=2026 | ローソク足（内部パラメータ例） |
| GET | /api/health | 接続状態（秘密情報なし） |

認証・入力検証・許可銘柄チェックをサーバーで実施。レスポンスは data, fetchedAt, stale, source を共通化。エラーは code, message, retryable を返す。時刻はUTC ISO 8601、画面はJST。

## 5. DB設計
v0.1 migration:
- market_symbols: exchange, symbol, base_asset, quote_asset, enabled, updated_at。PK(exchange,symbol)。
- candles: exchange, symbol, interval, open_time, open, high, low, close, volume, fetched_at, is_closed。PK(exchange,symbol,interval,open_time)。価格・数量はnumeric。未確定足はupsertで更新し、確定足と区別。
- sync_runs: id, provider, started_at, finished_at, status, error_code, row_count。

将来migration（v0.1では作成不要）:
- portfolios, ledger_entries, balances, fills, orders, reservations
- news_items, analysis_runs, score_snapshots, strategy_versions
- experiments, paper_fills, equity_snapshots, risk_events, audit_logs

注文・約定は取引所IDで一意化。資産台帳は追記型で訂正履歴を保持。全ユーザー固有データにuser_idとRLSを適用。市場データは認証済みユーザー読み取り、サーバーのみ書き込み。サービスロールはブラウザに渡さない。

## 6. 将来のドメイン境界
DataProvider -> AnalysisEngine -> StrategyEngine -> RiskManager -> ExecutionAdapter -> Evaluator。
Strategyは注文候補（symbol, side, quantity, limitPrice, reason, strategyVersion）を返すだけ。RiskManagerは許可・拒否と理由を返す。ExecutionAdapterはpaper/backtest/liveを切り替える。LiveはAIから直接呼び出せない。AI入力のニュースは信頼できないデータとして扱い、指示を実行しない。JSONスキーマ検証、根拠URL、分析時刻、モデル・プロンプト版を記録する。

## 7. 実注文の安全設計（将来）
注文意図を永続化してから送信。タイムアウト時は結果不明として照会し、盲目的に再送しない。取引所の注文識別子仕様を確認する。単一執行リーダー、資金予約、部分約定、再起動時照合、停止状態の永続化を実装。固定IP制限、最小権限、秘密鍵ローテーション。CORE保護数量を下回る売却は禁止。実資金有効化は明示承認を必要とする。

## 8. テスト
単体: decimal、API変換、欠損、時刻、重複。結合: モックAPI、429、5xx、DB upsert、RLS。E2E: ログイン、銘柄切替、チャート、更新失敗、モバイル。CIでlint/typecheck/test/build。実取引はCIで禁止。

## 9. 制約
Vercelの常駐処理・cron・実行時間、Supabase容量、GMOレート制限は未確認。v0.1は画面閲覧時取得を基本とし、24時間収集は保証しない。実際のAPI疎通は開発時に確認する。

## 10. v0.2 追加設計
既存の実装構成を優先し、モノレポ化は行わない。既存001 migrationは変更せず002以降を追加。詳細は V0.2_IMPLEMENTATION.md。

- PrivatePortfolioProvider は server-only / Node runtime。固定ホスト・GET許可リスト、署名生成、レスポンス検証を担当。市場Providerとは分離。
- PortfolioService は管理者確認後に同期、台帳照合、評価計算を実施。ブラウザから取引所へ直接接続しない。
- GET /api/portfolio/{summary,balances,executions,snapshots,cash-flows} は認証済みの本人の保存データを参照する。POST sync は許可されたGMO GETと内部DB保存、POST allocations/imports は内部DB更新を行う。全て no-store。POST は Origin を照合。
- equity_snapshots は取得単位の残高全体・利用可能数量・評価単価・部分合計を一括保存する。最新の1行が現在残高。取引所はGMOに固定。
- portfolio_events は約定・資金流入出・CSV開始原価を保持する。本人・出典・種別・識別子で一意。日本円の入出金に取引所IDがない場合の識別方法は docs/portfolio.md に記載。
- ledger_entries は資産別CORE/LAB数量を追記する。最新割当との楽観ロックと同期とのDB排他を併用。portfolio_import_audit はCSVの変更前後と根拠を追記する。
- portfolio_sync_runs: user_id, id, started_at, finished_at, status, coverage, error_code。同期の排他・期限付きロックをDBで管理。
- 全テーブルRLS、管理者かつ本人のみSELECT、書込みはサーバー限定。RPCの公開権限を明示的に剥奪。service role利用前に管理者確認。
- numeric/decimal文字列、UTC保存/JST表示。Privateデータの共有キャッシュ禁止。同期の途中失敗で既存残高を消さない。
