import { readFileSync, lstatSync, writeFileSync, renameSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { signer } from "../lib/worker-signature.mjs";
const path = "/api/worker/runtime";
export function runtimeClient(env = process.env, request = fetch) {
  const id = env.RUNTIME_ID;
  if (!id || !env.ALCHEMY_WORKER_API_URL) return null;
  const url = new URL(env.ALCHEMY_WORKER_API_URL);
  const file = env.WORKER_PRIVATE_KEY_PATH;
  const stat = lstatSync(file);
  if (
    !env.SANDBOX_DB_PATH ||
    id !== env.WORKER_KEY_ID ||
    url.protocol !== "https:" ||
    url.pathname !== "/api/worker/market" ||
    !stat.isFile() ||
    (process.platform !== "win32" && stat.mode & 0o077)
  )
    throw Error("Invalid runtime settings");
  const sign = signer(id, readFileSync(file), path);
  return async (op, session, token, sample) => {
    const body = JSON.stringify({ op, session, token, sample });
    const response = await request(new URL(path, url.origin), {
      method: "POST",
      headers: { ...sign(body), "content-type": "application/json" },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw Error("Runtime service rejected request");
    return response.json();
  };
}
export function saveMetric(suffix, value) {
  const path = process.env.SANDBOX_DB_PATH + suffix;
  writeFileSync(path + ".tmp", JSON.stringify(value), { mode: 0o600 });
  renameSync(path + ".tmp", path);
}
function metric(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}
export function sampleHealth(session, started, interval, state) {
  const path = process.env.SANDBOX_DB_PATH;
  const stats = metric(path + ".collection.json");
  let integrity = null,
    fills = null,
    assets = [];
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    integrity = db.prepare("pragma quick_check").get().quick_check === "ok";
    fills = db.prepare("select count(*) as n from sandbox_fill").get().n;
    assets = ["BTC", "ETH"].map((symbol) => ({
      symbol,
      last:
        db
          .prepare("select open_time from sandbox_progress where symbol=?")
          .get(symbol)?.open_time ?? null,
      coverage: stats?.coverage?.[symbol] ?? null,
      blocked: stats?.blocked?.includes(symbol) ?? true,
    }));
  } catch {
    integrity = false;
  } finally {
    db?.close();
  }
  return {
    session,
    started,
    sent: Date.now(),
    interval,
    state,
    integrity,
    fills,
    assets,
    backup: metric(path + ".backup.json"),
    lastSuccess: stats?.lastSuccess ?? null,
    commit: process.env.RUNTIME_COMMIT || null,
    version: JSON.parse(readFileSync("package.json", "utf8")).version,
  };
}
