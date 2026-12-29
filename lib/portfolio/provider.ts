import { createHmac, createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  asset,
  balance,
  quantity,
  signed,
  event,
  type Entry,
} from "./model.ts";
export const paths = {
  balances: "/v1/account/assets",
  fills: "/v1/latestExecutions",
  lookup: "/v1/executions",
  fiatIn: "/v1/account/fiatDeposit/history",
  fiatOut: "/v1/account/fiatWithdrawal/history",
  cryptoIn: "/v1/account/deposit/history",
  cryptoOut: "/v1/account/withdrawal/history",
} as const;
export type Unit = keyof typeof paths;
export function sign(secret: string, timestamp: string, path: string) {
  return createHmac("sha256", secret)
    .update(timestamp + "GET" + path)
    .digest("hex");
}
export const historyQuery = z.object({
  unit: z.enum([
    "balances",
    "fills",
    "lookup",
    "fiatIn",
    "fiatOut",
    "cryptoIn",
    "cryptoOut",
  ]),
  symbol: asset.default("BTC"),
  page: z.number().int().min(1).max(10000).default(1),
  from: z.iso.datetime().optional(),
  ids: z
    .string()
    .regex(/^\d{1,18}(,\d{1,18}){0,9}$/)
    .optional(),
});
export type Query = z.infer<typeof historyQuery>;
export function parameters(q: Query, now = Date.now()): Record<string, string> {
  if (q.unit === "balances") return {};
  if (q.unit === "fills")
    return { symbol: q.symbol, page: String(q.page), count: "100" };
  if (q.unit === "lookup") {
    if (!q.ids) throw Error("INPUT");
    return { executionId: q.ids };
  }
  if (!q.from || Date.parse(q.from) >= now) throw Error("INPUT");
  return {
    fromTimestamp: q.from,
    toTimestamp: new Date(
      Math.min(now, Date.parse(q.from) + 1800000),
    ).toISOString(),
    ...(q.unit.startsWith("crypto") ? { symbol: q.symbol } : {}),
  };
}
export function isExchangeCode(value: string) {
  return /^(?:GMO_ERR_\d{4}|GMO_HTTP_[45]\d{2}|GMO_TIMEOUT|GMO_NETWORK|GMO_RESPONSE(?:_(?:DATA|EMPTY_OBJECT|PAGINATION|PAGE|COUNT|LIST|NO_LIST))?|EXCHANGE_AUTH)$/.test(
    value,
  );
}
export async function privateRead(
  q: Query,
  key: string,
  secret: string,
  allowed: Set<string>,
  request = fetch,
) {
  if (!Object.hasOwn(paths, q.unit) || !allowed.has(q.unit))
    throw Error("DISABLED");
  return readSigned(paths[q.unit], parameters(q), key, secret, request);
}

// No order creation, database write or caller-provided identifier.
export async function probeLookupAccess(
  env: Record<string, string | undefined>,
  request: typeof fetch,
) {
  const key = env.GMO_API_KEY,
    secret = env.GMO_API_SECRET;
  const scopes = new Set(env.GMO_READ_SCOPES?.split(",").map((v) => v.trim()));
  if (!key || !secret || !scopes.has("orders") || !scopes.has("lookup"))
    return { status: "DISABLED" } as const;
  const clientOrderId = randomUUID().replaceAll("-", "");
  const results: Record<string, string> = {};
  for (const [op, path] of [
    ["orders", "/v1/orders"],
    ["executions", paths.lookup],
  ] as const) {
    try {
      const { data } = await readSigned(
        path,
        { clientOrderId },
        key,
        secret,
        request,
      );
      if (!data || typeof data !== "object" || Array.isArray(data))
        throw Error("GMO_RESPONSE");
      if (!Object.keys(data).length) results[op] = "EMPTY_OBJECT";
      else if ("list" in data && Array.isArray(data.list) && !data.list.length)
        results[op] = "EMPTY_LIST";
      else throw Error("GMO_RESPONSE");
    } catch (e) {
      return {
        status: "INCONCLUSIVE",
        results,
        phase: op,
        reason:
          e instanceof Error && isExchangeCode(e.message)
            ? e.message
            : "INVALID_RESPONSE",
      } as const;
    }
  }
  return { status: "LOOKUP_RESPONDED", results } as const;
}

// Inspect only a real spot fill returned for this account. No caller-supplied ID.
export async function probeOrderHistory(
  env: Record<string, string | undefined>,
  request: typeof fetch,
) {
  const key = env.GMO_API_KEY,
    secret = env.GMO_API_SECRET;
  const scopes = new Set(env.GMO_READ_SCOPES?.split(",").map((v) => v.trim()));
  if (
    !key ||
    !secret ||
    !["fills", "orders", "lookup"].every((s) => scopes.has(s))
  )
    return { status: "DISABLED" } as const;
  const id = z.number().int().positive();
  const fill = z.object({
    executionId: id,
    orderId: id,
    symbol: z.enum(["BTC", "ETH"]),
    positionId: z.null().optional(),
    side: z.enum(["BUY", "SELL"]),
    price: quantity,
    size: quantity,
    fee: signed,
    timestamp: z.iso.datetime(),
  });
  const single = <T extends z.ZodType>(row: T) =>
    z.object({ list: z.array(row).length(1) });
  let phase = "latestExecutions";
  const start = Date.now();
  const read = async (path: string, params: Record<string, string>) => {
    if (Date.now() - start > 10000 || Date.now() < start)
      throw Error("GMO_TIMEOUT");
    return (await readSigned(path, params, key, secret, request)).data;
  };
  try {
    let ambiguous = false;
    for (const symbol of ["BTC", "ETH"] as const) {
      const data = await read(paths.fills, { symbol, page: "1", count: "1" });
      if (
        data &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        !Object.keys(data).length
      ) {
        ambiguous = true;
        continue;
      }
      const list = z.object({ list: z.array(fill).max(1) }).parse(data).list;
      if (!list.length) continue;
      const f = list[0];
      if (f.symbol !== symbol) throw Error("GMO_RESPONSE");
      phase = "orders";
      const order = single(
        z.object({
          orderId: z.literal(f.orderId),
          symbol: z.literal(symbol),
          side: z.literal(f.side),
          positionId: z.null().optional(),
        }),
      );
      order.parse(await read("/v1/orders", { orderId: String(f.orderId) }));
      phase = "executions";
      const [again] = single(fill).parse(
        await read(paths.lookup, { executionId: String(f.executionId) }),
      ).list;
      if (JSON.stringify(f) !== JSON.stringify(again))
        throw Error("GMO_RESPONSE");
      if (Date.now() - start > 10000 || Date.now() < start)
        throw Error("GMO_TIMEOUT");
      return { status: "HISTORY_MATCH", symbol } as const;
    }
    return { status: ambiguous ? "INCONCLUSIVE" : "NO_SAMPLE" } as const;
  } catch (e) {
    return {
      status: "INCONCLUSIVE",
      phase,
      reason:
        e instanceof Error && isExchangeCode(e.message)
          ? e.message
          : "INVALID_RESPONSE",
    } as const;
  }
}

// A nonempty first page already blocks the single-order pilot.
export async function checkActiveOrders(
  symbol: "BTC" | "ETH",
  key: string,
  secret: string,
  allowed: Set<string>,
  request = fetch,
) {
  if (
    !allowed.has("activeOrders") ||
    !key ||
    !secret ||
    (symbol !== "BTC" && symbol !== "ETH")
  )
    throw Error("DISABLED");
  let { data } = await readSigned(
    "/v1/activeOrders",
    { symbol, page: "1", count: "1" },
    key,
    secret,
    request,
  );
  let expected = 1;
  // An empty object is ambiguous. Re-query page one using the documented
  // default page size. Only an explicit empty first page can establish EMPTY.
  if (
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    !Object.keys(data).length
  ) {
    expected = 100;
    data = (
      await readSigned(
        "/v1/activeOrders",
        { symbol, page: "1" },
        key,
        secret,
        request,
      )
    ).data;
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("GMO_RESPONSE_DATA");
  if (!Object.keys(data).length) throw Error("GMO_RESPONSE_EMPTY_OBJECT");
  if (
    !("pagination" in data) ||
    !data.pagination ||
    typeof data.pagination !== "object" ||
    Array.isArray(data.pagination)
  )
    throw Error("GMO_RESPONSE_PAGINATION");
  if (!("list" in data)) throw Error("GMO_RESPONSE_NO_LIST");
  if (!Array.isArray(data.list)) throw Error("GMO_RESPONSE_LIST");
  if (!("currentPage" in data.pagination) || data.pagination.currentPage !== 1)
    throw Error("GMO_RESPONSE_PAGE");
  if (!("count" in data.pagination) || data.pagination.count !== expected)
    throw Error("GMO_RESPONSE_COUNT");
  return data.list.length ? "PENDING" : "EMPTY";
}

async function readSigned(
  path: string,
  params: Record<string, string>,
  key: string,
  secret: string,
  request: typeof fetch,
) {
  const url = new URL("https://api.coin.z.com/private" + path);
  for (const [k, v] of Object.entries(params))
    if (v !== undefined) url.searchParams.set(k, v);
  for (let attempt = 0; ; attempt++) {
    const stamp = String(Date.now());
    try {
      const res = await request(url, {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(3500),
        headers: {
          "API-KEY": key,
          "API-TIMESTAMP": stamp,
          "API-SIGN": sign(secret, stamp, path),
        },
      });
      if (res.status === 429 || res.status >= 500)
        throw Error("GMO_HTTP_" + res.status);
      if (!res.ok)
        throw Error(
          res.status === 401 || res.status === 403
            ? "EXCHANGE_AUTH"
            : "GMO_HTTP_" + res.status,
        );
      const raw = await res.json();
      const id = raw?.messages?.[0]?.message_code;
      if (raw?.status !== 0 && typeof id === "string" && /^ERR-\d{4}$/.test(id))
        throw Error("GMO_" + id.replace("-", "_"));
      const body = z
        .object({ status: z.literal(0), data: z.unknown() })
        .safeParse(raw);
      if (!body.success) throw Error("GMO_RESPONSE");
      return { data: body.data.data, params };
    } catch (e) {
      if (
        attempt === 2 ||
        !(e instanceof Error) ||
        !(
          /^GMO_HTTP_(429|5\d{2})$/.test(e.message) || e.name === "TimeoutError"
        )
      )
        throw Error(
          e instanceof Error && isExchangeCode(e.message)
            ? e.message
            : e instanceof Error && e.name === "TimeoutError"
              ? "GMO_TIMEOUT"
              : e instanceof SyntaxError
                ? "GMO_RESPONSE"
                : "GMO_NETWORK",
        );
      await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
    }
  }
}
export function isBalanceError(code: string) {
  return /^BALANCE_(DATA_(MISSING|NULL|LIST|OBJECT|SCALAR|EMPTY_OBJECT|SINGLE_ROW|NESTED_ARRAY|NESTED_ROWS|OTHER_OBJECT)|EMPTY|ROW|SYMBOL|AMOUNT|AVAILABLE|ORDER|DUPLICATE)$/.test(
    code,
  );
}

export function parseBalances(data: unknown) {
  if (data === undefined) throw Error("BALANCE_DATA_MISSING");
  if (data === null) throw Error("BALANCE_DATA_NULL");
  if (!Array.isArray(data)) {
    if (typeof data !== "object") throw Error("BALANCE_DATA_SCALAR");
    if ("list" in data && Array.isArray(data.list))
      throw Error("BALANCE_DATA_LIST");
    if ("symbol" in data && "amount" in data && "available" in data)
      throw Error("BALANCE_DATA_SINGLE_ROW");
    const values: unknown[] = Object.values(data);
    if (!values.length) throw Error("BALANCE_DATA_EMPTY_OBJECT");
    if (values.some(Array.isArray)) throw Error("BALANCE_DATA_NESTED_ARRAY");
    if (
      values.every(
        (value) =>
          value !== null &&
          typeof value === "object" &&
          "amount" in value &&
          "available" in value,
      )
    )
      throw Error("BALANCE_DATA_NESTED_ROWS");
    throw Error("BALANCE_DATA_OTHER_OBJECT");
  }
  if (!data.length) throw Error("BALANCE_EMPTY");
  const row = z.object({
    symbol: z.unknown(),
    amount: z.unknown(),
    available: z.unknown(),
  });
  const rows = data.map((value: unknown) => {
    const parsed = row.safeParse(value);
    if (!parsed.success) throw Error("BALANCE_ROW");
    const { symbol, amount, available } = parsed.data;
    if (!asset.safeParse(symbol).success) throw Error("BALANCE_SYMBOL");
    if (!quantity.safeParse(amount).success) throw Error("BALANCE_AMOUNT");
    if (!quantity.safeParse(available).success)
      throw Error("BALANCE_AVAILABLE");
    const result = balance.safeParse({
      asset: symbol,
      total: amount,
      available,
    });
    if (!result.success) throw Error("BALANCE_ORDER");
    return result.data;
  });
  if (new Set(rows.map((r) => r.asset)).size !== rows.length)
    throw Error("BALANCE_DUPLICATE");
  return rows;
}
const time = z.iso.datetime();
export function parseHistory(q: Query, data: unknown) {
  const rows: Entry[] = [];
  let excluded = 0;
  if (q.unit === "fills" || q.unit === "lookup") {
    const list = z
      .object({
        list: z.array(
          z.object({
            executionId: z.number().int().nonnegative(),
            symbol: z.string(),
            positionId: z.unknown().optional(),
            side: z.enum(["BUY", "SELL"]),
            size: quantity,
            price: quantity,
            fee: signed,
            timestamp: time,
          }),
        ),
      })
      .parse(data).list;
    for (const r of list) {
      if (
        r.positionId != null ||
        !asset.safeParse(r.symbol).success ||
        r.symbol === "JPY" ||
        (q.unit === "fills" && r.symbol !== q.symbol)
      ) {
        excluded++;
        continue;
      }
      rows.push(
        event.parse({
          id: String(r.executionId),
          asset: r.symbol,
          kind: r.side,
          at: r.timestamp,
          quantity: r.size,
          price: r.price,
          fee: r.fee,
          feeAsset: null,
        }),
      );
    }
    return {
      rows,
      excluded,
      next:
        q.unit === "fills" && q.page < 10000 && list.length === 100
          ? { ...q, page: q.page + 1 }
          : null,
    };
  }
  const list = z
    .array(
      z.object({
        symbol: asset,
        amount: quantity,
        fee: signed,
        status: z.literal("EXECUTED"),
        timestamp: time,
        txHash: z.string().optional(),
      }),
    )
    .parse(data);
  const counts = new Map<string, number>();
  for (const r of list) {
    if (r.symbol !== (q.unit.startsWith("fiat") ? "JPY" : q.symbol))
      throw Error("INVALID_HISTORY");
    const hash = createHash("sha256")
      .update(
        JSON.stringify([
          q.unit,
          r.symbol,
          r.timestamp,
          r.amount,
          r.fee,
          r.txHash ?? "",
        ]),
      )
      .digest("hex");
    const index = counts.get(hash) ?? 0;
    counts.set(hash, index + 1);
    rows.push(
      event.parse({
        id: hash + "-" + index,
        asset: r.symbol,
        kind: q.unit.endsWith("In") ? "DEPOSIT" : "WITHDRAWAL",
        at: r.timestamp,
        quantity: r.amount,
        price: null,
        fee: r.fee,
        feeAsset: q.unit.startsWith("fiat") ? "JPY" : null,
      }),
    );
  }
  return { rows, excluded, next: null };
}
