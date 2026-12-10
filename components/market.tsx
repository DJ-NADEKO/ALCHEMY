"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import {
  intervals,
  endTime,
  type Interval,
  type Candle,
  type Asset,
} from "../lib/domain";
import { Card } from "./ui/card";
import { Button } from "./ui/button";
import { useRouter } from "next/navigation";
import { Chart } from "./chart";
import { movingAverage20 } from "../lib/technical";
import { backtestSettings, compareStrategies } from "../lib/backtest";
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
  const [settings, setSettings] = useState(backtestSettings);
  const [period, setPeriod] = useState("all");
  const state = useMarket<Candle[]>(
    "/api/market/candles?" + new URLSearchParams({ symbol, interval }),
  );
  const average =
    state.value &&
    movingAverage20(
      state.value.data,
      interval,
      Date.parse(state.value.fetchedAt),
    );
  const asOf = Date.parse(state.value?.fetchedAt ?? "");
  const closed =
    state.value?.data.filter(
      (row) => endTime(Number(row.openTime), interval) <= asOf,
    ) ?? [];
  const inputs =
    period === "all" ? closed : closed.slice(-(Number(period) + 20));
  const comparison = compareStrategies(inputs, interval, asOf, settings);
  function exportComparison() {
    const file = new Blob(
      [
        JSON.stringify(
          {
            symbol,
            interval,
            fetchedAt: state.value?.fetchedAt,
            settings,
            candles: inputs,
            result: comparison,
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `alchemy-${symbol}-${interval}-backtest.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="panel">
      <div className="toolbar">
        <h2>{symbol} / JPY</h2>
        <Button variant="outline" onClick={state.reload} disabled={state.busy}>
          手動更新
        </Button>
      </div>
      <Stamp {...state} />
      {state.value && (
        <p>
          確定足の20本移動平均（終値）　
          {average
            ? average.toFixed() + " 円"
            : "算出不可（連続する確定足が20本必要）"}
        </p>
      )}
      {!!state.value?.data.length && <Chart rows={state.value.data} />}
      {state.value && (
        <details>
          <summary>バックテスト · 買い持ちと20本移動平均</summary>
          <div className="filters">
            <label>
              比較期間
              <select
                value={period}
                onChange={(event) => setPeriod(event.target.value)}
              >
                <option value="all">取得済みの全期間</option>
                <option value="20">直近20本</option>
                <option value="60">直近60本</option>
                <option value="120">直近120本</option>
              </select>
            </label>
            {(
              [
                ["initialCash", "初期資金（円）"],
                ["fee", "片道手数料率（0.001＝0.1%）"],
                ["slippage", "スリッページ率（0.001＝0.1%）"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  inputMode="decimal"
                  maxLength={24}
                  value={settings[key]}
                  onChange={(event) => {
                    const value = event.target.value;
                    setSettings((current) => ({ ...current, [key]: value }));
                  }}
                />
              </label>
            ))}
          </div>
          {comparison ? (
            <>
              <p>
                {jst(new Date(comparison.from).toISOString())} ～{" "}
                {jst(new Date(comparison.to).toISOString())} JST
              </p>
              <p>
                計算方式 v{backtestSettings.version} · 評価対象{" "}
                {inputs.length - 20} 本
              </p>
              <p>
                移動平均戦略は直前の終値が平均を上回れば保有し、下回るか同値なら現金化します。始値で仮想約定し、終値で売却費用控除後の資産を評価します。
              </p>
              <dl>
                {(
                  [
                    ["買い持ち", comparison.hold],
                    ["移動平均", comparison.average],
                  ] as const
                ).map(([name, result]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>
                      純損益 {result.profit} 円 · 最大下落率 {result.drawdown}%
                      · 約定 {result.trades} 件
                    </dd>
                  </div>
                ))}
              </dl>
              <Button onClick={exportComparison}>
                使用データと結果を保存（JSON）
              </Button>
            </>
          ) : (
            <p>
              有効な価格を持つ連続確定足21本以上、正の初期資金、0以上1未満の費用率が必要です。
            </p>
          )}
        </details>
      )}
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
