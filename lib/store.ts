import "server-only";
import { createClient } from "@supabase/supabase-js";
import { endTime, type Asset, type Interval, type Candle } from "./domain";
export async function persist(
  symbol: Asset,
  interval: Interval,
  rows: Candle[],
  started: number,
) {
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const time = new Date(started).toISOString();
  const { error } = await db.rpc("save_candles", {
    p_symbol: symbol,
    p_interval: interval,
    p_time: time,
    p_rows: rows.map(({ openTime, ...prices }) => ({
      ...prices,
      open_time: new Date(Number(openTime)).toISOString(),
      fetched_at: time,
      is_closed: endTime(Number(openTime), interval) <= started,
    })),
  });
  if (error) throw Error("storage");
}
