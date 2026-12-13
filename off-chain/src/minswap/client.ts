import type { BuiltTx, IFetcher, NetworkInput, TxWallet, UTxO } from "@meshsdk/core";
import {
  deserializeAddress,
  guard,
  output,
  scriptAddress,
  serializeAddressObj,
  spend,
  TxBuilder,
} from "@meshsdk/core";

import { type MinswapV2Deployment, ORDER_OUTPUT_DEPOSIT } from "./config.js";
import {
  CANCEL_ORDER_BY_OWNER,
  parsePoolDatum,
  parseSwapExactInOrderDatum,
  type PoolState,
  type SwapExactInOrder,
  swapExactInOrderDatum,
} from "./datum.js";
import { ADA, amountOut, applySlippage, type Asset, assetUnit, lpAssetName } from "./math.js";

type Provider = ConstructorParameters<typeof TxBuilder>[0]["provider"] & IFetcher;

export interface Pool {
  utxo: UTxO;
  state: PoolState;
  lpAsset: Asset;
}

export interface Quote {
  amountIn: bigint;
  expectedOut: bigint;
  minimumReceive: bigint;
  feeNumerator: bigint;
}

/**
 * How an order ended: `filled` (the batcher swapped it), `refunded` (a batch killed it because the
 * pool no longer gave its minimum: the swap amount goes back, the batcher keeps its fee) or
 * `cancelled` (spent outside a batch, by its owner).
 */
export type Settlement = "filled" | "refunded" | "cancelled";

export type OrderStatus =
  | { kind: "pending"; utxo: UTxO; order: SwapExactInOrder }
  | { kind: "spent"; spentBy?: string; settlement?: Settlement }
  | { kind: "not-found" };

function lovelaceOf(utxo: UTxO): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

function quantityOf(utxo: UTxO, unit: string): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
}

function sameAsset(x: Asset, y: Asset): boolean {
  return x.policyId === y.policyId && x.assetName === y.assetName;
}

/** Payment key hash of a key address. Throws for script addresses. */
export function paymentKeyHashOf(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error(`${address} has no payment key`);
  return pubKeyHash;
}

/**
 * Builds and reads Minswap V2 swap orders (ADA in, token out) for a key wallet.
 * The order is created at the order script with the owner's stake credential, the owner as
 * canceller and as both receivers, so funds can only go back to the owner.
 */
export class MinswapV2Client {
  private readonly builder: TxBuilder;

  constructor(
    private readonly deployment: MinswapV2Deployment,
    private readonly provider: Provider,
    network: NetworkInput,
    private readonly networkId: 0 | 1,
  ) {
    this.builder = new TxBuilder({ network, provider });
  }

  /**
   * The ADA/`token` pool. A pool is identified by its authen token and by the exact pair in its
   * datum, not only by holding the LP token: other pools can hold that LP token as a reserve.
   */
  async findAdaPool(token: Asset): Promise<Pool> {
    const lpAsset = { policyId: this.deployment.lpPolicyId, assetName: lpAssetName(ADA, token) };
    const candidates = await this.provider.fetchAddressUTxOs(
      this.deployment.poolAddress,
      assetUnit(lpAsset),
    );
    const pools: Pool[] = [];
    for (const utxo of candidates) {
      if (quantityOf(utxo, this.deployment.poolAuthenAsset) !== 1n) continue;
      if (utxo.output.plutusData === undefined) continue;
      const state = parsePoolDatum(utxo.output.plutusData);
      if (sameAsset(state.assetA, ADA) && sameAsset(state.assetB, token)) {
        pools.push({ utxo, state, lpAsset });
      }
    }
    const [pool, ...rest] = pools;
    if (pool === undefined) throw new Error(`No Minswap V2 pool for ADA/${assetUnit(token)}`);
    if (rest.length > 0) throw new Error(`Several pools claim ADA/${assetUnit(token)}`);
    return pool;
  }

  /** Quote an ADA -> token swap against the pool's current datum reserves. */
  quoteAdaIn(pool: Pool, lovelaceIn: bigint, slippageBps: number): Quote {
    const expectedOut = amountOut({
      reserveIn: pool.state.reserveA,
      reserveOut: pool.state.reserveB,
      amountIn: lovelaceIn,
      feeNumerator: pool.state.feeANumerator,
    });
    const minimumReceive = applySlippage(expectedOut, slippageBps);
    if (minimumReceive <= 0n) throw new Error("The swap is too small to receive any token");
    return {
      amountIn: lovelaceIn,
      expectedOut,
      minimumReceive,
      feeNumerator: pool.state.feeANumerator,
    };
  }

  /** Order address: the order script with the owner's stake credential, if it has one. */
  orderAddressFor(owner: string): string {
    const { stakeCredentialHash, stakeScriptCredentialHash } = deserializeAddress(owner);
    if (stakeCredentialHash) {
      return serializeAddressObj(
        scriptAddress(this.deployment.orderScriptHash, stakeCredentialHash, false),
        this.networkId,
      );
    }
    if (stakeScriptCredentialHash) {
      return serializeAddressObj(
        scriptAddress(this.deployment.orderScriptHash, stakeScriptCredentialHash, true),
        this.networkId,
      );
    }
    return this.deployment.orderEnterpriseAddress;
  }

  /** The order a swap of `quote` would create for `owner`. */
  swapOrderFor(owner: string, pool: Pool, quote: Quote, expiryMs?: bigint): SwapExactInOrder {
    const order: SwapExactInOrder = {
      cancellerKeyHash: paymentKeyHashOf(owner),
      refundReceiver: owner,
      successReceiver: owner,
      lpAsset: pool.lpAsset,
      aToB: true,
      swapAmount: quote.amountIn,
      minimumReceive: quote.minimumReceive,
      maxBatcherFee: this.deployment.defaultBatcherFee,
      killable: true,
    };
    if (expiryMs !== undefined) order.expiry = { expiredAtMs: expiryMs, maxCancelTip: 0n };
    return order;
  }

  /** Build (unsigned) the transaction that places `order`, paid by `wallet`. */
  async buildSwapOrder(wallet: TxWallet, owner: string, order: SwapExactInOrder): Promise<BuiltTx> {
    return this.builder.build(
      [
        output({
          address: this.orderAddressFor(owner),
          value: { lovelace: MinswapV2Client.lockedLovelace(order) },
          datum: { type: "inline", data: swapExactInOrderDatum(order) },
          label: "order",
        }),
      ],
      { payer: wallet },
    );
  }

  /**
   * Build (unsigned) the transaction that cancels a pending order. Refuses an order whose
   * canceller is not `owner`, before anything reaches the chain.
   */
  async buildCancel(wallet: TxWallet, owner: string, orderUtxo: UTxO): Promise<BuiltTx> {
    if (orderUtxo.output.plutusData === undefined) throw new Error("The order has no datum");
    const order = parseSwapExactInOrderDatum(orderUtxo.output.plutusData, this.networkId);
    const keyHash = paymentKeyHashOf(owner);
    if (order.cancellerKeyHash !== keyHash) {
      throw new Error("This wallet is not the canceller of the order");
    }
    return this.builder.build(
      [
        spend.plutus({
          utxo: orderUtxo,
          script: { reference: this.deployment.orderReferenceScript },
          redeemer: { data: CANCEL_ORDER_BY_OWNER },
          label: "order",
        }),
        guard.pubKey({ keyHash }),
      ],
      { payer: wallet },
    );
  }

  /** Where the order created by `txHash` stands. */
  async orderStatus(txHash: string): Promise<OrderStatus> {
    const outputs = await this.provider.fetchUTxOs(txHash);
    const orderUtxo = outputs.find((u) => {
      try {
        return deserializeAddress(u.output.address).scriptHash === this.deployment.orderScriptHash;
      } catch {
        return false;
      }
    });
    if (orderUtxo === undefined) return { kind: "not-found" };

    // Pending means the order output is still unspent at its address. The `consumed_by_tx`
    // field of /txs/{hash}/utxos is cached by some providers for minutes, so it only names the
    // spender once known; it never decides whether the order is pending.
    const stillThere = (await this.provider.fetchAddressUTxOs(orderUtxo.output.address)).some(
      (u) =>
        u.input.txHash === orderUtxo.input.txHash &&
        u.input.outputIndex === orderUtxo.input.outputIndex,
    );
    if (stillThere) {
      const datum = orderUtxo.output.plutusData;
      if (datum === undefined) throw new Error("The order has no datum");
      return {
        kind: "pending",
        utxo: orderUtxo,
        order: parseSwapExactInOrderDatum(datum, this.networkId),
      };
    }
    const raw: unknown = await this.provider.get(`txs/${txHash}/utxos`);
    const spentBy = consumedBy(raw, orderUtxo.input.outputIndex);
    if (spentBy === undefined) return { kind: "spent" };
    const spender = await this.provider.fetchUTxOs(spentBy);
    const datum = orderUtxo.output.plutusData;
    if (datum === undefined) throw new Error("The order has no datum");
    const order = parseSwapExactInOrderDatum(datum, this.networkId);
    const settlement = settlementOf(order, spender, this.deployment.poolAddress);
    return { kind: "spent", spentBy, settlement };
  }

  /** Lovelace `order` locks: swap amount, batcher fee and the deposit of its output. */
  static lockedLovelace(order: SwapExactInOrder): bigint {
    return order.swapAmount + order.maxBatcherFee + ORDER_OUTPUT_DEPOSIT;
  }

  static lovelaceOf = lovelaceOf;
}

/**
 * How the transaction with outputs `spender` settled `order`. Being in a batch is not enough: a
 * batch also refunds orders, so `filled` needs a receiver output with at least the minimum of a
 * token. One batch that fills one order and refunds another of the same owner reads as filled.
 */
export function settlementOf(
  order: SwapExactInOrder,
  spender: UTxO[],
  poolAddress: string,
): Settlement {
  if (!spender.some((u) => u.output.address === poolAddress)) return "cancelled";
  const filled = spender.some(
    (u) =>
      u.output.address === order.successReceiver &&
      u.output.amount.some(
        (a) => a.unit !== "lovelace" && BigInt(a.quantity) >= order.minimumReceive,
      ),
  );
  return filled ? "filled" : "refunded";
}

/** `consumed_by_tx` of output `index` in a Blockfrost-style `/txs/{hash}/utxos` body. */
export function consumedBy(body: unknown, index: number): string | undefined {
  if (typeof body !== "object" || body === null || !("outputs" in body)) return undefined;
  const { outputs } = body;
  if (!Array.isArray(outputs)) return undefined;
  for (const o of outputs as unknown[]) {
    if (typeof o !== "object" || o === null) continue;
    const rec = o as Record<string, unknown>;
    if (rec.output_index === index && typeof rec.consumed_by_tx === "string") {
      return rec.consumed_by_tx;
    }
  }
  return undefined;
}
