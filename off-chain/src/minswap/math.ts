import { sha3_256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { FEE_DENOMINATOR } from "./config.js";

/** A Cardano asset. ADA is the empty policy id and the empty asset name. */
export interface Asset {
  policyId: string;
  assetName: string;
}

export const ADA: Asset = { policyId: "", assetName: "" };

export function assetUnit(asset: Asset): string {
  return asset.policyId === "" ? "lovelace" : asset.policyId + asset.assetName;
}

/**
 * Amount out of a constant-product swap with the fee taken on the input, rounded down, exactly
 * as the order validator computes it (`math.calculate_amount_out`, formula.md "Swap Exact In").
 */
export function amountOut(params: {
  reserveIn: bigint;
  reserveOut: bigint;
  amountIn: bigint;
  feeNumerator: bigint;
}): bigint {
  const { reserveIn, reserveOut, amountIn, feeNumerator } = params;
  if (reserveIn <= 0n || reserveOut <= 0n) throw new RangeError("Reserves must be positive");
  if (amountIn <= 0n) throw new RangeError("Amount in must be positive");
  if (feeNumerator < 0n || feeNumerator >= FEE_DENOMINATOR) {
    throw new RangeError("Fee numerator must be in [0, 10000)");
  }
  const inWithFee = (FEE_DENOMINATOR - feeNumerator) * amountIn;
  return (inWithFee * reserveOut) / (FEE_DENOMINATOR * reserveIn + inWithFee);
}

/** `amount` reduced by `slippageBps` basis points, rounded down. */
export function applySlippage(amount: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) {
    throw new RangeError("Slippage must be a whole number of basis points in [0, 10000)");
  }
  return (amount * (10_000n - BigInt(slippageBps))) / 10_000n;
}

/** Assets in Minswap's canonical pair order: ADA first, then by policy id and asset name. */
export function sortAssets(a: Asset, b: Asset): [Asset, Asset] {
  const ka = a.policyId + a.assetName;
  const kb = b.policyId + b.assetName;
  return ka <= kb ? [a, b] : [b, a];
}

/** Name of a pool's LP token: sha3_256(sha3_256(a) ++ sha3_256(b)) over the sorted pair. */
export function lpAssetName(x: Asset, y: Asset): string {
  const [a, b] = sortAssets(x, y);
  const ka = sha3_256(hexToBytes(a.policyId + a.assetName));
  const kb = sha3_256(hexToBytes(b.policyId + b.assetName));
  const pair = new Uint8Array(ka.length + kb.length);
  pair.set(ka);
  pair.set(kb, ka.length);
  return bytesToHex(sha3_256(pair));
}
