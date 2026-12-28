import type { DatabaseSync } from "node:sqlite";
import { Decimal } from "decimal.js";
import { z } from "zod";
import { observe, hour, type Instrument } from "../lab-model.ts";
import { valueBalances, balance, quantity, signed } from "./model.ts";
import { checkActiveOrders, parseBalances, privateRead } from "./provider.ts";
import { rehearsalState } from "./rehearsal.ts";
import { spec } from "./spot-rules.ts";

const D = Decimal.clone({ precision: 160 });
const dayMs = 24 * hour;
export const startJst = (time: number) =>
  Math.floor((time + 9 * hour) / dayMs) * dayMs - 9 * hour;
const positive = quantity.refine((n) => new D(n).gt(0));
const both = z.object({ jpy: balance, coin: balance });
const snapshot = z
  .object({ at: z.iso.datetime({ offset: true }) })
  .extend(both.shape);
export const preparation = rehearsalState.extend({ snapshot });
const allocation = z.object({ core: quantity, lab: quantity });
const basis = z.object({
  symbol: z.enum(["BTC", "ETH"]),
  jpy: allocation,
  coin: allocation,
  opening: both,
  bid: positive,
});
export function readAccount(
  key: string,
  secret: string,
  scopes: Set<string>,
  request: typeof fetch,
  clock = Date.now,
) {
  async function funds(symbol: Instrument) {
    const at = clock();
    const { data } = await privateRead(
      { unit: "balances", symbol, page: 1 },
      key,
      secret,
      scopes,
      request,
    );
    const rows = parseBalances(data);
    const balances = both.parse({
      jpy: rows.find((b) => b.asset === "JPY"),
      coin: rows.find((b) => b.asset === symbol),
    });
    if (clock() < at || clock() - at > 10000) throw Error("STALE");
    return { ...balances, at };
  }
  return {
    funds,
    async preflight(symbol: Instrument) {
      const start = clock();
      const res = await request("https://api.coin.z.com/public/v1/symbols", {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) throw Error("RULES");
      const [rules] = z
        .array(spec)
        .length(1)
        .parse(
          z
            .object({
              status: z.literal(0),
              data: z.array(z.object({ symbol: z.string() }).passthrough()),
            })
            .parse(await res.json())
            .data.filter((r) => r.symbol === symbol),
        );
      for (const asset of ["BTC", "ETH"] as const)
        if (
          (await checkActiveOrders(asset, key, secret, scopes, request)) !==
          "EMPTY"
        )
          throw Error("PENDING");
      const balances = await funds(symbol);
      if (clock() < start || clock() - start > 10000) throw Error("STALE");
      return { balances, rules };
    },
  };
}
type Funds = Awaited<ReturnType<ReturnType<typeof readAccount>["funds"]>>;
const book = z.object({
  symbol: z.enum(["BTC", "ETH"]),
  timestamp: z.iso.datetime({ offset: true }),
  bid: positive,
  ask: positive,
});
export function riskLedger(db: DatabaseSync) {
  db.exec(
    "create table if not exists auto_day(start integer primary key,basis text not null)",
  );
  function position(symbol: Instrument, time: number) {
    const start = startJst(time);
    const row = db
      .prepare("select basis from auto_day where start=?")
      .get(start);
    if (!row) throw Error("NO_OPENING");
    const b = basis.parse(JSON.parse(String(row.basis)));
    if (b.symbol !== symbol) throw Error("ALLOCATION_CHANGED");
    let cash = new D(0),
      coins = new D(0);
    for (const order of db
      .prepare(
        "select plan,report from auto_orders where state='CLOSED' and created>=? order by created",
      )
      .all(start)) {
      const intent = JSON.parse(String(order.plan)).intent;
      if (intent.draft.symbol !== symbol) throw Error("LEDGER");
      const r = z
        .object({
          spent: signed,
          executed: quantity,
          terminal: z.literal(true),
        })
        .parse(JSON.parse(String(order.report)));
      cash = cash.minus(r.spent);
      coins = coins.plus(
        new D(r.executed).times(
          z.enum(["BUY", "SELL"]).parse(intent.side) === "BUY" ? 1 : -1,
        ),
      );
    }
    return { b, cash, coins };
  }
  function mark(
    symbol: Instrument,
    quote: unknown,
    time: number,
    partial?: { spent: string; executed: string; side: "BUY" | "SELL" },
  ) {
    const q = book.parse(quote),
      age = time - Date.parse(q.timestamp);
    if (
      q.symbol !== symbol ||
      age < 0 ||
      age > 30000 ||
      Date.parse(q.timestamp) < startJst(time) ||
      new D(q.bid).gt(q.ask)
    )
      throw Error("STALE");
    const { b, cash, coins } = position(symbol, time);
    const jpy = new D(b.jpy.lab).plus(cash).minus(partial?.spent ?? 0);
    const coin = new D(b.coin.lab)
      .plus(coins)
      .plus(
        new D(partial?.executed ?? 0).times(partial?.side === "SELL" ? -1 : 1),
      );
    if (jpy.lt(0) || coin.lt(0)) throw Error("ALLOCATION");
    const loss = D.max(
      0,
      new D(b.jpy.lab)
        .plus(new D(b.coin.lab).times(b.bid))
        .minus(jpy.plus(coin.times(q.bid))),
    );
    return { b, cash, coins, jpy, coin, dayLoss: loss.toFixed() };
  }
  function account(raw: unknown, f: Funds, quote: unknown, time: number) {
    const s = preparation.parse(raw),
      symbol = z.enum(["BTC", "ETH"]).parse(s.policy?.symbol),
      start = startJst(time);
    const q = book.parse(quote);
    if (
      q.symbol !== symbol ||
      Date.parse(q.timestamp) < Math.max(start, time - 30000) ||
      Date.parse(q.timestamp) > time ||
      new D(q.bid).gt(q.ask) ||
      f.at < Math.max(start, time - 10000) ||
      f.at > time ||
      Math.abs(time - s.at) > 3000 ||
      Date.parse(s.snapshot.at) > time ||
      time - Date.parse(s.snapshot.at) > 300000
    )
      throw Error("STALE");
    const candidate = basis.parse({
      symbol,
      jpy: s.jpy,
      coin: s.coin,
      opening: f,
      bid: q.bid,
    });
    compareAccount(raw, f, symbol, time);
    if (
      time - start < 60000 &&
      !db
        .prepare(
          "select 1 from auto_orders where created>=? or state!='CLOSED'",
        )
        .get(start)
    ) {
      const prior = db
        .prepare(
          "select start from auto_day where start<? order by start desc limit 1",
        )
        .get(start);
      if (prior) {
        const prev = position(symbol, Number(prior.start));
        for (const k of ["jpy", "coin"] as const) {
          const delta = k === "jpy" ? prev.cash : prev.coins;
          if (
            !new D(prev.b.opening[k].total).plus(delta).eq(f[k].total) ||
            !new D(prev.b[k].lab).plus(delta).eq(candidate[k].lab) ||
            !new D(prev.b[k].core).eq(candidate[k].core)
          )
            throw Error("ALLOCATION_CHANGED");
        }
      }
      for (const k of ["jpy", "coin"] as const)
        if (!new D(candidate[k].lab).plus(candidate[k].core).eq(f[k].total))
          throw Error("ALLOCATION");
      db.prepare("insert or ignore into auto_day values(?,?)").run(
        start,
        JSON.stringify(candidate),
      );
    }
    const m = mark(symbol, q, time);
    for (const k of ["jpy", "coin"] as const) {
      if (
        !new D(m.b.opening[k].total)
          .plus(k === "jpy" ? m.cash : m.coins)
          .eq(f[k].total)
      )
        throw Error("UNEXPLAINED_MOVEMENT");
      for (const field of ["core", "lab"] as const)
        if (!new D(m.b[k][field]).eq(candidate[k][field]))
          throw Error("ALLOCATION_CHANGED");
    }
    const assigned = {
      symbol,
      allocationId: s.revision,
      at: f.at,
      synced: true,
      pending: false,
      open: true,
      dayLoss: m.dayLoss,
      jpy: { ...candidate.jpy, total: f.jpy.total, available: f.jpy.available },
      coin: {
        ...candidate.coin,
        total: f.coin.total,
        available: f.coin.available,
      },
    };
    return {
      assigned,
      account: {
        ...assigned,
        jpy: { ...assigned.jpy, lab: m.jpy.toFixed() },
        coin: { ...assigned.coin, lab: m.coin.toFixed() },
      },
    };
  }
  return { account, mark };
}

// Server side only. The caller supplies a user-bound RPC and GET transport.
// Never pass the service role or private read credentials to the Ubuntu shadow worker.
export function accountPorts(
  key: string,
  secret: string,
  scopes: Set<string>,
  request: typeof fetch,
  rpc: (
    name: "portfolio_write" | "lab_rehearsal_gate",
    op: string,
    body: object,
  ) => Promise<unknown>,
  clock = Date.now,
) {
  async function tickers() {
    const res = await request("https://api.coin.z.com/public/v1/ticker", {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) throw Error("BOOK");
    return z
      .object({
        status: z.literal(0),
        data: z.array(
          z
            .object({
              symbol: z.string(),
              last: quantity,
              timestamp: z.iso.datetime({ offset: true }),
            })
            .passthrough(),
        ),
      })
      .parse(await res.json()).data;
  }
  return {
    account: readAccount(key, secret, scopes, request, clock),
    gate: (
      op: "state" | "prepare" | "claim" | "dispatch" | "settle",
      body: object,
    ) => rpc("lab_rehearsal_gate", op, body),
    observe: (symbol: Instrument, cut: number) => observe(symbol, cut, request),
    async ticker(symbol: Instrument) {
      return z
        .array(book)
        .length(1)
        .parse((await tickers()).filter((x) => x.symbol === symbol))[0];
    },
    async refreshBalances() {
      const q = { unit: "balances" as const, page: 1, symbol: "BTC" };
      const token = z.uuid().parse(await rpc("portfolio_write", "begin", q));
      try {
        const at = new Date(clock()).toISOString();
        const rows = parseBalances(
          (await privateRead(q, key, secret, scopes, request)).data,
        );
        const prices = Object.fromEntries(
          (await tickers())
            .filter(
              (x) =>
                clock() >= Date.parse(x.timestamp) &&
                clock() - Date.parse(x.timestamp) <= 300000,
            )
            .map((x) => [x.symbol, x.last]),
        );
        await rpc("portfolio_write", "finish", {
          token,
          at,
          valuation: valueBalances(rows, prices),
          rows: [],
          coverage: { range: at, excluded: 0, next: null },
        });
      } catch {
        await rpc("portfolio_write", "fail", {
          token,
          error: "SYNC_FAILED",
        }).catch(() => {});
        throw Error("SYNC_FAILED");
      }
    },
  };
}

// Read-only comparison. No portfolio writes, claim, dispatch or credential lookup.
export function compareAccount(
  raw: unknown,
  f: Funds,
  symbol: Instrument,
  now: number,
) {
  const s = preparation.parse(raw);
  if (
    s.policy?.symbol !== symbol ||
    Math.abs(s.at - now) > 3000 ||
    Date.parse(s.snapshot.at) > now ||
    now - Date.parse(s.snapshot.at) > 300000 ||
    f.at > now ||
    now - f.at > 10000
  )
    throw Error("STALE");
  for (const k of ["jpy", "coin"] as const) {
    const b = balance.parse(f[k]);
    if (
      b.asset !== (k === "jpy" ? "JPY" : symbol) ||
      b.asset !== s.snapshot[k].asset ||
      !new D(b.available).eq(b.total) ||
      !new D(b.total).eq(s.snapshot[k].total) ||
      !new D(b.available).eq(s.snapshot[k].available)
    )
      throw Error("BALANCE");
  }
  return true;
}
