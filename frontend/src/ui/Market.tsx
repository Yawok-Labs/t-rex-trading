import { useMemo, useState } from "react";

import { useText } from "../i18n";
import { groupLabels, poolCandles, type PoolPoint } from "../lib/market";
import { type Loaded, useAdaUsd } from "../lib/useMarket";
import type { VaultOrder } from "../lib/orders";
import { type Mark, PriceChart } from "./PriceChart";

const DAY = 86_400;
const RANGES = {
  week: { days: 7, step: 3600 },
  month: { days: 30, step: 4 * 3600 },
  twoMonths: { days: 60, step: 8 * 3600 },
} as const;
type Range = keyof typeof RANGES;

const PAIRS = {
  pool: { name: "MIN/ADA", unit: "ADA", decimals: 6 },
  market: { name: "ADA/USD", unit: "USD", decimals: 4 },
} as const;
type Pair = keyof typeof PAIRS;

const MARK = "#f2c94c";

export function Market(p: { pool: Loaded<PoolPoint[]>; orders: VaultOrder[] | undefined }) {
  const t = useText();
  const [pair, setPair] = useState<Pair>("pool");
  const [range, setRange] = useState<Range>("month");
  const usd = useAdaUsd(pair === "market");
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const { name, unit, decimals } = PAIRS[pair];
  const source = pair === "pool" ? p.pool : usd;
  const { days, step } = RANGES[range];

  const candles = useMemo(() => {
    const from = now - days * DAY;
    if (pair === "market") return (usd.data ?? []).filter((c) => c.time >= from);
    return p.pool.data === undefined ? [] : poolCandles(p.pool.data, from, now, step);
  }, [pair, usd.data, p.pool.data, now, days, step]);

  const marks = useMemo<Mark[]>(
    () =>
      pair === "pool"
        ? groupLabels(
            (p.orders ?? [])
              .filter((o) => o.time >= now - days * DAY)
              .map((o) => ({ time: o.time, text: t.orders.states[o.state] })),
            (days * DAY) / 8, // about the width of a label
          ).map((label) => ({ ...label, color: MARK }))
        : [],
    [pair, p.orders, now, days, t],
  );

  const first = candles[0]?.open;
  const last = candles.at(-1)?.close;
  const change = first === undefined || last === undefined ? undefined : (last / first - 1) * 100;

  return (
    <section className="panel market" aria-labelledby="market-title">
      <h2 id="market-title" className="sr">
        {t.chart.title}
      </h2>
      <div className="bar">
        <div className="tabs" role="group" aria-label={t.chart.title}>
          {(Object.keys(PAIRS) as Pair[]).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={pair === id}
              onClick={() => {
                setPair(id);
              }}
            >
              {PAIRS[id].name}
            </button>
          ))}
        </div>
        <div className="tabs small" role="group" aria-label={t.chart.range}>
          {(Object.keys(RANGES) as Range[]).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={range === id}
              onClick={() => {
                setRange(id);
              }}
            >
              {t.chart.ranges[id]}
            </button>
          ))}
        </div>
      </div>
      <p className="price">
        <b>{last === undefined ? "–" : `${last.toFixed(decimals)} ${unit}`}</b>
        {change !== undefined && (
          <span className={change < 0 ? "down" : "up"}>
            {change < 0 ? "▼" : "▲"} {Math.abs(change).toFixed(2)}%
          </span>
        )}
        <span className="soft">{pair === "pool" ? t.chart.pool : t.chart.market}</span>
      </p>
      {candles.length > 0 ? (
        <PriceChart
          candles={candles}
          line={pair === "pool"}
          decimals={decimals}
          marks={marks}
          label={t.chart.summary(
            name,
            (first ?? 0).toFixed(decimals),
            (last ?? 0).toFixed(decimals),
          )}
        />
      ) : (
        <p className="chart empty">
          {source.failed === true
            ? t.chart.failed
            : pair === "pool"
              ? t.chart.loading
              : t.chart.loadingMarket}
        </p>
      )}
    </section>
  );
}
