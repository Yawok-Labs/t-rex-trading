import type { IFetcher, UTxO } from "@meshsdk/core";

/**
 * Typed readers for the Blockfrost-compatible endpoints the off-chain code
 * queries. `IFetcher.get` returns `any`; these validate the fields we use so a
 * malformed or unexpected response fails loudly instead of flowing on as NaN.
 */

export interface LatestBlock {
  /** Absolute slot of the latest block. */
  slot: number;
  /** POSIX time of the latest block, in seconds. */
  time: number;
}

export interface GenesisInfo {
  /** Slot length in seconds, when the indexer reports it. */
  slotLength?: number;
  /** Epoch length in slots, when the indexer reports it. */
  epochLength?: number;
  /** Network magic, when the indexer reports it. */
  networkMagic?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function positiveNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Parse a `/blocks/latest` response. Throws if `slot` or `time` is missing. */
export function parseLatestBlock(body: unknown): LatestBlock {
  if (!isRecord(body)) throw new Error("Latest block response is not an object");
  const slot = Number(body.slot);
  const time = Number(body.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("Latest block response has no numeric slot and time");
  }
  return { slot, time };
}

/** Parse a `/genesis` response, keeping only the well-formed fields. */
export function parseGenesis(body: unknown): GenesisInfo {
  if (!isRecord(body)) return {};
  const info: GenesisInfo = {};
  const slotLength = positiveNumber(body.slot_length);
  const epochLength = positiveNumber(body.epoch_length);
  if (slotLength !== undefined) info.slotLength = slotLength;
  if (epochLength !== undefined) info.epochLength = epochLength;
  if (typeof body.network_magic === "number" && Number.isSafeInteger(body.network_magic)) {
    info.networkMagic = body.network_magic;
  }
  return info;
}

export async function fetchLatestBlock(fetcher: IFetcher): Promise<LatestBlock> {
  return parseLatestBlock(await fetcher.get("blocks/latest"));
}

export async function fetchGenesis(fetcher: IFetcher): Promise<GenesisInfo> {
  return parseGenesis(await fetcher.get("genesis"));
}

/** The inline datum (CBOR hex) of a UTxO. Throws if it carries none. */
export function requireInlineDatum(utxo: UTxO): string {
  const datum = utxo.output.plutusData;
  if (datum === undefined) {
    throw new Error(`UTxO ${utxo.input.txHash}#${utxo.input.outputIndex} has no inline datum`);
  }
  return datum;
}
