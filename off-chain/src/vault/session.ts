import { existsSync, readFileSync } from "node:fs";

import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import type { PartEntry, TxInput, UTxO } from "@meshsdk/core";
import { MeshWallet, TxBuilder } from "@meshsdk/core";

import { bundledBlueprint } from "../contract.js";
import { MinswapV2Client, type Quote } from "../minswap/client.js";
import { MINSWAP_V2_PREPROD, PREPROD_MIN } from "../minswap/config.js";
import { createWalletFromEnv, loadEnv, waitForTx } from "../node.js";
import {
  scriptHash,
  type SwapLimits,
  swapOnlyDatum,
  swapPolicyScript,
  vaultSwapParts,
} from "./swap-policy.js";
import { findByToken, type VaultDeployment, vaultScripts } from "./vault.js";

// The preprod vault session shared by the vault CLI and the bot: the stored deployment, the
// owner and agent wallets, and the agent's swap. The owner is MNEMONIC and the agent
// AGENT_MNEMONIC (both in off-chain/.env.local).

export const DEPLOYMENT_PATH = "deployments/preprod-vault.json";
export const ADA = 1_000_000n;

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
  const lovelace = BigInt(whole) * ADA + BigInt(fraction.padEnd(6, "0"));
  if (lovelace <= 0n || lovelace > max) {
    throw new Error(`The amount must be in (0, ${formatAda(max)}]`);
  }
  return lovelace;
}

export type VaultSession = Awaited<ReturnType<typeof connect>>;

export async function connect() {
  const loaded = loadEnv();
  if (!loaded.ok) throw new Error(`Missing configuration: ${loaded.missing.join(", ")}`);
  const { env } = loaded;
  if (env.network !== "preprod") throw new Error("The vault runs on preprod only");
  const agentWords = (process.env.AGENT_MNEMONIC ?? "").trim().split(/\s+/);
  if (agentWords.length < 12) throw new Error("Missing configuration: AGENT_MNEMONIC");
  const { wallet: owner, provider } = await createWalletFromEnv(env);
  const agent = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: agentWords },
  });
  await agent.init();
  const builder = new TxBuilder({ network: env.network, provider });
  const submit = async (payer: MeshWallet, parts: PartEntry[]) => {
    const built = await builder.build(parts, { payer });
    await built.sign();
    await built.submit();
    console.log(`  submitted ${built.txHash}`);
    await waitForTx(provider, built.txHash);
    return built.txHash;
  };
  const outputOf = async (txHash: string, address: string, unit: string) => {
    const found = findByToken(await provider.fetchUTxOs(txHash), address, unit);
    if (found === undefined) throw new Error(`no ${unit} output at ${address} in ${txHash}`);
    return found;
  };
  return {
    provider,
    owner,
    agent,
    ownerAddress: await owner.getChangeAddress(),
    agentAddress: await agent.getChangeAddress(),
    client: new MinswapV2Client(MINSWAP_V2_PREPROD, provider, env.network, env.networkId),
    submit,
    outputOf,
  };
}

export function blueprint() {
  if (bundledBlueprint === null) throw new Error("No blueprint bundled: run `just build` first");
  return bundledBlueprint;
}

export function loadStored(path = DEPLOYMENT_PATH): StoredDeployment {
  if (!existsSync(path)) throw new Error(`No ${path}: run init first`);
  return JSON.parse(readFileSync(path, "utf-8")) as StoredDeployment;
}

export function rebuild(stored: StoredDeployment) {
  const deployment: VaultDeployment = stored.vault;
  const scripts = vaultScripts(deployment, 0);
  const limits: SwapLimits = {
    ...stored.limits,
    maxSwap: BigInt(stored.limits.maxSwap),
    maxBatcherFee: BigInt(stored.limits.maxBatcherFee),
  };
  const policy = swapPolicyScript(blueprint(), scripts.walletHash, limits);
  if (scriptHash(policy) !== stored.scripts.swapPolicyHash) {
    throw new Error("swap_policy hash differs from the deployment: was the validator changed?");
  }
  return { deployment, scripts, limits, policy, datum: swapOnlyDatum(policy) };
}

export async function currentState(c: VaultSession, stored: StoredDeployment) {
  const vault = findByToken(
    await c.provider.fetchAddressUTxOs(stored.scripts.walletAddress),
    stored.scripts.walletAddress,
    stored.scripts.vaultUnit,
  );
  const configUnit = stored.scripts.configPolicy + SETTINGS_TOKEN_NAME;
  const config = findByToken(
    await c.provider.fetchAddressUTxOs(stored.scripts.configAddress),
    stored.scripts.configAddress,
    configUnit,
  );
  if (vault === undefined) throw new Error("The vault is not on chain (closed?)");
  if (config === undefined) throw new Error("The config is not on chain");
  return { vault, config };
}

/** Quote an ADA -> MIN swap of `lovelace` from the vault against the live pool. Read-only. */
export async function quoteVaultSwap(c: VaultSession, lovelace: bigint, slippageBps: number) {
  const pool = await c.client.findAdaPool(PREPROD_MIN);
  return { pool, quote: c.client.quoteAdaIn(pool, lovelace, slippageBps) };
}

/**
 * The agent swaps `lovelace` from the vault into a Minswap ADA/MIN order paying the owner,
 * and waits until the transaction is on chain. swap_policy enforces the limits on chain;
 * they are also checked here so a bad request fails before any fee is spent.
 */
export async function agentVaultSwap(
  c: VaultSession,
  stored: StoredDeployment,
  lovelace: bigint,
  slippageBps: number,
): Promise<{ txHash: string; quote: Quote }> {
  const { scripts, limits, policy, datum } = rebuild(stored);
  if (lovelace <= 0n || lovelace > limits.maxSwap) {
    throw new Error(`The amount must be in (0, ${formatAda(limits.maxSwap)}]`);
  }
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > limits.maxSlippageBps) {
    throw new Error(`Slippage is whole bps in [0, ${limits.maxSlippageBps}]`);
  }
  const { vault, config } = await currentState(c, stored);
  const { pool, quote } = await quoteVaultSwap(c, lovelace, slippageBps);
  const order = c.client.swapOrderFor(limits.owner, pool, quote);
  const txHash = await c.submit(
    c.agent,
    vaultSwapParts({
      scripts,
      walletUtxo: vault,
      configUtxo: config,
      datum,
      policy,
      pool: pool.utxo,
      orderAddress: c.client.orderAddressFor(limits.owner),
      order,
      agentKeyHash: stored.agentKeyHash,
    }),
  );
  return { txHash, quote };
}
