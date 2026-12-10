import { Decimal } from "decimal.js";
import { endTime, type Candle, type Interval } from "./domain.ts";
import { movingAverage20 } from "./technical.ts";

export const backtestSettings = {
  version: 1,
  initialCash: "100000",
  fee: "0.001",
  slippage: "0.001",
};

export function compareStrategies(
  rows: Candle[],
  interval: Interval,
  asOf: number,
  settings = backtestSettings,
) {
  const candles = rows.filter(
    (row) => endTime(Number(row.openTime), interval) <= asOf,
  );
  if (candles.length < 21) return null;
  for (const [index, row] of candles.entries()) {
    if (!new Decimal(row.open).gt(0) || !new Decimal(row.close).gt(0))
      return null;
    if (
      index > 0 &&
      endTime(Number(candles[index - 1].openTime), interval) !==
        Number(row.openTime)
    )
      return null;
  }

  const { initialCash, fee, slippage } = settings;
  if (
    ![initialCash, fee, slippage].every((value) => /^\d+(\.\d+)?$/.test(value))
  )
    return null;
  const initial = new Decimal(initialCash);
  if (
    !initial.isFinite() ||
    !initial.gt(0) ||
    new Decimal(fee).gte(1) ||
    new Decimal(slippage).gte(1)
  )
    return null;
  const buyCost = new Decimal(1).plus(slippage).times(new Decimal(1).plus(fee));
  const sellProceeds = new Decimal(1)
    .minus(slippage)
    .times(new Decimal(1).minus(fee));

  function simulate(useAverage: boolean) {
    let cash = initial;
    let quantity = new Decimal(0);
    let peak = initial;
    let drawdown = new Decimal(0);
    let trades = 0;
    let equity = initial;
    for (let index = 20; index < candles.length; index++) {
      const row = candles[index];
      const previous = candles[index - 1];
      const average = movingAverage20(
        candles.slice(index - 20, index),
        interval,
        Number(row.openTime),
      )!;
      const hold = !useAverage || new Decimal(previous.close).gt(average);
      if (hold && cash.gt(0)) {
        quantity = cash.div(new Decimal(row.open).times(buyCost));
        cash = new Decimal(0);
        trades++;
      } else if (!hold && quantity.gt(0)) {
        cash = quantity.times(row.open).times(sellProceeds);
        quantity = new Decimal(0);
        trades++;
      }
      equity = cash.plus(quantity.times(row.close).times(sellProceeds));
      peak = Decimal.max(peak, equity);
      drawdown = Decimal.max(drawdown, peak.minus(equity).div(peak));
    }
    return {
      profit: equity.minus(initial).toFixed(2),
      drawdown: drawdown.times(100).toFixed(2),
      trades,
    };
  }

  return {
    from: Number(candles[20].openTime),
    to: endTime(Number(candles.at(-1)!.openTime), interval),
    hold: simulate(false),
    average: simulate(true),
  };
}
