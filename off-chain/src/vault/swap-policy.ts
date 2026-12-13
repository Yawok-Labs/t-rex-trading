import { addressToData, credentialToData, type WalletDatum } from "@contracts-library/meshjs";
import type { Data, PartEntry, PlutusScript, UTxO } from "@meshsdk/core";
import { applyParamsToScript, mConStr0, referenceInput, resolveScriptHash } from "@meshsdk/core";

import { type Blueprint, findValidator } from "../contract.js";
import { MinswapV2Client } from "../minswap/client.js";
import { swapExactInOrderDatum, type SwapExactInOrder } from "../minswap/datum.js";
import { agentSpendParts, VAULT_TOKEN_NAME, type VaultScripts } from "./vault.js";

// The vault's `swap_policy` spender (on-chain/validators/swap_policy.ak): a
// withdraw-0 script registered on the vault that lets lovelace leave it only
// into Minswap V2 "swap exact ADA in" orders paying the owner, on an
// authenticated pool, within the owner's limits. See spec/swap_policy.md.

/** The owner's limits: the validator's `SwapLimits` parameter. */
export interface SwapLimits {
  /** Minswap V2 order validator hash. */
  orderScriptHash: string;
  /** Policy of Minswap V2 pool authentication and LP tokens. */
  minswapPolicy: string;
  /** Bech32 address paid by every order. Its payment part must be a key. */
  owner: string;
  /** Most lovelace swapped per transaction, all orders together. */
  maxSwap: bigint;
  /** Most lovelace an order may promise its batcher. */
  maxBatcherFee: bigint;
  /** Most an order's minimum output may sit below the pool quote, in basis points. */
  maxSlippageBps: number;
}

export function swapLimitsToData(l: SwapLimits): Data {
  return mConStr0([
    l.orderScriptHash,
    l.minswapPolicy,
    addressToData(l.owner),
    l.maxSwap,
    l.maxBatcherFee,
    BigInt(l.maxSlippageBps),
  ]);
}

/** The `swap_policy` script for the vault whose wallet script hash is `walletHash`. */
export function swapPolicyScript(
  blueprint: Blueprint,
  walletHash: string,
  limits: SwapLimits,
): PlutusScript {
  const code = applyParamsToScript(
    findValidator(blueprint, "swap_policy.withdraw"),
    [
      credentialToData({ kind: "script", hash: walletHash }),
      VAULT_TOKEN_NAME,
      swapLimitsToData(limits),
    ],
    "Mesh",
  );
  return { code, version: "V3" };
}

export function scriptHash(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}

/** A wallet datum whose only spender is `script` (stateless: data 0). */
export function swapOnlyDatum(script: PlutusScript): WalletDatum {
  return { spenders: [{ scriptHash: scriptHash(script), data: 0 }], depositors: [] };
}

/**
 * Parts of an agent swap: the vault pays one Minswap order at `orderAddress`
 * (swap amount, batcher fee and output deposit, with the order datum inline), reading `pool`
 * so `swap_policy` can check the order's minimum against the pool's quote.
 */
export function vaultSwapParts(p: {
  scripts: VaultScripts;
  walletUtxo: UTxO;
  configUtxo: UTxO;
  datum: WalletDatum;
  policy: PlutusScript;
  pool: UTxO;
  orderAddress: string;
  order: SwapExactInOrder;
  agentKeyHash: string;
}): PartEntry[] {
  const lovelace = MinswapV2Client.lockedLovelace(p.order);
  return [
    ...agentSpendParts({
      scripts: p.scripts,
      walletUtxo: p.walletUtxo,
      configUtxo: p.configUtxo,
      datum: p.datum,
      payouts: [
        {
          address: p.orderAddress,
          value: [{ unit: "lovelace", quantity: lovelace.toString() }],
          datum: swapExactInOrderDatum(p.order),
        },
      ],
      signers: [p.agentKeyHash],
      spenderScripts: [p.policy],
    }),
    // agentSpendParts already reads the config; the pool is a second reference input.
    referenceInput({ utxo: p.pool }),
  ];
}
