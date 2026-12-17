import { admin } from "../../../lib/session";
import { readRuntime } from "../../../lib/runtime-server";
import { status, type Health } from "../../../lib/runtime";
const date = (t: string | number | undefined | null) =>
  t
    ? new Date(t).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })
    : "未確認";
export default async function Monitor() {
  if (!(await admin())) return null;
  const { rows, now } = await readRuntime();
  return (
    <>
      <h1>稼働状況</h1>
      <p>表示時点 {date(now)} JST ・ SANDBOX ・ 実資金取引 無効</p>
      {!Array.isArray(rows) || !rows.length ? (
        <p>UNKNOWN ・ 観測データを取得できません</p>
      ) : (
        rows.map((row: Health) => {
          const s = row.sample;
          const seconds = (now - Date.parse(row.firstSeen)) / 1000;
          return (
            <section className="panel" key={row.id}>
              <h2>
                {row.id}　{status(row, now)}
              </h2>
              <p>
                最終受信 {date(row.received)} ／ 起動から最終受信まで{" "}
                {Math.max(
                  0,
                  Math.floor((Date.parse(row.received) - s.started) / 60000),
                )}{" "}
                分
              </p>
              <p>
                観測率{" "}
                {seconds > 0
                  ? ((100 * row.observed) / seconds).toFixed(1) + "%"
                  : "集計中"}{" "}
                ／ 収集成功 {date(s.lastSuccess)}
              </p>
              <p>
                SQLite検査{" "}
                {s.integrity === null
                  ? "未確認"
                  : s.integrity
                    ? "正常"
                    : "異常"}{" "}
                ／ 仮想約定 {s.fills ?? "未確認"} 件
              </p>
              {s.assets.map((a) => (
                <p key={a.symbol}>
                  {a.symbol}　処理位置 {date(a.last)} ／ 遅延{" "}
                  {a.last
                    ? Math.floor((now - a.last) / 60000) + "分"
                    : "未確認"}{" "}
                  ／ 充足率{" "}
                  {a.coverage === null
                    ? "未確認"
                    : (100 * a.coverage).toFixed(1) + "%"}{" "}
                  {a.blocked ? "停止中" : ""}
                </p>
              ))}
              <p>
                バックアップ{" "}
                {s.backup
                  ? (s.backup.ok ? "成功 " : "失敗 ") + date(s.backup.at)
                  : "未確認"}
              </p>
              <p>
                v{s.version} ・ {s.commit ?? "コミット未確認"}
              </p>
            </section>
          );
        })
      )}
    </>
  );
}
