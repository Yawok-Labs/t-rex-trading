import { SETTINGS_TOKEN_NAME, type WalletDatum } from "@contracts-library/meshjs";
import type { MeshWallet, NetworkInput, PartEntry, UTxO } from "@meshsdk/core";
import { deserializeAddress, TxBuilder, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { resolveNetwork, waitForTx, waitUntil } from "../node.js";
import { chainTime } from "../settings.js";
import {
  adminUrl,
  canRun,
  fundedWallet,
  indexerUrl,
  requireDevnet,
  signAndSubmit,
} from "../testing/devnet.js";
import {
  agentSpendParts,
  applyConfigParts,
  closeVaultParts,
  configSettingsParams,
  decodeConfigDatum,
  depositParts,
  findByToken,
  launchConfigParts,
  mintVaultParts,
  proposeConfigParts,
  type VaultDeployment,
  type VaultScripts,
  vaultScripts,
} from "./vault.js";

// Gate P2 on a local Yaci devnet: the owner creates a vault whose only member
// is the agent; the agent spends without the owner; a stranger cannot spend;
// the agent cannot take the NFT or close the vault; once the owner drops the
// agent from the config the agent cannot spend; the owner closes the vault.
// Skips without a devnet, except in CI (CARDANO_INIT_REQUIRE_DEVNET).

if (requireDevnet && indexerUrl !== "" && !canRun) {
  describe("vault on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint: build the on-chain component.");
    });
  });
}

const ADA = 1_000_000n;
const EMPTY: WalletDatum = { spenders: [], depositors: [] };

const keyHashOf = (address: string) => deserializeAddress(address).pubKeyHash;

function lovelaceOf(utxo: UTxO): bigint {
  return BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
}

(canRun ? describe : describe.skip)("vault on a Yaci devnet", () => {
  it("lets the agent spend alone, and only the owner reconfigure and close", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const owner = await fundedWallet(provider);
    const agent = await fundedWallet(provider, "100");
    const stranger = await fundedWallet(provider, "100");
    const ownerKeyHash = keyHashOf(owner.address);
    const agentKeyHash = keyHashOf(agent.address);
    const strangerKeyHash = keyHashOf(stranger.address);

    const network: NetworkInput = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: owner.words,
      },
      provider,
    );
    const builder = new TxBuilder({ network, provider });
    const submit = async (payer: MeshWallet, parts: PartEntry[]) => {
      const hash = await signAndSubmit(await builder.build(parts, { payer }));
      await waitForTx(provider, hash);
      return hash;
    };
    const outputOf = async (txHash: string, address: string, unit: string) => {
      const found = findByToken(await provider.fetchUTxOs(txHash), address, unit);
      if (found === undefined) throw new Error(`no ${unit} output at ${address} in ${txHash}`);
      return found;
    };

    // 1. Owner launches the config (agent is the only member) and the vault.
    const [configSeed] = await owner.wallet.getUtxos();
    if (configSeed === undefined) throw new Error("owner has no UTxO");
    const applyDelayMs = 0;
    const partial = { configSeed: configSeed.input, ownerKeyHash, applyDelayMs };
    const configOnly = vaultScripts({ ...partial, vaultSeed: configSeed.input }, 0);
    const configUnit = configOnly.configPolicy + SETTINGS_TOKEN_NAME;
    expect(configSettingsParams(partial).applyAuth).toEqual({ kind: "key", hash: ownerKeyHash });

    const launchHash = await submit(
      owner.wallet,
      launchConfigParts({
        scripts: configOnly,
        seedUtxo: configSeed,
        ownerKeyHash,
        config: { members: [agentKeyHash], threshold: 1 },
      }),
    );
    let configUtxo = await outputOf(launchHash, configOnly.configAddress, configUnit);

    const [vaultSeed] = await owner.wallet.getUtxos();
    if (vaultSeed === undefined) throw new Error("owner has no UTxO");
    const deployment: VaultDeployment = { ...partial, vaultSeed: vaultSeed.input };
    const scripts: VaultScripts = vaultScripts(deployment, 0);

    const mintHash = await submit(
      owner.wallet,
      mintVaultParts({ scripts, seedUtxo: vaultSeed, ownerKeyHash, datum: EMPTY, networkId: 0 }),
    );
    let vault = await outputOf(mintHash, scripts.walletAddress, scripts.vaultUnit);
    const depositHash = await submit(
      owner.wallet,
      depositParts({ scripts, walletUtxo: vault, datum: EMPTY, lovelace: 50n * ADA }),
    );
    vault = await outputOf(depositHash, scripts.walletAddress, scripts.vaultUnit);
    expect(lovelaceOf(vault)).toBeGreaterThanOrEqual(50n * ADA);

    const spendBy = (signer: string, payouts: Parameters<typeof agentSpendParts>[0]["payouts"]) =>
      agentSpendParts({
        scripts,
        walletUtxo: vault,
        configUtxo,
        datum: EMPTY,
        payouts,
        signers: [signer],
      });
    const fiveAda = (address: string) => [
      { address, value: [{ unit: "lovelace", quantity: (5n * ADA).toString() }] },
    ];

    // 2. The agent spends alone: no owner signature.
    const before = lovelaceOf(vault);
    const spendHash = await submit(agent.wallet, spendBy(agentKeyHash, fiveAda(agent.address)));
    vault = await outputOf(spendHash, scripts.walletAddress, scripts.vaultUnit);
    expect(lovelaceOf(vault)).toBe(before - 5n * ADA);

    // 3. A key outside the config cannot spend.
    await expect(
      submit(stranger.wallet, spendBy(strangerKeyHash, fiveAda(stranger.address))),
    ).rejects.toThrow();

    // 4. The agent cannot take the vault NFT out of the vault.
    await expect(
      submit(
        agent.wallet,
        spendBy(agentKeyHash, [
          {
            address: agent.address,
            value: [
              { unit: "lovelace", quantity: (2n * ADA).toString() },
              { unit: scripts.vaultUnit, quantity: "1" },
            ],
          },
        ]),
      ),
    ).rejects.toThrow();

    // 5. The agent cannot close the vault: that needs the owner's key.
    await expect(
      submit(agent.wallet, closeVaultParts({ scripts, walletUtxo: vault, ownerKeyHash })),
    ).rejects.toThrow();

    // 6. The owner revokes the agent: the config now lists only the owner.
    const current = decodeConfigDatum(configUtxo.output.plutusData ?? "").datum;
    const proposal = proposeConfigParts({
      scripts,
      configUtxo,
      current,
      ownerKeyHash,
      applyDelayMs,
      config: { members: [ownerKeyHash], threshold: 1 },
      validFrom: await chainTime(provider),
      ttlMs: 20_000,
    });
    const proposeHash = await submit(owner.wallet, proposal.parts);
    configUtxo = await outputOf(proposeHash, scripts.configAddress, configUnit);
    await waitUntil(provider, proposal.applyAfter);
    const applyHash = await submit(
      owner.wallet,
      applyConfigParts({
        scripts,
        configUtxo,
        current: decodeConfigDatum(configUtxo.output.plutusData ?? "").datum,
        ownerKeyHash,
        validFrom: await chainTime(provider),
      }),
    );
    configUtxo = await outputOf(applyHash, scripts.configAddress, configUnit);
    expect(decodeConfigDatum(configUtxo.output.plutusData ?? "").current.members).toEqual([
      ownerKeyHash,
    ]);
    await expect(
      submit(agent.wallet, spendBy(agentKeyHash, fiveAda(agent.address))),
    ).rejects.toThrow();

    // 7. The owner closes the vault and gets everything back.
    const closeHash = await submit(
      owner.wallet,
      closeVaultParts({ scripts, walletUtxo: vault, ownerKeyHash }),
    );
    const outs = await provider.fetchUTxOs(closeHash);
    expect(outs.some((u) => u.output.address === scripts.walletAddress)).toBe(false);
  }, 900_000);
});
