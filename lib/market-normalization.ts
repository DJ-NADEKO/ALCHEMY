import { Decimal as DecimalBase } from "decimal.js";
import type { Candle } from "./domain.ts";

const Decimal = DecimalBase.clone({ precision: 100 });
const minute = 60_000;
const hour = 60 * minute;
export type AnalysisCandle = Candle & {
  kind: "trade" | "no_trade";
  evidenceThrough?: number;
};

export function normalizeMinutes(
  rows: Map<number, Candle>,
  hours: Map<number, Candle>,
  unavailable: (time: number) => boolean,
  start: number,
  end: number,
  observedAt: number,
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

  const candles: AnalysisCandle[] = [];
  const quality = {
    real: 0,
    noTrade: 0,
    unavailable: 0,
    unknown: 0,
    unclosed: 0,
    awaitingHourClose: 0,
  };
  let close: string | undefined;
  let lastGap: "unavailable" | "unknown" | undefined;
  let firstGap: typeof lastGap;
  for (
    let time = Math.floor(start / hour) * hour - hour;
    time < end;
    time += minute
  ) {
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
        candles.push({ ...row, kind: "trade" });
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
