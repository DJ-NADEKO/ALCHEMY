import { endTime, marketDate, type Asset, type Candle, type DataProvider } from "./domain.ts";

const minute = 60_000;
const day = 1440 * minute;

export async function collectMinutes(
  provider: DataProvider,
  symbols: readonly Asset[],
  now: number,
  save: (symbol: Asset, rows: Candle[], observedAt: number) => Promise<void>,
) {
  const end = Math.floor(now / minute) * minute;
  const start = end - day;
  const dates = [...new Set([marketDate("1min", start), marketDate("1min", end - minute)])];
  const available = await provider.symbols();
  const report = [];
  for (const symbol of symbols) {
    try {
      if (!available.includes(symbol)) throw Error("unsupported symbol");
      const rows = new Map<number, Candle>();
      for (const date of dates) {
        for (const row of await provider.candles(symbol, "1min", date)) {
          const time = Number(row.openTime);
          if (time >= start && time % minute === 0 && endTime(time, "1min") <= end)
            rows.set(time, row);
        }
      }
      if (rows.size) await save(symbol, [...rows.values()], now);
      report.push({ symbol, expected: 1440, saved: rows.size, missing: 1440 - rows.size, failed: false });
    } catch {
      report.push({ symbol, expected: 1440, saved: 0, missing: null, failed: true });
    }
  }
  return report;
}
