import { Decimal } from "decimal.js";
import { z } from "zod";
import { quantity } from "./model.ts";

const D = Decimal.clone({ precision: 100 });
const quote = z.object({
  symbol: z.enum(["BTC", "ETH"]),
  ask: quantity,
  bid: quantity,
  timestamp: z.iso.datetime(),
});
export function choosePair(data: unknown, now: number, cap: number) {
  const rows = z.array(quote).length(2).parse(data);
  if (
    new Set(rows.map((r) => r.symbol)).size !== 2 ||
    !Number.isInteger(cap) ||
    cap < 1 ||
    cap > 25
  )
    throw Error("INVALID");
  const sorted = rows
    .map(({ symbol, bid, ask, timestamp }) => {
      const age = now - Date.parse(timestamp);
      if (age < 0 || age > 30000 || !new D(bid).gt(0) || new D(ask).lt(bid))
        throw Error("STALE");
      return {
        symbol,
        timestamp,
        spread: new D(ask).div(bid).minus(1).times(10000),
      };
    })
    .sort((a, b) => a.spread.cmp(b.spread) || a.symbol.localeCompare(b.symbol));
  if (sorted[0].spread.gt(cap)) throw Error("WIDE");
  return {
    symbol: sorted[0].symbol,
    summary: sorted
      .map((r) => r.symbol + " " + r.spread.toFixed(2) + " bp")
      .join(" ／ "),
    at: Math.min(...rows.map((r) => Date.parse(r.timestamp))),
  };
}

export function pilotCaps(
  budget: string,
  loss: string,
  order: string,
  daily: string,
) {
  const amounts = [budget, loss, ...[order, daily].filter(Boolean)];
  if (amounts.some((a) => !quantity.safeParse(a).success || !new D(a).gt(0)))
    throw Error("LIMIT");
  const cap = D.min(...amounts).toFixed();
  return { orderLimit: cap, dailyAmount: cap, dailyCount: "1" };
}
