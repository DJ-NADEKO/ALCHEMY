import { localLock } from "./local-lock.mjs";
import { saveMetric } from "./runtime.mjs";
import { readFileSync, lstatSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { gmo } from "../lib/gmo.ts";
import { collectMinutes } from "../lib/market-collector.ts";
import { openSandbox } from "./sandbox-ledger.mjs";
import { failureDetails, writeEvent } from "./market-log.mjs";

import { workerApi } from "./worker-api.mjs";

const started = performance.now();

async function operation(phase, target, symbol, fallback, run) {
  const began = performance.now();
  try {
    return await run();
  } catch (error) {
    writeEvent("operation_failed", {
      phase,
      target,
      symbol,
      started: began,
      ...failureDetails(error, fallback),
    });
    // The caller only needs the failure signal. Never propagate external text.
    throw Error("Worker operation failed");
  }
}

let ledger, writerLock;
try {
  writerLock = await operation("lock", "SQLITE", null, "CONFIG", () =>
    localLock("writer"),
  );
  const apiMode = Boolean(
    process.env.ALCHEMY_WORKER_API_URL ||
    process.env.WORKER_KEY_ID ||
    process.env.WORKER_PRIVATE_KEY_PATH,
  );
  const target = apiMode ? "ALCHEMY_WORKER_API" : "SUPABASE";
  const upload = apiMode
    ? await operation("configure", target, null, "CONFIG", () => {
        const path = process.env.WORKER_PRIVATE_KEY_PATH;
        const stat = lstatSync(path);
        if (
          !stat.isFile() ||
          (process.platform !== "win32" && stat.mode & 0o077)
        )
          throw Error("Unsafe key file permissions");
        return workerApi(process.env.ALCHEMY_WORKER_API_URL, {
          id: process.env.WORKER_KEY_ID,
          pem: readFileSync(path),
          bypass: process.env.WORKER_VERCEL_BYPASS_SECRET,
        });
      })
    : null;
  const db = apiMode
    ? null
    : await operation("configure", "SUPABASE", null, "CONFIG", () => {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!url || !key) throw Error("Missing configuration");
        return createClient(url, key, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            fetch: (input, init) =>
              fetch(input, { ...init, signal: AbortSignal.timeout(10000) }),
          },
        });
      });
  if (process.env.SANDBOX_DB_PATH)
    ledger = await operation("open_ledger", "SQLITE", null, "DATABASE", () =>
      openSandbox(process.env.SANDBOX_DB_PATH),
    );
  const gmoProvider = gmo();
  const provider = {
    ...gmoProvider,
    symbols: () =>
      operation("discover_symbols", "GMO_PUBLIC", null, "UNEXPECTED", () =>
        gmoProvider.symbols(),
      ),
    candles: (symbol, interval, date) =>
      operation("fetch_candles", "GMO_PUBLIC", symbol, "UNEXPECTED", () =>
        gmoProvider.candles(symbol, interval, date),
      ),
  };
  const observedAt = Date.now();
  const sandboxResults = [];

  const report = await collectMinutes(
    provider,
    ["BTC", "ETH"],
    observedAt,
    async (symbol, rows, at) => {
      const time = new Date(at).toISOString();
      await operation("save_candles", target, symbol, "DATABASE", async () => {
        for (let index = 0; index < rows.length; index += 300) {
          const began = performance.now();
          if (upload) {
            const failure = await upload(
              symbol,
              rows.slice(index, index + 300),
            );
            if (failure) {
              writeEvent("worker_api_rejected", {
                phase: "save_candles",
                target,
                symbol,
                started: began,
                ...failure,
              });
              throw Error("Worker API rejected the batch");
            }
            continue;
          }
          const { error, status } = await db.rpc("save_candles", {
            p_symbol: symbol,
            p_interval: "1min",
            p_time: time,
            p_rows: rows
              .slice(index, index + 300)
              .map(({ openTime, ...prices }) => ({
                ...prices,
                open_time: new Date(Number(openTime)).toISOString(),
                fetched_at: time,
                is_closed: true,
              })),
          });
          if (error) {
            writeEvent("rpc_rejected", {
              phase: "save_candles",
              target: "SUPABASE",
              symbol,
              status,
              code: status ? "DATABASE" : "NETWORK",
              started: began,
            });
            throw Error("RPC rejected");
          }
        }
      });
    },
    (symbol) => {
      try {
        return ledger?.checkpoint(symbol) ?? null;
      } catch {
        writeEvent("sandbox_stopped", {
          phase: "read_checkpoint",
          target: "SQLITE",
          symbol,
          code: "DATABASE",
          started,
        });
        throw Error("Checkpoint unavailable");
      }
    },
    ledger
      ? async (symbol, rows, target, gap) => {
          try {
            sandboxResults.push({
              symbol,
              ...(await operation(
                "advance_ledger",
                "SQLITE",
                symbol,
                "DATABASE",
                () =>
                  ledger.advance(
                    symbol,
                    rows,
                    observedAt,
                    Number(process.env.MARKET_WORKER_STARTED_AT ?? observedAt),
                    target,
                    gap,
                  ),
              )),
            });
          } catch {
            writeEvent("sandbox_stopped", {
              phase: "advance_ledger",
              target: "SQLITE",
              symbol,
              code: "BLOCKED",
              started,
            });
            throw Error("SANDBOX stopped");
          }
        }
      : undefined,
  );

  let alert = false;
  for (const row of report) {
    if (
      row.missing > (row.quality?.awaitingHourClose ?? 0) ||
      row.reason === "outside_configured_history"
    ) {
      writeEvent("data_gap", {
        phase: "coverage",
        target: "GMO_PUBLIC",
        symbol: row.symbol,
        code: row.reason ? "INVALID_HISTORY" : "GAP",
        level: "warn",
        started,
      });
      alert = true;
    }
  }
  for (const row of sandboxResults.filter((result) => result.blocked)) {
    const quality = report.find(
      (entry) => entry.symbol === row.symbol,
    )?.quality;
    if (
      row.reason === "unknown" &&
      quality?.awaitingHourClose > 0 &&
      quality.unknown === quality.awaitingHourClose &&
      !quality.unavailable
    )
      continue;
    writeEvent("sandbox_stopped", {
      phase: "advance_ledger",
      target: "SQLITE",
      symbol: row.symbol,
      code: "BLOCKED",
      level: "warn",
      started,
    });
    alert = true;
  }
  const failures = report.filter(
    (row) => row.failed || (row.saved === 0 && !row.quality?.noTrade),
  ).length;
  if (failures) {
    const total = failures === report.length;
    writeEvent(total ? "collection_failed" : "collection_partial_failure", {
      phase: "complete",
      target: "WORKER",
      code: total ? "FAILED" : "PARTIAL",
      started,
    });
    process.exitCode = 1;
  }
  console.log(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "info",
      event: "collection_summary",
      phase: "complete",
      target: "WORKER",
      observedAt: new Date(observedAt).toISOString(),
      report,
      sandboxResults,
    }),
  );
  if (ledger)
    saveMetric(".collection.json", {
      lastSuccess: failures ? null : Date.now(),
      coverage: Object.fromEntries(
        report.map((r) => [r.symbol, r.coverage ?? null]),
      ),
      blocked: sandboxResults.filter((r) => r.blocked).map((r) => r.symbol),
    });
  if (alert || failures)
    await notify(
      "Market worker reported failures, gaps, or a blocked SANDBOX checkpoint.",
    );
} catch {
  writeEvent("collection_failed", {
    phase: "complete",
    target: "WORKER",
    code: "FAILED",
    started,
  });
  await notify("Market collection failed.");
  process.exitCode = 1;
} finally {
  try {
    ledger?.close();
    writerLock?.close();
  } catch {
    writeEvent("operation_failed", {
      phase: "close_ledger",
      target: "SQLITE",
      code: "DATABASE",
      started,
    });
    process.exitCode = 1;
  }
}

async function notify(message) {
  const endpoint = process.env.MARKET_ALERT_WEBHOOK_URL;
  if (!endpoint) return;
  let status;
  const began = performance.now();
  try {
    if (new URL(endpoint).protocol !== "https:") throw Error("HTTPS required");
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: message }),
    });
    status = response.status;
    if (!response.ok) throw Error("Webhook rejected");
  } catch (error) {
    writeEvent("notification_failed", {
      phase: "notify",
      target: "WEBHOOK",
      started: began,
      status,
      ...failureDetails(
        error,
        status ? "HTTP" : error instanceof TypeError ? "NETWORK" : "CONFIG",
      ),
    });
    process.exitCode = 1;
  }
}
