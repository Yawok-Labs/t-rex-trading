import { describe, expect, it } from "vitest";

import { walletChoices } from "./wallet";

describe("walletChoices", () => {
  const wallet = (id: string) => ({ id, name: id, icon: "", version: "1" });

  it("does not offer Brave's own wallet, and suggests the ones that are missing", () => {
    const { installed, missing } = walletChoices([wallet("brave")]);
    expect(installed).toEqual([]);
    expect(missing.map((w) => w.id)).toEqual(["lace", "eternl"]);
  });

  it("offers every other installed Cardano wallet", () => {
    const { installed, missing } = walletChoices([wallet("eternl"), wallet("vespr")]);
    expect(installed.map((w) => w.id)).toEqual(["eternl", "vespr"]);
    expect(missing.map((w) => w.id)).toEqual(["lace"]);
  });
});
