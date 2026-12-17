import { DatabaseSync, backup } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  unlinkSync,
  copyFileSync,
  constants,
  mkdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { saveMetric } from "./runtime.mjs";
import { Decimal } from "decimal.js";

const hash = (value) => createHash("sha256").update(value).digest("hex");
export function inspectLedger(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (db.prepare("pragma integrity_check").get().integrity_check !== "ok")
      throw Error("SQLite integrity failed");
    const tables = db
      .prepare(
        "select name from sqlite_master where type='table' order by name",
      )
      .all()
      .map((r) => r.name);
    if (tables.join(",") !== "sandbox_account,sandbox_fill,sandbox_progress")
      throw Error("Unexpected ledger schema");
    const result = {};
    for (const name of tables) {
      const digest = createHash("sha256");
      let count = 0;
      for (const row of db
        .prepare(
          "select * from " +
            name +
            (name === "sandbox_progress" ? " order by 1" : " order by 1,2,3"),
        )
        .iterate()) {
        digest.update(JSON.stringify(row) + "\n");
        count++;
      }
      result[name] = { count, digest: digest.digest("hex") };
    }
    const costs = new Map();
    const realized = new Map();
    for (const fill of db
      .prepare("select * from sandbox_fill order by symbol,strategy,open_time")
      .iterate()) {
      const id = fill.symbol + "/" + fill.strategy;
      const gross = new Decimal(fill.quantity).times(fill.price);
      if (fill.side === "buy") costs.set(id, gross.plus(fill.fee));
      else {
        if (!costs.has(id)) throw Error("Unknown fill cost");
        realized.set(
          id,
          (realized.get(id) ?? new Decimal(0)).plus(
            gross.minus(fill.fee).minus(costs.get(id)),
          ),
        );
        costs.delete(id);
      }
    }
    result.realized = hash(JSON.stringify([...realized]));
    return result;
  } finally {
    db.close();
  }
}
export async function snapshot(source, dir, keep = 14) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw Error("Invalid retention");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dest = join(
    dir,
    "sandbox-" +
      new Date().toISOString().replaceAll(":", "-") +
      "-" +
      randomUUID() +
      ".sqlite",
  );
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, dest);
  } finally {
    db.close();
  }
  const manifest = {
    sha256: hash(readFileSync(dest)),
    state: inspectLedger(dest),
  };
  writeFileSync(dest + ".json", JSON.stringify(manifest), {
    flag: "wx",
    mode: 0o600,
  });
  const files = readdirSync(dir)
    .filter((name) =>
      /^sandbox-[0-9TZ.-]+-[a-f0-9-]{36}\.sqlite\.json$/.test(name),
    )
    .sort()
    .reverse();
  for (const name of files.slice(keep)) {
    unlinkSync(join(dir, name.slice(0, -5)));
    unlinkSync(join(dir, name));
  }
  return dest;
}
export async function restore(source, dest) {
  const manifest = JSON.parse(readFileSync(source + ".json", "utf8"));
  if (hash(readFileSync(source)) !== manifest.sha256 || existsSync(dest))
    throw Error("Checksum mismatch or destination exists");
  const tmp = join(dirname(dest), randomUUID() + ".tmp");
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, tmp);
  } finally {
    db.close();
  }
  try {
    if (JSON.stringify(inspectLedger(tmp)) !== JSON.stringify(manifest.state))
      throw Error("Ledger mismatch");
    copyFileSync(tmp, dest, constants.COPYFILE_EXCL);
  } finally {
    unlinkSync(tmp);
  }
}
export async function main([op, a, b]) {
  process.umask(0o077);
  if (op === "backup") {
    const path = process.env.SANDBOX_DB_PATH;
    try {
      await snapshot(path, a, Number(process.env.RUNTIME_BACKUP_KEEP ?? 14));
      saveMetric(".backup.json", { at: Date.now(), ok: true });
    } catch {
      if (path) saveMetric(".backup.json", { at: Date.now(), ok: false });
      throw Error("Backup failed");
    }
  } else if (op === "restore") await restore(a, b);
  else if (op === "compare") {
    if (JSON.stringify(inspectLedger(a)) !== JSON.stringify(inspectLedger(b)))
      throw Error("Ledger mismatch");
  } else throw Error("Unknown operation");
}
