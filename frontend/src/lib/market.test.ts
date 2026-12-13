import { describe, expect, it } from "vitest";

import { poolCandles, poolPoint, groupLabels } from "./market";

const units = { authen: "authen", lp: "lp", token: "min" };
const amount = (o: Record<string, string>) =>
  Object.entries(o).map(([unit, quantity]) => ({ unit, quantity }));

describe("poolPoint", () => {
  it("finds the pool's output and not a pool that holds its LP token", () => {
    const other = { amount: amount({ lovelace: "9", authen: "1", lp: "5" }) };
    const pool = { amount: amount({ lovelace: "20", authen: "1", lp: "7", min: "10" }) };
    expect(poolPoint([other, pool], 3, units)).toEqual({ time: 3, ada: 20, min: 10, lp: "7" });
    expect(poolPoint([other], 3, units)).toBeUndefined();
  });
});

describe("poolCandles", () => {
  const ada = (n: number) => n * 1e6;
  const points = [
    { time: 5, ada: ada(100), min: ada(100), lp: "7" },
    { time: 21, ada: ada(120), min: ada(80), lp: "7" },
    { time: 22, ada: ada(110), min: ada(100), lp: "7" },
    { time: 45, ada: ada(220), min: ada(200), lp: "3" },
  ];

  it("carries the price over quiet steps and keeps a spike inside a step", () => {
    const candles = poolCandles(points, 0, 49, 10);
    expect(candles.map((c) => c.time)).toEqual([0, 10, 20, 30, 40]);
    expect(candles[1]).toEqual({ time: 10, open: 1, high: 1, low: 1, close: 1, volume: 0 });
    expect(candles[2]).toMatchObject({ open: 1, high: 1.5, low: 1, close: 1.1, volume: 30 });
  });

  it("does not count a liquidity deposit as volume", () => {
    expect(poolCandles(points, 0, 49, 10)[4]).toMatchObject({ close: 1.1, volume: 0 });
  });

  it("starts from the last price before the range", () => {
    expect(poolCandles(points, 30, 35, 10)).toEqual([
      { time: 30, open: 1.1, high: 1.1, low: 1.1, close: 1.1, volume: 0 },
    ]);
    expect(poolCandles([], 0, 49, 10)).toEqual([]);
  });
});

describe("groupLabels", () => {
  const filled = (time: number) => ({ time, text: "Filled" });

  it("joins the orders whose labels would overlap, at the newest one", () => {
    expect(groupLabels([filled(130), filled(100), filled(120)], 50)).toEqual([
      { time: 130, text: "Filled ×3" },
    ]);
  });

  it("keeps distant orders apart and names every result", () => {
    expect(groupLabels([filled(0), filled(100), { time: 110, text: "Waiting" }], 50)).toEqual([
      { time: 0, text: "Filled" },
      { time: 110, text: "Filled, Waiting" },
    ]);
    expect(groupLabels([], 50)).toEqual([]);
  });
});
