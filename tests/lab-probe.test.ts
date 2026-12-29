import assert from "node:assert/strict";
import test from "node:test";
import { probeAccount } from "../lib/portfolio/lab-probe.ts";
const env = {
  GMO_API_KEY: "fake",
  GMO_API_SECRET: "dummy",
  GMO_READ_SCOPES: "balances,activeOrders",
};
const rows = ["JPY", "BTC", "ETH"].map((symbol) => ({
  symbol,
  amount: "100",
  available: "100",
}));
const now = Date.UTC(2026, 11, 25);
test("未決注文の応答不備を値なしで分類し、空と判定しない", async () => {
  const pagination = { currentPage: 1, count: 1 };
  for (const [code, data] of Object.entries({
    DATA: null,
    EMPTY_OBJECT: {},
    PAGINATION: { list: [] },
    NO_LIST: { pagination },
    LIST: { pagination, list: "private" },
    PAGE: { pagination: { ...pagination, currentPage: 2 }, list: [] },
    COUNT: { pagination: { ...pagination, count: 30 }, list: [] },
  })) {
    const result = await probeAccount(
      env,
      async () => state(),
      async (url, init) =>
        String(url).includes("/activeOrders")
          ? Response.json({ status: 0, data })
          : mock([])(url, init),
      () => now,
    );
    assert.equal(result.status, "INCONCLUSIVE");
    assert.equal(result.reason, "GMO_RESPONSE_" + code);
    assert.ok(!JSON.stringify(result).includes("private"));
  }
});
test("BTCの空オブジェクトはETHの独立照会を妨げず、両方とも合格扱いしない", async () => {
  for (const eth of [
    "EMPTY_OBJECT_UNVERIFIED",
    "EMPTY",
    "PENDING",
    "UNVERIFIED",
  ]) {
    const symbols: string[] = [];
    const result = await probeAccount(
      env,
      async () => state(),
      async (url, init) => {
        const symbol = new URL(String(url)).searchParams.get("symbol");
        if (symbol) symbols.push(symbol);
        if (
          symbol === "BTC" ||
          (symbol === "ETH" && eth === "EMPTY_OBJECT_UNVERIFIED")
        )
          return Response.json({ status: 0, data: {} });
        if (symbol === "ETH" && eth === "UNVERIFIED")
          return new Response(null, { status: 403 });
        return mock([], eth === "PENDING")(url, init);
      },
      () => now,
    );
    assert.deepEqual(symbols, [
      "BTC",
      "BTC",
      "ETH",
      ...(eth === "EMPTY_OBJECT_UNVERIFIED" ? ["ETH"] : []),
    ]);
    assert.equal(result.status, "INCONCLUSIVE");
    assert.ok("activeOrders" in result);
    assert.deepEqual(result.activeOrders, {
      BTC: "EMPTY_OBJECT_UNVERIFIED",
      ETH: eth,
    });
    assert.equal(result.phase, eth === "UNVERIFIED" ? "ETH" : "BTC");
  }
});
test("空オブジェクトの再照会は明示的な先頭ページだけを採用", async () => {
  for (const pending of [true, false]) {
    const log: string[] = [];
    const r = await probeAccount(
      env,
      async () => state(),
      async (url, init) => {
        const u = new URL(String(url));
        if (!u.pathname.endsWith("/activeOrders")) return mock([])(url, init);
        assert.equal(init?.method, "GET");
        log.push(u.search);
        return Response.json({
          status: 0,
          data: u.searchParams.has("count")
            ? {}
            : {
                pagination: { currentPage: 1, count: 100 },
                list: pending ? [{}] : [],
              },
        });
      },
      () => now,
    );
    assert.equal(r.status, pending ? "REVIEW" : "CHECKED");
    assert.deepEqual(
      log,
      ["BTC", "ETH"].flatMap((s) => [
        "?symbol=" + s + "&page=1&count=1",
        "?symbol=" + s + "&page=1",
      ]),
    );
  }
});
test("未決注文の認証拒否時も配分を照合し、同じ拒否を再試行しない", async () => {
  const log: string[] = [];
  const request: typeof fetch = async (url, init) => {
    if (String(url).includes("/activeOrders")) {
      log.push(new URL(String(url)).searchParams.get("symbol")!);
      return Response.json({
        status: 1,
        messages: [{ message_code: "ERR-5012", message_string: "hidden" }],
      });
    }
    return mock([])(url, init);
  };
  const raw = state();
  raw.allocations = [];
  const result = await probeAccount(
    env,
    async () => raw,
    request,
    () => now,
  );
  assert.deepEqual(log, ["BTC"]);
  assert.deepEqual(result, {
    status: "INCONCLUSIVE",
    phase: "BTC",
    reason: "GMO_ERR_5012",
    balances: "OK",
    comparison: "UNASSIGNED",
    activeOrders: { BTC: "UNVERIFIED", ETH: "NOT_CHECKED" },
  });
});
function state() {
  return {
    snapshots: [
      {
        captured_at: new Date(now).toISOString(),
        valuation: {
          details: rows.map((r) => ({
            asset: r.symbol,
            total: r.amount,
            available: r.available,
          })),
        },
      },
    ],
    runs: [{ status: "success", request: { unit: "balances" } }],
    allocations: rows.map((r) => ({ asset: r.symbol, core: "90", lab: "10" })),
  };
}
function mock(log: string[], pending = false): typeof fetch {
  return async (url, init) => {
    assert.equal(init?.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    const u = new URL(String(url));
    assert.equal(u.origin, "https://api.coin.z.com");
    log.push(u.pathname + u.search);
    return Response.json({
      status: 0,
      data: u.pathname.endsWith("/assets")
        ? rows
        : {
            pagination: { currentPage: 1, count: 1 },
            list: pending ? [{ private: "hidden" }] : [],
          },
    });
  };
}
test("read probe limits requests and returns only statuses", async () => {
  const log: string[] = [];
  assert.deepEqual(
    await probeAccount(
      env,
      async () => state(),
      mock(log),
      () => now,
    ),
    {
      status: "CHECKED",
      comparison: "MATCH",
      balances: "OK",
      activeOrders: { BTC: "EMPTY", ETH: "EMPTY" },
    },
  );
  assert.deepEqual(log, [
    "/private/v1/account/assets",
    ...["BTC", "ETH"].map(
      (x) => "/private/v1/activeOrders?symbol=" + x + "&page=1&count=1",
    ),
  ]);
  const r = await probeAccount(
    env,
    async () => state(),
    mock([], true),
    () => now,
  );
  assert.equal(r.status, "REVIEW");
  assert.doesNotMatch(JSON.stringify(r), /hidden|dummy|fake/);
});
test("missing scopes prevent reads and no missing scope passes", async () => {
  const log: string[] = [];
  assert.equal(
    (await probeAccount({}, async () => state(), mock(log))).status,
    "DISABLED",
  );
  assert.equal(log.length, 0);
  assert.equal(
    (
      await probeAccount(
        { ...env, GMO_READ_SCOPES: "balances" },
        async () => state(),
        mock(log),
        () => now,
      )
    ).status,
    "REVIEW",
  );
  assert.equal(log.length, 1);
});
test("probe rejects stale, incomplete, busy, mismatched and unsafe allocation", async () => {
  const s = state();
  const read = async (t = now) =>
    comparisonOf(
      await probeAccount(
        env,
        async () => s,
        mock([]),
        () => t,
      ),
    );
  assert.equal(await read(now + 300001), "STALE");
  s.runs[0].status = "running";
  assert.equal(await read(), "BUSY");
  s.runs[0].status = "failed";
  assert.equal(await read(), "UNVERIFIED");
  s.runs[0].status = "success";
  s.allocations.shift();
  assert.equal(await read(), "UNASSIGNED");
  s.allocations[1].core = "91";
  assert.equal(await read(), "UNSAFE");
  s.snapshots[0].valuation.details[2].available = "99";
  assert.equal(await read(), "MISMATCH");
  s.snapshots[0].valuation.details.pop();
  assert.equal(await read(), "INCOMPLETE");
});
test("拘束中の残高はDBと一致しても合格にしない", async () => {
  const s = state();
  s.snapshots[0].valuation.details[0].available = "99";
  const result = await probeAccount(
    env,
    async () => s,
    async (url, init) =>
      String(url).endsWith("/assets")
        ? Response.json({
            status: 0,
            data: rows.map((r) =>
              r.symbol === "JPY" ? { ...r, available: "99" } : r,
            ),
          })
        : mock([])(url, init),
    () => now,
  );
  assert.equal(comparisonOf(result), "RESERVED");
  assert.equal(result.status, "REVIEW");
});
test("exchange and storage errors never expose raw errors or pass", async () => {
  for (const request of [
    async () => new Response("private", { status: 403 }),
    async () => {
      throw Error("secret");
    },
  ]) {
    const r = await probeAccount(env, async () => state(), request);
    assert.equal(r.status, "INCONCLUSIVE");
    assert.doesNotMatch(JSON.stringify(r), /private|secret/);
  }
  assert.equal(
    comparisonOf(
      await probeAccount(
        env,
        async () => {
          throw Error("private");
        },
        mock([]),
        () => now,
      ),
    ),
    "UNAVAILABLE",
  );
});

function comparisonOf(r: Awaited<ReturnType<typeof probeAccount>>) {
  assert.ok("comparison" in r);
  return r.comparison;
}

test("ゼロ残高の未登録と明示的なゼロ割当を区別し、未登録では合格しない", async () => {
  const s = state();
  const asset = s.snapshots[0].valuation.details[2];
  asset.total = asset.available = "0.000";
  s.allocations.pop();
  const request: typeof fetch = async (url, init) =>
    String(url).endsWith("/assets")
      ? Response.json({
          status: 0,
          data: rows.map((row) =>
            row.symbol === asset.asset
              ? { ...row, amount: "0", available: "0" }
              : row,
          ),
        })
      : mock([])(url, init);
  const run = () =>
    probeAccount(
      env,
      async () => s,
      request,
      () => now,
    );
  const missing = await run();
  assert.equal(missing.status, "REVIEW");
  assert.equal(comparisonOf(missing), "ZERO_NO_ALLOCATION_RECORD");
  s.allocations.push({ asset: asset.asset, core: "0", lab: "0" });
  assert.equal((await run()).status, "CHECKED");
  s.allocations.shift();
  assert.equal(comparisonOf(await run()), "UNASSIGNED");
});
