import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backtestSettings } from "../lib/backtest.ts";
import { compareStrategies } from "../lib/backtest.ts";

test("保存JSONを再計算し、保存結果の不一致と未対応の版を検出する", () => {
  const start = Date.UTC(2025, 0, 1);
  const candles = Array.from({ length: 22 }, (_, index) => ({
    openTime: String(start + index * 60000),
    open: "100",
    high: "100",
    low: "100",
    close: "100",
    volume: "1",
  }));
  const asOf = start + 22 * 60000;
  const result = compareStrategies(candles, "1min", asOf);
  assert.ok(result);
  const saved = {
    symbol: "BTC",
    interval: "1min",
    fetchedAt: new Date(asOf).toISOString(),
    settings: { ...backtestSettings },
    candles,
    result,
  };
  const directory = mkdtempSync(join(tmpdir(), "alchemy-replay-"));
  try {
    const file = join(directory, "experiment.json");
    function replay(...args: string[]) {
      writeFileSync(file, JSON.stringify(saved));
      return spawnSync(
        process.execPath,
        [
          "--experimental-strip-types",
          "scripts/replay-backtest.mjs",
          file,
          ...args,
        ],
        { encoding: "utf8" },
      );
    }
    const success = replay();
    assert.equal(success.status, 0, success.stderr);
    const split = new Date(start + 21 * 60000).toISOString();
    const divided = replay(split);
    assert.equal(divided.status, 0, divided.stderr);
    const [before, after] = JSON.parse(
      divided.stdout.slice(divided.stdout.indexOf("[")),
    );
    assert.equal(before.to, split);
    assert.equal(after.from, split);
    assert.equal(after.excessProfitJPY, "399.20");
    assert.equal(replay(new Date(start).toISOString()).status, 1);
    saved.result.hold.profit = "999.00";
    assert.match(replay().stderr, /一致しません/);
    saved.settings.version++;
    assert.match(replay().stderr, /計算方式の版/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("当日の終値を始値の売買判断に使わず、確定足と売買費用を反映する", () => {
  const start = Date.UTC(2025, 0, 1);
  const rows = Array.from({ length: 22 }, (_, index) => ({
    openTime: String(start + index * 60000),
    open: "100",
    high: "200",
    low: "100",
    close: index === 20 ? "200" : "100",
    volume: "1",
  }));
  assert.equal(compareStrategies(rows, "1min", start + 20 * 60000), null);
  const first = compareStrategies(rows, "1min", start + 21 * 60000);
  assert.deepEqual(first?.average, {
    profit: "0.00",
    drawdown: "0.00",
    trades: 0,
  });
  assert.equal(first?.hold.profit, "99201.60");
  const second = compareStrategies(rows, "1min", start + 22 * 60000);
  assert.deepEqual(second?.average, {
    profit: "-399.20",
    drawdown: "0.40",
    trades: 1,
  });
  assert.equal(
    compareStrategies(
      rows.filter((_, i) => i !== 5),
      "1min",
      start + 22 * 60000,
    ),
    null,
  );
});
