import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import type { IFetcher, PartEntry, TxInput, UTxO } from "@meshsdk/core";
import { deserializeAddress } from "@meshsdk/core";

import type { Blueprint } from "../contract.js";
import { MINSWAP_V2_PREPROD } from "../minswap/config.js";
import { scriptHash, type SwapLimits, swapOnlyDatum, swapPolicyScript } from "./swap-policy.js";
import {
  decodeConfigDatum,
  depositParts,
  findByToken,
  launchConfigParts,
  mintVaultParts,
  type VaultDeployment,
  vaultScripts,
} from "./vault.js";

// The record of a deployed vault, and the owner's steps to open one. Shared by the vault CLI,
// the bot and the frontend, so it has no Node-only dependencies. The record holds public chain
// data only, but without it the vault's scripts cannot be rebuilt: keep it.

export const LOVELACE_PER_ADA = 1_000_000n;

export interface StoredDeployment {
  network: "preprod";
  vault: { configSeed: TxInput; vaultSeed: TxInput; ownerKeyHash: string; applyDelayMs: number };
  agentKeyHash: string;
  limits: Omit<SwapLimits, "maxSwap" | "maxBatcherFee"> & {
    maxSwap: string;
    maxBatcherFee: string;
  };
  scripts: {
    walletHash: string;
    walletAddress: string;
    vaultUnit: string;
    configPolicy: string;
    configAddress: string;
    swapPolicyHash: string;
  };
  /** `deposit` is empty while the vault has been minted but not funded yet. */
  txs: { launchConfig: string; mintVault: string; deposit: string };
}

export const formatAda = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;

export function lovelaceOf(utxo: UTxO): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

/** Lovelace from a decimal ADA amount with at most 6 decimals, in (0, max]. */
export function parseAda(text: string | undefined, max: bigint): bigint {
  if (text === undefined || !/^\d+(\.\d{1,6})?$/.test(text)) {
    throw new Error("Give the amount in ADA, e.g. 10 or 2.5");
  }
  const [whole = "0", fraction = ""] = text.split(".");
  const lovelace = BigInt(whole) * LOVELACE_PER_ADA + BigInt(fraction.padEnd(6, "0"));
  if (lovelace <= 0n || lovelace > max) {
    throw new Error(`The amount must be in (0, ${formatAda(max)}]`);
  }
  return lovelace;
}

/** The limits every vault opened by this project gets: Minswap V2 preprod, 50 ADA, 3 %. */
export function defaultSwapLimits(owner: string): SwapLimits {
  return {
    orderScriptHash: MINSWAP_V2_PREPROD.orderScriptHash,
    minswapPolicy: MINSWAP_V2_PREPROD.lpPolicyId,
    owner,
    maxSwap: 50n * LOVELACE_PER_ADA,
    maxBatcherFee: MINSWAP_V2_PREPROD.defaultBatcherFee,
    maxSlippageBps: 300,
  };
}

/** Re-derive a vault's scripts from its record, refusing a record they do not match. */
export function rebuildDeployment(stored: StoredDeployment, blueprint: Blueprint) {
  const deployment: VaultDeployment = stored.vault;
  const scripts = vaultScripts(deployment, 0);
  const limits: SwapLimits = {
    ...stored.limits,
    maxSwap: BigInt(stored.limits.maxSwap),
    maxBatcherFee: BigInt(stored.limits.maxBatcherFee),
  };
  const policy = swapPolicyScript(blueprint, scripts.walletHash, limits);
  if (scriptHash(policy) !== stored.scripts.swapPolicyHash) {
    throw new Error("swap_policy hash differs from the deployment: was the validator changed?");
  }
  const { walletHash, walletAddress, vaultUnit, configPolicy, configAddress } = stored.scripts;
  if (
    scripts.walletHash !== walletHash ||
    scripts.walletAddress !== walletAddress ||
    scripts.vaultUnit !== vaultUnit ||
    scripts.configPolicy !== configPolicy ||
    scripts.configAddress !== configAddress
  ) {
    throw new Error("The record's addresses do not belong to its vault");
  }
  return { deployment, scripts, limits, policy, datum: swapOnlyDatum(policy) };
}

/** The vault and config UTxOs on chain; undefined for one that is not there. */
export async function fetchVaultState(
  provider: Pick<IFetcher, "fetchAddressUTxOs">,
  stored: StoredDeployment,
): Promise<{ vault: UTxO | undefined; config: UTxO | undefined }> {
  const { walletAddress, vaultUnit, configAddress, configPolicy } = stored.scripts;
  const [atVault, atConfig] = await Promise.all([
    provider.fetchAddressUTxOs(walletAddress),
    provider.fetchAddressUTxOs(configAddress),
  ]);
  return {
    vault: findByToken(atVault, walletAddress, vaultUnit),
    config: findByToken(atConfig, configAddress, configPolicy + SETTINGS_TOKEN_NAME),
  };
}

/** Key hashes the vault's config currently lets spend (through `swap_policy` only). */
export function configMembers(config: UTxO): string[] {
  return decodeConfigDatum(config.output.plutusData ?? "").current.members;
}

/** What opening a vault needs from its owner's wallet. */
export interface VaultOwner {
  address: string;
  getUtxos(): Promise<UTxO[]>;
  /** Build, sign and submit; resolves with the hash once the wallet can spend its change. */
  submit(parts: PartEntry[]): Promise<string>;
}

export type OpenVaultStep = "config" | "mint" | "deposit";

/**
 * Open a vault in three owner transactions: launch the config listing the agent, mint the vault
 * with `swap_policy` as its only spender, deposit `lovelace`. `save` gets the record as soon as
 * the vault exists and again once it is funded, so a failed deposit never loses the vault.
 */
export async function openVault(p: {
  owner: VaultOwner;
  provider: Pick<IFetcher, "fetchUTxOs">;
  blueprint: Blueprint;
  agentKeyHash: string;
  limits: SwapLimits;
  lovelace: bigint;
  applyDelayMs?: number;
  onStep?: (step: OpenVaultStep) => void;
  save: (stored: StoredDeployment) => void;
}): Promise<StoredDeployment> {
  const ownerKeyHash = deserializeAddress(p.owner.address).pubKeyHash;
  if (!ownerKeyHash) throw new Error("The owner must be a key address");
  const seed = async () => {
    const [utxo] = await p.owner.getUtxos();
    if (utxo === undefined) throw new Error("The owner's wallet has no UTxO: fund it first");
    return utxo;
  };

  p.onStep?.("config");
  const configSeed = await seed();
  const base = {
    configSeed: configSeed.input,
    ownerKeyHash,
    applyDelayMs: p.applyDelayMs ?? 60_000,
  };
  const launchConfig = await p.owner.submit(
    launchConfigParts({
      // The config scripts do not depend on the vault seed, which is not known yet.
      scripts: vaultScripts({ ...base, vaultSeed: configSeed.input }, 0),
      seedUtxo: configSeed,
      ownerKeyHash,
      config: { members: [p.agentKeyHash], threshold: 1 },
    }),
  );

  p.onStep?.("mint");
  const vaultSeed = await seed();
  const deployment: VaultDeployment = { ...base, vaultSeed: vaultSeed.input };
  const scripts = vaultScripts(deployment, 0);
  const policy = swapPolicyScript(p.blueprint, scripts.walletHash, p.limits);
  const datum = swapOnlyDatum(policy);
  const mintVault = await p.owner.submit(
    mintVaultParts({
      scripts,
      seedUtxo: vaultSeed,
      ownerKeyHash,
      datum,
      spenderScripts: [policy],
      networkId: 0,
    }),
  );
  const record = (deposit: string): StoredDeployment => ({
    network: "preprod",
    vault: deployment,
    agentKeyHash: p.agentKeyHash,
    limits: {
      ...p.limits,
      maxSwap: p.limits.maxSwap.toString(),
      maxBatcherFee: p.limits.maxBatcherFee.toString(),
    },
    scripts: {
      walletHash: scripts.walletHash,
      walletAddress: scripts.walletAddress,
      vaultUnit: scripts.vaultUnit,
      configPolicy: scripts.configPolicy,
      configAddress: scripts.configAddress,
      swapPolicyHash: scriptHash(policy),
    },
    txs: { launchConfig, mintVault, deposit },
  });
  p.save(record(""));

  p.onStep?.("deposit");
  const minted = findByToken(
    await p.provider.fetchUTxOs(mintVault),
    scripts.walletAddress,
    scripts.vaultUnit,
  );
  if (minted === undefined) throw new Error(`No vault output in ${mintVault}`);
  const deposit = await p.owner.submit(
    depositParts({ scripts, walletUtxo: minted, datum, lovelace: p.lovelace }),
  );
  const stored = record(deposit);
  p.save(stored);
  return stored;
}
