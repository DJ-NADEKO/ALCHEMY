import { Decimal } from "decimal.js";
import { compareStrategies } from "./backtest.ts";

export function evaluateSandbox(
  ...input: Parameters<typeof compareStrategies>
) {
  const run = compareStrategies(...input);
  if (!run) return null;
  return {
    version: 1,
    from: run.from,
    to: run.to,
    strategies: {
      cash: { profit: "0.00", drawdown: "0.00", trades: 0 },
      hold: run.hold,
      average: run.average,
    },
    averageExcessVsHoldJPY: new Decimal(run.average.profit)
      .minus(run.hold.profit)
      .toFixed(2),
  };
}
