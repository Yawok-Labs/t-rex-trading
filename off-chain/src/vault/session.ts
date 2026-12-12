import { existsSync, readFileSync } from "node:fs";

import type { PartEntry } from "@meshsdk/core";
import { MeshWallet, TxBuilder } from "@meshsdk/core";

import { bundledBlueprint } from "../contract.js";
import { MinswapV2Client, type Quote } from "../minswap/client.js";
import { MINSWAP_V2_PREPROD, PREPROD_MIN } from "../minswap/config.js";
import { createWalletFromEnv, loadEnv, waitForTx } from "../node.js";
import {
  fetchVaultState,
  formatAda,
  LOVELACE_PER_ADA,
  rebuildDeployment,
  type StoredDeployment,
} from "./deployment.js";
import { vaultSwapParts } from "./swap-policy.js";

// The preprod vault session shared by the vault CLI and the bot: the stored deployment, the
// owner and agent wallets, and the agent's swap. The owner is MNEMONIC and the agent
// AGENT_MNEMONIC (both in off-chain/.env.local).

export const DEPLOYMENT_PATH = "deployments/preprod-vault.json";
export const ADA = LOVELACE_PER_ADA;

export { formatAda, lovelaceOf, parseAda, type StoredDeployment } from "./deployment.js";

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
  return {
    provider,
    owner,
    agent,
    ownerAddress: await owner.getChangeAddress(),
    agentAddress: await agent.getChangeAddress(),
    client: new MinswapV2Client(MINSWAP_V2_PREPROD, provider, env.network, env.networkId),
    submit,
  };
}

export function blueprint() {
  if (bundledBlueprint === null) throw new Error("No blueprint bundled: run `just build` first");
  return bundledBlueprint;
}

/** The record at `VAULT_DEPLOYMENT` (e.g. one saved from the frontend), else the project's. */
export function loadStored(
  path = process.env.VAULT_DEPLOYMENT ?? DEPLOYMENT_PATH,
): StoredDeployment {
  if (!existsSync(path)) throw new Error(`No ${path}: run init first`);
  return JSON.parse(readFileSync(path, "utf-8")) as StoredDeployment;
}

export function rebuild(stored: StoredDeployment) {
  return rebuildDeployment(stored, blueprint());
}

export async function currentState(c: VaultSession, stored: StoredDeployment) {
  const { vault, config } = await fetchVaultState(c.provider, stored);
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
