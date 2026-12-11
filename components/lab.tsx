"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "./ui/button";
import { candidates } from "../lib/domain";
import type { LabPolicy } from "../lib/portfolio/lab-policy";

const labels = {
  prepared: "予約済み・未送信",
  unknown: "送信結果不明",
  open: "受付済み",
  partial: "部分約定",
  filled: "全約定",
  cancel_pending: "取消待ち",
  cancelled: "取消確定",
};
const errors: Record<string, string> = {
  LAB_STOPPED: "模擬取引を停止中です。",
  LAB_OPEN_ORDER: "処理中の注文を先に照合または取消してください。",
  LAB_ALLOCATION: "残高とCORE/LAB割当を確認してください。",
  LAB_FUNDS: "手数料込みの予約額がLABの利用可能枠を超えています。",
  STALE_BALANCE: "資産管理で残高を同期してください。",
  BUSY: "資産同期中です。同期完了後にお試しください。",
  CONFLICT: "注文または残高の状態が変わりました。最新状態を確認してください。",
  INPUT: "入力を確認してください。",
};
type Order = {
  id: string;
  asset: string;
  side: "buy" | "sell";
  price: string;
  quantity: string;
  status: keyof typeof labels;
  filled: string;
  reserved: string;
};
type State = { stopped: boolean; orders: Order[]; policy: LabPolicy | null };
type Draft = Pick<Order, "asset" | "side" | "price" | "quantity">;
type Preview = {
  notional: string;
  fee: string;
  reserved: string;
  reservedAsset: string;
  snapshotAt: string;
};

async function request<T>(body?: object): Promise<T> {
  const response = await fetch(
    "/api/portfolio/lab",
    body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const data = await response.json();
  if (!response.ok)
    throw Error(errors[data.code] ?? "LAB模擬台帳に接続できません。");
  return data;
}

export function Lab() {
  const [state, setState] = useState<State>();
  const [draft, setDraft] = useState<Draft>({
    asset: "BTC",
    side: "buy",
    price: "",
    quantity: "",
  });
  const [prepared, setPrepared] = useState<{
    draft: Draft;
    id: string;
    preview: Preview;
  }>();
  const [fills, setFills] = useState<
    Record<string, { fillId: string; quantity: string }>
  >({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [policySaved, setPolicySaved] = useState(false);

  useEffect(() => {
    let active = true;
    request<State>().then(
      (result) => {
        if (active) setState(result);
      },
      (error) => {
        if (active) setMessage(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "処理に失敗しました。",
      );
    } finally {
      setBusy(false);
    }
  }
  async function mutate(body: object) {
    try {
      await request(body);
    } finally {
      const current = await request<State>().catch(() => undefined);
      if (current) setState(current);
    }
  }
  function savePolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPolicySaved(false);
    const form = new FormData(event.currentTarget);
    const policy = Object.fromEntries(form);
    void run(async () => {
      await request({
        op: "policy",
        policy: { ...policy, dailyCount: Number(policy.dailyCount) },
      });
      setState(await request<State>());
      setPolicySaved(true);
    });
  }
  function update(next: Partial<Draft>) {
    setDraft({ ...draft, ...next });
    setPrepared(undefined);
  }
  function preview(event: FormEvent) {
    event.preventDefault();
    setPrepared(undefined);
    void run(async () =>
      setPrepared({
        draft,
        id: crypto.randomUUID(),
        preview: await request({ op: "preview", ...draft }),
      }),
    );
  }

  return (
    <>
      <h1>LAB模擬取引</h1>
      <p>
        資産管理の残高とLAB割当を使い、仮想の指値注文を検証します。模擬約定は指値で計算し、手数料率は0.1%と仮定します。
      </p>
      {message && <p role="alert">{message}</p>}
      {state && (
        <section className="panel">
          <h2>実取引に向けた運用条件</h2>
          <p>
            保存した条件は実取引の運用案です。模擬台帳では残高・LAB割当・予約を使います。
          </p>
          <form
            key={JSON.stringify(state.policy)}
            onSubmit={savePolicy}
            onChange={() => setPolicySaved(false)}
          >
            <fieldset className="filters" disabled={busy}>
              <label>
                対象銘柄
                <select
                  name="symbol"
                  defaultValue={state.policy?.symbol ?? ""}
                  required
                >
                  <option value="" disabled>
                    選択してください
                  </option>
                  {candidates.map((symbol) => (
                    <option key={symbol}>{symbol}</option>
                  ))}
                </select>
              </label>
              {(
                [
                  ["budget", "LAB資金上限（円）"],
                  ["orderLimit", "1注文上限（円）"],
                  ["dailyAmount", "日次取引金額上限（円）"],
                  ["dailyCount", "日次注文件数上限"],
                  ["dailyLoss", "日次損失上限（円）"],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    name={key}
                    inputMode={key === "dailyCount" ? "numeric" : "decimal"}
                    maxLength={57}
                    defaultValue={state.policy?.[key] ?? ""}
                    required
                  />
                </label>
              ))}
              <label>
                停止時の未決注文
                <select
                  name="onStop"
                  defaultValue={state.policy?.onStop ?? ""}
                  required
                >
                  <option value="" disabled>
                    選択してください
                  </option>
                  <option value="review">照合して個別に判断</option>
                  <option value="cancel">取消を優先</option>
                </select>
              </label>
              <Button type="submit">運用条件を保存</Button>
            </fieldset>
          </form>
          {policySaved && <p role="status">運用条件を保存しました。</p>}
        </section>
      )}
      <section className="panel">
        <h2>模擬注文の予約</h2>
        <form onSubmit={preview}>
          <fieldset
            disabled={busy || !state || state.stopped}
            className="filters"
          >
            <label>
              銘柄
              <input
                required
                maxLength={12}
                value={draft.asset}
                onChange={(event) =>
                  update({ asset: event.target.value.toUpperCase() })
                }
              />
            </label>
            <label>
              売買
              <select
                value={draft.side}
                onChange={(event) =>
                  update({
                    side: event.target.value === "sell" ? "sell" : "buy",
                  })
                }
              >
                <option value="buy">買い</option>
                <option value="sell">売り</option>
              </select>
            </label>
            <label>
              指値（円）
              <input
                required
                inputMode="decimal"
                value={draft.price}
                onChange={(event) => update({ price: event.target.value })}
              />
            </label>
            <label>
              数量
              <input
                required
                inputMode="decimal"
                value={draft.quantity}
                onChange={(event) => update({ quantity: event.target.value })}
              />
            </label>
            <Button type="submit">プレビュー</Button>
          </fieldset>
        </form>
        {prepared && (
          <>
            <p>
              概算代金 {prepared.preview.notional} 円 ／ 手数料上限{" "}
              {prepared.preview.fee} 円
            </p>
            <p>
              予約 {prepared.preview.reserved} {prepared.preview.reservedAsset}{" "}
              ／ 残高取得{" "}
              {new Date(prepared.preview.snapshotAt).toLocaleString("ja-JP", {
                timeZone: "Asia/Tokyo",
              })}{" "}
              JST
            </p>
            <Button
              disabled={busy || state?.stopped}
              onClick={() =>
                void run(async () => {
                  await mutate({
                    op: "prepare",
                    id: prepared.id,
                    ...prepared.draft,
                    snapshotAt: prepared.preview.snapshotAt,
                  });
                  setPrepared(undefined);
                })
              }
            >
              模擬注文を予約
            </Button>
          </>
        )}
      </section>
      <section className="panel">
        <h2>模擬注文一覧</h2>
        <div className="toolbar">
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => setState(await request<State>()))
            }
          >
            一覧を照合
          </Button>
          {state && (
            <Button
              disabled={busy}
              onClick={() =>
                void run(() =>
                  mutate({ op: state.stopped ? "resume" : "stop" }),
                )
              }
            >
              {state.stopped ? "模擬取引を再開" : "新規模擬取引を停止"}
            </Button>
          )}
        </div>
        {state?.stopped && <p role="status">新規模擬取引は停止中です。</p>}
        {state?.orders.length === 0 && <p>模擬注文はありません。</p>}
        {state?.orders.map((order) => {
          const action = (op: string, label: string, disabled = false) => (
            <Button
              disabled={busy || disabled}
              onClick={() => void run(() => mutate({ op, id: order.id }))}
            >
              {label}
            </Button>
          );
          const fill = fills[order.id];
          return (
            <article key={order.id} className="panel">
              <h3>
                {order.asset} · {order.side === "buy" ? "買い" : "売り"} ·{" "}
                {labels[order.status]}
              </h3>
              <p>
                指値 {order.price} 円 ／ 約定 {order.filled} / {order.quantity}{" "}
                ／ 予約 {order.reserved}{" "}
                {order.side === "buy" ? "JPY" : order.asset}
              </p>
              <div className="filters">
                {order.status === "prepared" && (
                  <>
                    {action("dispatch", "模擬送信", state.stopped)}
                    {action(
                      "dispatch_lost",
                      "受付後の応答消失を再現",
                      state.stopped,
                    )}
                    {action("dispatch_dropped", "未到達を再現", state.stopped)}
                  </>
                )}
                {["prepared", "open", "partial"].includes(order.status) &&
                  action("cancel", "模擬取消")}
                {order.status === "unknown" &&
                  action("reconcile", "送信結果を照合")}
                {order.status === "cancel_pending" &&
                  action("confirm_cancel", "模擬取消を確定")}
                {["open", "partial", "cancel_pending"].includes(
                  order.status,
                ) && (
                  <>
                    <label>
                      模擬約定数量
                      <input
                        disabled={busy}
                        inputMode="decimal"
                        value={fill?.quantity ?? ""}
                        onChange={(event) =>
                          setFills({
                            ...fills,
                            [order.id]: {
                              fillId: crypto.randomUUID(),
                              quantity: event.target.value,
                            },
                          })
                        }
                      />
                    </label>
                    <Button
                      disabled={busy || !fill?.quantity}
                      onClick={() =>
                        void run(async () => {
                          await mutate({ op: "fill", id: order.id, ...fill });
                          setFills((current) => ({
                            ...current,
                            [order.id]: {
                              fillId: crypto.randomUUID(),
                              quantity: "",
                            },
                          }));
                        })
                      }
                    >
                      模擬約定を記録
                    </Button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </section>
    </>
  );
}
