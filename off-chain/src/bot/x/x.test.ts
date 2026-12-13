import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BudgetExceeded, MENTIONS_PAGE, RateLimited, RequestBudget, XClient } from "./client.js";
import { REQUIRED_SCOPES, ScopeError, TOKEN_URL, XTokenStore } from "./tokens.js";

// Every test runs against a fake fetch: no request ever reaches X.

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(handler: (url: string, init: RequestInit, n: number) => Response) {
  const calls: Call[] = [];
  const fn = (input: string | URL | Request, init: RequestInit = {}) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, init });
    return Promise.resolve(handler(url, init, calls.length));
  };
  const typed: typeof fetch = fn;
  return { fn: typed, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const CREDS = {
  clientId: "cid",
  clientSecret: "secret",
  accessToken: "seed-access",
  refreshToken: "seed-refresh",
};
const SCOPES = REQUIRED_SCOPES.join(" ");

let rotation = 0;
const tokenResponse = (scope = SCOPES) => {
  rotation++;
  return json({
    token_type: "bearer",
    expires_in: 7200,
    access_token: `access-${rotation}`,
    refresh_token: `refresh-${rotation}`,
    scope,
  });
};

const tmpPath = () => join(mkdtempSync(join(tmpdir(), "xtok-")), "x-tokens.json");

function bodyOf(call: Call | undefined): URLSearchParams {
  return new URLSearchParams(typeof call?.init.body === "string" ? call.init.body : "");
}

describe("XTokenStore", () => {
  it("refreshes a seeded token first, with basic auth, and saves the rotated pair privately", async () => {
    const path = tmpPath();
    const f = fakeFetch(() => tokenResponse());
    const store = new XTokenStore(path, CREDS, f.fn, () => 0);
    const token = await store.accessToken();
    expect(token).toMatch(/^access-/);
    expect(f.calls[0]?.url).toBe(TOKEN_URL);
    const headers = new Headers(f.calls[0]?.init.headers);
    expect(headers.get("Authorization")).toBe(
      `Basic ${Buffer.from("cid:secret").toString("base64")}`,
    );
    expect(bodyOf(f.calls[0]).get("refresh_token")).toBe("seed-refresh");
    expect(bodyOf(f.calls[0]).get("grant_type")).toBe("refresh_token");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(path, "utf-8")) as { refreshToken: string };
    expect(saved.refreshToken).toBe(`refresh-${rotation}`);
    expect(JSON.stringify(saved)).not.toContain("seed-refresh");
  });

  it("uses the rotated refresh token after a restart, and reuses a valid access token", async () => {
    const path = tmpPath();
    let clock = 0;
    const f = fakeFetch(() => tokenResponse());
    await new XTokenStore(path, CREDS, f.fn, () => clock).accessToken();
    const rotated = `refresh-${rotation}`;

    const restarted = new XTokenStore(path, CREDS, f.fn, () => clock);
    await restarted.accessToken();
    expect(f.calls).toHaveLength(1);

    clock = 7200 * 1000; // expired
    await restarted.accessToken();
    expect(f.calls).toHaveLength(2);
    expect(bodyOf(f.calls[1]).get("refresh_token")).toBe(rotated);
  });

  it("reseeds when .env.local holds a newly generated pair", async () => {
    const path = tmpPath();
    const f = fakeFetch(() => tokenResponse());
    await new XTokenStore(path, CREDS, f.fn, () => 0).accessToken();
    await new XTokenStore(
      path,
      { ...CREDS, refreshToken: "new-seed" },
      f.fn,
      () => 0,
    ).accessToken();
    expect(bodyOf(f.calls[1]).get("refresh_token")).toBe("new-seed");
  });

  it("shares one refresh between concurrent callers: a refresh token works once", async () => {
    const f = fakeFetch(() => tokenResponse());
    const store = new XTokenStore(tmpPath(), CREDS, f.fn, () => 0);
    await Promise.all([store.accessToken(), store.accessToken(), store.refresh()]);
    expect(f.calls).toHaveLength(1);
  });

  it("fails when a required scope is missing, after saving the rotated pair", async () => {
    const path = tmpPath();
    const f = fakeFetch(() => tokenResponse("tweet.read users.read"));
    const store = new XTokenStore(path, CREDS, f.fn, () => 0);
    await expect(store.refresh()).rejects.toThrow(ScopeError);
    await expect(store.refresh()).rejects.toThrow(/tweet.write, offline.access/);
    expect(JSON.parse(readFileSync(path, "utf-8"))).toMatchObject({
      refreshToken: `refresh-${rotation}`,
    });
  });

  it("reports a refused refresh by status only", async () => {
    const f = fakeFetch(() => json({ error: "invalid_request", echo: "seed-refresh" }, 400));
    const store = new XTokenStore(tmpPath(), CREDS, f.fn, () => 0);
    const err = await store.refresh().then(
      () => new Error("expected a failure"),
      (e: unknown) => e as Error,
    );
    expect(err.message).toContain("HTTP 400");
    expect(err.message).not.toContain("seed-refresh");
  });
});

function client(
  handler: (url: string, init: RequestInit, n: number) => Response,
  maxRequests = 10,
) {
  const tokenFetch = fakeFetch(() => tokenResponse());
  const tokens = new XTokenStore(tmpPath(), CREDS, tokenFetch.fn, () => 0);
  const api = fakeFetch(handler);
  const budget = new RequestBudget(maxRequests);
  return { x: new XClient(tokens, budget, api.fn), api, budget, tokenFetch };
}

describe("XClient", () => {
  it("reads mentions since since_id, oldest first, smallest page, no user expansion", async () => {
    const { x, api, budget } = client(() =>
      json({
        data: [
          { id: "12", text: "@bot help", author_id: "42", created_at: "2026-12-11T12:00:00.000Z" },
          {
            id: "11",
            text: "RT @bot swap",
            author_id: "43",
            created_at: "2026-12-11T11:59:00.000Z",
            referenced_tweets: [{ type: "retweeted", id: "5" }],
          },
        ],
        meta: { result_count: 2, newest_id: "12" },
      }),
    );
    const mentions = await x.mentions("7", "10");
    expect(mentions.map((m) => [m.id, m.isRepost])).toEqual([
      ["11", true],
      ["12", false],
    ]);
    const url = new URL(api.calls[0]?.url ?? "");
    expect(url.pathname).toBe("/2/users/7/mentions");
    expect(url.searchParams.get("since_id")).toBe("10");
    expect(url.searchParams.get("max_results")).toBe(String(MENTIONS_PAGE));
    expect(url.searchParams.has("expansions")).toBe(false);
    expect(new Headers(api.calls[0]?.init.headers).get("Authorization")).toMatch(/^Bearer access-/);
    expect(budget.requests).toBe(1);
    expect(budget.estimatedUsd).toBe(0.01);
  });

  it("handles an empty mentions page", async () => {
    const { x } = client(() => json({ meta: { result_count: 0 } }));
    expect(await x.mentions("7", undefined)).toEqual([]);
  });

  it("posts a reply to the mention", async () => {
    const { x, api } = client(() => json({ data: { id: "99", text: "ok" } }, 201));
    expect(await x.reply("12", "Vault balance: 1 ADA")).toBe("99");
    expect(api.calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(api.calls[0]?.init.body as string)).toEqual({
      text: "Vault balance: 1 ADA",
      reply: { in_reply_to_tweet_id: "12" },
    });
  });

  it("refuses to post a link (billed far higher), before any request", async () => {
    const { x, api } = client(() => json({}));
    await expect(x.reply("12", "see https://example.com")).rejects.toThrow(/links/);
    expect(api.calls).toHaveLength(0);
  });

  it("stops at the request budget before calling X", async () => {
    const { x, api } = client(() => json({ data: [] }), 2);
    await x.mentions("7", undefined);
    await x.mentions("7", undefined);
    await expect(x.mentions("7", undefined)).rejects.toThrow(BudgetExceeded);
    expect(api.calls).toHaveLength(2);
  });

  it("refreshes once on 401 and retries", async () => {
    const { x, api, tokenFetch } = client((_, __, n) =>
      n === 1 ? json({}, 401) : json({ data: [] }),
    );
    await x.mentions("7", undefined);
    expect(api.calls).toHaveLength(2);
    expect(tokenFetch.calls).toHaveLength(2);
  });

  it("stops on a rate limit", async () => {
    const { x } = client(() => json({}, 429));
    await expect(x.mentions("7", undefined)).rejects.toThrow(RateLimited);
  });

  it("resolves usernames to IDs and reads its own account", async () => {
    const { x, api } = client((url) =>
      url.includes("/users/me")
        ? json({ data: { id: "7", username: "t_rex_trading" } })
        : json({ data: [{ id: "42", username: "Owner" }] }),
    );
    expect(await x.me()).toEqual({ id: "7", username: "t_rex_trading" });
    expect(await x.userIds(["owner"])).toEqual({ owner: "42" });
    expect(new URL(api.calls[1]?.url ?? "").searchParams.get("usernames")).toBe("owner");
  });
});
