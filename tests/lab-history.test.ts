import test from "node:test";
import assert from "node:assert/strict";
import { probeOrderHistory } from "../lib/portfolio/provider.ts";
const env = {
  GMO_API_KEY: "mock",
  GMO_API_SECRET: "mock",
  GMO_READ_SCOPES: "fills,orders,lookup",
};
const fill = {
  symbol: "BTC",
  orderId: 71,
  executionId: 72,
  side: "BUY",
  price: "101",
  size: "1",
  fee: "0",
  timestamp: "2026-01-01T00:00:00Z",
};
test("参照権限が揃わないと履歴照会を開始しない", async () => {
  for (const scopes of ["fills,lookup", "orders,lookup", "fills,orders"]) {
    let calls = 0;
    assert.equal(
      (
        await probeOrderHistory(
          { ...env, GMO_READ_SCOPES: scopes },
          async () => {
            calls++;
            throw Error();
          },
        )
      ).status,
      "DISABLED",
    );
    assert.equal(calls, 0);
  }
});
test("本人の最新約定からのみIDを選び、GETで注文と約定を照合する", async () => {
  const log: string[] = [];
  const result = await probeOrderHistory(env, async (url, init) => {
    const u = new URL(String(url));
    assert.equal(init?.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(u.origin, "https://api.coin.z.com");
    log.push(u.pathname + u.search);
    return Response.json({ status: 0, data: { list: [fill] } });
  });
  assert.deepEqual(log, [
    "/private/v1/latestExecutions?symbol=BTC&page=1&count=1",
    "/private/v1/orders?orderId=71",
    "/private/v1/executions?executionId=72",
  ]);
  assert.deepEqual(result, { status: "HISTORY_MATCH", symbol: "BTC" });
});
test("履歴なし・銘柄相違・建玉・IDや手数料の不一致・認証拒否は通過しない", async () => {
  for (const [index, invalid] of [
    [0, {}],
    [0, { list: [] }],
    [0, { list: [{ ...fill, symbol: "ETH" }] }],
    [0, { list: [{ ...fill, positionId: 2 }] }],
    [1, { list: [{ ...fill, orderId: 1 }] }],
    [2, { list: [{ ...fill, fee: "9" }] }],
    [1, null],
  ] as const) {
    let calls = 0;
    const result = await probeOrderHistory(env, async () => {
      const n = calls++;
      if (n === index && invalid === null)
        return new Response("sensitive", { status: 403 });
      return Response.json({
        status: 0,
        data: n === index || index === 0 ? invalid : { list: [fill] },
      });
    });
    assert.notEqual(result.status, "HISTORY_MATCH");
    assert.doesNotMatch(
      JSON.stringify(result),
      /sensitive|mock|orderId|executionId|price|fee/,
    );
    if (invalid === null) assert.equal(calls, 2);
  }
});
