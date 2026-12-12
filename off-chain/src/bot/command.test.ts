import { describe, expect, it } from "vitest";

import { DEFAULT_SLIPPAGE_BPS, parseAdaAmount, parseCommand, parsePercentBps } from "./command.js";

describe("parseAdaAmount", () => {
  it.each([
    ["10", 10_000_000n],
    ["2.5", 2_500_000n],
    ["0.000001", 1n],
    ["49.999999", 49_999_999n],
  ])("%s ADA", (text, lovelace) => {
    expect(parseAdaAmount(text)).toBe(lovelace);
  });

  it.each(["0", "0.0", "-1", "1.0000001", "1e3", "1,5", ".5", "5.", "", "abc", "1234567890"])(
    "rejects %j",
    (text) => {
      expect(parseAdaAmount(text)).toBeUndefined();
    },
  );
});

describe("parsePercentBps", () => {
  it.each([
    ["1%", 100],
    ["0.5%", 50],
    ["0.05%", 5],
    ["3%", 300],
  ])("%s", (text, bps) => {
    expect(parsePercentBps(text)).toBe(bps);
  });

  it.each(["1", "0.555%", "100%", "-1%", "%"])("rejects %j", (text) => {
    expect(parsePercentBps(text)).toBeUndefined();
  });
});

describe("parseCommand", () => {
  it("parses a swap after the bot mention", () => {
    expect(parseCommand("@t_rex_trading swap 10 ADA to MIN")).toEqual({
      ok: true,
      command: {
        kind: "swap",
        lovelace: 10_000_000n,
        target: "MIN",
        slippageBps: DEFAULT_SLIPPAGE_BPS,
      },
    });
  });

  it("is case-insensitive, accepts 'for' and an explicit slippage", () => {
    expect(parseCommand("@bot @friend SWAP 2.5 ada for min slippage 0.5%")).toEqual({
      ok: true,
      command: { kind: "swap", lovelace: 2_500_000n, target: "MIN", slippageBps: 50 },
    });
  });

  it("parses balance and help", () => {
    expect(parseCommand("@bot balance")).toEqual({ ok: true, command: { kind: "balance" } });
    expect(parseCommand("@bot help")).toEqual({ ok: true, command: { kind: "help" } });
  });

  it.each([
    ["no amount: never the whole balance", "@bot swap ADA to MIN"],
    ["all is not an amount", "@bot swap all ADA to MIN"],
    ["negative amount", "@bot swap -5 ADA to MIN"],
    ["too many decimals", "@bot swap 1.1234567 ADA to MIN"],
    ["source token is not ADA", "@bot swap 10 MIN to ADA"],
    ["target not allowlisted", "@bot swap 10 ADA to SNEK"],
    ["bad preposition", "@bot swap 10 ADA into MIN"],
    ["trailing words", "@bot swap 10 ADA to MIN now"],
    ["slippage without %", "@bot swap 10 ADA to MIN slippage 1"],
    ["unknown verb", "@bot buy 10 MIN"],
    ["empty", "@bot"],
    ["balance with arguments", "@bot balance please"],
  ])("rejects: %s", (_, text) => {
    const result = parseCommand(text);
    expect(result.ok).toBe(false);
  });

  it("does not take a mention in the middle as the command start", () => {
    expect(parseCommand("hey @bot swap 10 ADA to MIN").ok).toBe(false);
  });
});
