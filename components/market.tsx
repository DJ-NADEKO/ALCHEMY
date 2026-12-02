"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  intervals,
  type Interval,
  type Candle,
  type Asset,
} from "../lib/domain";
import { Card } from "./ui/card";
import { Button } from "./ui/button";
import { useRouter } from "next/navigation";
import { Chart } from "./chart";
type Snapshot<T> = { data: T; fetchedAt: string; stale: boolean };
type Quote = {
  symbol: Asset;
  last: string | null;
  change: string | null;
  timestamp: string | null;
};
const jst = (s: string) =>
  new Date(s).toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    hour12: false,
  });
function useMarket<T>(url: string) {
  const router = useRouter();
  const [value, setValue] = useState<Snapshot<T>>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (response.status === 401) {
        router.replace("/login");
        return;
      }
      if (!response.ok) throw Error();
      const data = await response.json();
      if (!controller.signal.aborted) {
        setValue(data);
        setFailed(false);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }, [url, router]);
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) void reload();
    };
    refresh();
    const timer = setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      active.current?.abort();
      active.current = null;
    };
  }, [reload]);
  return { value, failed, busy, reload };
}
function Stamp({
  value,
  failed,
}: {
  value?: Snapshot<unknown>;
  failed: boolean;
}) {
  return (
    <p role="status" className="stamp">
      {failed || value?.stale
        ? value
          ? "更新失敗 · 古いデータ"
          : "取得失敗 · 未取得"
        : value
          ? "取得済み"
          : "取得中"}
      {value && "　" + jst(value.fetchedAt) + " JST"}
    </p>
  );
}
export function Dashboard() {
  const quotes = useMarket<Quote[]>("/api/market/tickers"),
    health = useMarket<string>("/api/health");
  return (
    <>
      <h1>市場概況</h1>
      <div className="toolbar">
        <span>GMOコイン現物市場 · 日本円</span>
        <Button
          variant="outline"
          disabled={quotes.busy || health.busy}
          onClick={() => {
            void quotes.reload();
            void health.reload();
          }}
        >
          手動更新
        </Button>
      </div>
      <section className="panel">
        <h2>取引所の接続状態</h2>
        <strong>{health.value?.data ?? "未取得"}</strong>
        <Stamp {...health} />
      </section>
      <h2>現物価格</h2>
      <Stamp {...quotes} />
      <div className="cards">
        {quotes.value?.data.map((row) => (
          <Card className="panel gap-2" key={row.symbol}>
            <h3>{row.symbol} / JPY</h3>
            <b>
              {row.last
                ? "¥" +
                  row.last
                    .split(".")
                    .map((part, i) =>
                      i ? part : part.replace(/\B(?=(\d{3})+(?!\d))/g, ","),
                    )
                    .join(".")
                : "未取得"}
            </b>
            <div>
              24時間変動率{" "}
              <span
                className={
                  Number(row.change) < 0
                    ? "down"
                    : Number(row.change) > 0
                      ? "up"
                      : ""
                }
              >
                {row.change === null
                  ? "未取得"
                  : (Number(row.change) > 0 ? "+" : "") + row.change + "%"}
              </span>
            </div>
            <small>
              {row.timestamp ? jst(row.timestamp) + " JST" : "未取得"}
            </small>
          </Card>
        ))}
      </div>
      <p className="stamp">
        変動率は24時間前を含む1分足の始値を基準に算出します。
      </p>
    </>
  );
}
const labels = [
  "1分",
  "5分",
  "10分",
  "15分",
  "30分",
  "1時間",
  "4時間",
  "8時間",
  "12時間",
  "1日",
  "1週",
  "1か月",
];
function History({ symbol, interval }: { symbol: Asset; interval: Interval }) {
  const state = useMarket<Candle[]>(
    "/api/market/candles?" + new URLSearchParams({ symbol, interval }),
  );
  return (
    <section className="panel">
      <div className="toolbar">
        <h2>{symbol} / JPY</h2>
        <Button variant="outline" onClick={state.reload} disabled={state.busy}>
          手動更新
        </Button>
      </div>
      <Stamp {...state} />
      {!!state.value?.data.length && <Chart rows={state.value.data} />}
      {state.value?.data.length === 0 && (
        <p>指定期間のローソク足はありません。</p>
      )}
      <small>
        日本時間（JST） ·{" "}
        <a href="https://www.tradingview.com/">
          TradingView Lightweight Charts™
        </a>
      </small>
    </section>
  );
}
export function Market() {
  const symbols = useMarket<Asset[]>("/api/market/symbols");
  const [choice, setChoice] = useState<Asset>("BTC"),
    [interval, setIntervalValue] = useState<Interval>("1day");
  const symbol = symbols.value?.data.includes(choice)
    ? choice
    : symbols.value?.data[0];
  return (
    <>
      <h1>銘柄詳細</h1>
      <div className="filters">
        <label>
          銘柄
          <select
            value={symbol ?? ""}
            onChange={(e) => setChoice(e.target.value as Asset)}
          >
            {symbols.value?.data.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          時間足
          <select
            value={interval}
            onChange={(e) => setIntervalValue(e.target.value as Interval)}
          >
            {intervals.map((v, i) => (
              <option value={v} key={v}>
                {labels[i]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {(symbols.failed || symbols.value?.stale || !symbol) && (
        <>
          <Stamp {...symbols} />
          <Button onClick={symbols.reload}>銘柄を再取得</Button>
        </>
      )}
      {symbol && (
        <History key={symbol + interval} symbol={symbol} interval={interval} />
      )}
    </>
  );
}
