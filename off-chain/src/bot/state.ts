import { readJson, writeJsonPrivate } from "./files.js";

// What the bot remembers between runs: which mentions it already handled (idempotency by post
// ID, also across restarts), the newest mention seen (since_id, so X is never asked twice for
// the same posts), and the X user IDs of the bot and of the allowed authors (looked up once:
// user reads cost credits).

export type Outcome = "in-progress" | "ignored" | "rejected" | "done" | "failed";

export interface HandledMention {
  outcome: Outcome;
  at: string;
  note?: string;
  txHash?: string;
}

export interface BotStateData {
  version: 1;
  sinceId?: string;
  botUserId?: string;
  /** Lowercased username -> X user ID of the allowed authors. */
  userIds?: Record<string, string>;
  handled: Record<string, HandledMention>;
}

/** Oldest handled mentions are forgotten past this; since_id already keeps them out. */
const MAX_HANDLED = 1000;

/** True when post ID `a` is newer than `b`. X post IDs are decimal snowflakes. */
export function newerId(a: string, b: string | undefined): boolean {
  if (b === undefined) return true;
  return a.length !== b.length ? a.length > b.length : a > b;
}

export class BotState {
  private constructor(
    private readonly path: string,
    private data: BotStateData,
  ) {}

  static load(path: string): BotState {
    const raw = readJson(path);
    if (raw === undefined) return new BotState(path, { version: 1, handled: {} });
    if (typeof raw !== "object" || raw === null || (raw as { version?: unknown }).version !== 1) {
      throw new Error(`${path} is not a bot state file`);
    }
    return new BotState(path, raw as BotStateData);
  }

  get sinceId(): string | undefined {
    return this.data.sinceId;
  }

  get botUserId(): string | undefined {
    return this.data.botUserId;
  }

  userId(username: string): string | undefined {
    return this.data.userIds?.[username.toLowerCase()];
  }

  setUserIds(ids: Record<string, string>): void {
    this.data.userIds = { ...this.data.userIds };
    for (const [name, id] of Object.entries(ids)) this.data.userIds[name.toLowerCase()] = id;
    this.save();
  }

  handled(id: string): HandledMention | undefined {
    return this.data.handled[id];
  }

  setBotUserId(id: string): void {
    this.data.botUserId = id;
    this.save();
  }

  advanceSinceId(id: string): void {
    if (newerId(id, this.data.sinceId)) {
      this.data.sinceId = id;
      this.save();
    }
  }

  /** Record what happened to a mention. Saved at once, before anything else is done with it. */
  record(id: string, outcome: Outcome, details: { note?: string; txHash?: string } = {}): void {
    this.data.handled[id] = { outcome, at: new Date().toISOString(), ...details };
    const ids = Object.keys(this.data.handled);
    if (ids.length > MAX_HANDLED) {
      ids.sort((a, b) => (newerId(a, b) ? 1 : -1));
      for (const old of ids.slice(0, ids.length - MAX_HANDLED)) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete this.data.handled[old];
      }
    }
    this.save();
  }

  private save(): void {
    writeJsonPrivate(this.path, this.data);
  }
}
