# ALCHEMY v0.1

日本円建て現物市場を観察する個人研究用Webアプリ。Dashboardで価格と取引所状態を確認し、Marketで銘柄・時間足を切り替えてローソク足を表示します。

## 初回セットアップ

1. Node.js 24 と npm を用意し、このREADMEのあるディレクトリで `npm ci` を実行します。
2. 自分の Supabase プロジェクトでメール・パスワード認証を有効にし、Auth の「Allow new users to sign up」を無効にします。管理画面から管理者ユーザーを作成し、メールを確認済みにして UUID を控えます。
3. SQL Editor で [001_market.sql](supabase/migrations/001_market.sql) 全体を新規プロジェクトに一度適用します。続いて、次の SQL の UUID を管理者の値に置き換えて実行します。

```sql
insert into alchemy_private.admin (user_id)
values ('管理者のUUID'::uuid);
```

4. PowerShell で `Copy-Item .env.example .env.local` を実行します。SupabaseのプロジェクトURL、公開用キー、サーバー専用サービスロールキー、上と同じ管理者UUIDを設定します。サービスロールキーはサーバー環境だけに設定してください。GMOコイン側のキーは不要です。
5. `npm run dev` を実行し、[管理者ログイン](http://localhost:3000/login) を開きます。本番モードをローカルで試す場合は `npm run build` の後に `npm start` を実行します。
6. ログイン後に「銘柄詳細」を開き、銘柄・時間足の切替と手動更新を行います。SQL Editor で下記を実行すると保存結果と取得時刻を確認できます。

```sql
select symbol, interval, open_time, close, is_closed, fetched_at
from public.candles order by fetched_at desc, open_time desc limit 10;
```

## 実装計画と構成

1. 設計文書3点を基準に単一のNext.js App Routerアプリ、strict TypeScript、検証コマンドを整備。
2. GMO公式仕様を確認し、`lib/domain.ts` に読み取り専用 DataProvider と内部型を定義。`lib/gmo.ts` が外部通信と応答の検証を担当。
3. Supabase AuthとDBの単一管理者登録を照合。認証済み管理者に市場テーブルの読み取りを許可し、書き込みはサーバーのサービスロールに限定。
4. `lib/market-service.ts` が取得を調整し、`lib/cache.ts` が同一リクエストの集約と古い値の保持を担当。`lib/store.ts` は保存専用。ローソク足と同期成功履歴を1トランザクションで保存し、遅れて到着した古いスナップショットによる上書きを防止。
5. Tailwind CSS、shadcn/ui Card、Lightweight Chartsで日本語DashboardとMarketを実装。30秒間隔で表示中に更新し、手動更新にも対応。
6. 実API疎通、単体・DB結合テスト、本番ビルド、ブラウザE2Eを検証。

将来の分析処理は DataProvider の内部型または保存済みの時系列を入力にできます。AI、Strategy、Risk Manager、Execution Adapterは将来の独立モジュールです。v0.1が接続する取引所機能はPublic APIの参照のみです。

## GMO Public API

実装時の仕様は[GMO公式ドキュメント](https://api.coin.z.com/docs/)を参照。ベースは `https://api.coin.z.com/public/v1/`。

| 用途 | GET | 実装上の扱い |
|---|---|---|
| 銘柄 | symbols | 現物候補 BTC / ETH / SOL / XRP と返却銘柄の積集合。レバレッジ用の _JPY を除外 |
| 最新価格 | ticker | 引数なしで一括取得。last と timestamp を使用 |
| 取引所状態 | status | OPEN、PREOPEN、MAINTENANCE |
| 四本値・出来高 | klines | symbol、interval、date が必須。openTime はミリ秒文字列 |

1・5・10・15・30分足と1時間足は日付を YYYYMMDD で指定。2021年4月15日以降、日本時間6時に日付が切り替わります。4・8・12時間足、日・週・月足は YYYY で指定し、取得可能な期間は銘柄の取扱開始時期によります。価格・数量はdecimal文字列、DBはnumeric。チャート描画時のみ数値に変換します。

ティッカーの公式応答に24時間変動率はありません。表示値は最新価格と「24時間前の時刻を含む1分足の始値」の比較で、最大1分弱の基準時刻差があります。比較足の欠損・取得失敗・基準値ゼロは「未取得」。画面時刻はJSTです。

成功応答は status が 0。HTTPエラー、本文の非ゼロstatus、messagesを含むエラー応答、想定外のJSONを失敗として扱います。通信タイムアウトは1試行4.5秒、通信失敗・429・5xxの再試行は最大2回。キャッシュはプロセス単位で、再起動や別インスタンスをまたいだ古い値の復元は対象外です。画面は更新失敗時に直前の成功時刻と値を保持します。

## 検証

```sh
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run e2e
```

E2Eはテスト用Authサーバーを127.0.0.1に起動し、市場APIをブラウザ側でモックします。実キーを設定していないテスト用チェックアウトでビルドしてください。導入済みChromeを使う場合はPowerShellで `$env:PW_CHANNEL='chrome'`、プロキシ環境では `$env:NO_PROXY='127.0.0.1,localhost'` を設定します。

| 確認範囲 | 2026年12月2日の結果 |
|---|---|
| 実GMO公開API | 取引所OPEN、対象4現物の銘柄・ティッカー、BTCの2025年の日足365本を実装クライアントで取得 |
| 静的検証・ビルド | ESLint、TypeScript、Next.js production build 成功 |
| 単体・DB結合 | 7件成功。日付境界、decimal、リトライ、不正応答、同時取得、古い値、PGlite上のRLSと重複更新を検証 |
| Chrome E2E | 2件成功。未認証の2画面・4 API拒否、模擬ログイン、390px幅の銘柄・足切替、チャート描画、更新失敗時の価格保持 |
| 実Supabase | 実キー未設定。ホスト環境でのログイン、トークン更新、実DBへの保存・RLSはセットアップ後の確認事項 |

公開サインアップの無効化はSupabaseプロジェクト側の設定です。常時収集、実残高、損益、AI分析、発注、資金移動は将来範囲。VercelへのデプロイとGitHubへのpushは行っていません。

