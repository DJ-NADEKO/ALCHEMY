import { localLock } from "./local-lock.mjs";
import { randomUUID } from "node:crypto";
import { runtimeClient, sampleHealth } from "./runtime.mjs";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

const interval = Number(process.env.MARKET_COLLECTION_INTERVAL_MS ?? 300000);
if (!Number.isSafeInteger(interval) || interval < 60000 || interval > 86400000)
  throw Error("Collection interval must be between one minute and one day.");

const lock = localLock("scheduler");
const statePath =
  process.env.SANDBOX_DB_PATH && process.env.SANDBOX_DB_PATH + ".worker.json";
const startedAt = Date.now();
let state = { firstStartedAt: startedAt, onlineMs: 0 };
if (statePath) {
  try {
    state = JSON.parse(readFileSync(statePath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
const previous = state;
const previousEnd = previous.stoppedAt ?? previous.heartbeatAt;
const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => controller.abort());

function publish(stopped = false) {
  const now = Date.now();
  const onlineMs = previous.onlineMs + now - startedAt;
  const current = {
    firstStartedAt: previous.firstStartedAt,
    startedAt,
    onlineMs,
    heartbeatAt: now,
    uptimeRatio: onlineMs / Math.max(1, now - previous.firstStartedAt),
    previousStop: previousEnd
      ? {
          kind: previous.stoppedAt ? "graceful" : "unexpected",
          since: previousEnd,
          durationMs: startedAt - previousEnd,
          estimated: !previous.stoppedAt,
        }
      : null,
    ...(stopped ? { stoppedAt: now } : {}),
  };
  if (statePath) {
    writeFileSync(statePath + ".tmp", JSON.stringify(current), { mode: 0o600 });
    renameSync(statePath + ".tmp", statePath);
  }
  console.log(JSON.stringify({ worker: current }));
}

publish();
const client = runtimeClient();
const session = randomUUID();
const cadence = Number(process.env.RUNTIME_HEARTBEAT_SECONDS ?? 60);
if (!Number.isInteger(cadence) || cadence < 30 || cadence > 600)
  throw Error("Invalid heartbeat interval");
let healthy = false;
async function pulse(stopped = false) {
  if (!client) return;
  try {
    await client(
      "heartbeat",
      session,
      undefined,
      sampleHealth(
        session,
        startedAt,
        cadence,
        stopped ? "stopped" : healthy ? "running" : "degraded",
      ),
    );
  } catch {
    console.error(JSON.stringify({ event: "heartbeat_failed" }));
  }
}
void pulse();
const monitor = setInterval(() => void pulse(), cadence * 1000);
const heartbeat = setInterval(() => publish(), 60_000);
try {
  while (!controller.signal.aborted) {
    const result = await new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        ["--experimental-strip-types", "scripts/collect-market.mjs"],
        {
          stdio: "inherit",
          env: {
            ...process.env,
            RUNTIME_SESSION: session,

            MARKET_WORKER_STARTED_AT: String(startedAt),
          },
        },
      );
      child.once("error", () => resolve(null));
      child.once("close", resolve);
    });
    healthy = result === 0;
    if (result !== 0)
      console.error("Market collection failed. Retrying at the next interval.");
    await delay(interval, undefined, { signal: controller.signal }).catch(
      (error) => {
        if (error.name !== "AbortError") throw error;
      },
    );
  }

  clearInterval(monitor);

  await pulse(true);
  publish(true);
} finally {
  clearInterval(heartbeat);
  lock?.close();
}
