import { Decimal } from "decimal.js";
import { z } from "zod";
import { candle, decimal, marketDate } from "./domain.ts";
import { gmo } from "./gmo.ts";

const D = Decimal.clone({ precision: 48 });
export const hour = 3600000;
export const version = "knn-1h-v1";
export const shadowVersion = "knn-1h-shadow-v2";
export const instruments = z.enum(["BTC", "ETH"]);
export type Instrument = z.infer<typeof instruments>;
const book = z.object({
  symbol: instruments,
  ask: decimal,
  bid: decimal,
  timestamp: z.iso.datetime({ offset: true }),
});
export const policy = {
  bars: 168,
  neighbors: 15,
  feeBps: 10,
  slippageBps: 10,
  maxSpreadBps: 25,
  maxLossBps: 200,
  allocationBps: 1000,
};
const bar = candle
  .extend({ kind: z.literal("trade").optional() })
  .refine((x) => {
    const high = new D(x.high),
      low = new D(x.low);
    return (
      low.gt(0) &&
      high.gte(D.max(x.open, x.close)) &&
      low.lte(D.min(x.open, x.close)) &&
      new D(x.volume).gt(0)
    );
  });
export async function observe(
  symbol: Instrument,
  cut: number,
  request: typeof fetch = fetch,
) {
  const provider = gmo(request);
  const dates = new Set(
    Array.from({ length: policy.bars }, (_, i) =>
      marketDate("1hour", cut - hour * (i + 1)),
    ),
  );
  const rows = [];
  for (const date of dates) {
    for (const r of await provider.candles(symbol, "1hour", date)) {
      const t = Number(r.openTime);
      if (
        t >= cut - policy.bars * hour &&
        t < cut &&
        marketDate("1hour", t) === date
      )
        rows.push(r);
    }
  }
  if ((await provider.status()) !== "OPEN") throw Error("MARKET_CLOSED");
  const res = await request("https://api.coin.z.com/public/v1/ticker", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw Error("NO_BOOK");
  const matches = z
    .object({
      status: z.literal(0),
      data: z.array(z.object({ symbol: z.string() }).passthrough()),
    })
    .parse(await res.json())
    .data.filter((x) => x.symbol === symbol);
  if (matches.length !== 1) throw Error("NO_BOOK");
  return { rows, quote: book.parse(matches[0]) };
}
export type Snapshot = Awaited<ReturnType<typeof observe>>;
function bps(a: string, b: string) {
  return new D(a).div(b).minus(1).times(10000).toNumber();
}
export function predict(
  symbol: Instrument,
  cut: number,
  now: number,
  snapshot: Snapshot,
) {
  return evaluate(symbol, cut, now, snapshot, false);
}
export function predictShadow(
  symbol: Instrument,
  cut: number,
  now: number,
  snapshot: Snapshot,
) {
  return evaluate(symbol, cut, now, snapshot, true);
}
function evaluate(
  symbol: Instrument,
  cut: number,
  now: number,
  snapshot: Snapshot,
  shadow: boolean,
) {
  const q = book.parse(snapshot.quote);
  const age = now - Date.parse(q.timestamp);
  if (
    q.symbol !== symbol ||
    cut % hour ||
    now < cut ||
    now - cut >= 300000 ||
    age < 0 ||
    age > 30000 ||
    Date.parse(q.timestamp) < cut
  )
    throw Error("STALE");
  if (!new D(q.bid).gt(0) || new D(q.ask).lt(q.bid)) throw Error("BOOK");
  const { rows, excludedHours } = checkHistory(cut, snapshot.rows, shadow);
  function features(i: number) {
    const x = rows[i];
    const volume = rows
      .slice(i - 6, i)
      .reduce((v, r) => v.plus(r.volume), new D(0))
      .div(6);
    return [
      bps(x.close, rows[i - 1].close),
      bps(x.close, rows[i - 6].close),
      bps(x.high, x.low),
      Math.log(new D(x.volume).div(volume).toNumber()),
    ];
  }
  const n = rows.length - 1;
  const current = features(n);
  // Only training labels ending at or before the observation boundary.
  const train = Array.from({ length: n - 6 }, (_, idx) => {
    const i = idx + 6;
    if (
      Number(rows[i + 1].openTime) - Number(rows[i - 6].openTime) !==
      7 * hour
    )
      return null;
    return {
      time: rows[i].openTime,
      x: features(i),
      y: bps(rows[i + 1].close, rows[i].close),
    };
  }).filter((r) => r !== null);
  if (train.length < policy.bars - 7 - 9) throw Error("HISTORY");
  const scale = current.map((_, j) => {
    const mean = train.reduce((v, r) => v + r.x[j], 0) / train.length;
    return (
      Math.sqrt(
        train.reduce((v, r) => v + (r.x[j] - mean) ** 2, 0) / train.length,
      ) || 1
    );
  });
  const nearest = train
    .map((r) => ({
      ...r,
      d: r.x.reduce((v, x, j) => v + ((x - current[j]) / scale[j]) ** 2, 0),
    }))
    .sort((a, b) => a.d - b.d)
    .slice(0, policy.neighbors);
  const spread = bps(q.ask, q.bid),
    cost = 2 * (policy.feeBps + policy.slippageBps) + spread;
  const median = nearest.map((r) => r.y).sort((a, b) => a - b)[
    Math.floor(nearest.length / 2)
  ];
  if (
    ![
      ...current,
      spread,
      cost,
      median,
      ...nearest.flatMap((r) => [r.d, r.y]),
    ].every(Number.isFinite)
  )
    throw Error("RANGE");
  const up = nearest.filter((r) => r.y > cost).length,
    down = nearest.filter((r) => r.y < -cost).length;
  const signal = up >= 10 ? "BUY" : down >= 10 ? "SELL" : "HOLD";
  return {
    version: shadow ? shadowVersion : version,
    ...(shadow ? { excludedHours, trainingExamples: train.length } : {}),
    cut,
    symbol,
    signal,
    up,
    down,
    spread,
    cost,
    median,
    current,
    neighbors: nearest.map((r) => r.time),
  };
}

function checkHistory(cut: number, input: Snapshot["rows"], shadow: boolean) {
  const rows = z
    .array(bar)
    .min(policy.bars - (shadow ? 2 : 0))
    .max(policy.bars)
    .parse(input)
    .sort((a, b) => Number(a.openTime) - Number(b.openTime));
  const times = new Set(rows.map((r) => Number(r.openTime)));
  if (times.size !== rows.length) throw Error("HISTORY");
  const excludedHours: number[] = [];
  for (let t = cut - policy.bars * hour; t < cut; t += hour) {
    if (times.has(t)) continue;
    // Never infer a price, nor bridge a gap in a feature or a label.
    const jst = new Date(t + 9 * hour);
    if (
      !shadow ||
      jst.getUTCDay() !== 6 ||
      ![9, 10].includes(jst.getUTCHours()) ||
      t >= cut - 7 * hour
    )
      throw Error("HISTORY");
    excludedHours.push(t);
  }
  if (times.size + excludedHours.length !== policy.bars) throw Error("HISTORY");
  return { rows, excludedHours };
}
export function shadowHistory(cut: number, snapshot: Snapshot) {
  return checkHistory(cut, snapshot.rows, true);
}
