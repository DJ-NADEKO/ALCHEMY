import { z } from "zod";
import { candidates, candle, ticker } from "./domain.ts";
import type { DataProvider } from "./domain.ts";

export function gmo(
  request: typeof fetch = fetch,
  pause = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms)),
): DataProvider {
  async function read<T>(path: string, schema: z.ZodType<T>) {
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await request("https://api.coin.z.com/public/v1/" + path, {
          signal: AbortSignal.timeout(4500),
          cache: "no-store",
        });
      } catch (error) {
        if (attempt >= 2) throw error;
        await pause(300 * 2 ** attempt);
        continue;
      }
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        const seconds = Number(response.headers.get("Retry-After"));
        if (seconds > 3) throw Error("rate limit");
        await pause(Math.max(seconds * 1000 || 0, 300 * 2 ** attempt));
        continue;
      }
      if (!response.ok) throw Error("GMO HTTP " + response.status);
      return z
        .object({ status: z.literal(0), data: schema })
        .parse(await response.json()).data;
    }
  }
  return {
    async symbols() {
      const rules = await read(
        "symbols",
        z.array(z.object({ symbol: z.string() })),
      );
      return candidates.filter((s) => rules.some((r) => r.symbol === s));
    },
    async tickers() {
      return (await read("ticker", z.array(ticker))).filter((t) =>
        candidates.some((s) => s === t.symbol),
      );
    },
    async candles(symbol, interval, date) {
      const rows = await read(
        "klines?" + new URLSearchParams({ symbol, interval, date }),
        z.array(candle),
      );
      return [...new Map(rows.map((row) => [row.openTime, row])).values()].sort(
        (a, b) => a.openTime.localeCompare(b.openTime),
      );
    },
    async status() {
      return (
        await read(
          "status",
          z.object({ status: z.enum(["OPEN", "PREOPEN", "MAINTENANCE"]) }),
        )
      ).status;
    },
  };
}
