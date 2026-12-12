import { deserializeAddress, type UTxO } from "@meshsdk/core";
import { type SyntheticEvent, useState } from "react";
import {
  closeVaultParts,
  defaultSwapLimits,
  depositParts,
  fetchVaultState,
  openVault,
  parseAda,
  rebuildDeployment,
  type StoredDeployment,
} from "t-rex-repo-off-chain";

import { useText } from "../i18n";
import type { Chain } from "../lib/chain";
import { AppError, errorText } from "../lib/errors";
import { short, txUrl } from "../lib/format";
import { blueprint, DEMO_VAULT, downloadRecord, parseRecord, saveOwnVault } from "../lib/vaults";
import { type ConnectedWallet, connectWallet, walletChoices } from "../lib/wallet";
import { Icon } from "./Icon";

const MAX_DEPOSIT = 10_000n * 1_000_000n;

function depositAmount(text: string): bigint {
  try {
    return parseAda(text.trim(), MAX_DEPOSIT);
  } catch {
    throw new AppError("depositAmount");
  }
}

type Progress =
  | { kind: "busy"; text: string }
  | { kind: "done"; text: string; tx?: string }
  | { kind: "error"; text: string };

export function Owner(p: {
  chain: Chain;
  stored: StoredDeployment;
  /** Undefined while loading; null when the vault is not on chain. */
  vault: UTxO | null | undefined;
  wallet: ConnectedWallet | undefined;
  hasOwnVault: boolean;
  onWallet: (w: ConnectedWallet | undefined) => void;
  onOwnVault: (s: StoredDeployment) => void;
  onChanged: () => void;
}) {
  const texts = useText();
  const t = texts.owner;
  const { chain, stored, wallet } = p;
  const [progress, setProgress] = useState<Progress>();
  const [amount, setAmount] = useState("50");
  // The vault whose closing awaits confirmation: never carried over to another one.
  const [closingVault, setClosingVault] = useState<string>();
  const closing = closingVault === stored.scripts.walletHash;
  const busy = progress?.kind === "busy";
  const isOwner =
    wallet !== undefined &&
    deserializeAddress(wallet.address).pubKeyHash === stored.vault.ownerKeyHash;

  const run = async (start: string, action: () => Promise<Progress>) => {
    setProgress({ kind: "busy", text: start });
    try {
      setProgress(await action());
    } catch (err) {
      setProgress({ kind: "error", text: errorText(err, texts) });
    }
  };

  const connect = (id: string, name: string) =>
    run(t.waiting(name), async () => {
      p.onWallet(await connectWallet(id, name, chain));
      return { kind: "done", text: t.connected(name) };
    });

  const open = (e: SyntheticEvent) => {
    e.preventDefault();
    if (wallet === undefined) return;
    void run(t.steps.config, async () => {
      const record = await openVault({
        owner: wallet,
        provider: chain.provider,
        blueprint: blueprint(),
        agentKeyHash: DEMO_VAULT.agentKeyHash,
        limits: defaultSwapLimits(wallet.address),
        lovelace: depositAmount(amount),
        onStep: (step) => {
          setProgress({ kind: "busy", text: t.steps[step] });
        },
        save: saveOwnVault,
      });
      p.onOwnVault(record);
      return { kind: "done", text: t.opened, tx: record.txs.deposit };
    });
  };

  /** Read the vault again right before spending it: the agent may have moved it. */
  const current = async () => {
    const { vault } = await fetchVaultState(chain.provider, stored);
    if (vault === undefined) throw new AppError("vaultGone");
    return { vault, ...rebuildDeployment(stored, blueprint()) };
  };

  const deposit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (wallet === undefined) return;
    void run(t.depositing, async () => {
      const lovelace = depositAmount(amount);
      const { vault, scripts, datum } = await current();
      const tx = await wallet.submit(depositParts({ scripts, walletUtxo: vault, datum, lovelace }));
      p.onChanged();
      return { kind: "done", text: t.deposited(amount.trim()), tx };
    });
  };

  const close = () => {
    if (wallet === undefined) return;
    setClosingVault(undefined);
    void run(t.closing, async () => {
      const { vault, scripts, policy } = await current();
      const tx = await wallet.submit(
        closeVaultParts({
          scripts,
          walletUtxo: vault,
          ownerKeyHash: stored.vault.ownerKeyHash,
          spenderScripts: [policy],
        }),
      );
      p.onChanged();
      return { kind: "done", text: t.closedDone, tx };
    });
  };

  const importRecord = (file: File | undefined) => {
    if (file === undefined) return;
    void run(t.checking, async () => {
      const record = parseRecord(await file.text());
      saveOwnVault(record);
      p.onOwnVault(record);
      return { kind: "done", text: t.loaded };
    });
  };

  const { installed, missing } = walletChoices();
  const amountField = (label: string) => (
    <label htmlFor="deposit">
      {label}
      <input
        id="deposit"
        inputMode="decimal"
        value={amount}
        disabled={busy}
        onChange={(e) => {
          setAmount(e.target.value);
        }}
      />
    </label>
  );

  return (
    <section className="panel owner" aria-labelledby="owner-title">
      <h2 id="owner-title">{isOwner ? t.yours : t.open}</h2>

      {wallet === undefined && (
        <>
          <p>{t.intro}</p>
          <div className="row">
            {installed.map((w) => (
              <button
                key={w.id}
                type="button"
                className="button"
                disabled={busy}
                onClick={() => void connect(w.id, w.name)}
              >
                <img src={w.icon} alt="" width={22} height={22} /> {t.connect(w.name)}
              </button>
            ))}
            {missing.map((w) => (
              <a key={w.id} className="ghost" href={w.url} target="_blank" rel="noreferrer">
                {t.install(w.name)} <Icon name="open" />
              </a>
            ))}
          </div>
          {installed.length === 0 && <p className="line">{t.noWallet}</p>}
        </>
      )}

      {wallet !== undefined && !isOwner && !p.hasOwnVault && (
        <form onSubmit={open}>
          <p>{t.three(short(wallet.address, 14, 6))}</p>
          <div className="row">
            {amountField(t.first)}
            <button type="submit" className="button" disabled={busy}>
              {t.openButton}
            </button>
          </div>
        </form>
      )}
      {wallet !== undefined && !isOwner && p.hasOwnVault && <p>{t.notOwner}</p>}

      {isOwner && p.vault !== undefined && p.vault !== null && (
        <>
          <form onSubmit={deposit}>
            <div className="row">
              {amountField(t.depositLabel)}
              <button type="submit" className="button" disabled={busy}>
                {t.deposit}
              </button>
            </div>
          </form>
          <div className="danger">
            <p>{t.closeText}</p>
            {closing ? (
              <div className="row">
                <button type="button" className="stop" disabled={busy} onClick={close}>
                  {t.closeYes}
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setClosingVault(undefined);
                  }}
                >
                  {t.closeNo}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="stop"
                disabled={busy}
                onClick={() => {
                  setClosingVault(stored.scripts.walletHash);
                }}
              >
                {t.close}
              </button>
            )}
          </div>
        </>
      )}

      <p className={`progress ${progress?.kind ?? ""}`} aria-live="polite">
        {progress?.text}{" "}
        {progress?.kind === "done" && progress.tx !== undefined && (
          <a href={txUrl(progress.tx)} target="_blank" rel="noreferrer">
            {t.seeTx}
          </a>
        )}
      </p>

      <div className="record">
        <p className="line">{t.recordText}</p>
        <div className="row">
          <button
            type="button"
            className="ghost"
            onClick={() => {
              downloadRecord(stored);
            }}
          >
            {t.save}
          </button>
          <label className="file" htmlFor="record">
            {t.load}
            <input
              id="record"
              type="file"
              accept="application/json,.json"
              disabled={busy}
              onChange={(e) => {
                importRecord(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>
    </section>
  );
}
