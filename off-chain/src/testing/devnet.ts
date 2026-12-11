import { existsSync } from "node:fs";

import type { BuiltTx, YaciProvider } from "@meshsdk/core";
import { MeshWallet } from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";

import { hasBundledBlueprint } from "../contract.js";

// Shared helpers for the integration tests that run against a local Yaci
// devnet. Test-only: excluded from the library build (tsconfig.json).

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

export const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
export const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();

/** A devnet is live and the on-chain blueprint is built. */
export const canRun = indexerUrl !== "" && hasBundledBlueprint();

/** Set by CI: a skipped integration test is then a failure. */
export const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll `fn` until `ok(result)` or we run out of tries. */
export async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

/** Sign a built transaction with its payer and submit it. Returns the tx hash. */
export async function signAndSubmit(built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  return built.txHash;
}

/**
 * Fund `address` from the devnet faucet and wait until the new UTxO is visible.
 * Topups sent back to back can race inside the faucet ("Topup failed", HTTP 500),
 * so each one waits for the previous to land and is retried a few times.
 */
export async function topupAndWait(
  provider: YaciProvider,
  address: string,
  ada: string,
): Promise<void> {
  const before = (await provider.fetchAddressUTxOs(address)).length;
  for (let attempt = 1; ; attempt++) {
    try {
      await provider.addressTopup(address, ada);
      break;
    } catch (err) {
      if (attempt >= 5) throw err;
      await wait(2000 * attempt);
    }
  }
  await poll(
    () => provider.fetchAddressUTxOs(address),
    (utxos) => utxos.length > before,
  );
}

/** A fresh throwaway wallet funded from the faucet: one small UTxO (collateral) and `ada`. */
export async function fundedWallet(
  provider: YaciProvider,
  ada = "10000",
): Promise<{ wallet: MeshWallet; address: string; words: string[] }> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : brewed.split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await topupAndWait(provider, address, "10"); // collateral
  await topupAndWait(provider, address, ada);
  return { wallet, address, words };
}
