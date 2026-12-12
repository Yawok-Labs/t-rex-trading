import type { XCredentials } from "./x/tokens.js";

// Bot configuration from the environment (off-chain/.env.local). Pure: takes the env object, so
// it is tested without touching process.env.

export const STATE_DIR = ".bot";
export const X_STATE_PATH = `${STATE_DIR}/x-state.json`;
export const LOCAL_STATE_PATH = `${STATE_DIR}/local-state.json`;
export const X_TOKENS_PATH = `${STATE_DIR}/x-tokens.json`;

export interface BotConfig {
  /** Lowercased usernames (without @) and numeric X user IDs allowed to command the vault. */
  allowedAuthors: string[];
  /** Sign and submit swaps. Off by default: swaps are only quoted. */
  live: boolean;
  maxAgeMs: number;
  /** Billable X requests allowed in one run. */
  maxXRequests: number;
  pollIntervalMs: number;
}

type Env = Record<string, string | undefined>;

function positiveInt(env: Env, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${key} must be a positive integer`);
  return n;
}

export function loadBotConfig(env: Env): BotConfig {
  const allowedAuthors = (env.BOT_ALLOWED_AUTHORS ?? "")
    .split(",")
    .map((a) => a.trim().replace(/^@/, "").toLowerCase())
    .filter(Boolean);
  if (allowedAuthors.length === 0) {
    throw new Error("Set BOT_ALLOWED_AUTHORS: the X usernames allowed to command the vault");
  }
  for (const a of allowedAuthors) {
    if (!/^\w{1,15}$/.test(a) && !/^\d{1,20}$/.test(a)) {
      throw new Error(`BOT_ALLOWED_AUTHORS has an invalid entry: ${a}`);
    }
  }
  const live = env.BOT_LIVE?.trim() ?? "";
  if (live !== "" && live !== "0" && live !== "1") throw new Error("BOT_LIVE must be 0 or 1");
  return {
    allowedAuthors,
    live: live === "1",
    maxAgeMs: positiveInt(env, "BOT_MAX_AGE_MIN", 15) * 60_000,
    maxXRequests: positiveInt(env, "BOT_MAX_X_REQUESTS", 10),
    pollIntervalMs: positiveInt(env, "BOT_POLL_INTERVAL_S", 120) * 1000,
  };
}

export function loadXCredentials(env: Env): XCredentials {
  const keys = ["X_CLIENT_ID", "X_CLIENT_SECRET", "X_ACCESS_TOKEN", "X_REFRESH_TOKEN"] as const;
  const missing = keys.filter((k) => (env[k] ?? "").trim() === "");
  if (missing.length > 0) throw new Error(`Missing configuration: ${missing.join(", ")}`);
  const get = (k: (typeof keys)[number]) => (env[k] ?? "").trim();
  return {
    clientId: get("X_CLIENT_ID"),
    clientSecret: get("X_CLIENT_SECRET"),
    accessToken: get("X_ACCESS_TOKEN"),
    refreshToken: get("X_REFRESH_TOKEN"),
  };
}
