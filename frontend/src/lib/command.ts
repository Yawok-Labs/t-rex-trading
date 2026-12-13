import { parseAda, parseCommand } from "t-rex-repo-off-chain";

import { errorText } from "./errors";
import { formatAmount } from "./format";

// The post that orders a swap. The bot's own parser must accept it (see command.test.ts).

/** The project's bot account on X. */
export const BOT_USERNAME = "T_ReX_Trading";

/** The only account the bot obeys today: X bills every post the bot reads and answers. */
export const OWNER_USERNAME = "Anouk_Rimola";

/** A post by the owner that became a filled order on preprod (see the README). */
export const PROOF_URL = `https://x.com/${OWNER_USERNAME}/status/2132023526647632228`;

/** Its replies: the bot only answers, so its posts tab is empty. */
export const BOT_URL = `https://x.com/${BOT_USERNAME}/with_replies`;

export function swapCommand(lovelace: bigint, slippageBps: number): string {
  return `swap ${formatAmount(lovelace, 6)} ADA to MIN slippage ${slippageBps / 100}%`;
}

/** X's own compose window with the text filled in: the user reviews it and posts it. */
export function postUrl(command: string): string {
  const text = `@${BOT_USERNAME} ${command}`;
  return `https://x.com/intent/post?${new URLSearchParams({ text }).toString()}`;
}

const TRY = "#/how/try";

/** The practice box with `command` filled in: the same parser as the bot, nothing is sent. */
export function tryUrl(command?: string): string {
  return command === undefined ? TRY : `${TRY}/${encodeURIComponent(command)}`;
}

/** The command a practice link carries; undefined if `hash` is not a practice link. */
export function commandToTry(hash: string): string | undefined {
  if (hash !== TRY && !hash.startsWith(`${TRY}/`)) return undefined;
  try {
    return decodeURIComponent(hash.slice(TRY.length + 1)).slice(0, 200);
  } catch {
    return ""; // a link cut in the middle of an escape
  }
}

/** Posts to learn from: the first ones work, the rest show what the bot refuses. */
export const EXAMPLES = {
  good: ["swap 5 ADA to MIN", "swap 2.5 ADA to MIN slippage 3%", "balance", "help"],
  bad: ["swap all ADA to MIN", "swap 10 MIN to ADA", "swap 80 ADA to MIN", "buy 10 MIN"],
} as const;

export type Preview =
  /** Not a command: the bot replies with the reason. */
  | { kind: "refused"; reply: string }
  /** A command above the vault's limits: the bot replies with the reason. */
  | { kind: "over"; reply: string }
  | { kind: "help"; reply: string }
  | { kind: "balance" }
  | { kind: "swap"; lovelace: bigint; slippageBps: number };

/** What the bot would do with a post, read by its own parser. Nothing is sent. */
export function preview(
  command: string,
  limits: { maxSwap: bigint; maxSlippageBps: number },
): Preview {
  const parsed = parseCommand(`@${BOT_USERNAME} ${command}`);
  if (!parsed.ok) return { kind: "refused", reply: parsed.error };
  const order = parsed.command;
  if (order.kind === "balance") return { kind: "balance" };
  if (order.kind === "help") {
    // The bot answers `help` and an empty post with the same usage line.
    const usage = parseCommand("");
    return { kind: "help", reply: usage.ok ? "" : usage.error };
  }
  const over = (reason: string): Preview => ({
    kind: "over",
    reply: `Failed, nothing was sent: ${reason}`,
  });
  try {
    parseAda(formatAmount(order.lovelace, 6), limits.maxSwap);
  } catch (err) {
    return over(errorText(err));
  }
  if (order.slippageBps > limits.maxSlippageBps) {
    return over(`Slippage is whole bps in [0, ${limits.maxSlippageBps}]`);
  }
  return { kind: "swap", lovelace: order.lovelace, slippageBps: order.slippageBps };
}

/** The bot's reply to an order it placed, before the transaction's hash. */
export function placedReply(lovelace: bigint, slippageBps: number, minimum: bigint): string {
  return (
    `Order placed on chain: ${formatAmount(lovelace, 6)} ADA to MIN, ` +
    `min ${minimum} base units, slippage ${slippageBps / 100}%. ` +
    "Pending until the Minswap batcher fills it. Tx …"
  );
}
