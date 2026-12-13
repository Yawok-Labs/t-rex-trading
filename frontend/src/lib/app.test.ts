import { bundledBlueprint, parseCommand } from "t-rex-repo-off-chain";
import { describe, expect, it } from "vitest";

import { firstLanguage } from "../i18n";
import { es } from "../i18n/es";
import {
  commandToTry,
  EXAMPLES,
  placedReply,
  postUrl,
  preview,
  swapCommand,
  tryUrl,
} from "./command";
import { AppError, errorText } from "./errors";
import { formatAmount, readable } from "./format";
import { DEMO_VAULT, loadOwnVault, parseRecord } from "./vaults";

describe("swapCommand", () => {
  it.each([
    [5_000_000n, 300],
    [1n, 50],
    [49_999_999n, 100],
  ])("writes %s lovelace at %s bps as the bot parses it", (lovelace, slippageBps) => {
    const text = new URL(postUrl(swapCommand(lovelace, slippageBps))).searchParams.get("text");
    expect(parseCommand(text ?? "")).toEqual({
      ok: true,
      command: { kind: "swap", lovelace, target: "MIN", slippageBps },
    });
  });
});

describe("practice links", () => {
  it("carry the command to the practice box", () => {
    const command = swapCommand(5_000_000n, 300);
    expect(commandToTry(tryUrl(command))).toBe(command);
    expect(commandToTry(tryUrl())).toBe("");
  });

  it("are told apart from other addresses, and survive a broken one", () => {
    expect(commandToTry("#/how")).toBeUndefined();
    expect(commandToTry("#/how/tryout")).toBeUndefined();
    expect(commandToTry("#/how/try/%")).toBe("");
  });
});

describe("preview", () => {
  const limits = { maxSwap: 50_000_000n, maxSlippageBps: 300 };

  it.each(EXAMPLES.good)("accepts the example %j", (command) => {
    expect(preview(command, limits).kind).toBe(command.split(" ")[0]);
  });

  it.each(EXAMPLES.bad)("refuses the example %j", (command) => {
    expect(["refused", "over"]).toContain(preview(command, limits).kind);
  });

  it("gives the bot's own reasons", () => {
    expect(preview("swap 10 MIN to ADA", limits)).toEqual({
      kind: "refused",
      reply: "Only ADA can be swapped from the vault",
    });
    expect(preview("swap 80 ADA to MIN", limits)).toEqual({
      kind: "over",
      reply: "Failed, nothing was sent: The amount must be in (0, 50.000000 ADA]",
    });
    expect(preview("swap 5 ADA to MIN slippage 4%", limits)).toEqual({
      kind: "over",
      reply: "Failed, nothing was sent: Slippage is whole bps in [0, 300]",
    });
    const help = preview("help", limits);
    expect(help.kind === "help" && help.reply).toMatch(/^Use: swap/);
  });

  it("accepts an order exactly at the limits, with 1% slippage by default", () => {
    expect(preview("swap 50 ADA to MIN slippage 3%", limits)).toEqual({
      kind: "swap",
      lovelace: 50_000_000n,
      slippageBps: 300,
    });
    expect(preview("swap 5 ADA to MIN", limits)).toMatchObject({ slippageBps: 100 });
  });

  it("words the reply to an order as the bot does", () => {
    expect(placedReply(10_000_000n, 300, 816_031_765n)).toBe(
      "Order placed on chain: 10 ADA to MIN, min 816031765 base units, slippage 3%. " +
        "Pending until the Minswap batcher fills it. Tx …",
    );
  });
});

describe("amounts", () => {
  it("stay exact", () => {
    expect(formatAmount(89_500_000n, 6)).toBe("89.5");
    expect(readable(1_234_567_890_123_456_789n, 6)).toBe("1,234,567,890,123.456789");
    expect(readable(833_771_727n)).toBe("833,771,727");
  });
});

describe("errorText", () => {
  it("reads errors, strings and CIP-30 rejections", () => {
    expect(errorText(new Error("first\nsecond"))).toBe("first");
    expect(errorText({ code: 2, info: "user declined" })).toBe("user declined");
    expect(errorText(undefined)).toMatch(/Something went wrong/);
  });

  it("says the app's own errors in the visitor's language", () => {
    const error = new AppError("needsKey", "Blockfrost");
    expect(errorText(error)).toBe("Blockfrost needs a key");
    expect(errorText(error, es)).toBe("Blockfrost necesita una clave");
  });
});

describe("firstLanguage", () => {
  const saved = (value: string | null) => ({ getItem: () => value });

  it("follows the browser until the visitor chooses", () => {
    expect(firstLanguage(saved(null), "es-MX")).toBe("es");
    expect(firstLanguage(saved(null), "pt-BR")).toBe("en");
    expect(firstLanguage(saved("fr"), "en-US")).toBe("en");
    expect(firstLanguage(saved("en"), "es")).toBe("en");
  });
});

describe.skipIf(bundledBlueprint === null)("vault records", () => {
  it("accepts its own record and refuses an altered one", () => {
    expect(parseRecord(JSON.stringify(DEMO_VAULT))).toEqual(DEMO_VAULT);
    const altered = { ...DEMO_VAULT, limits: { ...DEMO_VAULT.limits, maxSwap: "1" } };
    expect(() => parseRecord(JSON.stringify(altered))).toThrow(/not a vault record/);
    expect(() => parseRecord("{}")).toThrow(/not a vault record/);
  });

  it("ignores a stored record it cannot rebuild", () => {
    expect(loadOwnVault({ getItem: () => "{}" })).toBeUndefined();
    expect(loadOwnVault({ getItem: () => JSON.stringify(DEMO_VAULT) })).toEqual(DEMO_VAULT);
  });
});
