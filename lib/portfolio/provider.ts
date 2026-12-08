import { createHmac, createHash } from "node:crypto";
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
export async function privateRead(
  q: Query,
  key: string,
  secret: string,
  allowed: Set<string>,
  request = fetch,
) {
  if (!Object.hasOwn(paths, q.unit) || !allowed.has(q.unit))
    throw Error("DISABLED");
  const path = paths[q.unit],
    params = parameters(q),
    url = new URL("https://api.coin.z.com/private" + path);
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
      if (res.status === 429 || res.status >= 500) throw Error("RETRY");
      if (!res.ok)
        throw Error(
          res.status === 401 || res.status === 403
            ? "EXCHANGE_AUTH"
            : "EXCHANGE",
        );
      const body = z
        .object({ status: z.literal(0), data: z.unknown() })
        .safeParse(await res.json());
      if (!body.success) throw Error("EXCHANGE");
      return { data: body.data, params };
    } catch (e) {
      if (
        attempt === 2 ||
        !(e instanceof Error) ||
        !(e.message === "RETRY" || e.name === "TimeoutError")
      )
        throw Error(
          e instanceof Error && e.message === "EXCHANGE_AUTH"
            ? "EXCHANGE_AUTH"
            : "EXCHANGE",
        );
      await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
    }
  }
}
export function parseBalances(data: unknown) {
  const rows = z
    .array(z.object({ symbol: asset, amount: quantity, available: quantity }))
    .min(1)
    .parse(data)
    .map((r) =>
      balance.parse({
        asset: r.symbol,
        total: r.amount,
        available: r.available,
      }),
    );
  if (new Set(rows.map((r) => r.asset)).size !== rows.length)
    throw Error("INVALID_BALANCES");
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
