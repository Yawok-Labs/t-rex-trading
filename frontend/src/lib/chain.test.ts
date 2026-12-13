import { afterEach, describe, expect, it, vi } from "vitest";

import { checkChain, createChain, loadSettings, settingsError, spendersFromTxInfo } from "./chain";

// Every request goes to a fake: no test reaches a provider.

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("settingsError", () => {
  it("lets Koios run without a key, and no other provider", () => {
    expect(settingsError({ kind: "koios", key: "" })).toBeUndefined();
    expect(settingsError({ kind: "blockfrost", key: " " })?.code).toBe("needsKey");
    expect(settingsError({ kind: "demeter", key: "" })?.code).toBe("needsKey");
  });

  it("refuses a Blockfrost key of another network", () => {
    expect(settingsError({ kind: "blockfrost", key: "mainnetAbc123" })?.code).toBe("notPreprod");
    expect(settingsError({ kind: "blockfrost", key: "preprodAbc123" })).toBeUndefined();
  });

  it("refuses a Demeter key that would change the host", () => {
    expect(settingsError({ kind: "demeter", key: "evil.example/" })).toBeDefined();
    expect(settingsError({ kind: "demeter", key: "demeter_key" })).toBeDefined();
    expect(settingsError({ kind: "demeter", key: "dmtr1abc" })).toBeUndefined();
  });
});

describe("loadSettings", () => {
  const storage = (value: string | null) => ({ getItem: () => value });

  it("defaults to keyless Koios", () => {
    expect(loadSettings(storage(null), {})).toEqual({ kind: "koios", key: "" });
    expect(loadSettings(storage("{broken"), { VITE_PROVIDER: "other" })).toEqual({
      kind: "koios",
      key: "",
    });
  });

  it("prefers this tab's choice over the .env preset", () => {
    const env = { VITE_PROVIDER: "blockfrost", VITE_PROVIDER_KEY: "preprodA" };
    expect(loadSettings(storage(null), env)).toEqual({ kind: "blockfrost", key: "preprodA" });
    const saved = { kind: "demeter", key: "k" };
    expect(loadSettings(storage(JSON.stringify(saved)), env)).toEqual(saved);
  });
});

describe("Koios chain", () => {
  it("goes through the app's proxy, keyless, without an Authorization header", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { tx_hash: "old", block_height: 1, block_time: 10 },
            { tx_hash: "new", block_height: 9, block_time: 90 },
          ]),
        ),
      );
    });
    const chain = createChain({ kind: "koios", key: "" });
    expect(await chain.recentTxs("addr", 1)).toEqual([{ hash: "new", time: 90 }]);
    expect(calls[0]?.url).toBe("/koios/api/v1/address_txs");
    expect(new Headers(calls[0]?.init.headers).has("Authorization")).toBe(false);
  });

  it("points Mesh's own requests at the proxy too", () => {
    const { provider } = createChain({ kind: "koios", key: "token" });
    expect(provider).toHaveProperty("_axiosInstance.defaults.baseURL", "/koios/api/v1");
  });

  it("reports a refused request instead of an empty history", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 403 })));
    const chain = createChain({ kind: "koios", key: "bad" });
    await expect(chain.recentTxs("addr", 5)).rejects.toThrow(/HTTP 403/);
  });
});

describe("checkChain", () => {
  it("names the provider that did not answer", async () => {
    const provider = { fetchProtocolParameters: () => Promise.reject(new Error("403")) };
    await expect(
      checkChain({ kind: "blockfrost", provider } as unknown as Parameters<typeof checkChain>[0]),
    ).rejects.toThrow(/Blockfrost did not answer/);
  });
});

describe("spendersFromTxInfo", () => {
  it("matches outputs by hash and index", () => {
    const body = [
      { tx_hash: "s1", inputs: [{ tx_hash: "a", tx_index: 0 }] },
      { tx_hash: "s2", inputs: [{ tx_hash: "a", tx_index: 1 }] },
      { tx_hash: "s3", inputs: null },
    ];
    expect(spendersFromTxInfo(body, new Set(["a#1"]))).toEqual(new Map([["a#1", "s2"]]));
  });
});
