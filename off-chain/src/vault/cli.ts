import { existsSync, mkdirSync, writeFileSync } from "node:fs";

import { deserializeAddress, output } from "@meshsdk/core";

import { MINSWAP_V2_PREPROD } from "../minswap/config.js";
import {
  ADA,
  agentVaultSwap,
  blueprint,
  connect,
  currentState,
  DEPLOYMENT_PATH,
  formatAda,
  loadStored,
  lovelaceOf,
  parseAda,
  rebuild,
  type StoredDeployment,
} from "./session.js";
import { scriptHash, type SwapLimits, swapOnlyDatum, swapPolicyScript } from "./swap-policy.js";
import {
  closeVaultParts,
  decodeConfigDatum,
  depositParts,
  launchConfigParts,
  mintVaultParts,
  type VaultDeployment,
  vaultScripts,
} from "./vault.js";

// Vault commands on preprod. The owner is MNEMONIC and the agent AGENT_MNEMONIC
// (both in off-chain/.env.local). The deployment is public chain data and is
// written to deployments/preprod-vault.json.
//
//   npx tsx src/vault/cli.ts init <depositAda>   owner: config, vault + swap_policy, deposit
//   npx tsx src/vault/cli.ts status              vault balance and config
//   npx tsx src/vault/cli.ts swap <ada> [bps]    agent: vault -> Minswap ADA/MIN order
//   npx tsx src/vault/cli.ts close               owner: close the vault, deregister swap_policy

/** Funds the agent's own wallet (fees and collateral); the agent never holds trading funds. */
const AGENT_GAS = 20n * ADA;

const keyHashOf = (address: string) => deserializeAddress(address).pubKeyHash;
const ada = formatAda;

async function init(args: string[]): Promise<void> {
  if (existsSync(DEPLOYMENT_PATH)) throw new Error(`${DEPLOYMENT_PATH} exists: close it first`);
  const deposit = parseAda(args[0], 500n * ADA);
  const c = await connect();
  const ownerKeyHash = keyHashOf(c.ownerAddress);
  const agentKeyHash = keyHashOf(c.agentAddress);

  console.log("1/4 fund the agent's own wallet (fees and collateral)");
  await c.submit(c.owner, [output({ address: c.agentAddress, value: { lovelace: AGENT_GAS } })]);

  console.log("2/4 launch the config: members [agent], threshold 1");
  const [configSeed] = await c.owner.getUtxos();
  if (configSeed === undefined) throw new Error("owner has no UTxO");
  const base = { configSeed: configSeed.input, ownerKeyHash, applyDelayMs: 60_000 };
  const configScripts = vaultScripts({ ...base, vaultSeed: configSeed.input }, 0);
  const launchConfig = await c.submit(
    c.owner,
    launchConfigParts({
      scripts: configScripts,
      seedUtxo: configSeed,
      ownerKeyHash,
      config: { members: [agentKeyHash], threshold: 1 },
    }),
  );

  console.log("3/4 mint the vault with swap_policy as its only spender");
  const [vaultSeed] = await c.owner.getUtxos();
  if (vaultSeed === undefined) throw new Error("owner has no UTxO");
  const deployment: VaultDeployment = { ...base, vaultSeed: vaultSeed.input };
  const scripts = vaultScripts(deployment, 0);
  const limits: SwapLimits = {
    orderScriptHash: MINSWAP_V2_PREPROD.orderScriptHash,
    minswapPolicy: MINSWAP_V2_PREPROD.lpPolicyId,
    owner: c.ownerAddress,
    maxSwap: 50n * ADA,
    maxBatcherFee: MINSWAP_V2_PREPROD.defaultBatcherFee,
    maxSlippageBps: 300,
  };
  const policy = swapPolicyScript(blueprint(), scripts.walletHash, limits);
  const datum = swapOnlyDatum(policy);
  const mintVault = await c.submit(
    c.owner,
    mintVaultParts({
      scripts,
      seedUtxo: vaultSeed,
      ownerKeyHash,
      datum,
      spenderScripts: [policy],
      networkId: 0,
    }),
  );
  const minted = await c.outputOf(mintVault, scripts.walletAddress, scripts.vaultUnit);

  console.log(`4/4 deposit ${ada(deposit)}`);
  const depositTx = await c.submit(
    c.owner,
    depositParts({ scripts, walletUtxo: minted, datum, lovelace: deposit }),
  );

  const stored: StoredDeployment = {
    network: "preprod",
    vault: deployment,
    agentKeyHash,
    limits: {
      ...limits,
      maxSwap: limits.maxSwap.toString(),
      maxBatcherFee: limits.maxBatcherFee.toString(),
    },
    scripts: {
      walletHash: scripts.walletHash,
      walletAddress: scripts.walletAddress,
      vaultUnit: scripts.vaultUnit,
      configPolicy: scripts.configPolicy,
      configAddress: scripts.configAddress,
      swapPolicyHash: scriptHash(policy),
    },
    txs: { launchConfig, mintVault, deposit: depositTx },
  };
  mkdirSync("deployments", { recursive: true });
  writeFileSync(DEPLOYMENT_PATH, `${JSON.stringify(stored, null, 2)}\n`);
  console.log(`vault ready: ${scripts.walletAddress}`);
  console.log(`deployment written to ${DEPLOYMENT_PATH}`);
}

async function status(): Promise<void> {
  const stored = loadStored();
  const c = await connect();
  const { vault, config } = await currentState(c, stored);
  const cfg = decodeConfigDatum(config.output.plutusData ?? "");
  console.log(`vault: ${stored.scripts.walletAddress}`);
  console.log(`  utxo: ${vault.input.txHash}#${vault.input.outputIndex}`);
  console.log(`  balance: ${ada(lovelaceOf(vault))}`);
  console.log(
    `config members: ${cfg.current.members.join(", ")} (threshold ${cfg.current.threshold})`,
  );
  console.log(`agent: ${stored.agentKeyHash}`);
  console.log(`swap_policy: ${stored.scripts.swapPolicyHash}`);
}

async function swap(args: string[]): Promise<void> {
  const stored = loadStored();
  const { limits } = rebuild(stored);
  const lovelace = parseAda(args[0], limits.maxSwap);
  const bps = args[1] === undefined ? 100 : Number(args[1]);
  const c = await connect();
  console.log(`agent swaps ${ada(lovelace)} from the vault`);
  const { txHash, quote } = await agentVaultSwap(c, stored, lovelace, bps);
  console.log(`minimum received: ${quote.minimumReceive} MIN`);
  console.log(`order placed: ${txHash}  (track it with: just minswap-status ${txHash})`);
}

async function close(): Promise<void> {
  const stored = loadStored();
  const { scripts, policy } = rebuild(stored);
  const c = await connect();
  const { vault } = await currentState(c, stored);
  await c.submit(
    c.owner,
    closeVaultParts({
      scripts,
      walletUtxo: vault,
      ownerKeyHash: stored.vault.ownerKeyHash,
      spenderScripts: [policy],
    }),
  );
  console.log("vault closed; its funds are back with the owner.");
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "init":
      return init(args);
    case "status":
      return status();
    case "swap":
      return swap(args);
    case "close":
      return close();
    default:
      throw new Error("Use: init <depositAda> | status | swap <ada> [bps] | close");
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
