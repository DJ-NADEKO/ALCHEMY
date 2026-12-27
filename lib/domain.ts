import { z } from "zod";

export const candidates = ["BTC", "ETH", "SOL", "XRP"] as const;
export const asset = z.enum(candidates);
export const intervals = [
  "1min",
  "5min",
  "10min",
  "15min",
  "30min",
  "1hour",
  "4hour",
  "8hour",
  "12hour",
  "1day",
  "1week",
  "1month",
] as const;
export const intervalSchema = z.enum(intervals);
export type Interval = z.infer<typeof intervalSchema>;
export type Asset = z.infer<typeof asset>;
export const decimal = z.string().regex(/^\d+(\.\d+)?$/);
export const candle = z.object({
  openTime: z.string().regex(/^\d{13}$/),
  open: decimal,
  high: decimal,
  low: decimal,
  close: decimal,
  volume: decimal,
});
export type Candle = z.infer<typeof candle>;
export const ticker = z.object({
  symbol: z.string(),
  bid: z.string().optional(),
  ask: z.string().optional(),
  last: decimal,
  timestamp: z.iso.datetime(),
});
export type Ticker = z.infer<typeof ticker>;
export interface DataProvider {
  symbols(): Promise<Asset[]>;
  tickers(): Promise<Ticker[]>;
  candles(symbol: Asset, interval: Interval, date: string): Promise<Candle[]>;
  status(): Promise<string>;
}
export function marketDate(interval: Interval, now = Date.now()) {
  const day = new Date(now + 3 * 3600000)
    .toISOString()
    .slice(0, 10)
    .replaceAll("-", "");
  return intervals.indexOf(interval) < 6 ? day : day.slice(0, 4);
}
export function validDate(interval: Interval, date: string) {
  if (intervals.indexOf(interval) >= 6)
    return (
      /^\d{4}$/.test(date) && date >= "2018" && date <= marketDate(interval)
    );
  if (!/^\d{8}$/.test(date) || date < "20210415" || date > marketDate(interval))
    return false;
  const iso = date.slice(0, 4) + "-" + date.slice(4, 6) + "-" + date.slice(6);
  const parsed = new Date(iso);
  return (
    Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso)
  );
}
export function endTime(start: number, interval: Interval) {
  const units: Record<string, number> = {
    min: 60000,
    hour: 3600000,
    day: 86400000,
    week: 604800000,
  };
  if (interval === "1month") {
    const local = new Date(start + 9 * 3600000);
    local.setUTCMonth(local.getUTCMonth() + 1);
    return local.getTime() - 9 * 3600000;
  }
  return start + parseInt(interval) * units[interval.replace(/\d/g, "")];
}
