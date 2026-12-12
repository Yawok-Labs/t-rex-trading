// Deterministic parser for the commands the bot accepts in a mention. No LLM, no guessing:
// an amount is always explicit (an omitted amount never means "the whole balance"), decimals
// are validated, and only allowlisted pairs are accepted.
//
//   @bot swap 10 ADA to MIN
//   @bot swap 2.5 ada for min slippage 0.5%
//   @bot balance
//   @bot help

const LOVELACE_PER_ADA = 1_000_000n;

/** Pairs the bot may trade: ADA in, token out. The vault only holds ADA. */
export const ALLOWED_TARGETS = ["MIN"] as const;
export type Target = (typeof ALLOWED_TARGETS)[number];

export const DEFAULT_SLIPPAGE_BPS = 100;

export type Command =
  | { kind: "swap"; lovelace: bigint; target: Target; slippageBps: number }
  | { kind: "balance" }
  | { kind: "help" };

export type ParseResult = { ok: true; command: Command } | { ok: false; error: string };

export const USAGE = "Use: swap <amount> ADA to MIN [slippage <percent>%] | balance | help";

/** Lovelace from a decimal ADA amount with at most 6 decimals. Rejects zero and malformed text. */
export function parseAdaAmount(text: string): bigint | undefined {
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(text)) return undefined;
  const [whole = "0", fraction = ""] = text.split(".");
  const lovelace = BigInt(whole) * LOVELACE_PER_ADA + BigInt(fraction.padEnd(6, "0"));
  return lovelace > 0n ? lovelace : undefined;
}

/** Basis points from a percentage with at most 2 decimals, e.g. "0.5%" -> 50. */
export function parsePercentBps(text: string): number | undefined {
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?%$/.exec(text);
  if (match === null) return undefined;
  const [, whole = "0", fraction = ""] = match;
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

/** The words of a mention after the leading @handles (the bot and anyone it replies to). */
function commandWords(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < words.length && /^@\w{1,15}$/.test(words[i] ?? "")) i++;
  return words.slice(i);
}

export function parseCommand(text: string): ParseResult {
  const words = commandWords(text);
  const [verb, ...rest] = words.map((w) => w.toLowerCase());
  if (verb === undefined) return { ok: false, error: USAGE };

  if (verb === "help") return rest.length === 0 ? ok({ kind: "help" }) : fail(USAGE);
  if (verb === "balance") return rest.length === 0 ? ok({ kind: "balance" }) : fail(USAGE);
  if (verb !== "swap") return fail(USAGE);

  const [amount, from, prep, to, ...options] = rest;
  if (amount === undefined || from === undefined || prep === undefined || to === undefined) {
    return fail(USAGE);
  }
  const lovelace = parseAdaAmount(amount);
  if (lovelace === undefined) {
    return fail("The amount must be a positive number of ADA with at most 6 decimals");
  }
  if (from !== "ada") return fail("Only ADA can be swapped from the vault");
  if (prep !== "to" && prep !== "for") return fail(USAGE);
  const target = ALLOWED_TARGETS.find((t) => t.toLowerCase() === to);
  if (target === undefined) return fail(`Supported targets: ${ALLOWED_TARGETS.join(", ")}`);

  let slippageBps = DEFAULT_SLIPPAGE_BPS;
  if (options.length > 0) {
    const [keyword, value, ...extra] = options;
    if (keyword !== "slippage" || value === undefined || extra.length > 0) return fail(USAGE);
    const bps = parsePercentBps(value);
    if (bps === undefined) return fail("Slippage is a percentage, e.g. slippage 0.5%");
    slippageBps = bps;
  }
  return ok({ kind: "swap", lovelace, target, slippageBps });
}

function ok(command: Command): ParseResult {
  return { ok: true, command };
}

function fail(error: string): ParseResult {
  return { ok: false, error };
}
