import { Decimal } from "decimal.js";
import {
  asset,
  intervalSchema,
  marketDate,
  validDate,
  type Asset,
  type Candle,
  type DataProvider,
} from "./domain.ts";

import { cache } from "./cache.ts";

type SaveCandles = (
  symbol: Asset,
  interval: import("./domain.ts").Interval,
  rows: Candle[],
  started: number,
) => Promise<void>;
export function createMarketService(
  provider: DataProvider,
  persist: SaveCandles,
) {
  const symbols = cache<Asset[]>(300000);
  const history = cache<Candle[]>(25000);
  const health = cache<string>(25000);
  const quotes = cache<
    {
      symbol: Asset;
      last: string | null;
      change: string | null;
      timestamp: string | null;
    }[]
  >(25000);
  const reference = cache<Candle[]>(60000);
  return async function market(kind: string, params: URLSearchParams) {
    if (kind === "health") return health("status", provider.status);
    const available = await symbols("spot", provider.symbols);
    if (kind === "symbols") return available;
    if (kind === "tickers") {
      const result = await quotes("ticker", async () => {
        const ticks = await provider.tickers();
        const rows = [];
        for (const symbol of available.data) {
          const tick = ticks.find((t) => t.symbol === symbol);
          let change: string | null = null;
          if (tick) {
            const target = Date.parse(tick.timestamp) - 86400000;
            const date = marketDate("1min", target);
            try {
              const ref = await reference(symbol + date, () =>
                provider.candles(symbol, "1min", date),
              );
              const price = ref.data.find(
                (c) =>
                  Number(c.openTime) === Math.floor(target / 60000) * 60000,
              )?.open;
              if (price && !new Decimal(price).isZero())
                change = new Decimal(tick.last)
                  .div(price)
                  .minus(1)
                  .times(100)
                  .toFixed(2);
            } catch {
              /* Missing comparison is displayed explicitly. */
            }
          }
          rows.push({
            symbol,
            last: tick?.last ?? null,
            timestamp: tick?.timestamp ?? null,
            change,
          });
        }
        return rows;
      });
      return { ...result, stale: result.stale || available.stale };
    }
    const symbol = asset.safeParse(params.get("symbol"));
    const interval = intervalSchema.safeParse(params.get("interval"));
    if (
      kind !== "candles" ||
      !symbol.success ||
      !interval.success ||
      !available.data.includes(symbol.data)
    )
      throw new RangeError();
    const date = params.get("date") ?? marketDate(interval.data);
    if (!validDate(interval.data, date)) throw new RangeError();
    const result = await history(
      [symbol.data, interval.data, date].join("/"),
      async () => {
        const start = Date.now();
        const data = await provider.candles(symbol.data, interval.data, date);
        await persist(symbol.data, interval.data, data, start);
        return data;
      },
    );
    return { ...result, stale: result.stale || available.stale };
  };
}
