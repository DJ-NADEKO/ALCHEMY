# Single Runtime First — 設計・導入・復旧

## 現状と要件の補正

基準は 8b3af986f932419c7d8d5edcf91b97aa7b950113。schedule-market が
collect-market を逐次起動し、GMO公開GETの結果をEd25519署名付きHTTPSで
Vercel経由のSupabaseへ送る。直接接続も既存互換用に残る。
SQLiteの sandbox_progress、sandbox_account、sandbox_fill がそれぞれ処理位置、
仮想現金と保有量、約定履歴。戦略状態はこの3表と同じ版のコードから再現する。
実現損益の独立カラムはなく、現行の全額売買に合わせて約定と手数料から再計算する。
既存の .worker.json はVM固有のローカル観測記録。Museの既存systemd設定と
日次バックアップはリポジトリ外であり、内容・復旧実績は別途確認する。
報告された513件・稼働率上限3.2%はオーナー提供の過去情報。初期値には使わない。

ハートビート途絶は観測不能。独立したVMの停止時間は受信側から確定できない。
本版の観測率は初回受信以降の経過時間を分母に、連続する受信間隔を各回の
設定周期まで計上する。正常停止から次の起動までは加算しない。実稼働率や
リアルタイム比率とは別の指標。受信時刻と最終サンプルをDBに1件ずつ保持する。
最終収集成功が未確認の場合は空欄相当とする。バックアップ表示は本ツールによる
直近結果のみ。SQLite検査はquick_checkであり業務上の残高保証とは区別する。

## 構成とセキュリティ

RUNTIME_IDは1台につき1個、WORKER_KEY_IDと同じ値を使う。
旧版の市場登録経路は維持し、POST /api/worker/runtime も同じ署名規格で
別のパスに署名する。Runtime用の本文上限は4096バイト。007は006のnonce表を使う。
管理者画面 /runtime は既存の管理者認証で保護し、再読込時点を表示する。
GET /api/operations/runtime は監視専用の独立したBearer秘密を使用。
RUNTIME_MONITOR_KEYには32バイト以上の乱数を16進表記で登録し、監視者だけに
安全な経路で渡す。読み取りは全体で毎分60件まで。認証失敗はDBに送らず、
アクセス日時とステータスをログに残す。外部から自宅VMへの着信は不要。
Vercelの保護を維持し、監視者からの到達性は隔離環境で試験する。

DBのruntime_controlはservice_role専用。非公開2表はRLS有効、直接アクセス禁止。
自宅Ubuntuだけが正本台帳を持つ。署名付きHeartbeatは30〜600秒、既定60秒。
クラウドへのLease要求は廃止。systemdはflockでサービスの同時起動を拒否し、
Node側は台帳の隣の専用SQLiteロックファイルでスケジューラーと書込プロセスを
それぞれ排他する。これらはOSのロックであり、時計の進行・リース更新に依存しない。
プロセス終了で解放される。ファイルが残っても削除しない。異常終了後の新しい
収集はSQLiteの最終コミットから再開する。監視送信だけの失敗は処理を停止しない。
市場保存経路の障害時は未保存の区間を次回に回す。履歴取得不能な範囲は停止する。

同一ホストの同一絶対パスとローカルファイルシステムだけを使う。別名、リンク、
共有ディスク、VM複製、古いスナップショットの起動、旧ワーカーとの併用は禁止。
Runtime IDのない台帳起動を拒否する。公開鍵失効で旧VMのクラウド登録を拒否しても、
旧台帳へのローカル書込を物理的には防げない。旧VMの電源断・復旧経路停止を確認
できなければ移行禁止。自動引継ぎは行わない。

## Linuxセットアップ

以下は承認後、最初に隔離したUbuntuで実施する。稼働中のMuseでは実行しない。

1. /opt/alchemy に対象版を展開し、所有者を配布担当者に限定する。
   /usr/bin/node の24系、npm、systemd、時刻同期、永続ディスクを用意する。
   リポジトリ直下で配布担当者として npm ci --omit=dev を実行する。
2. sudo sh ops/setup-runtime.sh を2回実行し、既存設定が保持されること、
   systemctl is-active alchemy-runtime が起動していないことを確認する。
   異なる既存ユニットは上書きせず停止する。設定は /etc/alchemy/runtime.env、
   台帳は /var/lib/alchemy、秘密鍵は /etc/alchemy/keys 配下とする。
3. 本番登録承認後、専用ユーザーで
   `sudo -u alchemy /usr/bin/node scripts/worker-key.mjs generate home-ubuntu-01 /etc/alchemy/keys/runtime.pem`
   を実行。鍵は0600、ディレクトリは0700。公開鍵と指紋のみを照合し、
   WORKER_PUBLIC_KEYSへ追加する。旧秘密鍵の移設は禁止。
4. root専用環境ファイルにRUNTIME_IDとWORKER_KEY_IDを同一IDで設定。
   ALCHEMY_WORKER_API_URLは既存のHTTPS市場登録URL、RUNTIME_COMMITはgit rev-parse HEAD。
   サービスロールキーは配置しない。旧VMの状態ファイルも移さない。
5. 隔離DBで006までの適用を確認し007を適用する。本番DB・Vercel反映には別途承認。
   007は監視用の新しい定義を空の隔離DBで確認する。旧試験用007の上に重ねない。
6. 承認後にのみ systemctl start alchemy-runtime を実行する。status、stop、restartも
   同じサービス名を指定。自動起動は別途 systemctl enable alchemy-runtime。
   journalctl -u alchemy-runtime -n 100 で監視する。journaldの保存期間はホスト方針に従う。
   異常終了は20秒後に再起動、正常停止は子の完了を最大300秒待機する。

## 移行・バックアップ・切戻し

72時間試験の終了、試験結果の保存、オーナー承認を確認する。旧VMを正常停止し、
再起動抑止と残存プロセスなしを確認。旧版にツールがない場合は承認済みの
別チェックアウトから同じ台帳を参照する。実行ユーザーで以下を行う。

```sh
umask 077
export SANDBOX_DB_PATH=/var/lib/alchemy/sandbox.sqlite
node scripts/ledger.mjs backup /var/lib/alchemy/backups
node scripts/ledger.mjs restore /path/to/snapshot.sqlite /path/to/verified.sqlite
node scripts/ledger.mjs compare "$SANDBOX_DB_PATH" /path/to/verified.sqlite
```

SQLiteオンラインバックアップを使用し、世代数はRUNTIME_BACKUP_KEEPで既定14。
専用ディレクトリを台帳ごとに分ける。世代削除対象は本ツールの命名規則に
該当するペア。日次実行は運用先の既存手順と調整する。外部保存の単位は
snapshot.sqliteと同名の.sqlite.jsonのみ。信頼できる別経路でSHA-256を照合する。
マニフェスト単独では改ざん耐性はない。移送は承認後の管理経路だけを使う。
移行先でrestoreを新しいパスに実行。既存ファイル上書きは禁止。
全行ハッシュ、件数、約定から再計算した実現損益のハッシュ、integrity_checkを照合し、
コミット・戦略設定・対象銘柄・収集周期を別途確認する。鍵、環境ファイルは送らない。
失敗や中断で残った復元先は隔離し、別の空パスでやり直す。

旧VM停止を確認し、すべての旧実行経路を遮断し、署名キーと書込先IDを
承認した新VMへ切替。新VMで台帳パスを検証後、起動承認を受ける。
復旧後はチェックポイントの単調増加、約定の重複、Heartbeat、バックアップ結果を確認。
切戻しは新VMの停止・自動起動解除が先。書込み前なら旧台帳を利用できる。
進捗がある場合は新VMで最終バックアップを作り、旧VMの新規パスへ逆移行して
照合する。差異があれば両方停止。旧VM固有の鍵と書込許可を復元してから再開。
DB障害時は書込み禁止を維持する。007撤去前に依存サービスを停止し、006の
市場登録用nonce表は保持する。

## 状態判定と障害対応

- OFFLINE は正常停止の受信。UNKNOWN は記録なし、DB異常、受信から3周期超。
- DEGRADED は2周期超、SQLite検査異常、収集成功から15分超、
  充足率不足、処理停止、65分超の遅延、バックアップ失敗など。その他はONLINE。
- UNKNOWN時はVM停止を推定せず、時刻同期、ネットワーク、署名、DBの順に調査。
  複数VMを起動して解消しない。409はnonce再送を確認する。
- 観測率はローリング24時間ではなく初回受信からの累計。実資金取引は無効。

## 試験記録

Phase 2の分散排他 Gate B は FAIL のまま。2026-12-16のオーナー提供報告で、
122秒のVM休止中に別所有者へ切り替わり、復帰時に旧台帳のコミットが成立した。
ゲスト時計の経過は約155ms。旧版の検証用SQLをtests/fixtures/phase2-runtime.sqlに保持。
原本はオーナー保管。変更・再配布しない。SHA-256は以下。

- Astra-Phase2.md  A078D5B6BB18E502E1EB8984353E2A5377BD8916DC17F1250111E7EE3D806476
- Astra-Phase2.zip  A676091A1E514DA233D3D30E7D56857B883A30D4DF71127E11961F689AB08795

単一VM版は独立した評価対象。ローカルで競合起動拒否・強制終了後の再取得、
IDなし拒否、監視RPCの保存と読み取り、nonce拒否、バックアップ逆移行を試験。
Ubuntuでの残試験はdocs/home-pc-handoff.mdを参照。

## Phase 2 切替判定

観測終了と別途承認後、Museの自動復旧タスク、タイマー、外部監視の再起動処理を
停止し、担当者と停止記録を確認する。旧ユニットを disable --now し、
is-enabled と is-active、残存プロセスを確認する。旧IDの書込許可を解除し、
WORKER_PUBLIC_KEYS から旧公開鍵を失効させる。旧デプロイへの経路も閉じ、
旧署名の拒否とプロセス停止を確認する。新VMは独立鍵と新IDでのみ認証し、
移行照合が成功した後に唯一の書込先として許可する。両方の自動起動を同時に有効にしない。
切戻し時は新VMの復旧タスク・自動起動・鍵・書込許可を同様に停止し、
新規約定があれば逆移行と全件比較を先に行う。オーナーの旧Runtime再承認後に
旧VM内の鍵の指紋を再確認し、再登録する。漏えい・紛失時は旧IDを再使用せず
VM内で新規発行する。旧版はLease非対応なので、新VM停止を確認できなければ再開しない。
