import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMinutes } from "../lib/market-normalization.ts";
import { collectMinutes } from "../lib/market-collector.ts";
import { openSandbox } from "../scripts/sandbox-ledger.mjs";
import type { Candle, DataProvider } from "../lib/domain.ts";

const minute = 60_000;
const hour = 60 * minute;
const start = Date.parse("2026-12-10T21:00:00Z");
const at = (offset: number) => start + offset * minute;
const bar = (time: number, volume = "1", price = "10"): Candle => ({
  openTime: String(time),
  open: price,
  high: price,
  low: price,
  close: price,
  volume,
});

test("only reconciled closed buckets fill gaps, retaining a causal previous close", () => {
  const source = new Map([
    [at(0), bar(at(0))],
    [at(59), bar(at(59), "1", "12")],
  ]);
  const aggregate = { ...bar(start, "2"), high: "12", close: "12" };
  const hours = new Map([[start, aggregate]]);
  const result = normalizeMinutes(
    source,
    hours,
    () => false,
    start,
    start + hour,
    start + hour,
  );
  assert.equal(result.quality.real, 2);
  assert.equal(result.quality.noTrade, 58);
  assert.equal(result.candles[58].close, "10");
  assert.equal(result.candles[59].close, "12");
  assert.equal(source.size, 2);
  assert.equal(
    normalizeMinutes(source, hours, () => false, start, start + hour, at(59))
      .quality.unclosed,
    1,
  );
  assert.equal(
    normalizeMinutes(source, hours, () => false, start, at(59), at(59)).quality
      .noTrade,
    0,
  );
  hours.set(start, { ...aggregate, volume: "3" });
  assert.equal(
    normalizeMinutes(
      source,
      hours,
      () => false,
      start,
      start + hour,
      start + hour,
    ).quality.unknown,
    58,
  );
});

test("empty evidence and an unavailable day never create fills; first close cannot come from the future", () => {
  const raw = new Map([[at(59), bar(at(59))]]);
  const hours = new Map([[start, bar(start)]]);
  assert.equal(
    normalizeMinutes(raw, hours, () => false, start, start + hour, start + hour)
      .quality.unknown,
    59,
  );
  const down = normalizeMinutes(
    new Map(),
    new Map(),
    () => true,
    start,
    start + hour,
    start + hour,
  );
  assert.equal(down.quality.unavailable, 60);
  assert.equal(down.candles.length, 0);
  assert.equal(down.firstGap, "unavailable");
});

test("ledger advances through long verified no-trade spans without executing on synthetic candles", () => {
  const directory = mkdtempSync(join(tmpdir(), "alchemy-normalization-"));
  const path = join(directory, "ledger.sqlite");
  let ledger = openSandbox(path);
  try {
    const raw = new Map([
      [at(0), bar(at(0))],
      [at(59), bar(at(59))],
    ]);
    const hours = new Map([[start, bar(start, "2")]]);
    const { candles } = normalizeMinutes(
      raw,
      hours,
      () => false,
      start,
      start + hour,
      start + hour,
    );
    const initial = ledger.advance(
      "BTC",
      candles.slice(0, 21),
      at(60),
      at(0),
      at(20),
    );
    assert.equal(initial.last, at(20));
    ledger.close();
    ledger = openSandbox(path);
    // A synthetic minute cannot buy HODL; the first eligible trade occurs at minute 59.
    assert.equal(
      ledger.advance(
        "BTC",
        candles.slice(0, 59),
        at(60),
        at(0),
        at(59),
        "unknown",
      ).blocked,
      true,
    );
    assert.equal(
      ledger.advance("BTC", candles, at(60), at(0), at(59)).processed,
      1,
    );
    assert.equal(
      ledger.advance("BTC", candles, at(60), at(0), at(59)).processed,
      0,
    );
    const reader = new DatabaseSync(path);
    try {
      assert.deepEqual(
        reader
          .prepare("select open_time, strategy, mode from sandbox_fill")
          .all()
          .map((row) => ({ ...row })),
        [{ open_time: at(59), strategy: "hold", mode: "replay" }],
      );
    } finally {
      reader.close();
    }
  } finally {
    ledger.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("market collection separates raw persistence from normalized series at the GMO date boundary", async () => {
  const provider: DataProvider = {
    symbols: async () => ["BTC"],
    status: async () => "OPEN",
    tickers: async () => [],
    candles: async (_symbol, interval, date) => {
      if (date === "20261210") return [];
      return interval === "1hour"
        ? [bar(start, "2")]
        : [bar(start), bar(at(59))];
    },
  };
  const report = await collectMinutes(
    provider,
    ["BTC"],
    at(60),
    async (_symbol, raw) => {
      assert.equal(raw.length, 2);
      assert.equal(Object.hasOwn(raw[0], "kind"), false);
    },
    () => at(19),
    async (_symbol, rows, target) => {
      assert.equal(rows.filter((row) => row.kind === "no_trade").length, 58);
      assert.equal(target, at(59));
    },
  );
  assert.equal(report[0].missing, 0);
  assert.equal(report[0].coverage, 1);
});

test("continuous minute candles need no aggregate, while failed minute requests remain unavailable", async () => {
  const source = new Map(
    Array.from({ length: 60 }, (_, i) => [at(i), bar(at(i))]),
  );
  assert.equal(
    normalizeMinutes(source, new Map(), () => false, start, at(60), at(60))
      .quality.real,
    60,
  );
  const provider: DataProvider = {
    symbols: async () => ["BTC"],
    status: async () => "OPEN",
    tickers: async () => [],
    candles: async (_symbol, interval, date) => {
      if (date === "20261211" && interval === "1min") throw Error("timeout");
      return [];
    },
  };
  const report = await collectMinutes(
    provider,
    ["BTC"],
    at(60),
    async () => {
      assert.fail("failed minutes cannot be saved");
    },
    () => at(19),
    async (_symbol, series, _target, reason) => {
      assert.equal(series.length, 0);
      assert.equal(reason, "unavailable");
    },
  );
  assert.equal(report[0].quality?.unavailable, 60);
  assert.equal(report[0].failed, true);
});

test("確認済み休止枠は前後のOHLCV一致を要求し、再開後20分間は約定しない", () => {
  const from = Date.UTC(2026, 11, 19, 0);
  const resume = from + 130 * minute;
  const end = from + 3 * hour;
  const raw = new Map([
    [from - hour, bar(from - hour)],
    [resume, bar(resume)],
  ]);
  const hours = new Map([
    [from - hour, bar(from - hour)],
    [from + 2 * hour, bar(from + 2 * hour)],
  ]);
  const check = (symbol = "ETH", bad = false) =>
    normalizeMinutes(
      raw,
      hours,
      () => bad,
      from - 20 * minute,
      end,
      end,
      symbol,
    );
  assert.equal(check("ETH", true).quality.excluded, 0);
  assert.equal(check("SOL").quality.excluded, 0);
  raw.set(from, bar(from));
  assert.equal(check().quality.excluded, 0);
  raw.delete(from);
  hours.set(from + 2 * hour, bar(from + 2 * hour, "2"));
  assert.equal(check().quality.excluded, 0);
  hours.set(from + 2 * hour, bar(from + 2 * hour));
  const result = check();
  assert.equal(result.quality.excluded, 130);
  assert.equal(result.quality.unknown, 0);
  assert.equal(result.candles[20].resumedAfter, from);
  const directory = mkdtempSync(join(tmpdir(), "alchemy-reopen-"));
  const path = join(directory, "ledger.sqlite");
  const ledger = openSandbox(path);
  const db = new DatabaseSync(path);
  try {
    db.prepare("insert into sandbox_progress values('ETH',?)").run(
      from - minute,
    );
    assert.equal(
      ledger.advance("ETH", result.candles.slice(0, 40), end, end, end - minute)
        .blocked,
      true,
    );
    assert.equal(ledger.checkpoint("ETH"), from - minute);
    assert.equal(
      ledger.advance(
        "ETH",
        result.candles.filter((r) => Number(r.openTime) !== resume + minute),
        end,
        end,
        end - minute,
      ).blocked,
      true,
    );
    assert.equal(ledger.checkpoint("ETH"), from - minute);
    assert.equal(
      ledger.advance("ETH", result.candles, end, end, end - minute).blocked,
      false,
    );
    assert.equal(ledger.checkpoint("ETH"), end - minute);
    assert.equal(db.prepare("select count(*) n from sandbox_fill").get()?.n, 0);
    assert.equal(
      ledger.advance("ETH", result.candles, end, end, end - minute).processed,
      0,
    );
  } finally {
    db.close();
    ledger.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
