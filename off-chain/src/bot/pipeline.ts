import { type Command, parseCommand, type Target, USAGE } from "./command.js";
import type { BotState } from "./state.js";

// Turns a mention into at most one vault action and at most one reply.
//
// Safety rules, in order: a mention is handled once (idempotency by post ID, persisted before any
// action, so a crash never repeats a swap); reposts, the bot's own posts, unknown authors and
// stale mentions are ignored without a reply (no spam, no credits spent); the command is parsed
// deterministically; the reply never claims more than what happened on chain.

export interface Mention {
  id: string;
  text: string;
  authorId: string;
  authorUsername?: string;
  createdAt: Date;
  isRepost: boolean;
}

/** Where commands come from: X mentions, or a local source for development and the demo. */
export interface CommandSource {
  readonly name: string;
  fetch(sinceId: string | undefined): Promise<Mention[]>;
}

export interface Replier {
  reply(to: Mention, text: string): Promise<void>;
}

/** `minimumReceive` is the smallest token amount the order accepts, in base units. */
export type SwapReceipt =
  | { kind: "submitted"; txHash: string; minimumReceive: bigint }
  | { kind: "dry-run"; minimumReceive: bigint };

/** The vault actions the bot can take. The agent key signs; swap_policy limits it on chain. */
export interface VaultExecutor {
  balance(): Promise<bigint>;
  swap(lovelace: bigint, target: Target, slippageBps: number): Promise<SwapReceipt>;
}

export interface PipelineConfig {
  /** Lowercased X usernames or numeric user IDs allowed to command the vault. */
  allowedAuthors: ReadonlySet<string>;
  botUserId?: string;
  /** Mentions older than this are ignored: a delayed command may no longer be wanted. */
  maxAgeMs: number;
  now?: () => Date;
}

export type HandleResult = "duplicate" | "ignored" | "rejected" | "done" | "failed";

export function formatAda(lovelace: bigint): string {
  const whole = lovelace / 1_000_000n;
  const fraction = (lovelace % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""} ADA`;
}

export function isAuthorized(m: Mention, allowed: ReadonlySet<string>): boolean {
  if (allowed.has(m.authorId)) return true;
  return m.authorUsername !== undefined && allowed.has(m.authorUsername.toLowerCase());
}

/**
 * The reply never contains a link: X charges far more for a post with a URL. Errors are reduced
 * to their first line so no internal detail is published.
 */
export function failureReply(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const firstLine = message.split("\n")[0] ?? "";
  return `Failed, nothing was sent: ${firstLine}`.slice(0, 240);
}

export class Pipeline {
  constructor(
    private readonly state: BotState,
    private readonly executor: VaultExecutor,
    private readonly replier: Replier,
    private readonly config: PipelineConfig,
  ) {}

  async handle(m: Mention): Promise<HandleResult> {
    if (this.state.handled(m.id) !== undefined) return "duplicate";

    const ignoreReason = this.ignoreReason(m);
    if (ignoreReason !== undefined) {
      this.state.record(m.id, "ignored", { note: ignoreReason });
      return "ignored";
    }

    const parsed = parseCommand(m.text);
    if (!parsed.ok) {
      this.state.record(m.id, "rejected", { note: parsed.error });
      await this.replier.reply(m, parsed.error);
      return "rejected";
    }
    return this.run(m, parsed.command);
  }

  private ignoreReason(m: Mention): string | undefined {
    if (m.isRepost) return "repost";
    if (this.config.botUserId !== undefined && m.authorId === this.config.botUserId) {
      return "own post";
    }
    if (!isAuthorized(m, this.config.allowedAuthors)) return "author not allowed";
    const now = (this.config.now ?? (() => new Date()))();
    if (now.getTime() - m.createdAt.getTime() > this.config.maxAgeMs) return "expired";
    return undefined;
  }

  private async run(m: Mention, command: Command): Promise<HandleResult> {
    switch (command.kind) {
      case "help":
        this.state.record(m.id, "done", { note: "help" });
        await this.replier.reply(m, USAGE);
        return "done";
      case "balance": {
        this.state.record(m.id, "in-progress", { note: "balance" });
        let text: string;
        try {
          text = `Vault balance: ${formatAda(await this.executor.balance())}`;
        } catch (err) {
          this.state.record(m.id, "failed", { note: failureReply(err) });
          await this.replier.reply(m, failureReply(err));
          return "failed";
        }
        this.state.record(m.id, "done", { note: "balance" });
        await this.replier.reply(m, text);
        return "done";
      }
      case "swap": {
        const what = `swap ${formatAda(command.lovelace)} to ${command.target}`;
        // Recorded before the swap: if the process dies mid-way, the mention is never retried.
        this.state.record(m.id, "in-progress", { note: what });
        let receipt: SwapReceipt;
        try {
          receipt = await this.executor.swap(command.lovelace, command.target, command.slippageBps);
        } catch (err) {
          this.state.record(m.id, "failed", { note: `${what}: ${failureReply(err)}` });
          await this.replier.reply(m, failureReply(err));
          return "failed";
        }
        const terms =
          `${formatAda(command.lovelace)} to ${command.target}, ` +
          `min ${receipt.minimumReceive} base units, slippage ${command.slippageBps / 100}%`;
        if (receipt.kind === "dry-run") {
          this.state.record(m.id, "done", { note: `dry run: ${what}` });
          await this.replier.reply(m, `Dry run, nothing was sent: would swap ${terms}.`);
          return "done";
        }
        this.state.record(m.id, "done", { note: what, txHash: receipt.txHash });
        await this.replier.reply(
          m,
          `Order placed on chain: ${terms}. ` +
            `Pending until the Minswap batcher fills it. Tx ${receipt.txHash}`,
        );
        return "done";
      }
    }
  }
}
