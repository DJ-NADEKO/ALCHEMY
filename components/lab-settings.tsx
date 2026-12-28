"use client";
import { useState, type FormEvent } from "react";
import { Button } from "./ui/button";
import { candidates } from "../lib/domain";
import { labPolicy, type LabPolicy } from "../lib/portfolio/lab-policy";
import { choosePair, pilotCaps } from "../lib/portfolio/lab-suggestion";

const fields = [
  ["budget", "LAB資金上限（円）"],
  ["dailyLoss", "日次損失上限（円）"],
  ["orderLimit", "1注文上限（円）"],
  ["dailyAmount", "日次取引金額上限（円）"],
  ["dailyCount", "日次注文件数上限", 1, 100],
  ["maxSpreadBps", "許容スプレッド（bp）", 1, 25],
  ["ttlSeconds", "指値の有効秒数", 10, 3600],
] as const;
export function LabSettings({
  policy,
  busy,
  saved,
  edit,
  save,
}: {
  policy: LabPolicy | null;
  busy: boolean;
  saved: boolean;
  edit: () => void;
  save: (p: LabPolicy) => void;
}) {
  const initial = () => ({
    symbol: policy?.symbol ?? "",
    onStop: policy?.onStop ?? "",
    budget: policy?.budget ?? "",
    dailyLoss: policy?.dailyLoss ?? "",
    orderLimit: policy?.orderLimit ?? "",
    dailyAmount: policy?.dailyAmount ?? "",
    dailyCount: String(policy?.dailyCount ?? ""),
    maxSpreadBps: String(policy?.maxSpreadBps ?? 10),
    ttlSeconds: String(policy?.ttlSeconds ?? 30),
    continuous: policy?.hours === undefined,
    hours: String(policy?.hours ?? 1),
  });
  const [v, set] = useState(initial);
  const [loading, wait] = useState(false);
  const [note, tell] = useState("");
  const [error, fail] = useState("");
  function change(key: keyof typeof v, value: string | boolean) {
    set({ ...v, [key]: value });
    edit();
    fail("");
    tell("");
  }
  async function suggest() {
    edit();
    fail("");
    tell("");
    wait(true);
    try {
      const limits = pilotCaps(
        v.budget,
        v.dailyLoss,
        v.orderLimit,
        v.dailyAmount,
      );
      const res = await fetch("/api/lab-quotes", {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw Error();
      const pair = choosePair(
        await res.json(),
        Date.now(),
        Number(v.maxSpreadBps),
      );
      set({
        ...v,
        ...limits,
        symbol: pair.symbol,
        onStop: "cancel",
        ttlSeconds: v.ttlSeconds || "30",
      });
      tell(
        `${new Date(pair.at).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo" })} JST ｜ ${pair.summary}。候補は ${pair.symbol}。内容を確認して保存してください。`,
      );
    } catch (e) {
      const reason = e instanceof Error ? e.message : "";
      fail(
        reason === "LIMIT"
          ? "資金上限と日次損失上限を正の数で入力し、入力済みの上限も確認してください。"
          : reason === "WIDE"
            ? "両銘柄とも許容スプレッドを超えています。今回は見送りです。"
            : "両銘柄の新しい気配と許容スプレッドを確認できません。入力内容は変更していません。",
      );
    } finally {
      wait(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const { continuous, hours, ...values } = v;
    const result = labPolicy.safeParse({
      ...values,
      dailyCount: Number(v.dailyCount),
      maxSpreadBps: Number(v.maxSpreadBps),
      ttlSeconds: Number(v.ttlSeconds),
      ...(continuous ? { runtime: "continuous" } : { hours: Number(hours) }),
    });
    if (!result.success) {
      fail(
        "金額は正の半角数字で入力し、1注文上限を資金上限と日次取引金額上限の両方に収めてください。",
      );
      return;
    }
    tell("");
    fail("");
    save(result.data);
  }
  return (
    <section className="panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>LAB運用条件</h2>
        <span className="rounded-full border border-[#40516a] px-3 py-1 text-sm text-[#e5c787]">
          実発注 OFF
        </span>
      </div>
      <p className="stamp">
        運用案を保存します。実資金の割当・承認・自動売買の開始は行いません。
      </p>
      <form onSubmit={submit}>
        <fieldset disabled={busy || loading}>
          <div className="grid grid-cols-1 gap-x-5 sm:grid-cols-2">
            {fields.slice(0, 2).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  value={v[key]}
                  name={key}
                  required
                  maxLength={57}
                  inputMode="decimal"
                  placeholder="金額を入力"
                  onChange={(e) => change(key, e.target.value)}
                />
              </label>
            ))}
          </div>
          <div className="rounded-lg border border-[#344962] bg-[#0c1929] p-4">
            <Button type="button" variant="outline" onClick={suggest}>
              {loading ? "気配を確認中…" : "おまかせで案を作成"}
            </Button>
            <p className="stamp">
              BTC・ETHのうち売買価格差が小さい銘柄を提案します。日次1件、取消優先。金額は上の2項目と入力済みの注文・日次上限の最小値です。収益性や最低注文数量は判定しません。
            </p>
            {note && (
              <p role="status" className="text-[#e5c787]">
                {note}
              </p>
            )}
          </div>
          <div className="grid grid-cols-1 gap-x-5 sm:grid-cols-2 lg:grid-cols-3">
            <label>
              対象銘柄
              <select
                required
                name="symbol"
                value={v.symbol}
                onChange={(e) => change("symbol", e.target.value)}
              >
                <option disabled value="">
                  選択してください
                </option>
                {candidates.map((s) => (
                  <option key={s} value={s}>
                    {s}
                    {s === "BTC" || s === "ETH" ? "" : "（模擬のみ）"}
                  </option>
                ))}
              </select>
            </label>
            {fields.slice(2).map(([key, label, min, max]) => (
              <label key={key}>
                {label}
                <input
                  required
                  name={key}
                  type={min ? "number" : "text"}
                  min={min}
                  max={max}
                  maxLength={57}
                  inputMode={min ? "numeric" : "decimal"}
                  value={v[key]}
                  onChange={(e) => change(key, e.target.value)}
                />
              </label>
            ))}
            <label>
              停止時の未決注文
              <select
                required
                name="onStop"
                value={v.onStop}
                onChange={(e) => change("onStop", e.target.value)}
              >
                <option disabled value="">
                  選択してください
                </option>
                <option value="review">照合して個別に判断</option>
                <option value="cancel">取消を優先</option>
              </select>
            </label>
          </div>
          <label>
            運用時間
            <select
              name="runtime"
              value={v.continuous ? "continuous" : "timed"}
              onChange={(e) =>
                change("continuous", e.target.value === "continuous")
              }
            >
              <option value="continuous">常時（サーバー稼働中・24時間）</option>
              <option value="timed">時間指定</option>
            </select>
          </label>
          {!v.continuous && (
            <label>
              運用予定時間（時間）
              <input
                required
                type="number"
                name="hours"
                min="1"
                max="24"
                value={v.hours}
                onChange={(e) => change("hours", e.target.value)}
              />
            </label>
          )}
          <p className="stamp">
            常時運用では毎時判断します。停止中の発注は遡りません。初回の実注文は別途承認した1件までです。
          </p>
          <p className="stamp">
            1 bp は 0.01%。初期案は10
            bp・30秒です。指値の秒数は取消判断までの時間で、取消完了を保証しません。日次の区切りは日本時間0時です。
          </p>
          {error && (
            <p role="alert" className="down">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit">運用条件を保存</Button>
            <Button
              variant="outline"
              type="button"
              onClick={() => {
                set(initial());
                tell("");
                fail("");
                edit();
              }}
            >
              変更を戻す
            </Button>
            {saved && (
              <p role="status" className="up">
                運用条件を保存しました。
              </p>
            )}
          </div>
        </fieldset>
      </form>
    </section>
  );
}
