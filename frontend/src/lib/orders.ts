import { deserializeAddress, type IFetcher, type UTxO } from "@meshsdk/core";
import {
  MINSWAP_V2_PREPROD,
  parseSwapExactInOrderDatum,
  type Settlement,
  settlementOf,
  type StoredDeployment,
  type SwapExactInOrder,
} from "t-rex-repo-off-chain";

import { type Chain, refKey } from "./chain";

// The Minswap orders the agent placed from a vault, read from the chain alone.

export type OrderState = "pending" | Settlement | "unknown";

export interface VaultOrder {
  txHash: string;
  /** When it was placed, in Unix seconds. */
  time: number;
  order: SwapExactInOrder;
  state: OrderState;
  /** The transaction that filled, refunded or cancelled it. */
  settledBy?: string;
  /** Token base units the owner got, for a filled order. */
  received?: bigint;
}

const MAX_TXS = 20;

/** The swap order in a transaction's outputs, if there is one. */
export function orderIn(outputs: UTxO[]): { utxo: UTxO; order: SwapExactInOrder } | undefined {
  for (const utxo of outputs) {
    const datum = utxo.output.plutusData;
    if (datum === undefined) continue;
    if (deserializeAddress(utxo.output.address).scriptHash !== MINSWAP_V2_PREPROD.orderScriptHash) {
      continue;
    }
    try {
      return { utxo, order: parseSwapExactInOrderDatum(datum, 0) };
    } catch {
      // another kind of order: the vault cannot place one
    }
  }
  return undefined;
}

/** The token amount of the first receiver output that meets the order's minimum. */
function tokenPaid(outputs: UTxO[], order: SwapExactInOrder): bigint | undefined {
  return outputs
    .filter((u) => u.output.address === order.successReceiver)
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit !== "lovelace")
    .map((a) => BigInt(a.quantity))
    .find((q) => q >= order.minimumReceive);
}

/** Newest first, from the vault's latest transactions. */
export async function listOrders(chain: Chain, stored: StoredDeployment): Promise<VaultOrder[]> {
  const provider: IFetcher = chain.provider;
  const { owner } = stored.limits;
  const txs = await chain.recentTxs(stored.scripts.walletAddress, MAX_TXS);
  const found = await Promise.all(
    txs.map(async ({ hash, time }) => {
      const order = orderIn(await provider.fetchUTxOs(hash));
      return order === undefined ? undefined : { ...order, time };
    }),
  );
  const placed = found.filter((o) => o !== undefined);

  const addresses = [...new Set(placed.map((o) => o.utxo.output.address))];
  const unspent = new Set(
    (await Promise.all(addresses.map((a) => provider.fetchAddressUTxOs(a))))
      .flat()
      .map((u) => refKey(u.input)),
  );
  const spent = placed.filter((o) => !unspent.has(refKey(o.utxo.input)));
  const spenders = await chain.spenders(
    spent.map((o) => o.utxo.input),
    owner,
  );

  return Promise.all(
    placed.map(async ({ utxo, order, time }): Promise<VaultOrder> => {
      const base = { txHash: utxo.input.txHash, order, time };
      if (unspent.has(refKey(utxo.input))) return { ...base, state: "pending" };
      const settledBy = spenders.get(refKey(utxo.input));
      if (settledBy === undefined) return { ...base, state: "unknown" };
      const outputs = await provider.fetchUTxOs(settledBy);
      const state = settlementOf(order, outputs, MINSWAP_V2_PREPROD.poolAddress);
      if (state !== "filled") return { ...base, state, settledBy };
      return { ...base, state, settledBy, received: tokenPaid(outputs, order) };
    }),
  );
}
