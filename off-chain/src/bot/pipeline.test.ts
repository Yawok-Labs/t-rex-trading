import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { failureReply, formatAda, type Mention, Pipeline, type VaultExecutor } from "./pipeline.js";
import { ConsoleReplier, LocalSource, pollOnce } from "./runner.js";
import { BotState, newerId } from "./state.js";

const NOW = new Date("2026-12-11T12:00:00Z");
const TX = "ab".repeat(32);

function mention(over: Partial<Mention> = {}): Mention {
  return {
    id: "1000",
    text: "@t_rex_trading swap 10 ADA to MIN",
    authorId: "42",
    createdAt: new Date(NOW.getTime() - 60_000),
    isRepost: false,
    ...over,
  };
}

function setup(executor: Partial<VaultExecutor> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-"));
  const path = join(dir, "state.json");
  const state = BotState.load(path);
  const swap = vi.fn<VaultExecutor["swap"]>(
    executor.swap ??
      (() => Promise.resolve({ kind: "submitted" as const, txHash: TX, minimumReceive: 777n })),
  );
  const vault: VaultExecutor = {
    balance: executor.balance ?? (() => Promise.resolve(123_500_000n)),
    swap,
  };
  const replier = new ConsoleReplier(() => undefined);
  const pipeline = new Pipeline(state, vault, replier, {
    allowedAuthors: new Set(["42", "owner"]),
    botUserId: "7",
    maxAgeMs: 15 * 60_000,
    now: () => NOW,
  });
  return { path, state, vault, swap, replier, pipeline };
}

describe("Pipeline", () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it("swaps for an allowed author and replies with the tx hash, without links", async () => {
    expect(await s.pipeline.handle(mention())).toBe("done");
    expect(s.swap).toHaveBeenCalledWith(10_000_000n, "MIN", 100);
    const [reply] = s.replier.replies;
    expect(reply?.text).toContain(TX);
    expect(reply?.text).toContain("Pending until the Minswap batcher");
    expect(reply?.text).not.toMatch(/https?:|www\./);
    expect(reply?.text.length).toBeLessThanOrEqual(280);
    expect(s.state.handled("1000")).toMatchObject({ outcome: "done", txHash: TX });
  });

  it("handles a mention once, also after a restart", async () => {
    await s.pipeline.handle(mention());
    expect(await s.pipeline.handle(mention())).toBe("duplicate");
    const restarted = new Pipeline(BotState.load(s.path), s.vault, s.replier, {
      allowedAuthors: new Set(["42"]),
      maxAgeMs: 15 * 60_000,
      now: () => NOW,
    });
    expect(await restarted.handle(mention())).toBe("duplicate");
    expect(s.swap).toHaveBeenCalledTimes(1);
    expect(s.replier.replies).toHaveLength(1);
  });

  it("never retries a swap that was in progress when the process died", async () => {
    const dying = setup({ swap: () => new Promise(() => undefined) });
    void dying.pipeline.handle(mention());
    await Promise.resolve();
    expect(BotState.load(dying.path).handled("1000")?.outcome).toBe("in-progress");
    const restarted = setup();
    const again = new Pipeline(BotState.load(dying.path), restarted.vault, restarted.replier, {
      allowedAuthors: new Set(["42"]),
      maxAgeMs: 15 * 60_000,
      now: () => NOW,
    });
    expect(await again.handle(mention())).toBe("duplicate");
    expect(restarted.swap).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown author", mention({ authorId: "666" }), "author not allowed"],
    ["a repost", mention({ isRepost: true }), "repost"],
    ["the bot's own post", mention({ authorId: "7" }), "own post"],
    ["a stale mention", mention({ createdAt: new Date(NOW.getTime() - 16 * 60_000) }), "expired"],
  ])("ignores %s silently", async (_, m, note) => {
    expect(await s.pipeline.handle(m)).toBe("ignored");
    expect(s.swap).not.toHaveBeenCalled();
    expect(s.replier.replies).toHaveLength(0);
    expect(s.state.handled(m.id)).toMatchObject({ outcome: "ignored", note });
  });

  it("matches allowed usernames case-insensitively", async () => {
    const m = mention({ authorId: "99", authorUsername: "Owner" });
    expect(await s.pipeline.handle(m)).toBe("done");
  });

  it("rejects a malformed command with a reply and no swap", async () => {
    expect(await s.pipeline.handle(mention({ text: "@t_rex_trading swap all ADA to MIN" }))).toBe(
      "rejected",
    );
    expect(s.swap).not.toHaveBeenCalled();
    expect(s.replier.replies[0]?.text).toMatch(/^The amount must be/);
  });

  it("reports a failed swap without claiming success", async () => {
    const f = setup({ swap: () => Promise.reject(new Error("vault empty\nstack details")) });
    expect(await f.pipeline.handle(mention())).toBe("failed");
    expect(f.replier.replies[0]?.text).toBe("Failed, nothing was sent: vault empty");
    expect(f.state.handled("1000")?.outcome).toBe("failed");
  });

  it("replies to a dry run without claiming an order", async () => {
    const d = setup({
      swap: () => Promise.resolve({ kind: "dry-run" as const, minimumReceive: 5n }),
    });
    expect(await d.pipeline.handle(mention())).toBe("done");
    expect(d.replier.replies[0]?.text).toMatch(/^Dry run, nothing was sent/);
    expect(d.replier.replies[0]?.text).not.toContain("Order placed");
  });

  it("answers balance and help", async () => {
    await s.pipeline.handle(mention({ id: "1", text: "@bot balance" }));
    await s.pipeline.handle(mention({ id: "2", text: "@bot help" }));
    expect(s.replier.replies.map((r) => r.text)).toEqual([
      "Vault balance: 123.5 ADA",
      expect.stringMatching(/^Use:/) as unknown as string,
    ]);
  });

  it("keeps the state file private", async () => {
    await s.pipeline.handle(mention());
    expect(statSync(s.path).mode & 0o777).toBe(0o600);
  });
});

describe("pollOnce with the local source", () => {
  it("handles queued commands oldest first and advances since_id", async () => {
    const s = setup();
    const source = new LocalSource("owner");
    const a = source.push("@bot balance", NOW);
    const b = source.push("@bot swap 1 ADA to MIN", NOW);
    expect(newerId(b.id, a.id)).toBe(true);
    expect(await pollOnce(source, s.pipeline, s.state)).toMatchObject({ done: 2 });
    expect(s.state.sinceId).toBe(b.id);
    expect(await pollOnce(source, s.pipeline, s.state)).toMatchObject({ done: 0 });
  });
});

describe("helpers", () => {
  it("formats ADA without trailing zeros", () => {
    expect(formatAda(10_000_000n)).toBe("10 ADA");
    expect(formatAda(2_500_000n)).toBe("2.5 ADA");
    expect(formatAda(1n)).toBe("0.000001 ADA");
  });

  it("compares snowflake IDs numerically", () => {
    expect(newerId("1000", "999")).toBe(true);
    expect(newerId("999", "1000")).toBe(false);
    expect(newerId("5", undefined)).toBe(true);
  });

  it("caps failure replies", () => {
    expect(failureReply(new Error("x".repeat(500))).length).toBeLessThanOrEqual(240);
  });
});
