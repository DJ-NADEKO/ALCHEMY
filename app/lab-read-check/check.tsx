"use client";
import { useState } from "react";
export default function Check() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("未実行");
  async function check() {
    setBusy(true);
    setResult("検査中");
    try {
      const response = await fetch("/api/lab-read-check", {
        method: "POST",
        headers: { "x-alchemy-check": "read-only" },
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
      <button type="button" disabled={busy} onClick={check}>
        読み取り専用で検査する
      </button>
      <pre aria-live="polite">{result}</pre>
    </>
  );
}
