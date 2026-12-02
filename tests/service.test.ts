import test from "node:test";
import assert from "node:assert/strict";
import { createMarketService } from "../lib/market-service.ts";
import type { DataProvider, Candle } from "../lib/domain.ts";
test("モックDataProviderで変動率・欠損・保存境界を検証", async () => {
  const time = Date.parse("2025-02-10T12:00:00Z");
  const candle: Candle = {
    openTime: String(time - 86400000),
    open: "100",
    high: "101",
    low: "99",
    close: "100",
    volume: "1",
  };
  const provider: DataProvider = {
    symbols: async () => ["BTC", "ETH"],
    status: async () => "OPEN",
    tickers: async () => [
      {
        symbol: "BTC",
        last: "100.25",
        timestamp: new Date(time).toISOString(),
      },
    ],
    candles: async () => [candle],
  };
  let writes = 0;
  const market = createMarketService(provider, async (_, interval, rows) => {
    writes++;
    assert.equal(interval, "1day");
    assert.deepEqual(rows, [candle]);
  });
  const quotes = await market("tickers", new URLSearchParams());
  assert.deepEqual(quotes.data, [
    {
      symbol: "BTC",
      last: "100.25",
      timestamp: new Date(time).toISOString(),
      change: "0.25",
    },
    { symbol: "ETH", last: null, change: null, timestamp: null },
  ]);
  const params = new URLSearchParams({
    symbol: "BTC",
    interval: "1day",
    date: "2025",
  });
  await Promise.all([market("candles", params), market("candles", params)]);
  assert.equal(writes, 1);
  params.set("symbol", "SOL");
  await assert.rejects(market("candles", params), RangeError);
});
