import { formatAmount } from "./format";

// The post that orders a swap. The bot's own parser must accept it (see command.test.ts).

/** The project's bot account on X. */
export const BOT_USERNAME = "T_ReX_Trading";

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
