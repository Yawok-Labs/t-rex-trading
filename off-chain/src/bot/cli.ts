import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";

import { loadStored } from "../vault/session.js";
import {
  type BotConfig,
  loadBotConfig,
  loadXCredentials,
  LOCAL_STATE_PATH,
  X_STATE_PATH,
  X_TOKENS_PATH,
} from "./config.js";
import { PreprodVaultExecutor } from "./executor.js";
import { Pipeline } from "./pipeline.js";
import { ConsoleReplier, LocalSource, pollOnce, type RunSummary } from "./runner.js";
import { BotState } from "./state.js";
import {
  BudgetExceeded,
  RateLimited,
  RequestBudget,
  XClient,
  XMentionSource,
  XReplier,
} from "./x/client.js";
import { XTokenStore } from "./x/tokens.js";

// The T-Rex bot on preprod.
//
//   npx tsx src/bot/cli.ts say <command...>   one local command, reply printed (no X credits)
//   npx tsx src/bot/cli.ts x-check            refresh the X token and check its scopes (free)
//   npx tsx src/bot/cli.ts x-run [polls]      read X mentions, act, reply on X (billed)
//
// Swaps are only quoted unless BOT_LIVE=1. X runs stop after BOT_MAX_X_REQUESTS billable calls.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false, quiet: true });
}

function executor(config: BotConfig): PreprodVaultExecutor {
  console.log(
    config.live ? "mode: LIVE (swaps are signed and sent)" : "mode: dry run (quotes only)",
  );
  return new PreprodVaultExecutor(loadStored(), config.live);
}

function printSummary(summary: RunSummary): void {
  const parts = Object.entries(summary).filter(([, n]) => n > 0);
  console.log(
    parts.length === 0 ? "no new mentions" : parts.map(([k, n]) => `${k}: ${n}`).join(", "),
  );
}

async function say(words: string[]): Promise<void> {
  if (words.length === 0) throw new Error('Use: say <command>, e.g. say "swap 5 ADA to MIN"');
  const config = loadBotConfig(process.env);
  const author = config.allowedAuthors[0] ?? "";
  const state = BotState.load(LOCAL_STATE_PATH);
  const source = new LocalSource(author);
  const pipeline = new Pipeline(state, executor(config), new ConsoleReplier(), {
    allowedAuthors: new Set(config.allowedAuthors),
    maxAgeMs: config.maxAgeMs,
  });
  source.push(words.join(" "));
  printSummary(await pollOnce(source, pipeline, state));
}

function tokenStore(): XTokenStore {
  return new XTokenStore(X_TOKENS_PATH, loadXCredentials(process.env));
}

async function xCheck(): Promise<void> {
  const tokens = tokenStore();
  await tokens.refresh();
  console.log(`X token refreshed; scopes: ${tokens.scopes.join(" ")}`);
  console.log(`rotated tokens saved to ${X_TOKENS_PATH} (private, gitignored)`);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function xRun(args: string[]): Promise<void> {
  const polls = args[0] === undefined ? 1 : Number(args[0]);
  if (!Number.isInteger(polls) || polls < 1 || polls > 30) throw new Error("polls is 1..30");
  const config = loadBotConfig(process.env);
  const state = BotState.load(X_STATE_PATH);
  const budget = new RequestBudget(config.maxXRequests);
  const client = new XClient(tokenStore(), budget);
  const vault = executor(config);

  try {
    // One-time lookups, cached in the state file: user reads are billed.
    let botUserId = state.botUserId;
    if (botUserId === undefined) {
      botUserId = (await client.me()).id;
      state.setBotUserId(botUserId);
    }
    const unresolved = config.allowedAuthors.filter(
      (a) => !/^\d+$/.test(a) && state.userId(a) === undefined,
    );
    if (unresolved.length > 0) state.setUserIds(await client.userIds(unresolved));
    const allowedIds = config.allowedAuthors.map((a) => (/^\d+$/.test(a) ? a : state.userId(a)));
    const missing = config.allowedAuthors.filter((_, i) => allowedIds[i] === undefined);
    if (missing.length > 0) throw new Error(`Unknown X users: ${missing.join(", ")}`);

    const pipeline = new Pipeline(state, vault, new XReplier(client), {
      allowedAuthors: new Set(allowedIds.filter((id): id is string => id !== undefined)),
      botUserId,
      maxAgeMs: config.maxAgeMs,
    });
    const source = new XMentionSource(client, botUserId);
    let stopping = false;
    const stopped = () => stopping;
    process.once("SIGINT", () => {
      stopping = true;
      console.log("stopping after this poll");
    });
    for (let i = 1; i <= polls && !stopped(); i++) {
      console.log(`poll ${i}/${polls}`);
      printSummary(await pollOnce(source, pipeline, state));
      if (i < polls && !stopped()) await sleep(config.pollIntervalMs);
    }
  } catch (err) {
    if (!(err instanceof BudgetExceeded || err instanceof RateLimited)) throw err;
    console.error(`stopped: ${err.message}`);
  } finally {
    console.log(`X requests: ${budget.requests}, estimated cost: $${budget.estimatedUsd}`);
  }
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case "say":
      return say(args);
    case "x-check":
      return xCheck();
    case "x-run":
      return xRun(args);
    default:
      throw new Error("Use: say <command...> | x-check | x-run [polls]");
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
