import { readFileSync, mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { openSandbox } from "./sandbox-ledger.mjs";
import { collectMinutes } from "../lib/market-collector.ts";
import { candle } from "../lib/domain.ts";
import { gmo } from "../lib/gmo.ts";
import { setTimeout as wait } from "node:timers/promises";
const online = process.argv[2] === "--public";
if (process.argv.length !== (online ? 3 : 2))
  throw Error("No ledger arguments accepted");
const source = gmo();
const cache = new Map();
const provider = {
  symbols: async () => ["BTC", "ETH"],
  candles: async (symbol, interval, date) => {
    const key = symbol + "-" + interval + "-" + date;
    if (online) {
      if (!cache.has(key)) {
        await wait(500);
        cache.set(key, await source.candles(symbol, interval, date));
      }
      return cache.get(key);
    }
    const raw = JSON.parse(
      readFileSync(join("test-results/public-recovery", key + ".json"), "utf8"),
    );
    assert.equal(raw.status, 0);
    return candle.array().parse(raw.data);
  },
};
const file = join(
  mkdtempSync(join(tmpdir(), "alchemy-replay-")),
  "isolated.sqlite",
);
const first = openSandbox(file);
first.close();
const seed = new DatabaseSync(file);
for (const [symbol, time] of [
  ["BTC", 1797641940000],
  ["ETH", 1797638340000],
])
  seed.prepare("insert into sandbox_progress values(?,?)").run(symbol, time);
seed.close();
const now = Date.UTC(2026, 11, 26, 5);
let previous;
for (let pass = 1; pass <= 3; pass++) {
  const ledger = openSandbox(file);
  const report = await collectMinutes(
    provider,
    await provider.symbols(),
    now,
    async (_, rows) => {
      assert.ok(rows.every((r) => !("kind" in r)));
    },
    (s) => ledger.checkpoint(s),
    async (s, rows, target, gap) => {
      const result = ledger.advance(s, rows, now, now, target, gap);
      console.log({ pass, s, ...result });
    },
  );
  ledger.close();
  const db = new DatabaseSync(file, { readOnly: true });
  assert.equal(
    db.prepare("pragma integrity_check").get().integrity_check,
    "ok",
  );
  const count = db.prepare("select count(*) n from sandbox_fill").get().n;
  console.log(
    report.map((r) => [r.symbol, r.missing, r.quality?.excluded, r.failed]),
  );
  assert.ok(report.every((r) => !r.failed && r.missing === 0));
  assert.deepEqual(
    report.map((r) => r.quality.excluded),
    [
      [70, 130],
      [70, 131],
      [0, 0],
    ][pass - 1],
  );
  for (const symbol of ["BTC", "ETH"]) {
    for (const day of [19, 26]) {
      const from = Date.UTC(2026, 11, day, symbol === "BTC" ? 1 : 0);
      const eligible = Date.UTC(
        2026,
        11,
        day,
        2,
        symbol === "ETH" && day === 26 ? 31 : 30,
      );
      assert.equal(
        db
          .prepare(
            "select count(*) n from sandbox_fill where symbol=? and open_time>=? and open_time<?",
          )
          .get(symbol, from, eligible).n,
        0,
      );
    }
  }
  if (pass === 3) {
    assert.equal(count, previous);
    assert.ok(
      db
        .prepare("select * from sandbox_progress")
        .all()
        .every((r) => r.open_time === now - 60000),
    );
    assert.equal(
      db
        .prepare("select count(*) n from sandbox_fill where mode!='replay'")
        .get().n,
      0,
    );
  }
  previous = count;
  db.close();
}
console.log("ISOLATED_REPLAY_PASS");
