import { YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { GiftCardContract, hasBundledBlueprint } from "./contract.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { launchSettings, ProtocolSettings } from "./settings.js";
import {
  adminUrl,
  canRun,
  fundedWallet,
  indexerUrl,
  requireDevnet,
  signAndSubmit,
  topupAndWait,
} from "./testing/devnet.js";

// End-to-end integration test against a real local devnet (Yaci DevKit):
// launch a Settings instance, lock a gift card, pause the protocol (redeeming
// is then rejected), unpause it, and redeem. It is gated so it runs ONLY when a
// devnet is available and the on-chain blueprint has been built:
//
//   • INDEXER_URL — written to ../.env by `just -f devnet/Justfile dev`, or
//     exported by the devnet component's ephemeral `just test`.
//   • a bundled blueprint — produced by the on-chain `just build`.
//
// Otherwise it skips, so `just test` stays green with no devnet. This file ends
// in `.test.ts`, so it is excluded from the library build (tsconfig) and never
// reaches the importable package.

// When set (by the end-to-end CI smoke test), a skip is a failure — but only
// once a devnet is actually live (INDEXER_URL set). See the plain MeshJS
// template's integration test for the reasoning.

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("GiftCard + Settings on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

(canRun ? describe : describe.skip)("GiftCard + Settings on a Yaci devnet", () => {
  it("redeems only while the protocol is not paused", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // A fresh throwaway wallet funded from the devnet faucet.
    // Collateral plus two large UTxOs, as the gift card spends one as its seed.
    const { wallet, words, address } = await fundedWallet(provider);
    await topupAndWait(provider, address, "10000");
    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: words,
      },
      provider,
    );
    const settingsInput = { provider, wallet, network };

    // Launch the Settings instance, unpaused.
    const launch = await launchSettings({ ...settingsInput, applyDelay: 0 });
    await waitForTx(provider, await signAndSubmit(launch.built));
    const settings = new ProtocolSettings({ ...settingsInput, deployment: launch.deployment });
    expect(await settings.read()).toEqual({ paused: false, pending: null });

    const contract = new GiftCardContract({
      provider,
      network,
      wallet,
      settings: settings.ref,
    });

    const setPaused = async (paused: boolean) => {
      const proposal = await settings.proposePaused(paused);
      await waitForTx(provider, await signAndSubmit(proposal.built));
      await waitUntil(provider, proposal.applyAfter);
      await waitForTx(provider, await signAndSubmit(await settings.apply()));
      expect(await settings.read()).toEqual({ paused, pending: null });
    };

    // Create: mint a unique token and lock 5 ADA at the redeem script address.
    const create = await contract.createGiftCard("IntegrationGift", {
      lovelace: 5_000_000n,
    });
    await create.sign();
    await create.submit();
    await waitForTx(provider, create.txHash);
    const giftUtxo = await contract.getGiftCardUtxo(create.txHash);
    if (giftUtxo === undefined) throw new Error("the create tx should produce a gift-card UTxO");

    // Paused: the redeem validator rejects the spend (script evaluation fails).
    await setPaused(true);
    await expect(contract.redeemGiftCard(giftUtxo)).rejects.toThrow();

    // Unpaused: redeeming works again.
    await setPaused(false);
    const redeem = await contract.redeemGiftCard(giftUtxo);
    await redeem.sign();
    await redeem.submit();
    await waitForTx(provider, redeem.txHash);
    expect(redeem.txHash).toMatch(/^[0-9a-f]{64}$/);
  }, 600_000);
});
