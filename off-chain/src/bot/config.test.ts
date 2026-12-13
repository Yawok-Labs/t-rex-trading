import { describe, expect, it } from "vitest";

import { loadBotConfig, loadXCredentials } from "./config.js";

describe("loadBotConfig", () => {
  it("normalises authors and applies safe defaults", () => {
    expect(loadBotConfig({ BOT_ALLOWED_AUTHORS: " @Owner , 12345" })).toEqual({
      allowedAuthors: ["owner", "12345"],
      live: false,
      maxAgeMs: 15 * 60_000,
      maxXRequests: 10,
      pollIntervalMs: 120_000,
    });
  });

  it("is live only with BOT_LIVE=1", () => {
    expect(loadBotConfig({ BOT_ALLOWED_AUTHORS: "a", BOT_LIVE: "1" }).live).toBe(true);
    expect(loadBotConfig({ BOT_ALLOWED_AUTHORS: "a", BOT_LIVE: "0" }).live).toBe(false);
    expect(() => loadBotConfig({ BOT_ALLOWED_AUTHORS: "a", BOT_LIVE: "yes" })).toThrow(/BOT_LIVE/);
  });

  it.each([
    [{}, /BOT_ALLOWED_AUTHORS/],
    [{ BOT_ALLOWED_AUTHORS: "bad-name" }, /invalid entry/],
    [{ BOT_ALLOWED_AUTHORS: "a", BOT_MAX_X_REQUESTS: "0" }, /BOT_MAX_X_REQUESTS/],
    [{ BOT_ALLOWED_AUTHORS: "a", BOT_POLL_INTERVAL_S: "1.5" }, /BOT_POLL_INTERVAL_S/],
  ])("rejects %j", (env, error) => {
    expect(() => loadBotConfig(env)).toThrow(error);
  });
});

describe("loadXCredentials", () => {
  it("names the missing keys without printing values", () => {
    expect(() => loadXCredentials({ X_CLIENT_ID: "id", X_ACCESS_TOKEN: "secret-value" })).toThrow(
      "Missing configuration: X_CLIENT_SECRET, X_REFRESH_TOKEN",
    );
  });

  it("reads the OAuth 2.0 credentials", () => {
    expect(
      loadXCredentials({
        X_CLIENT_ID: "a",
        X_CLIENT_SECRET: "b",
        X_ACCESS_TOKEN: "c",
        X_REFRESH_TOKEN: "d",
      }),
    ).toEqual({ clientId: "a", clientSecret: "b", accessToken: "c", refreshToken: "d" });
  });
});
