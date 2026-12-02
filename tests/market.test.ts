import test from "node:test";
import assert from "node:assert/strict";
import { gmo } from "../lib/gmo.ts";
import { cache } from "../lib/cache.ts";
import { marketDate, validDate, decimal } from "../lib/domain.ts";
const ok = (data: unknown) => Response.json({ status: 0, data });
test("営業日は日本時間6時切替。年境界・無効日付を検出", () => {
  const boundary = Date.parse("2025-12-31T21:00:00Z");
  assert.equal(marketDate("1min", boundary - 1), "20251231");
  assert.equal(marketDate("1min", boundary), "20260101");
  assert.equal(marketDate("1day", boundary), "2026");
  assert.equal(validDate("1min", "20250230"), false);
  assert.equal(validDate("1day", "20251231"), false);
  assert.equal(
    decimal.parse("123456789012345678.00000001"),
    "123456789012345678.00000001",
  );
});
test("429・503・タイムアウト後の再取得と候補現物の選別", async () => {
  for (const status of [429, 503, 0]) {
    let count = 0;
    const provider = gmo(
      async () => {
        if (count++ === 0) {
          if (!status) throw new DOMException("timeout", "TimeoutError");
          return new Response(null, { status });
        }
        return ok([{ symbol: "BTC" }, { symbol: "BTC_JPY" }]);
      },
      async () => {},
    );
    assert.deepEqual(await provider.symbols(), ["BTC"]);
    assert.equal(count, 2);
  }
});
test("不正応答とAPIエラーを拒否、再試行は最大3回", async () => {
  for (const value of [
    { status: 0, data: [{ symbol: "BTC", last: null }] },
    { status: 1, messages: [{ message_code: "ERR" }] },
  ])
    await assert.rejects(gmo(async () => Response.json(value)).tickers());
  let count = 0;
  await assert.rejects(
    gmo(
      async () => {
        count++;
        return new Response(null, { status: 500 });
      },
      async () => {},
    ).status(),
  );
  assert.equal(count, 3);
});
test("重複足の正規化と公式クエリ", async () => {
  const row = {
    openTime: "1618588800000",
    open: "10",
    high: "12",
    low: "9",
    close: "11",
    volume: "0.010",
  };
  const provider = gmo(async (url) => {
    assert.equal(
      String(url),
      "https://api.coin.z.com/public/v1/klines?symbol=BTC&interval=1min&date=20210417",
    );
    return ok([row, { ...row, close: "12" }]);
  });
  assert.deepEqual(await provider.candles("BTC", "1min", "20210417"), [
    { ...row, close: "12" },
  ]);
});
test("同時取得を集約し、失敗時は最終成功時刻を保持", async () => {
  const get = cache<number>(0);
  let calls = 0;
  const all = await Promise.all([
    get("a", async () => ++calls),
    get("a", async () => ++calls),
  ]);
  assert.equal(calls, 1);
  const stale = await get("a", async () => {
    throw Error();
  });
  assert.deepEqual(stale, { ...all[0], stale: true });
  await assert.rejects(
    get("b", async () => {
      throw Error();
    }),
  );
});
