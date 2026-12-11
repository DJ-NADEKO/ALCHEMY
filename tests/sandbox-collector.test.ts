import assert from "node:assert/strict";
import test from "node:test";
import { collectMinutes } from "../lib/market-collector.ts";
import { evaluateSandbox } from "../lib/sandbox.ts";

const start = Date.parse("2026-12-10T20:59:00Z");
const bar = (time: number) => ({
  openTime: String(time),
  open: "100", high: "100", low: "100", close: "100", volume: "1",
});

test("collector checks both GMO dates, excludes open bars and retries missing bars on the next run", async () => {
  const dates: string[] = [];
  const now = start + 120_000;
  let repaired = false;
  const provider = {
    symbols: async () => ["BTC"] as const as ["BTC"],
    status: async () => "OPEN",
    tickers: async () => [],
    candles: async (_symbol: string, _interval: string, date: string) => {
      dates.push(date);
      return [bar(start), bar(now), ...(repaired ? [bar(start + 60_000)] : [])];
    },
  };
  const save = async () => {};
  const first = await collectMinutes(provider, ["BTC", "ETH"], now, save);
  assert.deepEqual(dates, ["20261210", "20261211"]);
  assert.equal(first[0].saved, 1);
  assert.equal(first[1].failed, true);
  repaired = true;
  const second = await collectMinutes(provider, ["BTC"], now, save);
  assert.equal(second[0].saved, 2);
});

test("sandbox shares the evaluation period and rejects discontinuous data", () => {
  const rows = Array.from({ length: 22 }, (_, i) => bar(start + i * 60_000));
  const now = start + rows.length * 60_000;
  const report = evaluateSandbox(rows, "1min", now);
  assert.equal(report?.strategies.cash.profit, "0.00");
  assert.equal(report?.strategies.hold.trades, 1);
  assert.equal(report?.strategies.average.trades, 0);
  assert.equal(evaluateSandbox(rows.filter((_, i) => i !== 1), "1min", now), null);
});

test("collector starts from the saved checkpoint across a multi-day outage", async () => {
  const dates: string[] = [];
  const provider = {
    symbols: async (): Promise<["BTC"]> => ["BTC"],
    status: async () => "OPEN",
    tickers: async () => [],
    candles: async (_symbol: string, _interval: string, date: string) => {
      dates.push(date);
      return [];
    },
  };
  const report = await collectMinutes(provider, ["BTC"], start + 3 * 86400000, async () => {
    assert.fail("an empty response must not advance the ledger");
  }, () => start);
  assert.deepEqual(dates, ["20261210", "20261211", "20261212", "20261213"]);
  assert.equal(report[0].missing, 3 * 1440 + 19);
  const expired = await collectMinutes(provider, ["BTC"], start, async () => {
    assert.fail("expired history must stop collection");
  }, () => Date.parse("2020-01-01T00:00:00Z"));
  assert.equal(expired[0].reason, "outside_configured_history");
});
