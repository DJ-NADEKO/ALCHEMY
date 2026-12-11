import { createClient } from "@supabase/supabase-js";
import { gmo } from "../lib/gmo.ts";
import { collectMinutes } from "../lib/market-collector.ts";

import { openSandbox } from "./sandbox-ledger.mjs";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw Error("Supabase connection is required.");
const db = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10000) }) },
});
const provider = gmo();
const ledger = process.env.SANDBOX_DB_PATH ? openSandbox(process.env.SANDBOX_DB_PATH) : null;
try {
  const observedAt = Date.now();
  const sandboxResults = [];
  const report = await collectMinutes(provider, ["BTC", "ETH"], observedAt, async (symbol, rows, at) => {
    const time = new Date(at).toISOString();
    // Bound the size of each RPC. Repeated runs repair interrupted writes.
    for (let index = 0; index < rows.length; index += 300) {
      const { error } = await db.rpc("save_candles", {
        p_symbol: symbol,
        p_interval: "1min",
        p_time: time,
        p_rows: rows.slice(index, index + 300).map(({ openTime, ...prices }) => ({
          ...prices,
          open_time: new Date(Number(openTime)).toISOString(),
          fetched_at: time,
          is_closed: true,
        })),
      });
      if (error) throw Error("storage");
    }
    if (ledger) sandboxResults.push({ symbol, ...ledger.advance(symbol, rows, at, Number(process.env.MARKET_WORKER_STARTED_AT ?? at)) });
  }, (symbol) => ledger?.checkpoint(symbol) ?? null);
  console.log(JSON.stringify({ observedAt: new Date(observedAt).toISOString(), report, sandboxResults }));
  if (report.some((row) => row.missing !== 0) || sandboxResults.some((row) => row.blocked)) {
    console.error("Market collection warning: missing intervals or SANDBOX stopped at a gap.");
    await notify("Market data gap or SANDBOX checkpoint blocked.");
  }
  if (report.some((row) => row.failed || row.saved === 0)) process.exitCode = 1;
} catch {
  console.error("Market collection failed.");
  await notify("Market collection failed.");
  process.exitCode = 1;
} finally {
  ledger?.close();
}

async function notify(message) {
  const endpoint = process.env.MARKET_ALERT_WEBHOOK_URL;
  if (!endpoint) return;
  try {
    if (new URL(endpoint).protocol !== "https:") throw Error("HTTPS required");
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: message }),
    });
    if (!response.ok) throw Error("Webhook rejected");
  } catch {
    console.error("Market alert delivery failed.");
    process.exitCode = 1;
  }
}