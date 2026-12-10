import test from "node:test";
import assert from "node:assert/strict";
import {
  parameters,
  parseBalances,
  parseHistory,
  privateRead,
  sign,
  historyQuery,
} from "../lib/portfolio/provider.ts";
import { event, movingAverage, valueBalances } from "../lib/portfolio/model.ts";
import { csvPreview } from "../lib/portfolio/csv.ts";
const q = historyQuery.parse({ unit: "fills" });
test("成功応答の残高配列をそのまま残高パーサーに渡せる", async () => {
  const query = historyQuery.parse({ unit: "balances" });
  const { data } = await privateRead(
    query,
    "test",
    "secret",
    new Set(["balances"]),
    async () =>
      Response.json({
        status: 0,
        data: [{ symbol: "JPY", amount: "3", available: "2" }],
      }),
  );
  assert.deepEqual(parseBalances(data), [
    { asset: "JPY", total: "3", available: "2" },
  ]);
});
test("署名固定fixture・固定ホスト・GET・再試行と権限境界", async () => {
  assert.equal(
    sign("test-secret", "1700000000000", "/v1/latestExecutions"),
    "fba544cd57e9332c7740791cc98d4e14c5814709f7b22d4a3097fae7c7a14038",
  );
  let n = 0;
  const mock: typeof fetch = async (url, opts) => {
    assert.equal(
      String(url),
      "https://api.coin.z.com/private/v1/latestExecutions?symbol=BTC&page=1&count=100",
    );
    assert.equal(opts?.method, "GET");
    assert.equal(opts?.redirect, "error");
    return ++n === 1
      ? new Response(null, { status: 429 })
      : Response.json({ status: 0, data: { list: [] } });
  };
  const history = await privateRead(
    q,
    "test",
    "secret",
    new Set(["fills"]),
    mock,
  );
  assert.deepEqual(history.data, { list: [] });
  await assert.rejects(privateRead(q, "test", "secret", new Set(), mock));
  assert.equal(n, 2);
  await assert.rejects(
    privateRead(q, "test", "secret", new Set(["fills"]), async () => {
      n++;
      return new Response(null, { status: 403 });
    }),
    /EXCHANGE_AUTH/,
  );
  assert.equal(n, 3);
  await assert.rejects(
    privateRead(q, "test", "secret", new Set(["fills"]), async () =>
      Response.json({
        status: 1,
        messages: [
          { message_code: "ERR-5003", message_string: "fixture-only" },
        ],
      }),
    ),
    { message: "GMO_ERR_5003" },
  );
});
test("完全な残高応答・部分評価・JPY額面", () => {
  assert.throws(() => parseBalances(undefined), /BALANCE_DATA_MISSING/);
  assert.throws(() => parseBalances({ list: [] }), /BALANCE_DATA_LIST/);
  assert.throws(() => parseBalances({}), /BALANCE_DATA_EMPTY_OBJECT/);
  assert.throws(
    () => parseBalances({ example: [{ amount: "1" }] }),
    /BALANCE_DATA_NESTED_ARRAY/,
  );
  assert.throws(
    () => parseBalances({ example: { amount: "1", available: "1" } }),
    /BALANCE_DATA_NESTED_ROWS/,
  );
  assert.throws(
    () => parseBalances([{ symbol: "BTC", amount: "2", available: "3" }]),
    /BALANCE_ORDER/,
  );
  const data = parseBalances([
    { symbol: "BTC", amount: "2", available: "1" },
    { symbol: "JPY", amount: "3", available: "2" },
  ]);
  assert.equal(valueBalances(data, {}).total, null);
  assert.equal(valueBalances(data, {}).known, "3");
  assert.equal(valueBalances(data, { BTC: "1.25" }).total, "5.5");
});
test("履歴ページ・30分窓・現物判定・取引所IDのない同額明細", () => {
  const row = {
    executionId: 42,
    symbol: "BTC",
    side: "BUY",
    size: "1",
    price: "2",
    fee: "0",
    timestamp: "2025-01-01T00:00:00Z",
  };
  const list = Array.from({ length: 99 }, (_, i) => ({
    ...row,
    executionId: i,
  }));
  const page = parseHistory(q, { list: [...list, { ...row, positionId: 10 }] });
  assert.equal(page.excluded, 1);
  assert.equal(page.next?.page, 2);
  assert.equal(
    parseHistory({ ...q, page: 10000 }, { list: [...list, row] }).next,
    null,
  );
  const cash = historyQuery.parse({
    unit: "fiatIn",
    from: "2025-01-01T00:00:00.000Z",
  });
  assert.equal(parameters(cash).toTimestamp, "2025-01-01T00:30:00.000Z");
  const x = {
    symbol: "JPY",
    status: "EXECUTED",
    amount: "1",
    fee: "0",
    timestamp: row.timestamp,
  };
  const both = parseHistory(cash, [x, x]);
  assert.notEqual(both.rows[0].id, both.rows[1].id);
  assert.deepEqual(both, parseHistory(cash, [x, x]));
});
test("移動平均・手数料・開始原価と不明条件", () => {
  const entries = ["OPENING", "BUY", "BUY", "SELL"].map((kind, i) =>
    event.parse({
      kind,
      id: String(i),
      asset: "BTC",
      at: "2025-01-0" + (i + 1) + "T00:00:00Z",
      price: ["0", "100", "200", "180"][i],
      quantity: i ? "1" : "0",
      fee: ["0", "2", "2", "3"][i],
      feeAsset: "JPY",
      note: "test evidence",
    }),
  );
  const last = "2025-01-05T00:00:00.000Z";
  assert.deepEqual(movingAverage(entries, "1", "180", last), {
    cost: "152",
    realized: "25",
    unrealized: "28",
    since: entries[0].at,
  });
  assert.equal(movingAverage(entries.slice(1), "1", "180", last), null);
  assert.equal(movingAverage(entries, "2", "180", last), null);
  assert.equal(
    movingAverage(
      [...entries.slice(0, 3), { ...entries[3], feeAsset: null }],
      "1",
      "180",
      last,
    ),
    null,
  );
});
test("CSV列マッピング・重複保留・訂正プレビュー", () => {
  const text =
    'id,kind,銘柄,at,quantity,price,fee,feeAsset,note\n1,BUY,BTC,2025-01-01T00:00:00Z,1,2,0,JPY,"証拠,あり"';
  const first = csvPreview(text, { asset: "銘柄" }, []);
  const payload = first.items[0].entry!;
  assert.equal(first.items[0].status, "new");
  assert.equal(
    csvPreview(text, { asset: "銘柄" }, [{ source: "api", payload }]).items[0]
      .status,
    "hold",
  );
  assert.equal(
    csvPreview(text, { asset: "銘柄" }, [
      { source: "csv", payload: { ...payload, price: "1" } },
    ]).items[0].status,
    "correct",
  );
});

test("前日比較は24時間前から5分以内の完全な実測値だけを使用", async () => {
  const { summarize } = await import("../lib/portfolio/state.ts");
  const snapshot = (time: string, total: string | null) => ({
    captured_at: time,
    valuation: { details: [], known: total ?? "0", total },
  });
  const latest = snapshot("2026-12-03T03:00:00Z", "100.25");
  const run = (older: ReturnType<typeof snapshot>[]) =>
    summarize({
      snapshots: [latest, ...older],
      events: [],
      allocations: [],
      runs: [],
      audit: [],
    }).comparison;
  assert.deepEqual(
    run([
      snapshot("2026-12-02T02:56:00Z", "88"),
      snapshot("2026-12-02T03:01:00Z", "90"),
    ]),
    { at: "2026-12-02T03:01:00Z", delta: "10.25" },
  );
  assert.equal(
    run([
      snapshot("2026-12-02T02:54:59Z", "88"),
      snapshot("2026-12-02T03:00:00Z", null),
    ]),
    null,
  );
});
