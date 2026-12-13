import { describe, expect, it } from "vitest";

import { en } from "../i18n/en";
import { es } from "../i18n/es";
import { beatsOf, SCENE_NAMES, vaultAt } from "./scenes";
import { DEMO_VAULT } from "./vaults";

describe("scenes", () => {
  it.each(SCENE_NAMES)("%s has one caption per beat in both languages", (name) => {
    expect(en.how.scenes[name].beats).toHaveLength(beatsOf(name).length);
    expect(es.how.scenes[name].beats).toHaveLength(beatsOf(name).length);
  });

  it("states the limit the project's vault really has", () => {
    const max = `${BigInt(DEMO_VAULT.limits.maxSwap) / 1_000_000n} ADA`;
    expect(en.how.scenes.big.beats[1]).toContain(max);
    expect(es.how.scenes.big.beats[1]).toContain(max);
  });
});

describe("vaultAt", () => {
  it("adds a deposit when it arrives and takes a payment when it leaves", () => {
    expect(vaultAt("open", 0, false)).toBe(0);
    expect(vaultAt("open", 0, true)).toBe(100);
    expect(vaultAt("order", 1, true)).toBe(100);
    expect(vaultAt("order", 2, false)).toBe(93);
    expect(vaultAt("order", 4, true)).toBe(93);
    expect(vaultAt("close", 1, false)).toBe(0);
  });

  it("never loses money the contract refused", () => {
    expect(vaultAt("big", 2, true)).toBe(100);
    expect(vaultAt("thief", 2, true)).toBe(100);
  });
});
