"use client";
import { useEffect, useRef } from "react";
import {
  createChart,
  CandlestickSeries,
  ColorType,
  type UTCTimestamp,
} from "lightweight-charts";
import type { Candle } from "../lib/domain";
export function Chart({ rows }: { rows: Candle[] }) {
  const host = useRef<HTMLDivElement>(null);
  const seriesRef = useRef<ReturnType<
    ReturnType<typeof createChart>["addSeries"]
  > | null>(null);
  useEffect(() => {
    const chart = createChart(host.current!, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#101e30" },
        textColor: "#afbfd1",
      },
      grid: {
        vertLines: { color: "#1d3046" },
        horzLines: { color: "#1d3046" },
      },
      timeScale: { timeVisible: true },
      localization: {
        locale: "ja-JP",
        timeFormatter: (seconds: number) =>
          new Date(seconds * 1000).toLocaleString("ja-JP", { timeZone: "UTC" }),
      },
    });
    seriesRef.current = chart.addSeries(CandlestickSeries, {
      upColor: "#62d8ad",
      downColor: "#f18b88",
      borderVisible: false,
      wickUpColor: "#62d8ad",
      wickDownColor: "#f18b88",
      priceFormat: { type: "price", precision: 3, minMove: 0.001 },
    });
    return () => {
      seriesRef.current = null;
      chart.remove();
    };
  }, []);
  useEffect(() => {
    seriesRef.current?.setData(
      rows.map((r) => ({
        time: (Number(r.openTime) / 1000 + 32400) as UTCTimestamp,
        open: Number(r.open),
        high: Number(r.high),
        low: Number(r.low),
        close: Number(r.close),
      })),
    );
  }, [rows]);
  return (
    <div
      ref={host}
      style={{ height: 380 }}
      aria-label="始値・高値・安値・終値のローソク足チャート、日本時間"
    />
  );
}
