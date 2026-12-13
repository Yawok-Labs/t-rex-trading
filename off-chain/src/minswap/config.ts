/**
 * Minswap DEX V2 deployment on Cardano preprod.
 *
 * Sources, cross-checked on 2026-12-11:
 * - https://github.com/minswap/minswap-dex-v2 `deployed/preprod/references.json`
 * - https://github.com/minswap/sdk `src/types/constants.ts` (`DexV2Constant.CONFIG[TESTNET]`)
 * - the chain itself: the order reference script output below is unspent and holds a script
 *   whose hash is `orderScriptHash`.
 *
 * Minswap's contracts are third-party code; this project only builds transactions against them.
 */
export interface MinswapV2Deployment {
  /** Payment credential (script hash) of the order validator. */
  orderScriptHash: string;
  /** Order address without a stake part, used when the owner has no stake credential. */
  orderEnterpriseAddress: string;
  /** Output holding the order validator as a reference script. */
  orderReferenceScript: { txHash: string; outputIndex: number };
  /** Address of every liquidity pool output. */
  poolAddress: string;
  /** Unit (policy id + name) of the token that authenticates a pool output. */
  poolAuthenAsset: string;
  /** Policy id of every pool's LP token (the authen policy). */
  lpPolicyId: string;
  /** Batcher fee Minswap's own SDK puts in a swap order, in lovelace. */
  defaultBatcherFee: bigint;
}

export const MINSWAP_V2_PREPROD: MinswapV2Deployment = {
  orderScriptHash: "da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a",
  orderEnterpriseAddress: "addr_test1wrdf2f2x8pq3wwk3yv936ksmt59rz94mm66yzge8zj9pk7s0kjph3",
  orderReferenceScript: {
    txHash: "8c98f0530cba144d264fbd2731488af25257d7ce6a0cd1586fc7209363724f03",
    outputIndex: 0,
  },
  poolAddress:
    "addr_test1zrtt4xm4p84vse3g3l6swtf2rqs943t0w39ustwdszxt3l5rajt8r8wqtygrfduwgukk73m5gcnplmztc5tl5ngy0upqhns793",
  poolAuthenAsset: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b4d5350",
  lpPolicyId: "d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
  defaultBatcherFee: 2_000_000n,
};

/**
 * Lovelace an order carries on top of its swap amount and batcher fee. The bought tokens go to
 * the owner in an output that needs its own minimum ADA, and the order has to bring it: batchers
 * leave an order without it unfilled. `swap_policy` requires exactly this amount. It returns to the owner with the tokens, or with a refund.
 */
export const ORDER_OUTPUT_DEPOSIT = 2_000_000n;

/** Trading fees are numerators over this denominator (`utils.default_fee_denominator`). */
export const FEE_DENOMINATOR = 10_000n;

/**
 * MIN on preprod: the token of the deepest ADA pool that a batcher was observed executing on
 * 2026-12-11. Identified by policy id and asset name, never by ticker.
 */
export const PREPROD_MIN = {
  policyId: "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72",
  assetName: "4d494e",
} as const;
