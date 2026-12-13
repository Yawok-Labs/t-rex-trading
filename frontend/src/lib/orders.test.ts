import { serializeData, type UTxO } from "@meshsdk/core";
import {
  MINSWAP_V2_PREPROD as D,
  MinswapV2Client,
  PREPROD_MIN,
  type SwapExactInOrder,
  swapExactInOrderDatum,
} from "t-rex-repo-off-chain";
import { describe, expect, it } from "vitest";

import type { Chain } from "./chain";
import { listOrders } from "./orders";
import { DEMO_VAULT } from "./vaults";

const OWNER = DEMO_VAULT.limits.owner;
const order: SwapExactInOrder = {
  cancellerKeyHash: DEMO_VAULT.vault.ownerKeyHash,
  refundReceiver: OWNER,
  successReceiver: OWNER,
  lpAsset: { policyId: D.lpPolicyId, assetName: "00".repeat(32) },
  aToB: true,
  swapAmount: 10_000_000n,
  minimumReceive: 500n,
  maxBatcherFee: 2_000_000n,
  killable: true,
};
const orderAddress = new MinswapV2Client(D, {} as never, "preprod", 0).orderAddressFor(OWNER);

const out = (txHash: string, address: string, amount: UTxO["output"]["amount"]): UTxO => ({
  input: { txHash, outputIndex: 0 },
  output: { address, amount },
});
const placed = (txHash: string): UTxO => {
  const utxo = out(txHash, orderAddress, [{ unit: "lovelace", quantity: "12000000" }]);
  return {
    ...utxo,
    output: { ...utxo.output, plutusData: serializeData(swapExactInOrderDatum(order), "Mesh") },
  };
};

const TXS: Record<string, UTxO[]> = {
  waiting: [placed("waiting")],
  filled: [placed("filled")],
  refunded: [placed("refunded")],
  unindexed: [placed("unindexed")],
  deposit: [out("deposit", DEMO_VAULT.scripts.walletAddress, [])],
  batchFill: [
    out("batchFill", D.poolAddress, []),
    out("batchFill", OWNER, [
      { unit: PREPROD_MIN.policyId + PREPROD_MIN.assetName, quantity: "500" },
    ]),
  ],
  batchRefund: [
    out("batchRefund", D.poolAddress, []),
    out("batchRefund", OWNER, [{ unit: "lovelace", quantity: "10000000" }]),
  ],
};

describe("listOrders", () => {
  it("tells waiting, filled, refunded and not yet indexed orders apart", async () => {
    const chain = {
      kind: "koios",
      provider: {
        fetchUTxOs: (hash: string) => Promise.resolve(TXS[hash] ?? []),
        fetchAddressUTxOs: () => Promise.resolve([placed("waiting")]),
      },
      recentTxs: () =>
        Promise.resolve(
          ["waiting", "filled", "refunded", "unindexed", "deposit"].map((hash) => ({
            hash,
            time: 7,
          })),
        ),
      spenders: () =>
        Promise.resolve(
          new Map([
            ["filled#0", "batchFill"],
            ["refunded#0", "batchRefund"],
          ]),
        ),
    } as unknown as Chain;
    const orders = await listOrders(chain, DEMO_VAULT);
    expect(orders.map((o) => o.received)).toEqual([undefined, 500n, undefined, undefined]);
    expect(orders[0]?.time).toBe(7);
    expect(orders.map((o) => [o.txHash, o.state, o.settledBy])).toEqual([
      ["waiting", "pending", undefined],
      ["filled", "filled", "batchFill"],
      ["refunded", "refunded", "batchRefund"],
      ["unindexed", "unknown", undefined],
    ]);
  });
});
