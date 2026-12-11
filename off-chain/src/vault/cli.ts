import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import type { PartEntry, TxInput, UTxO } from "@meshsdk/core";
import { deserializeAddress, MeshWallet, output, TxBuilder } from "@meshsdk/core";

import { bundledBlueprint } from "../contract.js";
import { MinswapV2Client } from "../minswap/client.js";
import { MINSWAP_V2_PREPROD, PREPROD_MIN } from "../minswap/config.js";
import { createWalletFromEnv, loadEnv, waitForTx } from "../node.js";
import {
  scriptHash,
  type SwapLimits,
  swapOnlyDatum,
  swapPolicyScript,
  vaultSwapParts,
} from "./swap-policy.js";
import {
  closeVaultParts,
  decodeConfigDatum,
  depositParts,
  findByToken,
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

const DEPLOYMENT_PATH = "deployments/preprod-vault.json";
const ADA = 1_000_000n;
/** Funds the agent's own wallet (fees and collateral); the agent never holds trading funds. */
const AGENT_GAS = 20n * ADA;

interface StoredDeployment {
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

const ada = (lovelace: bigint) => `${(Number(lovelace) / 1e6).toFixed(6)} ADA`;
const keyHashOf = (address: string) => deserializeAddress(address).pubKeyHash;

function lovelaceOf(utxo: UTxO): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

function parseAda(text: string | undefined, max: bigint): bigint {
  if (text === undefined || !/^\d+(\.\d{1,6})?$/.test(text)) {
    throw new Error("Give the amount in ADA, e.g. 10 or 2.5");
  }
  const [whole = "0", fraction = ""] = text.split(".");
  const lovelace = BigInt(whole) * ADA + BigInt(fraction.padEnd(6, "0"));
  if (lovelace <= 0n || lovelace > max) throw new Error(`The amount must be in (0, ${ada(max)}]`);
  return lovelace;
}

async function connect() {
  const loaded = loadEnv();
  if (!loaded.ok) throw new Error(`Missing configuration: ${loaded.missing.join(", ")}`);
  const { env } = loaded;
  if (env.network !== "preprod") throw new Error("The vault CLI runs on preprod only");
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

function blueprint() {
  if (bundledBlueprint === null) throw new Error("No blueprint bundled: run `just build` first");
  return bundledBlueprint;
}

function loadStored(): StoredDeployment {
  if (!existsSync(DEPLOYMENT_PATH)) throw new Error(`No ${DEPLOYMENT_PATH}: run init first`);
  return JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf-8")) as StoredDeployment;
}

function rebuild(stored: StoredDeployment) {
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

async function currentState(c: Awaited<ReturnType<typeof connect>>, stored: StoredDeployment) {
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
  const { scripts, limits, policy, datum } = rebuild(stored);
  const lovelace = parseAda(args[0], limits.maxSwap);
  const bps = args[1] === undefined ? 100 : Number(args[1]);
  if (!Number.isInteger(bps) || bps < 0 || bps > limits.maxSlippageBps) {
    throw new Error(`Slippage is whole bps in [0, ${limits.maxSlippageBps}]`);
  }
  const c = await connect();
  const { vault, config } = await currentState(c, stored);
  const pool = await c.client.findAdaPool(PREPROD_MIN);
  const quote = c.client.quoteAdaIn(pool, lovelace, bps);
  const order = c.client.swapOrderFor(limits.owner, pool, quote);
  console.log(`agent swaps ${ada(lovelace)} from the vault for >= ${quote.minimumReceive} MIN`);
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
