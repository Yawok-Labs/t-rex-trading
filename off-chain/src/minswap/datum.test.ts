import { pubKeyAddress, serializeAddressObj, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { PREPROD_MIN } from "./config.js";
import { parsePoolDatum, parseSwapExactInOrderDatum, swapExactInOrderDatum } from "./datum.js";
import pool from "./fixtures/preprod-ada-min-pool.json" with { type: "json" };
import orders from "./fixtures/preprod-orders.json" with { type: "json" };
import { ADA, lpAssetName } from "./math.js";

const encode = (order: Parameters<typeof swapExactInOrderDatum>[0]) =>
  serializeData(swapExactInOrderDatum(order), "Mesh");

describe("swapExactInOrderDatum", () => {
  // Real orders created by Minswap's own tooling on preprod and executed by its batcher.
  // Re-encoding what we decode must give the same bytes, or a batcher could read our
  // orders differently from theirs.
  it.each(orders)("re-encodes a real preprod order byte for byte ($source)", ({ cbor }) => {
    expect(encode(parseSwapExactInOrderDatum(cbor, 0))).toBe(cbor);
  });

  it("round-trips an order with an expiry and key receivers", () => {
    const keyHash = "9493315cd92eb5d8c4304e67b7e16ae36d61d34502694657811a2c8e";
    const stakeHash = "b2c728d3861e164cab28cb8f006448139c8f1740ffb8e7aa9e5232dc";
    const owner = serializeAddressObj(pubKeyAddress(keyHash, stakeHash), 0);
    const order = {
      cancellerKeyHash: keyHash,
      refundReceiver: owner,
      successReceiver: owner,
      lpAsset: {
        policyId: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
        assetName: lpAssetName(ADA, PREPROD_MIN),
      },
      aToB: true,
      swapAmount: 10_000_000n,
      minimumReceive: 123_456n,
      maxBatcherFee: 2_000_000n,
      killable: true,
      expiry: { expiredAtMs: 1_797_000_000_000n, maxCancelTip: 300_000n },
    };
    expect(parseSwapExactInOrderDatum(encode(order), 0)).toEqual(order);
  });

  it("refuses a datum it does not fully understand", () => {
    const [first] = orders;
    if (first === undefined) throw new Error("no fixture");
    // Turn the step constructor (SwapExactIn, 121) into StopLoss (122).
    const mutated = first.cbor.replace(/d8799fd87a80/, "d87a9fd87a80");
    expect(mutated).not.toBe(first.cbor);
    expect(() => parseSwapExactInOrderDatum(mutated, 0)).toThrow(/OrderDatum/);
  });
});

describe("parsePoolDatum", () => {
  it("decodes the preprod ADA/MIN pool", () => {
    const state = parsePoolDatum(pool.cbor);
    expect(state.assetA).toEqual(ADA);
    expect(state.assetB).toEqual(PREPROD_MIN);
    expect(state.reserveA).toBe(403_483_953_207n);
    expect(state.reserveB).toBe(34_325_249_183_502n);
    expect(state.feeANumerator).toBe(100n);
    expect(state.feeBNumerator).toBe(30n);
  });

  it("rejects data that is not a pool datum", () => {
    expect(() => parsePoolDatum("d87980")).toThrow(/PoolDatum/);
  });
});
