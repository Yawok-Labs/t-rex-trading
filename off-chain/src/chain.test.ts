import type { UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { parseGenesis, parseLatestBlock, requireInlineDatum } from "./chain.js";

describe("parseLatestBlock", () => {
  it("reads slot and time", () => {
    expect(parseLatestBlock({ slot: 141274713, time: 1796957913, hash: "ab" })).toEqual({
      slot: 141274713,
      time: 1796957913,
    });
  });

  it("accepts numeric strings", () => {
    expect(parseLatestBlock({ slot: "10", time: "20" })).toEqual({ slot: 10, time: 20 });
  });

  it.each([null, "block", 42])("rejects a non-object body (%s)", (body) => {
    expect(() => parseLatestBlock(body)).toThrow(/not an object/);
  });

  it("rejects a body without slot or time", () => {
    expect(() => parseLatestBlock({ slot: 1 })).toThrow(/numeric slot and time/);
    expect(() => parseLatestBlock({ time: 1 })).toThrow(/numeric slot and time/);
  });
});

describe("parseGenesis", () => {
  it("reads the timing fields and the network magic", () => {
    expect(parseGenesis({ slot_length: 1, epoch_length: 432000, network_magic: 1 })).toEqual({
      slotLength: 1,
      epochLength: 432000,
      networkMagic: 1,
    });
  });

  it("drops missing, zero or malformed fields", () => {
    expect(parseGenesis({ slot_length: 0, epoch_length: "x", network_magic: 1.5 })).toEqual({});
    expect(parseGenesis(undefined)).toEqual({});
  });
});

describe("requireInlineDatum", () => {
  const utxo = (plutusData?: string): UTxO => ({
    input: { txHash: "aa".repeat(32), outputIndex: 1 },
    output: {
      address: "addr_test1",
      amount: [{ unit: "lovelace", quantity: "2000000" }],
      ...(plutusData === undefined ? {} : { plutusData }),
    },
  });

  it("returns the inline datum", () => {
    expect(requireInlineDatum(utxo("d87980"))).toBe("d87980");
  });

  it("throws, naming the UTxO, when there is none", () => {
    expect(() => requireInlineDatum(utxo())).toThrow(`${"aa".repeat(32)}#1 has no inline datum`);
  });
});
