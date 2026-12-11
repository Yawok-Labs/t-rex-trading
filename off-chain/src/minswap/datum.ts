import { addressToData } from "@contracts-library/meshjs";
import type { Data } from "@meshsdk/core";
import type { PubKeyAddress, ScriptAddress } from "@meshsdk/core";
import { deserializeDatum, mBool, mConStr0, mConStr1, serializeAddressObj } from "@meshsdk/core";

import type { Asset } from "./math.js";

// Plutus Data encodings of Minswap V2's on-chain types, mirroring
// `lib/amm_dex_v2/types.ak` in https://github.com/minswap/minswap-dex-v2.
// Constructor indices follow the declaration order of each Aiken type.

function assetData(asset: Asset): Data {
  return mConStr0([asset.policyId, asset.assetName]);
}

/** Parameters of a SwapExactIn order whose canceller is a key and whose receivers carry no datum. */
export interface SwapExactInOrder {
  /** Payment key hash allowed to cancel the order (`OAMSignature`). */
  cancellerKeyHash: string;
  /** Bech32 address that receives the refund if the order is cancelled or killed. */
  refundReceiver: string;
  /** Bech32 address that receives the swapped asset. */
  successReceiver: string;
  /** The pool's LP asset; it pins the order to that pool. */
  lpAsset: Asset;
  /** `true` when the input is the pool's asset A. */
  aToB: boolean;
  /** Exact amount of the input asset to swap. */
  swapAmount: bigint;
  /** Smallest acceptable output; the batcher cannot fill below it. */
  minimumReceive: bigint;
  /** Maximum batcher fee, in lovelace, that the order pays. */
  maxBatcherFee: bigint;
  /** `true`: the batcher refunds the order when it cannot meet `minimumReceive`. */
  killable: boolean;
  /** Optional expiry: after `expiredAtMs` anyone may cancel it for at most `maxCancelTip`. */
  expiry?: { expiredAtMs: bigint; maxCancelTip: bigint };
}

/** `OrderDatum` for a SwapExactIn order. */
export function swapExactInOrderDatum(order: SwapExactInOrder): Data {
  const noDatum = mConStr0([]); // EODNoDatum
  const step = mConStr0([
    // SwapExactIn
    mBool(order.aToB),
    mConStr0([order.swapAmount]), // SAOSpecificAmount
    order.minimumReceive,
    mBool(order.killable),
  ]);
  const expiry =
    order.expiry === undefined
      ? mConStr1([]) // None
      : mConStr0([[order.expiry.expiredAtMs, order.expiry.maxCancelTip]]); // Some((Int, Int))
  return mConStr0([
    mConStr0([order.cancellerKeyHash]), // OAMSignature
    addressToData(order.refundReceiver),
    noDatum,
    addressToData(order.successReceiver),
    noDatum,
    assetData(order.lpAsset),
    step,
    order.maxBatcherFee,
    expiry,
  ]);
}

/** Redeemer that lets the canceller spend an order (`OrderRedeemer.CancelOrderByOwner`). */
export const CANCEL_ORDER_BY_OWNER: Data = mConStr1([]);

/** The fields of a pool's `PoolDatum` that pricing needs. */
export interface PoolState {
  assetA: Asset;
  assetB: Asset;
  totalLiquidity: bigint;
  reserveA: bigint;
  reserveB: bigint;
  /** Fee numerator charged when asset A is the input. */
  feeANumerator: bigint;
  /** Fee numerator charged when asset B is the input. */
  feeBNumerator: bigint;
  allowDynamicFee: boolean;
}

interface RawConstr {
  constructor: number | bigint;
  fields: RawData[];
}
type RawData = RawConstr | { bytes: string } | { int: number | bigint } | { list: RawData[] };

function isConstr(d: RawData | undefined): d is RawConstr {
  return d !== undefined && "fields" in d;
}

function bytesOf(d: RawData | undefined, what: string): string {
  if (d !== undefined && "bytes" in d) return d.bytes;
  throw new Error(`PoolDatum: ${what} is not bytes`);
}

function intOf(d: RawData | undefined, what: string): bigint {
  if (d !== undefined && "int" in d) return BigInt(d.int);
  throw new Error(`PoolDatum: ${what} is not an integer`);
}

function assetOf(d: RawData | undefined, what: string): Asset {
  if (!isConstr(d)) throw new Error(`PoolDatum: ${what} is not an Asset`);
  return {
    policyId: bytesOf(d.fields[0], `${what}.policy_id`),
    assetName: bytesOf(d.fields[1], `${what}.asset_name`),
  };
}

function boolOf(d: RawData | undefined, what: string): boolean {
  if (!isConstr(d) || d.fields.length !== 0) throw new Error(`PoolDatum: ${what} is not a Bool`);
  const index = Number(d.constructor);
  if (index !== 0 && index !== 1) throw new Error(`PoolDatum: ${what} is not a Bool`);
  return index === 1;
}

/** Decode a pool output's inline datum (CBOR hex). Throws on any shape mismatch. */
export function parsePoolDatum(cborHex: string): PoolState {
  const datum = deserializeDatum<RawData>(cborHex);
  if (!isConstr(datum) || Number(datum.constructor) !== 0 || datum.fields.length !== 10) {
    throw new Error("PoolDatum: expected constructor 0 with 10 fields");
  }
  const f = datum.fields;
  return {
    assetA: assetOf(f[1], "asset_a"),
    assetB: assetOf(f[2], "asset_b"),
    totalLiquidity: intOf(f[3], "total_liquidity"),
    reserveA: intOf(f[4], "reserve_a"),
    reserveB: intOf(f[5], "reserve_b"),
    feeANumerator: intOf(f[6], "base_fee_a_numerator"),
    feeBNumerator: intOf(f[7], "base_fee_b_numerator"),
    allowDynamicFee: boolOf(f[9], "allow_dynamic_fee"),
  };
}

function constrOf(d: RawData | undefined, what: string, index?: number): RawConstr {
  if (!isConstr(d)) throw new Error(`OrderDatum: ${what} is not a constructor`);
  if (index !== undefined && Number(d.constructor) !== index) {
    throw new Error(
      `OrderDatum: ${what} has constructor ${Number(d.constructor)}, expected ${index}`,
    );
  }
  return d;
}

function orderInt(d: RawData | undefined, what: string): bigint {
  if (d !== undefined && "int" in d) return BigInt(d.int);
  throw new Error(`OrderDatum: ${what} is not an integer`);
}

function orderBytes(d: RawData | undefined, what: string): string {
  if (d !== undefined && "bytes" in d) return d.bytes;
  throw new Error(`OrderDatum: ${what} is not bytes`);
}

function orderBool(d: RawData | undefined, what: string): boolean {
  const c = constrOf(d, what);
  const index = Number(c.constructor);
  if (c.fields.length !== 0 || (index !== 0 && index !== 1)) {
    throw new Error(`OrderDatum: ${what} is not a Bool`);
  }
  return index === 1;
}

function orderAddress(d: RawData | undefined, what: string, networkId: 0 | 1): string {
  const c = constrOf(d, what, 0);
  return serializeAddressObj(c as unknown as PubKeyAddress | ScriptAddress, networkId);
}

/**
 * Decode an order datum that this project can create: SwapExactIn with a specific amount, a key
 * canceller and no receiver datums. Throws on anything else, so a caller never acts on an order
 * it does not fully understand.
 */
export function parseSwapExactInOrderDatum(cborHex: string, networkId: 0 | 1): SwapExactInOrder {
  const datum = constrOf(deserializeDatum<RawData>(cborHex), "datum", 0);
  const f = datum.fields;
  if (f.length !== 9) throw new Error("OrderDatum: expected 9 fields");
  const canceller = constrOf(f[0], "canceller", 0); // OAMSignature only
  constrOf(f[2], "refund_receiver_datum", 0); // EODNoDatum only
  constrOf(f[4], "success_receiver_datum", 0);
  const lp = constrOf(f[5], "lp_asset", 0);
  const step = constrOf(f[6], "step", 0); // SwapExactIn only
  const amountOption = constrOf(step.fields[1], "swap_amount_option", 0); // SAOSpecificAmount only
  const expiry = constrOf(f[8], "expiry_setting_opt");

  const order: SwapExactInOrder = {
    cancellerKeyHash: orderBytes(canceller.fields[0], "canceller.pub_key_hash"),
    refundReceiver: orderAddress(f[1], "refund_receiver", networkId),
    successReceiver: orderAddress(f[3], "success_receiver", networkId),
    lpAsset: {
      policyId: orderBytes(lp.fields[0], "lp_asset.policy_id"),
      assetName: orderBytes(lp.fields[1], "lp_asset.asset_name"),
    },
    aToB: orderBool(step.fields[0], "a_to_b_direction"),
    swapAmount: orderInt(amountOption.fields[0], "swap_amount"),
    minimumReceive: orderInt(step.fields[2], "minimum_receive"),
    maxBatcherFee: orderInt(f[7], "max_batcher_fee"),
    killable: orderBool(step.fields[3], "killable"),
  };
  if (Number(expiry.constructor) === 0) {
    const pair = expiry.fields[0];
    if (pair === undefined || !("list" in pair) || pair.list.length !== 2) {
      throw new Error("OrderDatum: expiry is not a pair");
    }
    order.expiry = {
      expiredAtMs: orderInt(pair.list[0], "expiry.time"),
      maxCancelTip: orderInt(pair.list[1], "expiry.max_tip"),
    };
  } else if (Number(expiry.constructor) !== 1) {
    throw new Error("OrderDatum: expiry is not an Option");
  }
  return order;
}
