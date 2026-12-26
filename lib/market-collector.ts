import {
  normalizeMinutes,
  type AnalysisCandle,
} from "./market-normalization.ts";
import {
  endTime,
  marketDate,
  type Asset,
  type Candle,
  type DataProvider,
} from "./domain.ts";

const minute = 60_000;
const day = 1440 * minute;

export async function collectMinutes(
  provider: DataProvider,
  symbols: readonly Asset[],
  now: number,
  save: (symbol: Asset, rows: Candle[], observedAt: number) => Promise<void>,
  checkpoint: (symbol: Asset) => number | null = () => null,
  analyze?: (
    symbol: Asset,
    rows: AnalysisCandle[],
    target: number,
    gap?: "unknown" | "unavailable",
  ) => Promise<void>,
) {
  const latest = Math.floor(now / minute) * minute;
  const available = await provider.symbols();
  const report = [];
  for (const symbol of symbols) {
    try {
      if (!available.includes(symbol)) throw Error("unsupported symbol");
      const last = checkpoint(symbol);
      const start = last === null ? latest - day : last - 19 * minute;
      const end = Math.min(latest, start + 7 * day);
      if (marketDate("1min", start) < "20210415") {
        report.push({
          symbol,
          expected: null,
          saved: 0,
          missing: null,
          failed: true,
          reason: "outside_configured_history",
        });
        continue;
      }
      const hour = 60 * minute;
      const fetchStart = analyze
        ? Math.floor(start / hour) * hour - hour
        : start;
      const fetchEnd = analyze ? Math.ceil(end / hour) * hour : end;
      const dates = new Set<string>();
      for (let time = fetchStart; time < fetchEnd; time += day)
        dates.add(marketDate("1min", time));
      dates.add(marketDate("1min", fetchEnd - minute));
      const expected = (end - start) / minute;
      const rows = new Map<number, Candle>();
      const hours = new Map<number, Candle>();
      const failedDates = new Set<string>();
      let unclosed = 0;
      for (const date of dates) {
        try {
          for (const row of await provider.candles(symbol, "1min", date)) {
            const time = Number(row.openTime);
            if (time === latest && marketDate("1min", time) === date)
              unclosed++;
            if (
              time >= fetchStart &&
              time < fetchEnd &&
              time % minute === 0 &&
              endTime(time, "1min") <= latest &&
              marketDate("1min", time) === date
            )
              rows.set(time, row);
          }
        } catch {
          failedDates.add(date);
          continue;
        }
        if (analyze) {
          try {
            for (const row of await provider.candles(symbol, "1hour", date))
              if (marketDate("1min", Number(row.openTime)) === date)
                hours.set(Number(row.openTime), row);
          } catch {
            // Received minutes are usable; absent minutes remain unproven.
          }
        }
      }
      const raw = [...rows.entries()]
        .filter(([time]) => time >= start && time < end)
        .map(([, row]) => row);
      if (raw.length) await save(symbol, raw, now);
      if (analyze) {
        const { candles, quality, firstGap } = normalizeMinutes(
          rows,
          hours,
          (time) => failedDates.has(marketDate("1min", time)),
          start,
          end,
          now,
          symbol,
        );
        await analyze(symbol, candles, end - minute, firstGap);
        quality.unclosed += unclosed;
        const missing = quality.unknown + quality.unavailable;
        report.push({
          symbol,
          expected,
          saved: raw.length,
          missing,
          failed: quality.unavailable > 0,
          quality,
          coverage: expected
            ? (quality.real + quality.noTrade) / expected
            : null,
          lastFetchedAt:
            failedDates.size < dates.size ? new Date().toISOString() : null,
        });
      } else {
        report.push({
          symbol,
          expected,
          saved: raw.length,
          missing: failedDates.size ? null : expected - raw.length,
          failed: failedDates.size > 0,
        });
      }
    } catch {
      report.push({
        symbol,
        expected: 1440,
        saved: 0,
        missing: null,
        failed: true,
      });
    }
  }
  return report;
}
