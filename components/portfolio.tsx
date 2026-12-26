"use client";
import { useCallback, useEffect, useState } from "react";
import type { Entry } from "../lib/portfolio/model";
import type { Summary } from "../lib/portfolio/state";
import type { Query, Unit } from "../lib/portfolio/provider";
import { Button } from "./ui/button";
const units: Record<Unit, string> = {
  balances: "資産残高",
  fills: "最新約定",
  lookup: "約定ID照会",
  fiatIn: "日本円入金",
  fiatOut: "日本円出金",
  cryptoIn: "暗号資産預入",
  cryptoOut: "暗号資産送付履歴",
};
const labels: Record<string, string> = {
  BUY: "買付",
  SELL: "売却",
  OPENING: "開始残高",
  VERIFY: "照合済み",
  DEPOSIT: "入金・預入",
  WITHDRAWAL: "出金・送付",
  running: "同期中",
  failed: "失敗",
  expired: "期限切れ",
  success: "成功",
  new: "新規",
  same: "登録済み",
  hold: "重複候補・保留",
  invalid: "入力不正",
  correct: "訂正",
};
const errors: Record<string, string> = {
  STORAGE: "保存先を確認してください",
  EXCHANGE_AUTH: "取引所の参照権限を確認してください",
  BUSY: "別の同期が進行中です",
  CONFLICT: "内容が変わりました。再確認してください",
  STALE_BALANCE: "残高が古いため、残高を同期してから割当をやり直してください",
  OVERALLOCATED: "割当が残高を超えています",
  DISABLED: "参照権限が未設定です",
  INPUT: "入力を確認してください",
  CSV: "CSVの形式を確認してください",
  ORIGIN: "送信元を確認できません",
  FORBIDDEN: "管理者権限が必要です",
  UNAUTHORIZED: "再ログインしてください",
};
const time = (s: string) =>
  new Date(s).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour12: false,
  });
const yen = (v: string | null | undefined) => (v == null ? "不明" : v + " 円");
type Preview = {
  token: string;
  items: {
    line: number;
    status: string;
    entry?: Entry;
    prior?: Entry;
  }[];
};
async function api(path: string, body?: unknown) {
  const response = await fetch("/api/portfolio/" + path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    ...(body
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const value = await response.json();
  if (!response.ok)
    throw Error(errors[value.code] ?? "取得・保存に失敗しました");
  return value;
}
export function Portfolio() {
  const [s, set] = useState<Summary>(),
    [msg, message] = useState(""),
    [busy, working] = useState(false);
  const [unit, choose] = useState<Unit>("balances"),
    [symbol, setSymbol] = useState("BTC"),
    [from, start] = useState(""),
    [ids, setIds] = useState("");
  const [csv, setCsv] = useState(""),
    [mapping, setMapping] = useState(""),
    [reason, setReason] = useState(""),
    [preview, setPreview] = useState<Preview>();
  const refresh = useCallback(async () => set(await api("summary")), []);
  useEffect(() => {
    let active = true;
    void api("summary").then(
      (value) => {
        if (active) set(value);
      },
      (error) => {
        if (active) message(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  async function action(task: () => Promise<void>) {
    working(true);
    message("");
    try {
      await task();
    } catch (e) {
      message(e instanceof Error ? e.message : "処理に失敗しました");
    } finally {
      working(false);
    }
  }
  const sync = (q: Partial<Query>) =>
    action(async () => {
      try {
        await api("sync", q);
      } finally {
        await refresh();
      }
    });
  const snap = s?.snapshots[0],
    last = s?.runs[0],
    stale = last?.status === "failed" || last?.status === "expired";
  return (
    <>
      <h1>資産管理</h1>
      <div className="toolbar">
        <span>
          {s
            ? s.connected
              ? "参照API設定済み"
              : "未接続 · GMO参照キーまたは参照権限が未設定です"
            : "資産情報を取得中"}
        </span>
        <Button disabled={busy} onClick={() => action(refresh)}>
          表示を更新
        </Button>
      </div>
      {msg && <p role="alert">{msg}</p>}
      {s && (
        <>
          <section className="panel">
            <h2>総評価額</h2>
            <b>{snap ? yen(snap.valuation.total) : "未取得"}</b>
            {snap && (
              <>
                <p>
                  {snap.valuation.total === null
                    ? "部分評価 · 価格のある資産のみ "
                    : "評価済み資産合計 "}
                  {yen(snap.valuation.known)}
                </p>
                <small>
                  最終成功 {time(snap.captured_at)} JST · 照合用UTC{" "}
                  {new Date(snap.captured_at).toISOString()}
                </small>
              </>
            )}
            {s.comparison && (
              <p>
                前日同時刻付近からの評価額差（入出金込み）{" "}
                {yen(s.comparison.delta)} · 比較元 {time(s.comparison.at)} JST
              </p>
            )}
            {stale && (
              <p role="alert">
                直近の同期が失敗または期限切れです。
                {snap
                  ? "最終成功時の値を表示しています。"
                  : "残高の取得に一度も成功していません。"}
              </p>
            )}
          </section>
          <section className="panel">
            <h2>手動同期</h2>
            <div className="filters">
              <label>
                対象
                <select
                  value={unit}
                  onChange={(e) => choose(e.target.value as Unit)}
                >
                  {Object.entries(units).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {(unit === "fills" || unit.startsWith("crypto")) && (
                <label>
                  現物銘柄
                  <input
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  />
                </label>
              )}
              {unit === "lookup" && (
                <label>
                  約定ID（カンマ区切り）
                  <input value={ids} onChange={(e) => setIds(e.target.value)} />
                </label>
              )}
              {(unit.startsWith("crypto") || unit.startsWith("fiat")) && (
                <label>
                  取得開始（UTC）
                  <input
                    type="datetime-local"
                    value={from}
                    onChange={(e) => start(e.target.value)}
                  />
                </label>
              )}
              <Button
                disabled={busy || !s.scopes.includes(unit) || !s.connected}
                onClick={() =>
                  sync({
                    unit,
                    symbol,
                    ...(ids ? { ids } : {}),
                    ...(from
                      ? { from: new Date(from + "Z").toISOString() }
                      : {}),
                  })
                }
              >
                同期する
              </Button>
            </div>
            {s.runs.slice(0, 10).map((r) => (
              <div key={r.started_at}>
                <small>
                  {time(r.started_at)} · {units[r.request.unit]} ·{" "}
                  {labels[r.status]} · {r.coverage?.range ?? "取得範囲未確定"}{" "}
                  {r.error_code && <span>（{r.error_code}）</span>}
                  {r.coverage?.excluded
                    ? "現物判定不可 " + r.coverage.excluded + "件除外"
                    : ""}
                </small>
                {r.coverage?.next && (
                  <Button
                    disabled={busy}
                    onClick={() => sync(r.coverage!.next!)}
                  >
                    続きから取得
                  </Button>
                )}
                {r.status === "failed" && (
                  <Button disabled={busy} onClick={() => sync(r.request)}>
                    再試行
                  </Button>
                )}
              </div>
            ))}
          </section>
          <h2>残高・区分別割当</h2>
          {!s.balances.length && <p>残高は未取得です。</p>}
          {s.orphans.map((a) => (
            <p role="alert" key={a.asset}>
              {a.asset} の割当が残っています。現在の残高明細に含まれていません。{" "}
              <Button
                disabled={busy}
                onClick={() =>
                  action(async () => {
                    await api("allocations", {
                      asset: a.asset,
                      core: "0",
                      lab: "0",
                      snapshotAt: snap?.captured_at,
                      previousCore: a.core,
                      previousLab: a.lab,
                    });
                    await refresh();
                  })
                }
              >
                内部割当をゼロに戻す
              </Button>
            </p>
          ))}
          <div className="cards">
            {s.balances.map((b) => (
              <article className="panel" key={b.asset}>
                <h3>{b.asset}</h3>
                <b>{yen(b.value)}</b>
                <p>資産配分 {b.share === null ? "不明" : b.share + "%"}</p>
                <p>
                  総数量 {b.total} ／ 利用可能 {b.available}
                </p>
                <p>未割当 {b.unassigned}</p>
                {["JPY", "BTC", "ETH"].includes(b.asset) &&
                  !s.allocations.some((row) => row.asset === b.asset) && (
                    <p>
                      割当記録なし。CORE・LABの初期表示はどちらも0です。
                      {/^0+(\.0+)?$/.test(b.total) &&
                        "残高がゼロでも、対象銘柄のLAB検証には割当の保存が必要です。"}
                    </p>
                  )}
                {b.unassigned.startsWith("-") && (
                  <p role="alert">残高不足 · 割当を見直してください</p>
                )}
                <details>
                  <summary>
                    CORE {b.core} ／ LAB {b.lab}
                  </summary>
                  <form
                    key={b.core + "/" + b.lab}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      void action(async () => {
                        await api("allocations", {
                          asset: b.asset,
                          core: f.get("core"),
                          lab: f.get("lab"),
                          snapshotAt: snap?.captured_at,
                          previousCore: b.core,
                          previousLab: b.lab,
                        });
                        await refresh();
                      });
                    }}
                  >
                    <label>
                      CORE数量
                      <input required name="core" defaultValue={b.core} />
                    </label>
                    <label>
                      LAB数量
                      <input required name="lab" defaultValue={b.lab} />
                    </label>
                    <Button disabled={busy}>内部割当を保存</Button>
                  </form>
                </details>
                {b.asset !== "JPY" && (
                  <>
                    <p>残存原価 {yen(b.book?.cost)}</p>
                    <p>
                      評価損益 {yen(b.book?.unrealized)} ／ 実現損益{" "}
                      {yen(b.book?.realized)}
                    </p>
                    <small>
                      {b.book
                        ? time(b.book.since) + " からの研究用集計"
                        : "開始原価と全期間の照合記録（VERIFY）が必要です"}
                    </small>
                  </>
                )}
              </article>
            ))}
          </div>
          <section className="panel">
            <h2>資産推移</h2>
            <p>同期時の実測評価額（入出金を含む）</p>
            {!snap && <small>スナップショット未取得</small>}
            {s.snapshots.map((p) => (
              <p key={p.captured_at}>
                {time(p.captured_at)} JST　{yen(p.valuation.total)}
                {p.valuation.total === null &&
                  "（既知分 " + yen(p.valuation.known) + "）"}
              </p>
            ))}
          </section>
          {["約定・原価履歴", "資金流入出"].map((title, i) => (
            <section className="panel" key={title}>
              <h2>{title}</h2>
              <small>同期・CSVで取得した範囲のみ</small>
              {s.events
                .filter(
                  (e) =>
                    Number(
                      ["DEPOSIT", "WITHDRAWAL"].includes(e.payload.kind),
                    ) === i,
                )
                .map(({ source, payload: e }) => (
                  <p key={source + e.id + e.kind}>
                    {time(e.at)}　{labels[e.kind]}　{e.quantity} {e.asset}　
                    {e.price !== null && "単価 " + e.price + " 円　"}手数料{" "}
                    {e.fee} {e.feeAsset ?? "（単位未確認）"} · {source}
                  </p>
                ))}
            </section>
          ))}
          <section className="panel">
            <h2>CSV補完</h2>
            <p>
              列名は
              id,kind,asset,at,quantity,price,fee,feeAsset,note。日時はタイムゾーン付きです。
            </p>
            <label>
              CSVファイル
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file)
                    void action(async () => {
                      if (file.size > 200000)
                        throw Error("200KB以下のCSVを選択してください");
                      setCsv(await file.text());
                      setPreview(undefined);
                    });
                }}
              />
            </label>
            <label>
              CSV本文
              <textarea
                value={csv}
                onChange={(e) => {
                  setCsv(e.target.value);
                  setPreview(undefined);
                }}
              />
            </label>
            <label>
              列名の対応（任意のJSON。例 {'{ "asset": "銘柄" }'}）
              <input
                value={mapping}
                onChange={(e) => {
                  setMapping(e.target.value);
                  setPreview(undefined);
                }}
              />
            </label>
            <Button
              disabled={busy || !csv}
              onClick={() =>
                action(async () =>
                  setPreview(
                    await api("imports", {
                      text: csv,
                      map: JSON.parse(mapping || "{}"),
                    }),
                  ),
                )
              }
            >
              プレビュー
            </Button>
            {preview && (
              <>
                <ul>
                  {preview.items.map((x) => (
                    <li key={x.line}>
                      {x.line}行目 · {labels[x.status]}{" "}
                      {x.entry &&
                        [
                          x.entry.asset,
                          labels[x.entry.kind],
                          x.entry.quantity,
                          time(x.entry.at),
                          x.entry.id,
                          "単価 " + (x.entry.price ?? "—"),
                          "手数料 " +
                            x.entry.fee +
                            " " +
                            (x.entry.feeAsset ?? "未確認"),
                          x.entry.note,
                        ].join("　")}
                      {x.prior && (
                        <small>訂正前 {JSON.stringify(x.prior)}</small>
                      )}
                    </li>
                  ))}
                </ul>
                <label>
                  登録・訂正の根拠
                  <input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </label>
                <Button
                  disabled={
                    busy ||
                    !reason.trim() ||
                    preview.items.some((i) =>
                      ["invalid", "hold"].includes(i.status),
                    )
                  }
                  onClick={() =>
                    action(async () => {
                      await api("imports", {
                        text: csv,
                        map: JSON.parse(mapping || "{}"),
                        confirm: preview.token,
                        reason,
                      });
                      setPreview(undefined);
                      await refresh();
                    })
                  }
                >
                  内容を確定して保存
                </Button>
              </>
            )}
            <details>
              <summary>登録・訂正履歴</summary>
              {s.audit.map((a, i) => (
                <p key={i}>
                  {time(a.created_at)} · {a.reason} · {a.after_value.id}　
                  {a.before_value ? JSON.stringify(a.before_value) + " → " : ""}
                  {JSON.stringify(a.after_value)}
                </p>
              ))}
            </details>
          </section>
        </>
      )}
    </>
  );
}
