import assert from "node:assert/strict";
import test from "node:test";
import { movingAverage20 } from "../lib/technical.ts";

test("20本移動平均は取得時点の確定足のみを使い、欠損時は算出しない", () => {
  const start = Date.UTC(2025, 0, 1);
  const rows = Array.from({ length: 21 }, (_, i) => ({
    openTime: String(start + i * 60000),
    open: "1",
    high: "30",
    low: "1",
    close: String(i + 1),
    volume: "1",
  }));
  const asOf = start + 20 * 60000;
  assert.equal(movingAverage20(rows, "1min", asOf)?.toString(), "10.5");
  assert.equal(movingAverage20(rows, "1min", asOf - 1), null);
  assert.equal(
    movingAverage20(
      rows.filter((_, i) => i !== 10),
      "1min",
      asOf + 60000,
    ),
    null,
  );
});
