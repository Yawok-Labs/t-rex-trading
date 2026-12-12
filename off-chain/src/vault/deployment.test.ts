import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { bundledBlueprint } from "../contract.js";
import {
  defaultSwapLimits,
  fetchVaultState,
  parseAda,
  rebuildDeployment,
  type StoredDeployment,
} from "./deployment.js";

const stored = JSON.parse(
  readFileSync("deployments/preprod-vault.json", "utf-8"),
) as StoredDeployment;

describe("parseAda", () => {
  it("parses decimals exactly and enforces the bounds", () => {
    expect(parseAda("2.5", 10_000_000n)).toBe(2_500_000n);
    expect(parseAda("0.000001", 10_000_000n)).toBe(1n);
    for (const bad of ["0", "10.000001", "-1", "1e1", "1.0000001", "", undefined]) {
      expect(() => parseAda(bad, 10_000_000n)).toThrow();
    }
  });
});

describe("defaultSwapLimits", () => {
  it("are the limits of the preprod deployment", () => {
    const limits = defaultSwapLimits(stored.limits.owner);
    expect(limits).toEqual({
      ...stored.limits,
      maxSwap: BigInt(stored.limits.maxSwap),
      maxBatcherFee: BigInt(stored.limits.maxBatcherFee),
    });
  });
});

describe.skipIf(bundledBlueprint === null)("rebuildDeployment", () => {
  const blueprint = bundledBlueprint ?? { validators: [] };

  it("re-derives the preprod vault from its record", () => {
    expect(rebuildDeployment(stored, blueprint).scripts.walletAddress).toBe(
      stored.scripts.walletAddress,
    );
  });

  it("refuses a record with altered limits", () => {
    const altered = { ...stored, limits: { ...stored.limits, maxSwap: "999000000" } };
    expect(() => rebuildDeployment(altered, blueprint)).toThrow(/swap_policy hash differs/);
  });

  it("refuses a record whose address is not the vault's", () => {
    const altered = {
      ...stored,
      scripts: { ...stored.scripts, walletAddress: stored.limits.owner },
    };
    expect(() => rebuildDeployment(altered, blueprint)).toThrow(/do not belong/);
  });
});

describe("fetchVaultState", () => {
  it("ignores UTxOs at the vault address that lack the vault NFT", async () => {
    const stray = {
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: {
        address: stored.scripts.walletAddress,
        amount: [{ unit: "lovelace", quantity: "5000000" }],
      },
    };
    const provider = { fetchAddressUTxOs: () => Promise.resolve([stray]) };
    expect(await fetchVaultState(provider, stored)).toEqual({
      vault: undefined,
      config: undefined,
    });
  });
});
