import { deserializeAddress, type UTxO } from "@meshsdk/core";
import { type SyntheticEvent, useEffect, useState } from "react";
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
import { type ConnectedWallet, connectWallet, type TxPhase, walletChoices } from "../lib/wallet";
import { Icon } from "./Icon";
import { Waiting, type Work } from "./Waiting";

const OPEN_STEPS = ["config", "mint", "deposit"] as const;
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
  | { kind: "working"; work: Work }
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
  const isDemo = stored === DEMO_VAULT;
  const working = progress?.kind === "working";
  const busy = progress?.kind === "busy" || working;
  const isOwner =
    wallet !== undefined &&
    deserializeAddress(wallet.address).pubKeyHash === stored.vault.ownerKeyHash;

  // Leaving halfway would hide how the transaction ends, or lose a new vault's record.
  useEffect(() => {
    if (!working) return undefined;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    addEventListener("beforeunload", warn);
    return () => {
      removeEventListener("beforeunload", warn);
    };
  }, [working]);

  const run = async (start: string | Work, action: () => Promise<Progress>) => {
    setProgress(
      typeof start === "string" ? { kind: "busy", text: start } : { kind: "working", work: start },
    );
    try {
      setProgress(await action());
    } catch (err) {
      setProgress({ kind: "error", text: errorText(err, texts) });
    }
  };

  /** A run of one transaction, and the callback that follows it. */
  const single = (name: string): Work => ({ steps: [name], step: 0, phase: "prepare" });
  const follow = (work: Work) => (phase: TxPhase) => {
    setProgress({ kind: "working", work: { ...work, phase } });
  };

  const connect = (id: string, name: string) =>
    run(t.waiting(name), async () => {
      p.onWallet(await connectWallet(id, name, chain));
      return { kind: "done", text: t.connected(name) };
    });

  const open = (e: SyntheticEvent) => {
    e.preventDefault();
    if (wallet === undefined) return;
    const steps = OPEN_STEPS.map((s) => t.steps[s]);
    const at = (step: number): Work => ({ steps, step, phase: "prepare" });
    void run(at(0), async () => {
      let step = 0;
      const record = await openVault({
        owner: { ...wallet, submit: (parts) => wallet.submit(parts, follow(at(step))) },
        provider: chain.provider,
        blueprint: blueprint(),
        agentKeyHash: DEMO_VAULT.agentKeyHash,
        limits: defaultSwapLimits(wallet.address),
        lovelace: depositAmount(amount),
        onStep: (name) => {
          step = OPEN_STEPS.indexOf(name);
          follow(at(step))("prepare");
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
    const work = single(t.deposit);
    void run(work, async () => {
      const lovelace = depositAmount(amount);
      const { vault, scripts, datum } = await current();
      const tx = await wallet.submit(
        depositParts({ scripts, walletUtxo: vault, datum, lovelace }),
        follow(work),
      );
      p.onChanged();
      return { kind: "done", text: t.deposited(amount.trim()), tx };
    });
  };

  const close = () => {
    if (wallet === undefined) return;
    setClosingVault(undefined);
    const work = single(t.close);
    void run(work, async () => {
      const { vault, scripts, policy } = await current();
      const tx = await wallet.submit(
        closeVaultParts({
          scripts,
          walletUtxo: vault,
          ownerKeyHash: stored.vault.ownerKeyHash,
          spenderScripts: [policy],
        }),
        follow(work),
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

      {!(isOwner && isDemo) && (
        <p className="only">
          <Icon name="lock" /> {t.notTraded}
        </p>
      )}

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

      {progress?.kind === "working" && <Waiting work={progress.work} wallet={wallet?.name ?? ""} />}
      <p className={`progress ${progress?.kind ?? ""}`} aria-live="polite">
        {progress !== undefined && "text" in progress && progress.text}{" "}
        {progress?.kind === "done" && progress.tx !== undefined && (
          <a href={txUrl(progress.tx)} target="_blank" rel="noreferrer">
            {t.seeTx}
          </a>
        )}
      </p>

      <div className="record">
        <p className="line">{isDemo ? t.loadText : t.recordText}</p>
        <div className="row">
          {!isDemo && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                downloadRecord(stored);
              }}
            >
              {t.save}
            </button>
          )}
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
