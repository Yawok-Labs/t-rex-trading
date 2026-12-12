import { createHash } from "node:crypto";

import { readJson, writeJsonPrivate } from "../files.js";

// OAuth 2.0 user-context tokens of the bot's X account (confidential client). X issues OAuth 2.0
// only to apps created on or after 2026-12-01.
//
// Access tokens expire after about two hours; refresh tokens are single use: every refresh
// returns a new one and invalidates the old one. The rotated pair is therefore written to a
// private file (0600) before it is used, so a crash never loses the only valid refresh token.
// The tokens in .env.local only seed that file; when they change (a new pair was generated in
// the X console) the file is seeded again.

export const TOKEN_URL = "https://api.x.com/2/oauth2/token";
export const REQUIRED_SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access"];
/** Refresh this long before the access token expires. */
const EXPIRY_MARGIN_MS = 60_000;

export interface XCredentials {
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
}

interface StoredTokens {
  version: 1;
  /** sha256 of the .env.local refresh token this file was seeded from. */
  seed: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch ms; 0 when unknown (a seeded token whose age is unknown). */
  expiresAt: number;
  scopes: string[];
}

export type Fetch = typeof fetch;

export class ScopeError extends Error {}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function missingScopes(granted: readonly string[]): string[] {
  return REQUIRED_SCOPES.filter((s) => !granted.includes(s));
}

function parseTokenResponse(body: unknown): {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: string[];
} {
  if (typeof body !== "object" || body === null) throw new Error("X token response is not JSON");
  const b = body as Record<string, unknown>;
  if (typeof b.access_token !== "string" || typeof b.refresh_token !== "string") {
    throw new Error("X token response has no access_token/refresh_token");
  }
  return {
    accessToken: b.access_token,
    refreshToken: b.refresh_token,
    expiresIn: typeof b.expires_in === "number" ? b.expires_in : 0,
    scopes: typeof b.scope === "string" ? b.scope.split(/\s+/).filter(Boolean) : [],
  };
}

export class XTokenStore {
  private tokens: StoredTokens;
  private refreshing: Promise<void> | undefined;

  constructor(
    private readonly path: string,
    private readonly credentials: XCredentials,
    private readonly fetchFn: Fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {
    const seed = sha256(credentials.refreshToken);
    const stored = readJson(path) as StoredTokens | undefined;
    if (stored?.version === 1 && stored.seed === seed) {
      this.tokens = stored;
    } else {
      this.tokens = {
        version: 1,
        seed,
        accessToken: credentials.accessToken,
        refreshToken: credentials.refreshToken,
        expiresAt: 0,
        scopes: [],
      };
    }
  }

  /** Scopes granted at the last refresh; empty until one happened. */
  get scopes(): readonly string[] {
    return this.tokens.scopes;
  }

  /** A valid access token, refreshing first when it is expired or its age is unknown. */
  async accessToken(): Promise<string> {
    if (this.tokens.expiresAt - EXPIRY_MARGIN_MS <= this.now()) await this.refresh();
    return this.tokens.accessToken;
  }

  /**
   * Exchange the refresh token for a new pair and check the granted scopes. Token requests are
   * not billed as API usage. Concurrent callers share one refresh: a refresh token works once.
   */
  async refresh(): Promise<void> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    const { clientId, clientSecret } = this.credentials;
    const response = await this.fetchFn(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: this.tokens.refreshToken,
        client_id: clientId,
      }).toString(),
    });
    if (!response.ok) {
      // The body may echo request details; only the status is reported.
      throw new Error(
        `X token refresh failed (HTTP ${response.status}). If the refresh token was used ` +
          "elsewhere or revoked, generate a new pair in the X console and update .env.local.",
      );
    }
    const t = parseTokenResponse(await response.json());
    this.tokens = {
      version: 1,
      seed: this.tokens.seed,
      accessToken: t.accessToken,
      refreshToken: t.refreshToken,
      expiresAt: this.now() + t.expiresIn * 1000,
      scopes: t.scopes,
    };
    writeJsonPrivate(this.path, this.tokens);
    const missing = missingScopes(t.scopes);
    if (missing.length > 0) {
      throw new ScopeError(`The X token lacks scopes: ${missing.join(", ")}`);
    }
  }
}
