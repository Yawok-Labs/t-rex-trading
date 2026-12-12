import type { CommandSource, Mention, Replier } from "../pipeline.js";
import type { Fetch, XTokenStore } from "./tokens.js";

// A minimal X API v2 client for the bot: who am I, resolve usernames, read mentions, reply.
//
// X API usage is prepaid (pay per use), so every billable request goes through a budget that
// stops the run when it is exhausted. The cost estimates (USD, December 2026) are for logging
// only; the X console is the source of truth for the balance.

export const API_BASE = "https://api.x.com/2";

/** Estimated USD per item. Posts with a link cost far more, so the bot never sends links. */
export const ESTIMATED_COST = {
  postRead: 0.005,
  userRead: 0.01,
  postCreate: 0.015,
} as const;

/** Smallest page the mentions endpoint accepts. */
export const MENTIONS_PAGE = 5;

export class BudgetExceeded extends Error {}
export class RateLimited extends Error {}

/** Caps the billable requests of one run and keeps a running cost estimate. */
export class RequestBudget {
  private used = 0;
  private cost = 0;

  constructor(readonly maxRequests: number) {}

  take(): void {
    if (this.used >= this.maxRequests) {
      throw new BudgetExceeded(`X request budget of ${this.maxRequests} for this run is used up`);
    }
    this.used++;
  }

  charge(usd: number): void {
    this.cost += usd;
  }

  get requests(): number {
    return this.used;
  }

  get estimatedUsd(): number {
    return Math.round(this.cost * 1000) / 1000;
  }
}

interface RawPost {
  id: string;
  text: string;
  author_id?: string;
  created_at?: string;
  referenced_tweets?: { type: string; id: string }[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function toMention(p: RawPost): Mention | undefined {
  if (p.author_id === undefined || p.created_at === undefined) return undefined;
  return {
    id: p.id,
    text: p.text,
    authorId: p.author_id,
    createdAt: new Date(p.created_at),
    isRepost: (p.referenced_tweets ?? []).some((r) => r.type === "retweeted"),
  };
}

export class XClient {
  constructor(
    private readonly tokens: XTokenStore,
    readonly budget: RequestBudget,
    private readonly fetchFn: Fetch = fetch,
  ) {}

  /** The bot account. One user read. */
  async me(): Promise<{ id: string; username: string }> {
    const body = await this.request("GET", "/users/me", undefined, ESTIMATED_COST.userRead);
    const data = isRecord(body) ? body.data : undefined;
    if (!isRecord(data) || typeof data.id !== "string" || typeof data.username !== "string") {
      throw new Error("Unexpected /users/me response");
    }
    return { id: data.id, username: data.username };
  }

  /** Lowercased username -> user ID. One user read per username. */
  async userIds(usernames: string[]): Promise<Record<string, string>> {
    if (usernames.length === 0) return {};
    const query = new URLSearchParams({ usernames: usernames.join(",") });
    const body = await this.request(
      "GET",
      `/users/by?${query.toString()}`,
      undefined,
      ESTIMATED_COST.userRead * usernames.length,
    );
    const ids: Record<string, string> = {};
    const data = isRecord(body) && Array.isArray(body.data) ? (body.data as unknown[]) : [];
    for (const u of data) {
      if (isRecord(u) && typeof u.id === "string" && typeof u.username === "string") {
        ids[u.username.toLowerCase()] = u.id;
      }
    }
    return ids;
  }

  /**
   * Mentions of `userId` newer than `sinceId`, oldest first. Only the smallest page is asked
   * for: without since_id (the first run) that bounds the cost, and with it new mentions are few.
   * Author IDs come with each post, so no user expansion (billed as user reads) is requested.
   */
  async mentions(userId: string, sinceId: string | undefined): Promise<Mention[]> {
    const query = new URLSearchParams({
      max_results: String(MENTIONS_PAGE),
      "tweet.fields": "created_at,author_id,referenced_tweets",
    });
    if (sinceId !== undefined) query.set("since_id", sinceId);
    const body = await this.request("GET", `/users/${userId}/mentions?${query.toString()}`);
    const posts = isRecord(body) && Array.isArray(body.data) ? (body.data as RawPost[]) : [];
    this.budget.charge(ESTIMATED_COST.postRead * posts.length);
    return posts
      .map(toMention)
      .filter((m): m is Mention => m !== undefined)
      .reverse();
  }

  /** Reply to post `inReplyTo`. One post creation; `text` must not contain a link. */
  async reply(inReplyTo: string, text: string): Promise<string> {
    if (/https?:\/\/|www\./i.test(text)) throw new Error("Replies must not contain links");
    const body = await this.request(
      "POST",
      "/tweets",
      { text, reply: { in_reply_to_tweet_id: inReplyTo } },
      ESTIMATED_COST.postCreate,
    );
    const data = isRecord(body) ? body.data : undefined;
    if (!isRecord(data) || typeof data.id !== "string")
      throw new Error("Unexpected reply response");
    return data.id;
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    json?: unknown,
    estimatedUsd = 0,
  ): Promise<unknown> {
    this.budget.take();
    const send = async () =>
      this.fetchFn(`${API_BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${await this.tokens.accessToken()}`,
          ...(json === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
    let response = await send();
    if (response.status === 401) {
      // The access token was revoked or expired early: refresh once and retry.
      await this.tokens.refresh();
      response = await send();
    }
    if (response.status === 429) {
      throw new RateLimited(`X rate limit reached on ${method} ${path.split("?")[0] ?? ""}`);
    }
    if (!response.ok) {
      throw new Error(
        `X API ${method} ${path.split("?")[0] ?? ""} failed: HTTP ${response.status}`,
      );
    }
    this.budget.charge(estimatedUsd);
    return await response.json();
  }
}

/** X mentions of the bot account as a command source. */
export class XMentionSource implements CommandSource {
  readonly name = "x";

  constructor(
    private readonly client: XClient,
    private readonly botUserId: string,
  ) {}

  fetch(sinceId: string | undefined): Promise<Mention[]> {
    return this.client.mentions(this.botUserId, sinceId);
  }
}

export class XReplier implements Replier {
  constructor(private readonly client: XClient) {}

  async reply(to: Mention, text: string): Promise<void> {
    await this.client.reply(to.id, text);
  }
}
