import { Decimal } from "decimal.js";
import { endTime, type Candle, type Interval } from "./domain.ts";

// The market provider returns unique candles ordered by open time.
export function movingAverage20(
  rows: Candle[],
  interval: Interval,
  asOf: number,
) {
  const closed = rows.filter(
    (row) => endTime(Number(row.openTime), interval) <= asOf,
  );
  const window = closed.slice(-20);
  if (window.length !== 20) return null;
  for (let i = 1; i < window.length; i++) {
    if (
      endTime(Number(window[i - 1].openTime), interval) !==
      Number(window[i].openTime)
    )
      return null;
  }
  return window
    .reduce((sum, row) => sum.plus(row.close), new Decimal(0))
    .div(20);
}
