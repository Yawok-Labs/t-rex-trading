import { BlockfrostProvider, KoiosProvider } from "@meshsdk/core";
import { consumedBy } from "t-rex-repo-off-chain";

import { AppError } from "./errors";

// How the app reaches preprod: a provider and key the user picks. Nothing else is trusted with
// the key. (The ADA/USD chart also asks Coinbase, without it: see market.ts.)

export const PROVIDERS = {
  koios: { label: "Koios", keyRequired: false },
  blockfrost: { label: "Blockfrost", keyRequired: true },
  demeter: { label: "Demeter", keyRequired: true },
} as const;
export type ProviderKind = keyof typeof PROVIDERS;

export interface ProviderSettings {
  kind: ProviderKind;
  key: string;
}

export type ChainProvider = BlockfrostProvider | KoiosProvider;

export interface Chain {
  kind: ProviderKind;
  provider: ChainProvider;
  /** The latest transactions touching `address`, newest first. */
  recentTxs(address: string, count: number): Promise<TxRef[]>;
  /** The latest transactions that moved an asset, newest first. `unit` is policy ID + name. */
  assetTxs(unit: string, count: number): Promise<TxRef[]>;
  /** What each transaction paid out. One the provider does not know is left out. */
  outputs(hashes: string[]): Promise<Map<string, TxOutput[]>>;
  /**
   * The transactions that spent `outputs`, keyed by "txHash#index". An output whose spender is
   * not known (yet) is left out. `receiver` is an address every spender pays.
   */
  spenders(outputs: OutputRef[], receiver: string): Promise<Map<string, string>>;
}

export interface TxRef {
  hash: string;
  /** Block time in Unix seconds. */
  time: number;
}

export interface TxOutput {
  amount: { unit: string; quantity: string }[];
}

export interface OutputRef {
  txHash: string;
  outputIndex: number;
}

export const refKey = (r: OutputRef) => `${r.txHash}#${r.outputIndex}`;

/**
 * Koios preprod, through this app's own server (see `koiosProxy` in vite.config.ts): Koios
 * answers without Access-Control-Allow-Origin, so a browser may not call it directly.
 */
const KOIOS = "/koios/api/v1";
const SETTINGS_KEY = "t-rex.provider";

export function isProviderKind(v: unknown): v is ProviderKind {
  return typeof v === "string" && Object.hasOwn(PROVIDERS, v);
}

/** What is wrong with the settings, or undefined when they can be tried. */
export function settingsError({ kind, key }: ProviderSettings): AppError | undefined {
  const trimmed = key.trim();
  if (trimmed === "") {
    return PROVIDERS[kind].keyRequired
      ? new AppError("needsKey", PROVIDERS[kind].label)
      : undefined;
  }
  if (kind === "blockfrost" && !/^preprod\w+$/.test(trimmed)) {
    return new AppError("notPreprod");
  }
  // Demeter's key becomes part of a hostname.
  if (kind === "demeter" && !/^[a-z0-9-]+$/i.test(trimmed)) return new AppError("notDemeterKey");
  return undefined;
}

/** The saved choice of this tab, else the .env preset, else keyless Koios. */
export function loadSettings(
  storage: Pick<Storage, "getItem"> = sessionStorage,
  env: Record<string, unknown> = import.meta.env,
): ProviderSettings {
  try {
    const saved = JSON.parse(storage.getItem(SETTINGS_KEY) ?? "null") as ProviderSettings | null;
    if (saved !== null && isProviderKind(saved.kind) && typeof saved.key === "string") return saved;
  } catch {
    // unreadable: fall through to the preset
  }
  const kind = env.VITE_PROVIDER;
  const key = typeof env.VITE_PROVIDER_KEY === "string" ? env.VITE_PROVIDER_KEY : "";
  return isProviderKind(kind) ? { kind, key } : { kind: "koios", key: "" };
}

/** Kept for this tab only: the key is gone when it closes. */
export function saveSettings(s: ProviderSettings): void {
  sessionStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

/** The part of Mesh's KoiosProvider (pinned version) that holds its base URL. */
interface KoiosInternals {
  _axiosInstance: { defaults: { baseURL?: string } };
}

export function createChain(settings: ProviderSettings): Chain {
  const error = settingsError(settings);
  if (error !== undefined) throw error;
  const { kind } = settings;
  const key = settings.key.trim();
  if (kind === "koios") {
    // Mesh would send an empty token as "Bearer ", which Koios refuses: give it none instead.
    const provider = key === "" ? new KoiosProvider("preprod") : new KoiosProvider("preprod", key);
    // Its base-URL constructor always sends a token, so point the keyless one at the proxy here.
    (provider as unknown as KoiosInternals)._axiosInstance.defaults.baseURL = KOIOS;
    const ask = koios(key);
    const post: Post = (path, body) => ask(path, { method: "POST", body: JSON.stringify(body) });
    return {
      kind,
      provider,
      recentTxs: (address, count) => koiosTxs(post, address, count),
      assetTxs: async (unit, count) => {
        const query = new URLSearchParams({
          _asset_policy: unit.slice(0, 56),
          _asset_name: unit.slice(56),
          _history: "true",
          order: "block_height.desc",
          limit: String(count),
        });
        const txs = (await ask(`asset_txs?${query.toString()}`)) as KoiosTx[];
        return txs.map((t) => ({ hash: t.tx_hash, time: t.block_time }));
      },
      outputs: async (hashes) => {
        const txs = (await post("tx_info", { _tx_hashes: hashes, _assets: true })) as KoiosInfo[];
        return new Map(txs.map((t) => [t.tx_hash, t.outputs.map(koiosOutput)]));
      },
      spenders: (outputs, receiver) => koiosSpenders(post, outputs, receiver),
    };
  }
  const provider =
    kind === "blockfrost"
      ? new BlockfrostProvider(key)
      : new BlockfrostProvider(`https://${key}.cardano-preprod.blockfrost-m1.demeter.run/api/v0`);
  return {
    kind,
    provider,
    recentTxs: async (address, count) => {
      const path = `addresses/${address}/transactions?order=desc&count=${count}`;
      const txs = (await provider.get(path)) as { tx_hash: string; block_time: number }[];
      return txs.map((t) => ({ hash: t.tx_hash, time: t.block_time }));
    },
    assetTxs: async (unit, count) => {
      const path = `assets/${unit}/transactions?order=desc&count=${count}`;
      const txs = (await provider.get(path)) as { tx_hash: string; block_time: number }[];
      return txs.map((t) => ({ hash: t.tx_hash, time: t.block_time }));
    },
    outputs: (hashes) => blockfrostOutputs(provider, hashes),
    spenders: (outputs) => blockfrostSpenders(provider, outputs),
  };
}

/**
 * Fails unless the provider answers with protocol parameters. Needed up front: Mesh's providers
 * turn a refused request for UTxOs into an empty list, which would read as "no vault".
 */
export async function checkChain(chain: Chain): Promise<void> {
  try {
    await chain.provider.fetchProtocolParameters();
  } catch {
    const { label } = PROVIDERS[chain.kind];
    throw new AppError("noAnswer", label);
  }
}

async function blockfrostSpenders(provider: BlockfrostProvider, outputs: OutputRef[]) {
  const found = new Map<string, string>();
  await Promise.all(
    outputs.map(async (o) => {
      const spender = consumedBy(await provider.get(`txs/${o.txHash}/utxos`), o.outputIndex);
      if (spender !== undefined) found.set(refKey(o), spender);
    }),
  );
  return found;
}

/** One request per transaction, so a few at a time: Blockfrost allows ten per second. */
async function blockfrostOutputs(provider: BlockfrostProvider, hashes: string[]) {
  const found = new Map<string, TxOutput[]>();
  const queue = [...hashes];
  const work = async () => {
    for (let hash = queue.pop(); hash !== undefined; hash = queue.pop()) {
      const { outputs } = (await provider.get(`txs/${hash}/utxos`)) as { outputs: TxOutput[] };
      found.set(hash, outputs);
    }
  };
  await Promise.all(Array.from({ length: 5 }, work));
  return found;
}

interface KoiosTx {
  tx_hash: string;
  block_time: number;
}

interface KoiosInfo {
  tx_hash: string;
  outputs: {
    value: string;
    asset_list?: { policy_id: string; asset_name: string | null; quantity: string }[] | null;
  }[];
}

function koiosOutput(o: KoiosInfo["outputs"][number]): TxOutput {
  const tokens = (o.asset_list ?? []).map((a) => ({
    unit: a.policy_id + (a.asset_name ?? ""),
    quantity: a.quantity,
  }));
  return { amount: [{ unit: "lovelace", quantity: o.value }, ...tokens] };
}

type Post = (path: string, body: unknown) => Promise<unknown>;

// Asked directly, not through Mesh: its provider sends Koios an order parameter it refuses and
// reports the refusal as "no transactions".
function koios(token: string) {
  return async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await fetch(`${KOIOS}/${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token === "" ? {} : { Authorization: `Bearer ${token}` }),
      },
    });
    if (!response.ok) throw new AppError("http", `Koios ${path}, HTTP ${response.status}`);
    return (await response.json()) as unknown;
  };
}

async function koiosTxs(post: Post, address: string, count: number): Promise<TxRef[]> {
  const txs = (await post("address_txs", { _addresses: [address] })) as {
    tx_hash: string;
    block_height: number;
    block_time: number;
  }[];
  return txs
    .sort((a, b) => b.block_height - a.block_height)
    .slice(0, count)
    .map((t) => ({ hash: t.tx_hash, time: t.block_time }));
}

/** Koios does not name an output's spender, so look for it among the receiver's transactions. */
async function koiosSpenders(post: Post, outputs: OutputRef[], receiver: string) {
  const txs = outputs.length === 0 ? [] : await koiosTxs(post, receiver, 50);
  const hashes = txs.map((t) => t.hash);
  if (hashes.length === 0) return new Map<string, string>();
  return spendersFromTxInfo(
    await post("tx_info", { _tx_hashes: hashes, _inputs: true }),
    new Set(outputs.map(refKey)),
  );
}

export function spendersFromTxInfo(body: unknown, wanted: ReadonlySet<string>) {
  const found = new Map<string, string>();
  for (const tx of body as {
    tx_hash: string;
    inputs?: { tx_hash: string; tx_index: number }[] | null;
  }[]) {
    for (const i of tx.inputs ?? []) {
      const key = refKey({ txHash: i.tx_hash, outputIndex: i.tx_index });
      if (wanted.has(key)) found.set(key, tx.tx_hash);
    }
  }
  return found;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until `check` is true, treating errors as "not yet". False when time runs out. */
export async function eventually(
  check: () => Promise<boolean>,
  timeoutMs: number,
  everyMs = 4000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) return true;
    } catch {
      // not indexed yet
    }
    if (Date.now() + everyMs > deadline) return false;
    await wait(everyMs);
  }
}
