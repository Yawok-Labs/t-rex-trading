import { existsSync, mkdirSync, writeFileSync } from "node:fs";

import { deserializeAddress, output } from "@meshsdk/core";

import { defaultSwapLimits, openVault, type OpenVaultStep } from "./deployment.js";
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
} from "./session.js";
import { closeVaultParts, decodeConfigDatum } from "./vault.js";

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

  console.log("1/4 fund the agent's own wallet (fees and collateral)");
  await c.submit(c.owner, [output({ address: c.agentAddress, value: { lovelace: AGENT_GAS } })]);

  const steps: Record<OpenVaultStep, string> = {
    config: "2/4 launch the config: members [agent], threshold 1",
    mint: "3/4 mint the vault with swap_policy as its only spender",
    deposit: `4/4 deposit ${ada(deposit)}`,
  };
  const stored = await openVault({
    owner: {
      address: c.ownerAddress,
      getUtxos: () => c.owner.getUtxos(),
      submit: (parts) => c.submit(c.owner, parts),
    },
    provider: c.provider,
    blueprint: blueprint(),
    agentKeyHash: keyHashOf(c.agentAddress),
    limits: defaultSwapLimits(c.ownerAddress),
    lovelace: deposit,
    onStep: (step) => {
      console.log(steps[step]);
    },
    save: (record) => {
      mkdirSync("deployments", { recursive: true });
      writeFileSync(DEPLOYMENT_PATH, `${JSON.stringify(record, null, 2)}\n`);
    },
  });
  console.log(`vault ready: ${stored.scripts.walletAddress}`);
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
