import type { CommandSource, HandleResult, Mention, Pipeline, Replier } from "./pipeline.js";
import type { BotState } from "./state.js";

export type RunSummary = Record<HandleResult, number>;

/**
 * Fetch the new mentions once and handle them oldest first. since_id advances after each
 * mention is handled, so a stop half-way resumes at the first unhandled one.
 */
export async function pollOnce(
  source: CommandSource,
  pipeline: Pipeline,
  state: BotState,
): Promise<RunSummary> {
  const summary: RunSummary = { duplicate: 0, ignored: 0, rejected: 0, done: 0, failed: 0 };
  const mentions = await source.fetch(state.sinceId);
  for (const m of mentions) {
    summary[await pipeline.handle(m)]++;
    state.advanceSinceId(m.id);
  }
  return summary;
}

/** Commands typed locally (CLI, demo form): same pipeline as X, no X credits spent. */
export class LocalSource implements CommandSource {
  readonly name = "local";
  private queue: Mention[] = [];
  private lastId = 0n;

  constructor(private readonly author: string) {}

  /** Queue `text` as a mention by the configured author. IDs grow like X's snowflakes. */
  push(text: string, now = new Date()): Mention {
    const candidate = BigInt(now.getTime()) * 1000n;
    this.lastId = candidate > this.lastId ? candidate : this.lastId + 1n;
    const mention: Mention = {
      id: this.lastId.toString(),
      text,
      authorId: this.author,
      authorUsername: this.author,
      createdAt: now,
      isRepost: false,
    };
    this.queue.push(mention);
    return mention;
  }

  fetch(): Promise<Mention[]> {
    const out = this.queue;
    this.queue = [];
    return Promise.resolve(out);
  }
}

/** Prints replies instead of posting them. */
export class ConsoleReplier implements Replier {
  readonly replies: { to: string; text: string }[] = [];

  constructor(private readonly log: (line: string) => void = console.log) {}

  reply(to: Mention, text: string): Promise<void> {
    this.replies.push({ to: to.id, text });
    this.log(`reply to ${to.id}: ${text}`);
    return Promise.resolve();
  }
}
