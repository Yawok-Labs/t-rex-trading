import { type Chain, type TxOutput, type TxRef } from "./chain";
import { AppError } from "./errors";

// Prices for the charts. MIN/ADA comes from the chain: every transaction that moves the Minswap
// pool leaves its new reserves in an output, and their ratio is the price. ADA/USD is Coinbase's
// public market, shown only for reference: the bot never uses it.

/** The pool after one transaction. Amounts are in base units, exact enough as numbers here. */
export interface PoolPoint {
  time: number;
  ada: number;
  min: number;
  /** LP tokens the pool still holds: unchanged by a swap, changed by a deposit or withdrawal. */
  lp: string;
}

export interface PoolUnits {
  authen: string;
  lp: string;
  token: string;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/**
 * The pool's own output among `outputs`. Other pools can hold this pool's LP token as a reserve,
 * so all three tokens must be there.
 */
export function poolPoint(outputs: TxOutput[], time: number, units: PoolUnits) {
  for (const { amount } of outputs) {
    const of = (unit: string) => amount.find((a) => a.unit === unit)?.quantity;
    const [ada, min, lp] = [of("lovelace"), of(units.token), of(units.lp)];
    if (of(units.authen) !== "1" || ada === undefined || min === undefined || lp === undefined) {
      continue;
    }
    return { time, ada: Number(ada), min: Number(min), lp };
  }
  return undefined;
}

const CACHE_KEY = "t-rex.pool";
const BATCH = 75;

/** Points already read, by transaction; null for one that did not touch the pool itself. */
type Cache = Record<string, PoolPoint | null>;

function readCache(): Cache {
  try {
    return (JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}") ?? {}) as Cache;
  } catch {
    return {};
  }
}

/**
 * The pool's latest history, oldest first. `onPoints` gets it as it arrives, newest part first.
 * Transactions never change, so those read before come from this browser.
 */
export async function loadPool(
  chain: Chain,
  units: PoolUnits,
  onPoints: (points: PoolPoint[]) => void,
): Promise<void> {
  const txs = await chain.assetTxs(units.lp, chain.kind === "koios" ? BATCH * 3 : 100);
  const old = readCache();
  const cache: Cache = {};
  for (const { hash } of txs) if (old[hash] !== undefined) cache[hash] = old[hash];
  const show = () => {
    onPoints(inOrder(txs, cache));
  };
  const missing = txs.filter((t) => cache[t.hash] === undefined);
  if (missing.length < txs.length) show();
  for (let i = 0; i < missing.length; i += BATCH) {
    const part = missing.slice(i, i + BATCH);
    const outputs = await chain.outputs(part.map((t) => t.hash));
    for (const { hash, time } of part) {
      const found = outputs.get(hash);
      if (found !== undefined) cache[hash] = poolPoint(found, time, units) ?? null;
    }
    show();
  }
  if (missing.length === 0) return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // storage full or blocked: it is read again next time
  }
}

function inOrder(txs: TxRef[], cache: Cache): PoolPoint[] {
  return txs
    .map((t) => cache[t.hash])
    .filter((p) => p !== undefined && p !== null)
    .reverse();
}

/**
 * Evenly spaced candles from `from` to `to`. Between trades a pool's price does not move, so an
 * empty step repeats the last one with no volume.
 */
export function poolCandles(points: PoolPoint[], from: number, to: number, step: number): Candle[] {
  const price = (p: PoolPoint) => p.ada / p.min;
  const start = Math.max(from, points[0]?.time ?? to);
  const first = Math.floor(start / step) * step;
  let i = points.findLastIndex((p) => p.time < first) + 1;
  let last = points[i - 1] ?? points[0];
  if (last === undefined) return [];
  const candles: Candle[] = [];
  for (let time = first; time <= to; time += step) {
    const open = price(last);
    const candle = { time, open, high: open, low: open, close: open, volume: 0 };
    for (let p = points[i]; p !== undefined && p.time < time + step; p = points[++i]) {
      candle.close = price(p);
      candle.high = Math.max(candle.high, candle.close);
      candle.low = Math.min(candle.low, candle.close);
      if (p.lp === last.lp) candle.volume += Math.abs(p.ada - last.ada) / 1e6;
      last = p;
    }
    candles.push(candle);
  }
  return candles;
}

/** Six-hour ADA/USD candles of the last 75 days, oldest first. */
export async function loadAdaUsd(): Promise<Candle[]> {
  const response = await fetch(
    "https://api.exchange.coinbase.com/products/ADA-USD/candles?granularity=21600",
  );
  if (!response.ok) throw new AppError("http", `Coinbase, HTTP ${response.status}`);
  const rows = (await response.json()) as [number, number, number, number, number, number][];
  return rows
    .map(([time, low, high, open, close, volume]) => ({ time, open, high, low, close, volume }))
    .sort((a, b) => a.time - b.time);
}

/**
 * One label for the orders that would overlap on the chart: those less than `gap` seconds after the
 * previous one. "Filled ×3" sits at the newest of them.
 */
export function groupLabels(
  orders: readonly { time: number; text: string }[],
  gap: number,
): { time: number; text: string }[] {
  const groups: { time: number; texts: string[] }[] = [];
  for (const { time, text } of orders.toSorted((a, b) => a.time - b.time)) {
    const last = groups.at(-1);
    if (last !== undefined && time - last.time < gap) {
      last.time = time;
      last.texts.push(text);
    } else groups.push({ time, texts: [text] });
  }
  return groups.map(({ time, texts }) => ({
    time,
    text: [...new Set(texts)]
      .map((text) => {
        const count = texts.filter((t) => t === text).length;
        return count > 1 ? `${text} ×${count}` : text;
      })
      .join(", "),
  }));
}
