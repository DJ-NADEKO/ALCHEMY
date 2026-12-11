import { endTime, marketDate, type Asset, type Candle, type DataProvider } from "./domain.ts";

const minute = 60_000;
const day = 1440 * minute;

export async function collectMinutes(
  provider: DataProvider,
  symbols: readonly Asset[],
  now: number,
  save: (symbol: Asset, rows: Candle[], observedAt: number) => Promise<void>,
  checkpoint: (symbol: Asset) => number | null = () => null,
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
        report.push({ symbol, expected: null, saved: 0, missing: null, failed: true, reason: "outside_configured_history" });
        continue;
      }
      const dates = new Set<string>();
      for (let time = start; time < end; time += day)
        dates.add(marketDate("1min", time));
      dates.add(marketDate("1min", end - minute));
      const expected = (end - start) / minute;
      const rows = new Map<number, Candle>();
      for (const date of dates) {
        for (const row of await provider.candles(symbol, "1min", date)) {
          const time = Number(row.openTime);
          if (time >= start && time % minute === 0 && endTime(time, "1min") <= end)
            rows.set(time, row);
        }
      }
      if (rows.size) await save(symbol, [...rows.values()], now);
      report.push({ symbol, expected, saved: rows.size, missing: expected - rows.size, failed: false });
    } catch {
      report.push({ symbol, expected: 1440, saved: 0, missing: null, failed: true });
    }
  }
  return report;
}
