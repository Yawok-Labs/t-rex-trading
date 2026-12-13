import { BrowserWallet, type PartEntry, TxBuilder } from "@meshsdk/core";
import type { VaultOwner } from "t-rex-repo-off-chain";

import { type Chain, eventually } from "./chain";
import { AppError } from "./errors";

// The owner's CIP-30 browser wallet. It signs every owner transaction; the app never sees a key.

/** What a transaction is waiting for: the app, the owner's signature, or the chain. */
export type TxPhase = "prepare" | "sign" | "confirm";

export interface ConnectedWallet extends VaultOwner {
  name: string;
  submit(parts: PartEntry[], onPhase?: (phase: TxPhase) => void): Promise<string>;
}

/** Wallets that work on preprod, offered with a link when they are missing. */
export const SUGGESTED_WALLETS = [
  { id: "lace", name: "Lace", url: "https://www.lace.io" },
  { id: "eternl", name: "Eternl", url: "https://eternl.io" },
] as const;

/**
 * Browsers and wallets of other chains that also announce themselves to Cardano pages. Brave's own
 * wallet answers on every page opened in Brave and documents no preprod support.
 */
const NOT_OFFERED = new Set(["brave", "nufiSnap"]);

/** The installed wallets worth offering, and the suggested ones still to install. */
export function walletChoices(found = BrowserWallet.getInstalledWallets()) {
  const installed = found.filter((w) => !NOT_OFFERED.has(w.id));
  const missing = SUGGESTED_WALLETS.filter((s) => !installed.some((w) => w.id === s.id));
  return { installed, missing };
}

export async function connectWallet(id: string, label: string, chain: Chain) {
  const wallet = await BrowserWallet.enable(id);
  if ((await wallet.getNetworkId()) !== 0) {
    throw new AppError("onMainnet", label);
  }
  const address = await wallet.getChangeAddress();
  const builder = new TxBuilder({ network: "preprod", provider: chain.provider });

  const submit = async (parts: PartEntry[], onPhase?: (phase: TxPhase) => void) => {
    onPhase?.("prepare");
    const built = await builder.build(parts, { payer: wallet });
    onPhase?.("sign");
    await built.sign();
    onPhase?.("confirm");
    await built.submit();
    const hash = built.txHash;
    const indexed = async () => (await chain.provider.fetchUTxOs(hash)).length > 0;
    if (!(await eventually(indexed, 300_000))) {
      throw new AppError("notOnChain", hash);
    }
    // The wallet can lag behind the provider; building on its old UTxOs would fail.
    await eventually(
      async () => (await wallet.getUtxos()).some((u) => u.input.txHash === hash),
      90_000,
      2000,
    );
    return hash;
  };
  const connected: ConnectedWallet = {
    name: label,
    address,
    getUtxos: () => wallet.getUtxos(),
    submit,
  };
  return connected;
}
