import { bundledBlueprint, rebuildDeployment, type StoredDeployment } from "t-rex-repo-off-chain";
import demo from "t-rex-repo-off-chain/deployments/preprod-vault.json";

import { AppError } from "./errors";

// Which vaults this browser knows. A vault's record is public data, but its scripts cannot be
// rebuilt without it, so the app always offers it as a file.

/** The vault of the project's own deployment, traded by its bot. */
export const DEMO_VAULT = demo as StoredDeployment;

const KEY = "t-rex.vault";

export function blueprint() {
  if (bundledBlueprint === null) {
    throw new AppError("notBuilt");
  }
  return bundledBlueprint;
}

/** A record read from a file: accepted only if its scripts re-derive to its own addresses. */
export function parseRecord(text: string): StoredDeployment {
  let record: StoredDeployment;
  try {
    record = JSON.parse(text) as StoredDeployment;
    rebuildDeployment(record, blueprint());
  } catch (err) {
    throw new AppError("notARecord", "", { cause: err });
  }
  return record;
}

export function loadOwnVault(storage: Pick<Storage, "getItem"> = localStorage) {
  const text = storage.getItem(KEY);
  if (text === null) return undefined;
  try {
    return parseRecord(text);
  } catch {
    return undefined;
  }
}

export function saveOwnVault(record: StoredDeployment): void {
  localStorage.setItem(KEY, JSON.stringify(record));
}

export function forgetOwnVault(): void {
  localStorage.removeItem(KEY);
}

export function downloadRecord(record: StoredDeployment): void {
  const url = URL.createObjectURL(
    new Blob([`${JSON.stringify(record, null, 2)}\n`], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `vault-${record.scripts.walletHash.slice(0, 8)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
