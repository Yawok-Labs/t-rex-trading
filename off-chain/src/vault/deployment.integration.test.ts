import type { PartEntry } from "@meshsdk/core";
import { deserializeAddress, TxBuilder, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { bundledBlueprint } from "../contract.js";
import { resolveNetwork, waitForTx } from "../node.js";
import { adminUrl, canRun, fundedWallet, indexerUrl, signAndSubmit } from "../testing/devnet.js";
import {
  configMembers,
  defaultSwapLimits,
  fetchVaultState,
  lovelaceOf,
  openVault,
  rebuildDeployment,
  type StoredDeployment,
} from "./deployment.js";
import { closeVaultParts, depositParts } from "./vault.js";

// The owner's journey, as the CLI and the frontend run it: open a vault with swap_policy
// registered, rebuild it from the saved record, top it up, close it and recover the funds.
// Skips without a devnet; swap-policy.integration.test.ts fails in CI if the devnet is missing.

const ADA = 1_000_000n;

(canRun ? describe : describe.skip)("openVault on a Yaci devnet", () => {
  it("opens, tops up and closes a vault from its saved record", async () => {
    if (bundledBlueprint === null) throw new Error("no blueprint");
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const owner = await fundedWallet(provider);
    const agent = await fundedWallet(provider, "100");
    const agentKeyHash = deserializeAddress(agent.address).pubKeyHash;
    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: owner.words,
      },
      provider,
    );
    const builder = new TxBuilder({ network, provider });
    const submit = async (parts: PartEntry[]) => {
      const hash = await signAndSubmit(await builder.build(parts, { payer: owner.wallet }));
      await waitForTx(provider, hash, owner.address);
      return hash;
    };

    const saved: StoredDeployment[] = [];
    const steps: string[] = [];
    await openVault({
      owner: { address: owner.address, getUtxos: () => owner.wallet.getUtxos(), submit },
      provider,
      blueprint: bundledBlueprint,
      agentKeyHash,
      limits: defaultSwapLimits(owner.address),
      lovelace: 100n * ADA,
      onStep: (s) => steps.push(s),
      save: (s) => saved.push(s),
    });
    expect(steps).toEqual(["config", "mint", "deposit"]);
    expect(saved.map((s) => s.txs.deposit !== "")).toEqual([false, true]);

    // From here on only the JSON record is used, as after a page reload.
    const record = JSON.parse(JSON.stringify(saved[1])) as StoredDeployment;
    const r = rebuildDeployment(record, bundledBlueprint);
    let state = await fetchVaultState(provider, record);
    if (state.vault === undefined || state.config === undefined) throw new Error("not on chain");
    expect(configMembers(state.config)).toEqual([agentKeyHash]);
    const opened = lovelaceOf(state.vault);
    expect(opened).toBeGreaterThanOrEqual(100n * ADA);

    await submit(
      depositParts({
        scripts: r.scripts,
        walletUtxo: state.vault,
        datum: r.datum,
        lovelace: 5n * ADA,
      }),
    );
    state = await fetchVaultState(provider, record);
    if (state.vault === undefined) throw new Error("not on chain");
    expect(lovelaceOf(state.vault)).toBe(opened + 5n * ADA);

    await submit(
      closeVaultParts({
        scripts: r.scripts,
        walletUtxo: state.vault,
        ownerKeyHash: record.vault.ownerKeyHash,
        spenderScripts: [r.policy],
      }),
    );
    expect((await fetchVaultState(provider, record)).vault).toBeUndefined();
  }, 600_000);
});
