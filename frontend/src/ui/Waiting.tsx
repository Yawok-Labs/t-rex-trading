import { useEffect, useState } from "react";

import { useText } from "../i18n";
import type { TxPhase } from "../lib/wallet";
import { Icon } from "./Icon";

/** Where a run of owner transactions stands: `step` counts from 0 within `steps`. */
export interface Work {
  steps: readonly string[];
  step: number;
  phase: TxPhase;
}

function Elapsed() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  return (
    <span className="elapsed" aria-hidden="true">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

/** Says whether the owner has to sign now or wait for the chain, and how much is left. */
export function Waiting({ work, wallet }: { work: Work; wallet: string }) {
  const t = useText().owner;
  const { steps, step, phase } = work;
  const { title, detail } = t.phases[phase];
  const more = phase === "confirm" && step + 1 < steps.length;
  return (
    <div className={`waiting ${phase}`}>
      {steps.length > 1 && (
        <ol>
          {steps.map((name, i) => (
            <li
              key={name}
              className={i < step ? "past" : undefined}
              aria-current={i === step ? "step" : undefined}
            >
              <i>{i < step ? <Icon name="check" /> : i + 1}</i> {name}
            </li>
          ))}
        </ol>
      )}
      <div className="now">
        {phase === "sign" ? <Icon name="wallet" /> : <i className="spinner" />}
        <p role="status">
          <b>{title(wallet)}</b>
          <span>
            {detail} {more && t.nextSignature}
          </span>
        </p>
        <Elapsed key={`${step}-${phase}`} />
      </div>
    </div>
  );
}
