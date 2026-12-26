import { Decimal as DecimalBase } from "decimal.js";
import type { Candle } from "./domain.ts";

const Decimal = DecimalBase.clone({ precision: 100 });
const minute = 60_000;
const hour = 60 * minute;
export type AnalysisCandle = Candle & {
  kind: "trade" | "no_trade";
  evidenceThrough?: number;
  // The first trade of a new session, never a synthetic candle.
  resumedAfter?: number;
};

export function normalizeMinutes(
  rows: Map<number, Candle>,
  hours: Map<number, Candle>,
  unavailable: (time: number) => boolean,
  start: number,
  end: number,
  observedAt: number,
  symbol?: string,
) {
  const verified = new Set<number>();
  for (const [time, aggregate] of hours) {
    if (time % hour || time + hour > observedAt) continue;
    const children = Array.from({ length: 60 }, (_, i) => time + i * minute);
    if (children.some(unavailable)) continue;
    const trades = children.flatMap((child) => {
      const row = rows.get(child);
      return row && new Decimal(row.volume).gt(0) ? [row] : [];
    });
    const volume = trades.reduce(
      (sum, row) => sum.plus(row.volume),
      new Decimal(0),
    );
    if (!volume.eq(aggregate.volume)) continue;
    if (trades.length) {
      if (
        !new Decimal(trades[0].open).eq(aggregate.open) ||
        !new Decimal(trades.at(-1)!.close).eq(aggregate.close) ||
        !Decimal.max(...trades.map((row) => row.high)).eq(aggregate.high) ||
        !Decimal.min(...trades.map((row) => row.low)).eq(aggregate.low)
      )
        continue;
    } else if (
      !new Decimal(aggregate.close).gt(0) ||
      [aggregate.open, aggregate.high, aggregate.low].some(
        (price) => !new Decimal(price).eq(aggregate.close),
      )
    )
      continue;
    verified.add(time);
  }

  // Only the two public-history incidents reviewed against both timeframes.
  // Do not turn a weekly schedule into proof of arbitrary missing data.
  const breaks = new Map<number, number>();
  if (symbol === "BTC" || symbol === "ETH") {
    for (const day of [19, 26]) {
      const from = Date.UTC(2026, 11, day, symbol === "BTC" ? 1 : 0);
      const after = Date.UTC(2026, 11, day, 2);
      const resume =
        after + (symbol === "ETH" && day === 26 ? 11 : 10) * minute;
      if (
        !verified.has(from - hour) ||
        !verified.has(after) ||
        after + hour > observedAt ||
        !rows.has(resume) ||
        !new Decimal(rows.get(resume)!.volume).gt(0)
      )
        continue;
      let absent = true;
      for (let t = from; t < resume; t += minute) {
        if (unavailable(t) || rows.has(t) || (t < after && hours.has(t)))
          absent = false;
      }
      if (absent) breaks.set(from, resume);
    }
  }
  const candles: AnalysisCandle[] = [];
  const quality = {
    real: 0,
    noTrade: 0,
    unavailable: 0,
    unknown: 0,
    unclosed: 0,
    awaitingHourClose: 0,
    excluded: 0,
  };
  let close: string | undefined;
  let lastGap: "unavailable" | "unknown" | undefined;
  let firstGap: typeof lastGap;
  for (
    let time = Math.floor(start / hour) * hour - hour;
    time < end;
    time += minute
  ) {
    const resume = breaks.get(time);
    if (resume !== undefined) {
      if (time >= start)
        quality.excluded += (Math.min(resume, end) - time) / minute;
      close = undefined;
      time = resume - minute;
      continue;
    }
    const row = rows.get(time);
    const measured = time >= start;
    if (time + minute > observedAt) {
      if (measured) quality.unclosed++;
      continue;
    }
    if (row && new Decimal(row.volume).gt(0) && new Decimal(row.close).gt(0)) {
      close = row.close;
      if (measured) {
        quality.real++;
        const boundary = [...breaks].find(([, resume]) => resume === time);
        candles.push({
          ...row,
          kind: "trade",
          ...(boundary
            ? {
                resumedAfter: boundary[0],
                evidenceThrough: Math.floor(time / hour) * hour + hour,
              }
            : {}),
        });
      }
    } else if (
      close !== undefined &&
      verified.has(Math.floor(time / hour) * hour)
    ) {
      if (measured) {
        quality.noTrade++;
        candles.push({
          openTime: String(time),
          open: close,
          high: close,
          low: close,
          close,
          volume: "0",
          kind: "no_trade",
          evidenceThrough: Math.floor(time / hour) * hour + hour,
        });
      }
    } else {
      close = undefined;
      if (measured) {
        lastGap = unavailable(time) ? "unavailable" : "unknown";
        firstGap ??= lastGap;
        quality[lastGap]++;
        if (
          lastGap === "unknown" &&
          Math.floor(time / hour) * hour + hour > observedAt
        )
          quality.awaitingHourClose++;
      }
    }
  }
  return { candles, quality, firstGap };
}
