# Portfolio v0.2 の仕様差分
2026-12-03、[GMOコイン暗号資産API公式仕様](https://api.coin.z.com/docs/)の各GETサンプルと応答表を確認。ベースは https://api.coin.z.com/private 。timestamp + GET + /v1/... をHMAC-SHA256で署名し、queryと/privateは署名対象から除く。API-KEY、API-TIMESTAMP、API-SIGNを送る。成功はstatus=0、エラーはHTTPまたは非ゼロstatusとmessages。
- /v1/account/assets のamountが総残高、availableはその内数。conversionRateは販売所価格の場合があるため評価には使用しない。
- /v1/latestExecutions は現物銘柄ごとに直近1日、pageは1始まり、count最大100。/v1/executions は既知のexecutionIdを最大10件照会できる。symbolが現物形式でもpositionId付きは除外する。手数料には負値がある。通貨が明示されない非ゼロ手数料は原価未確定として扱う。
- /v1/account/fiatDeposit/history、fiatWithdrawal/history、deposit/history、withdrawal/history はUTCのfromTimestamp/toTimestampを指定し最大30分。暗号資産はsymbolも必須。fiatの応答にexternal_idはない。種別・日時・通貨・金額・手数料・暗号資産の場合はtxHashをハッシュ化し、同一応答内で完全一致した明細には出現順の番号を付ける。取引所IDとは区別する。履歴保持期間が明示されない照会に全期間取得済みの保証は付けない。
- APIキーは機能別権限。管理者が会員ページで読み取り専用を確認できた機能だけを明示的に有効にする。出金・送付・注文等の実行権限が必要なら当該機能を無効にしCSVで補完する。IP制限の解除は不要。CIは模擬応答のみ。
- 単一GMO口座を扱うためuser_idごとに取引所はGMO固定。残高は同期時点の完全なスナップショットとして保存する。各明細のdecimalはJSON内でも文字列のまま保持。
