import { DatabaseSync } from "node:sqlite";
import { realpathSync } from "node:fs";
import { dirname, basename, join } from "node:path";

// Separate files keep the ledger readable while waiting for the next collection.
export function localLock(role, env = process.env) {
  const path = env.SANDBOX_DB_PATH;
  if (!path) {
    if (env.RUNTIME_ID) throw Error("Missing ledger path");
    return null;
  }
  if (
    !/^[a-zA-Z0-9_-]{1,64}$/.test(env.RUNTIME_ID ?? "") ||
    (env.WORKER_KEY_ID && env.WORKER_KEY_ID !== env.RUNTIME_ID)
  )
    throw Error("Invalid runtime identity");
  const base = join(realpathSync(dirname(path)), basename(path));
  const lock = new DatabaseSync(base + "." + role + ".lock");
  try {
    lock.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
    return lock;
  } catch {
    lock.close();
    throw Error("Local runtime lock unavailable");
  }
}
