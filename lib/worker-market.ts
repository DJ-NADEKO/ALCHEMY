import { Decimal } from "decimal.js";
import { z } from "zod";
import { candle } from "./domain.ts";

export const workerBatch = z.strictObject({
  symbol: z.enum(["BTC", "ETH"]),
  interval: z.literal("1min"),
  candles: z.array(candle.strict()).min(1).max(300),
});

export function validateWorkerBatch(input: unknown, now: number) {
  const result = workerBatch.safeParse(input);
  if (!result.success) return null;
  const seen = new Set<string>();
  for (const row of result.data.candles) {
    const time = Number(row.openTime);
    if (
      time < Date.UTC(2021, 3, 14, 21) ||
      time % 60_000 !== 0 ||
      time + 60_000 > now ||
      seen.has(row.openTime) ||
      [row.open, row.high, row.low, row.close, row.volume].some(
        (value) => value.length > 40,
      )
    )
      return null;
    const [open, high, low, close] = [
      row.open,
      row.high,
      row.low,
      row.close,
    ].map((value) => new Decimal(value));
    if (
      !low.gt(0) ||
      low.gt(open) ||
      low.gt(close) ||
      high.lt(open) ||
      high.lt(close)
    )
      return null;
    seen.add(row.openTime);
  }
  return result.data;
}
