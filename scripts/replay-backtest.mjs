import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { Decimal } from "decimal.js";
import { asset, candle, decimal, intervalSchema } from "../lib/domain.ts";
import { backtestSettings, compareStrategies } from "../lib/backtest.ts";

import { evaluateSandbox } from "../lib/sandbox.ts";

const outcome = z.strictObject({
  profit: z.string(),
  drawdown: z.string(),
  trades: z.number().int().nonnegative(),
});
const experiment = z.object({
  symbol: asset,
  interval: intervalSchema,
  fetchedAt: z.iso.datetime(),
  settings: z.object({
    version: z.literal(backtestSettings.version),
    initialCash: decimal,
    fee: decimal,
    slippage: decimal,
  }),
  candles: z.array(candle).min(21),
  result: z.strictObject({
    from: z.number(),
    to: z.number(),
    hold: outcome,
    average: outcome,
  }),
});

try {
  if (![3, 4].includes(process.argv.length))
    throw Error(
      "使い方 npm run backtest:replay -- <保存したJSON> [検証開始UTC]",
    );
  const data = experiment.safeParse(
    JSON.parse(await readFile(process.argv[2], "utf8")),
  );
  if (!data.success)
    throw Error("保存形式または計算方式の版を確認してください。");
  const { candles, interval, fetchedAt, settings, result } = data.data;
  const recalculated = compareStrategies(
    candles,
    interval,
    Date.parse(fetchedAt),
    settings,
  );
  if (!isDeepStrictEqual(recalculated, result))
    throw Error("保存結果と再計算結果が一致しません。");
  console.log("保存結果と再計算結果が一致しました。");
  if (process.argv[3] !== undefined) {
    const boundary = z.iso.datetime().safeParse(process.argv[3]);
    if (!boundary.success)
      throw Error("検証開始はUTCのISO日時で指定してください。");
    const split = candles.findIndex(
      (row) => Number(row.openTime) === Date.parse(boundary.data),
    );
    if (split < 21)
      throw Error(
        "検証開始には評価期間内の足の開始時刻を指定し、先行期間にも評価用の足を確保してください。",
      );
    const periods = [
      ["先行期間", candles.slice(0, split)],
      ["検証期間", candles.slice(split - 20)],
    ];
    const report = periods.map(([label, rows]) => {
      const run = evaluateSandbox(
        rows,
        interval,
        Date.parse(fetchedAt),
        settings,
      );
      if (!run) throw Error("両期間に評価可能な確定足が必要です。");
      return {
        period: label,
        from: new Date(run.from).toISOString(),
        to: new Date(run.to).toISOString(),
        cash: run.strategies.cash,
        buyAndHold: run.strategies.hold,
        movingAverage: run.strategies.average,
        excessProfitJPY: new Decimal(run.strategies.average.profit)
          .minus(run.strategies.hold.profit)
          .toFixed(2),
      };
    });
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "再計算に失敗しました。",
  );
  process.exitCode = 1;
}
