"use client";
import { useState } from "react";
export default function Check() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("未実行");
  async function check(mode: "read-only" | "history" | "lookup") {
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
      <p>
        未使用の照会用IDで注文・約定のGET応答を確認します。注文は作成しません。実約定の照合や有効注文ゼロの証明には使えません。
      </p>
      <button type="button" disabled={busy} onClick={() => check("lookup")}>
        注文・約定の参照経路を検査
      </button>
      <pre aria-live="polite">{result}</pre>
    </>
  );
}
