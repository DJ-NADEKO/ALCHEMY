import { test } from "node:test";
import assert from "node:assert/strict";
import { choosePair, pilotCaps } from "../lib/portfolio/lab-suggestion.ts";
import { labPolicy } from "../lib/portfolio/lab-policy.ts";
const now = Date.now();
const btc = {
  symbol: "BTC",
  bid: "10000",
  ask: "10006",
  timestamp: new Date(now).toISOString(),
};
const eth = { ...btc, symbol: "ETH", ask: "10003" };
test("両銘柄の新しい気配だけを比較し、上限超過・古い・逆転・重複を拒否", () => {
  assert.equal(choosePair([eth, btc], now, 3).symbol, "ETH");
  for (const rows of [
    [btc],
    [btc, btc],
    [btc, { ...eth, bid: "0" }],
    [eth, { ...btc, ask: "1" }],
  ])
    assert.throws(() => choosePair(rows, now, 10));
  for (const age of [-1, 30001])
    assert.throws(() => choosePair([btc, eth], now + age, 10));
  assert.throws(() => choosePair([btc, eth], now, 2), /WIDE/);
});
test("おまかせで入力済みの枠を増やさず、既存条件は引き続き読める", () => {
  const limits = pilotCaps("500", "50", "30.1", "40");
  assert.deepEqual(limits, {
    orderLimit: "30.1",
    dailyAmount: "30.1",
    dailyCount: "1",
  });
  assert.throws(() => pilotCaps("", "1", "", ""));
  const old = {
    ...limits,
    symbol: "BTC",
    budget: "500",
    dailyLoss: "50",
    dailyCount: 1,
    onStop: "cancel",
  };
  assert.ok(labPolicy.safeParse(old).success);
  assert.equal(
    labPolicy.parse({ ...old, runtime: "continuous" }).runtime,
    "continuous",
  );
  assert.equal(labPolicy.parse({ ...old, hours: 1 }).runtime, undefined);
  assert.ok(
    !labPolicy.safeParse({ ...old, runtime: "continuous", hours: 1 }).success,
  );
  assert.ok(!labPolicy.safeParse({ ...old, runtime: "unknown" }).success);
  for (const bad of [{ maxSpreadBps: 26 }, { ttlSeconds: 9 }, { hours: 25 }])
    assert.ok(!labPolicy.safeParse({ ...old, ...bad }).success);
});
