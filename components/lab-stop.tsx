"use client";
import { useEffect, useState, useRef } from "react";
import { z } from "zod";
const status = z.object({
  stopped: z.boolean(),
  stoppedAt: z.string().nullable(),
  unresolved: z.boolean(),
});
export function LabStop() {
  const [value, setValue] = useState<z.infer<typeof status> | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  async function read(stop = false) {
    const id = ++seq.current;
    setBusy(true);
    try {
      const res = await fetch("/api/lab-stop", {
        method: stop ? "POST" : "GET",
        headers: { "x-alchemy-stop": "1" },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(6500),
      });
      if (!res.ok) throw Error();
      const data = status.parse(await res.json());
      if (id === seq.current) setValue(data);
    } catch {
      if (id === seq.current) setValue(null);
    } finally {
      if (id === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!seq.current) void read();
    }, 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <section className="panel">
      <h2>LAB 現物執行の緊急停止</h2>
      <p role="status">
        {busy
          ? "確認中"
          : !value
            ? "停止状態を確認できません。取引所で有効注文を確認してください。"
            : (value.stopped ? "新規承認を遮断" : "停止未設定") +
              (value.unresolved
                ? " ／ 未照合の予約または注文あり"
                : " ／ 未照合の予約なし")}
      </p>
      {value?.stoppedAt && (
        <p>停止受付 {new Date(value.stoppedAt).toLocaleString("ja-JP")}</p>
      )}
      <p>
        停止受付後も送信中の注文が成立する場合があります。取消完了は取引所で確認してください。ここから再開はできません。
      </p>
      <div className="toolbar">
        <button type="button" onClick={() => void read(true)}>
          実注文の新規送信を停止
        </button>
        <button type="button" disabled={busy} onClick={() => void read()}>
          状態を再確認
        </button>
      </div>
    </section>
  );
}
