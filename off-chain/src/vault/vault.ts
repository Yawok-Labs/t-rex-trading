import {
  applyParts,
  invokeWithdrawalScript,
  launchParts,
  proposalTiming,
  proposeParts,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  type SettingsParams,
  settingsScript,
  settingsScriptAddress,
  smartWalletScript,
  smartWalletScriptAddress,
  type WalletConfig,
  walletCloseParts,
  walletConfigToData,
  walletDepositParts,
  type WalletDatum,
  walletDatumToData,
  walletMintParts,
  type WalletParams,
  walletSpendRedeemer,
} from "@contracts-library/meshjs";
import type { Asset, Data, PartEntry, PlutusScript, TxInput, UTxO } from "@meshsdk/core";
import {
  deserializeDatum,
  guard,
  output,
  referenceInput,
  resolveScriptHash,
  spend,
  validity,
} from "@meshsdk/core";

// The vault: an IOG contracts-library smart wallet (beta, unaudited) whose
// admin is the owner's key and whose base M-of-N floor is read from a Settings
// instance that lists the agent's key. The owner alone can reconfigure and close
// the vault; the agent can spend only through the wallet's `Spend` path, which
// keeps the wallet UTxO, its NFT and its datum alive and runs every delegated
// spender script. Like ../contract.ts, this module has no Node-only dependencies.

/** Token name of the vault NFT: hex of "VAULT". */
export const VAULT_TOKEN_NAME = "5641554c54";

/** Everything needed to re-derive a vault's scripts. Public chain data only. */
export interface VaultDeployment {
  /** Seed of the Settings instance that holds the vault's `WalletConfig`. */
  configSeed: TxInput;
  /** Seed of the vault NFT. */
  vaultSeed: TxInput;
  /** Owner's payment key hash: vault admin and Settings authority. */
  ownerKeyHash: string;
  /** Minimum ms between proposing a new `WalletConfig` and applying it. */
  applyDelayMs: number;
}

export interface VaultScripts {
  config: PlutusScript;
  configAddress: string;
  configPolicy: string;
  wallet: PlutusScript;
  walletAddress: string;
  walletHash: string;
  /** Unit of the vault NFT. */
  vaultUnit: string;
}

export function configSettingsParams(
  d: Pick<VaultDeployment, "configSeed" | "ownerKeyHash" | "applyDelayMs">,
): SettingsParams {
  const owner = { kind: "key" as const, hash: d.ownerKeyHash };
  return {
    seedUtxo: d.configSeed,
    proposeAuth: owner,
    applyAuth: owner,
    applyDelay: d.applyDelayMs,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  };
}

export function vaultScripts(d: VaultDeployment, networkId: 0 | 1): VaultScripts {
  const config = settingsScript(configSettingsParams(d));
  const configPolicy = resolveScriptHash(config.code, config.version);
  const params: WalletParams = {
    seedUtxo: d.vaultSeed,
    settingsPolicy: configPolicy,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: VAULT_TOKEN_NAME,
    admin: { kind: "key", hash: d.ownerKeyHash },
  };
  const wallet = smartWalletScript(params);
  const walletHash = resolveScriptHash(wallet.code, wallet.version);
  return {
    config,
    configAddress: settingsScriptAddress(config, networkId),
    configPolicy,
    wallet,
    walletAddress: smartWalletScriptAddress(wallet, networkId),
    walletHash,
    vaultUnit: walletHash + VAULT_TOKEN_NAME,
  };
}

/** Parts that launch the Settings instance holding `{ members: agents, threshold }`. */
export function launchConfigParts(p: {
  scripts: VaultScripts;
  seedUtxo: UTxO;
  ownerKeyHash: string;
  config: WalletConfig;
}): PartEntry[] {
  const datum: SettingsDatum = {
    current: walletConfigToData(p.config),
    next: null,
    nextApply: null,
  };
  return launchParts({
    script: p.scripts.config,
    seedUtxo: p.seedUtxo,
    datum,
    applyAuth: { kind: "key", hash: p.ownerKeyHash },
  });
}

/** Parts that mint the vault NFT (the vault starts with the minimum ADA), registering `spenderScripts`. */
export function mintVaultParts(p: {
  scripts: VaultScripts;
  seedUtxo: UTxO;
  ownerKeyHash: string;
  datum: WalletDatum;
  spenderScripts?: PlutusScript[];
  networkId: 0 | 1;
}): PartEntry[] {
  return walletMintParts({
    script: p.scripts.wallet,
    walletTokenName: VAULT_TOKEN_NAME,
    seedUtxo: p.seedUtxo,
    datum: p.datum,
    admin: { kind: "key", hash: p.ownerKeyHash },
    registerScripts: p.spenderScripts ?? [],
    networkId: p.networkId,
  });
}

/** Parts that add `lovelace` to the vault through its `Deposit` path (open: no depositors). */
export function depositParts(p: {
  scripts: VaultScripts;
  walletUtxo: UTxO;
  datum: WalletDatum;
  lovelace: bigint;
}): PartEntry[] {
  return walletDepositParts({
    script: p.scripts.wallet,
    walletUtxo: p.walletUtxo,
    datum: p.datum,
    deposit: [{ unit: "lovelace", quantity: p.lovelace.toString() }],
  });
}

/** One payout of an agent spend: an address, a value and an optional inline datum. */
export interface Payout {
  address: string;
  value: Asset[];
  datum?: Data;
}

/**
 * Parts of an agent spend: the wallet `Spend` path signed by `signers` (the M-of-N floor),
 * every delegated spender invoked as withdraw-0, `payouts` out, and the rest of the wallet
 * value back to the wallet with `datum` as its continuation datum.
 */
export function agentSpendParts(p: {
  scripts: VaultScripts;
  walletUtxo: UTxO;
  configUtxo: UTxO;
  datum: WalletDatum;
  payouts: Payout[];
  signers: string[];
  spenderScripts?: PlutusScript[];
  validFrom?: number;
  validUntil?: number;
}): PartEntry[] {
  const change = subtractAssets(
    p.walletUtxo.output.amount,
    p.payouts.flatMap((x) => x.value),
  );
  const bounded = p.validFrom !== undefined || p.validUntil !== undefined;
  return [
    p.signers.map((keyHash) => guard.pubKey({ keyHash })),
    (p.spenderScripts ?? []).map(invokeWithdrawalScript),
    bounded && validity({ from: p.validFrom, until: p.validUntil }),
    spend.plutus({
      utxo: p.walletUtxo,
      script: p.scripts.wallet,
      redeemer: { data: walletSpendRedeemer() },
    }),
    referenceInput({ utxo: p.configUtxo }),
    p.payouts.map((x, i) =>
      output({
        address: x.address,
        value: x.value,
        ...(x.datum === undefined ? {} : { datum: { type: "inline" as const, data: x.datum } }),
        label: `payout${i}`,
      }),
    ),
    output({
      label: "wallet",
      address: p.walletUtxo.output.address,
      value: change,
      datum: { type: "inline", data: walletDatumToData(p.datum) },
    }),
  ];
}

/** `from` minus `minus`, per unit. Throws if any unit would go negative. */
export function subtractAssets(from: Asset[], minus: Asset[]): Asset[] {
  const totals = new Map<string, bigint>();
  for (const a of from) totals.set(a.unit, (totals.get(a.unit) ?? 0n) + BigInt(a.quantity));
  for (const a of minus) {
    const left = (totals.get(a.unit) ?? 0n) - BigInt(a.quantity);
    if (left < 0n) throw new Error(`Not enough ${a.unit} in the vault`);
    totals.set(a.unit, left);
  }
  return [...totals]
    .filter(([, q]) => q > 0n)
    .map(([unit, q]) => ({ unit, quantity: q.toString() }));
}

/** Parts that close the vault (owner only): burn the NFT and release everything. */
export function closeVaultParts(p: {
  scripts: VaultScripts;
  walletUtxo: UTxO;
  ownerKeyHash: string;
  spenderScripts?: PlutusScript[];
}): PartEntry[] {
  return walletCloseParts({
    script: p.scripts.wallet,
    walletTokenName: VAULT_TOKEN_NAME,
    walletUtxo: p.walletUtxo,
    admin: { kind: "key", hash: p.ownerKeyHash },
    deregisterScripts: p.spenderScripts ?? [],
  });
}

/** Parts that propose a new `WalletConfig` (e.g. dropping the agent), and when it can apply. */
export function proposeConfigParts(p: {
  scripts: VaultScripts;
  configUtxo: UTxO;
  current: SettingsDatum;
  ownerKeyHash: string;
  applyDelayMs: number;
  config: WalletConfig;
  validFrom: number;
  ttlMs: number;
}): { parts: PartEntry[]; applyAfter: number } {
  const timing = { validFrom: p.validFrom, applyDelay: p.applyDelayMs, ttlMs: p.ttlMs };
  const parts = proposeParts({
    ...timing,
    script: p.scripts.config,
    settingsUtxo: p.configUtxo,
    datum: p.current,
    newValue: walletConfigToData(p.config),
    proposeAuth: { kind: "key", hash: p.ownerKeyHash },
  });
  return { parts, applyAfter: proposalTiming(timing).nextApply };
}

/** Parts that apply the pending `WalletConfig`. */
export function applyConfigParts(p: {
  scripts: VaultScripts;
  configUtxo: UTxO;
  current: SettingsDatum;
  ownerKeyHash: string;
  validFrom: number;
}): PartEntry[] {
  return applyParts({
    script: p.scripts.config,
    settingsUtxo: p.configUtxo,
    datum: p.current,
    validFrom: p.validFrom,
    applyAuth: { kind: "key", hash: p.ownerKeyHash },
  });
}

/** The output at `address` carrying `unit`, if any: the vault or its config. */
export function findByToken(utxos: UTxO[], address: string, unit: string): UTxO | undefined {
  return utxos.find(
    (u) =>
      u.output.address === address &&
      u.output.amount.some((a) => a.unit === unit && a.quantity === "1"),
  );
}

interface RawConstr {
  constructor: number | bigint;
  fields: RawData[];
}
type RawData = RawConstr | { bytes: string } | { int: number | bigint } | { list: RawData[] };

function constr(d: RawData | undefined, what: string): RawConstr {
  if (d !== undefined && "fields" in d) return d;
  throw new Error(`Vault config: ${what} is not a constructor`);
}

function walletConfigOf(d: RawData | undefined): WalletConfig {
  const c = constr(d, "WalletConfig");
  const [members, threshold] = c.fields;
  if (members === undefined || !("list" in members)) throw new Error("Vault config: no members");
  if (threshold === undefined || !("int" in threshold))
    throw new Error("Vault config: no threshold");
  return {
    members: members.list.map((m) => {
      if (!("bytes" in m)) throw new Error("Vault config: member is not a key hash");
      return m.bytes;
    }),
    threshold: Number(threshold.int),
  };
}

function option<T>(
  d: RawData | undefined,
  what: string,
  read: (x: RawData | undefined) => T,
): T | null {
  const c = constr(d, what);
  if (Number(c.constructor) === 1) return null;
  return read(c.fields[0]);
}

/** The Settings datum of a vault config UTxO, with `current` and `next` as WalletConfig. */
export function decodeConfigDatum(cborHex: string): {
  datum: SettingsDatum;
  current: WalletConfig;
  next: WalletConfig | null;
} {
  const root = constr(deserializeDatum<RawData>(cborHex), "SettingsDatum");
  const [currentRaw, nextRaw, nextApplyRaw] = root.fields;
  const current = walletConfigOf(currentRaw);
  const next = option(nextRaw, "next", walletConfigOf);
  const nextApply = option(nextApplyRaw, "next_apply", (x) => {
    if (x === undefined || !("int" in x)) throw new Error("Vault config: next_apply is not an Int");
    return Number(x.int);
  });
  return {
    datum: {
      current: walletConfigToData(current),
      next: next === null ? null : walletConfigToData(next),
      nextApply,
    },
    current,
    next,
  };
}
