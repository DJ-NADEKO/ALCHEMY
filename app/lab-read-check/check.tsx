"use client";
import { useState } from "react";
export default function Check() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("未実行");
  async function check(mode: "read-only" | "history") {
    setBusy(true);
    setResult("検査中");
    try {
      const response = await fetch("/api/lab-read-check", {
        method: "POST",
        headers: { "x-alchemy-check": mode },
        cache: "no-store",
        redirect: "error",
      });
      const data = await response.json();
      setResult(data?.status ? JSON.stringify(data, null, 2) : "検査不可");
    } catch {
      setResult("検査不能");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button type="button" disabled={busy} onClick={() => check("read-only")}>
        読み取り専用で検査する
      </button>
      <p>
        過去の現物約定がある場合のみ、最新の1件を注文情報・約定情報と照合します。結果は発注許可に使用できません。
      </p>
      <button type="button" disabled={busy} onClick={() => check("history")}>
        過去の注文・約定を読み取り専用で照合
      </button>
      <pre aria-live="polite">{result}</pre>
    </>
  );
}
