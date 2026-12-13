import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  type IChartApi,
  LineType,
  type Time,
} from "lightweight-charts";
import { useEffect, useRef } from "react";

import { useLanguage } from "../i18n";
import type { Candle } from "../lib/market";

const INK = "#a9a2bb";
const GRID = "#1f1b2b";
const VIOLET = "#9d7bff";
const UP = "#35b98a";
const DOWN = "#ef6a78";

export interface Mark {
  time: number;
  text: string;
  color: string;
}

/**
 * A price chart with volume below. `line` draws the price as steps, for a pool whose price only
 * moves when someone trades; otherwise it draws candles.
 */
export function PriceChart(p: {
  candles: Candle[];
  line: boolean;
  decimals: number;
  marks?: Mark[];
  label: string;
  /** A picture only: no crosshair, scrolling or zoom. */
  still?: boolean;
}) {
  const { language } = useLanguage();
  const box = useRef<HTMLDivElement>(null);
  const { candles, line, decimals, marks, still = false } = p;

  useEffect(() => {
    const el = box.current;
    if (el === null || candles.length === 0) return undefined;
    const chart: IChartApi = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: INK,
        fontFamily: '"IBM Plex Sans Variable", sans-serif',
        fontSize: 12,
      },
      grid: { vertLines: { visible: false }, horzLines: { color: GRID } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.14, bottom: 0.26 } },
      localization: { locale: language },
      timeScale: {
        borderColor: GRID,
        timeVisible: true,
        fixLeftEdge: true,
        // Room for the label of a mark on the last candle.
        rightOffsetPixels: 36,
      },
      handleScroll: !still,
      // The page keeps the wheel; the chart zooms by dragging its axes or pinching.
      handleScale: still ? false : { mouseWheel: false },
      ...(still
        ? { crosshair: { vertLine: { visible: false }, horzLine: { visible: false } } }
        : {}),
    });
    const at = (c: Candle) => c.time as Time;
    const priceFormat = { type: "price", precision: decimals, minMove: 10 ** -decimals } as const;

    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volume.setData(
      candles.map((c) => ({
        time: at(c),
        value: c.volume,
        color: c.close < c.open ? `${DOWN}99` : `${UP}99`,
      })),
    );

    const price = line
      ? chart.addSeries(AreaSeries, {
          lineColor: VIOLET,
          lineWidth: 2,
          lineType: LineType.WithSteps,
          topColor: `${VIOLET}40`,
          bottomColor: `${VIOLET}00`,
          priceFormat,
        })
      : chart.addSeries(CandlestickSeries, {
          upColor: UP,
          downColor: DOWN,
          wickUpColor: UP,
          wickDownColor: DOWN,
          borderVisible: false,
          priceFormat,
        });
    price.setData(
      candles.map((c) =>
        line
          ? { time: at(c), value: c.close }
          : { time: at(c), open: c.open, high: c.high, low: c.low, close: c.close },
      ),
    );
    if (marks !== undefined && marks.length > 0) {
      createSeriesMarkers(
        price,
        marks.flatMap((m) => {
          const candle = candles.findLast((c) => c.time <= m.time);
          if (candle === undefined) return [];
          const { text, color } = m;
          return [{ time: at(candle), position: "aboveBar", shape: "arrowDown", text, color }];
        }),
      );
    }
    chart.timeScale().fitContent();
    return () => {
      chart.remove();
    };
  }, [candles, line, decimals, marks, still, language]);

  return <div ref={box} className="chart" role="img" aria-label={p.label} />;
}
