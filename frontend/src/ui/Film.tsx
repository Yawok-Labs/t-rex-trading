import { type ReactNode, useEffect, useMemo, useState } from "react";

import logo from "../assets/logo.png";
import rex from "../assets/rex.png";
import { useText } from "../i18n";
import type { Chain } from "../lib/chain";
import { BOT_USERNAME, swapCommand } from "../lib/command";
import { minAmount } from "../lib/format";
import { poolCandles, type PoolPoint } from "../lib/market";
import type { Loaded } from "../lib/useMarket";
import { useQuote } from "../lib/useQuote";
import { Icon } from "./Icon";
import { type Mark, PriceChart } from "./PriceChart";

// The landing page's animation: one order followed from the post on X to the trade on Minswap.
// The order is an example; its price and the chart are the pool's own.

const LOVELACE = 5_000_000n;
const BPS = 300;
const COMMAND = swapCommand(LOVELACE, BPS);
/** The words the bot picks out of the post. */
const KEYWORDS = /(5 ADA|MIN|3%)/;
const TYPE_MS = 50;
/** How long each step stays, once it is complete. */
const HOLD_MS = [900, 2600, 2900, 3200, 5200];
const LAST = HOLD_MS.length - 1;
const DAY = 86_400;

function useFilm() {
  const [still] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [playing, setPlaying] = useState(!still);
  const [step, setStep] = useState(still ? LAST : 0);
  const [typed, setTyped] = useState(still ? COMMAND.length : 0);
  const typing = step === 0 && typed < COMMAND.length;

  useEffect(() => {
    if (!playing) return undefined;
    const timer = setTimeout(
      () => {
        if (typing) {
          setTyped((n) => n + 1);
        } else if (step === LAST) {
          setStep(0);
          setTyped(0);
        } else {
          setStep(step + 1);
        }
      },
      typing ? TYPE_MS : HOLD_MS[step],
    );
    return () => {
      clearTimeout(timer);
    };
  }, [playing, step, typed, typing]);

  return {
    step,
    playing,
    typing,
    text: COMMAND.slice(0, typed),
    toggle: () => {
      setPlaying(!playing);
    },
    show: (next: number) => {
      setStep(next);
      // A step picked by hand is shown complete, unless the film is running.
      setTyped(next === 0 && playing ? 0 : COMMAND.length);
    },
  };
}

/** Something that appears from a step on. Its room is kept, so nothing jumps. */
function From(p: { at: number; step: number; className?: string; children: ReactNode }) {
  return (
    <div className={`from ${p.className ?? ""} ${p.step >= p.at ? "in" : ""}`}>{p.children}</div>
  );
}

export function Film({ chain, pool }: { chain: Chain | undefined; pool: Loaded<PoolPoint[]> }) {
  const t = useText();
  const { step, playing, typing, text, toggle, show } = useFilm();
  const quote = useQuote(chain, LOVELACE, BPS);
  const gets = quote !== undefined && "expected" in quote ? minAmount(quote.expected) : "… MIN";
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const candles = useMemo(
    () => poolCandles(pool.data ?? [], now - 30 * DAY, now, 6 * 3600),
    [pool.data, now],
  );
  const bought = step === LAST;
  const marks = useMemo<Mark[]>(
    () => (bought ? [{ time: now, text: "", color: "#35b98a" }] : []),
    [bought, now],
  );
  const status = [t.landing.waiting, t.landing.reading, t.landing.checking, t.landing.placed][
    Math.min(step, 3)
  ];
  const active = [0, 1, 1, 0, 2][step];
  const column = (i: number) => `col ${active === i ? "active" : ""}`;

  return (
    <section className="film" aria-label={t.landing.film}>
      <div className="steps">
        <ol>
          {t.landing.steps.map((label, i) => (
            <li key={label}>
              <button
                type="button"
                className={i < step ? "done" : ""}
                aria-current={i === step ? "step" : undefined}
                onClick={() => {
                  show(i);
                }}
              >
                <i>{i + 1}</i> {label}
              </button>
            </li>
          ))}
        </ol>
        <button type="button" className="square" onClick={toggle}>
          <Icon name={playing ? "pause" : "play"} />
          <span className="sr">{playing ? t.landing.pause : t.landing.play}</span>
        </button>
      </div>

      <p className="step-name" aria-hidden="true">
        {t.landing.steps[step]}
      </p>
      <div className="screens">
        <div className={`x ${column(0)}`}>
          <h3>
            <Icon name="x" /> X
          </h3>
          <article className="tweet">
            <span className="face">{t.landing.you.slice(0, 1)}</span>
            <div>
              <p className="who">
                <b>{t.landing.you}</b> <span>· {t.landing.now}</span>
              </p>
              <p className="words">
                <span className="handle">@{BOT_USERNAME}</span>{" "}
                {text.split(KEYWORDS).map((part, i) =>
                  i % 2 === 1 ? (
                    <mark key={i} className={step >= 1 ? "read" : ""}>
                      {part}
                    </mark>
                  ) : (
                    part
                  ),
                )}
                {typing && <i className="caret" />}
              </p>
            </div>
          </article>
          <From at={3} step={step}>
            <article className="tweet reply">
              <img className="face" src={logo} alt="" width={192} height={192} />
              <div>
                <p className="who">
                  <b>T-ReX Trading</b> <span>@{BOT_USERNAME}</span>
                </p>
                <p className="words" lang="en">
                  {t.landing.reply("5 ADA", "3%")}
                </p>
              </div>
            </article>
          </From>
        </div>

        <div className={`bot ${column(1)}`}>
          <h3>
            <img src={rex} alt="" width={96} height={108} /> T-ReX
            <span className="status">{status}</span>
          </h3>
          <From at={1} step={step}>
            <dl className="order">
              <div>
                <dt>{t.landing.sell}</dt>
                <dd>5 ADA</dd>
              </div>
              <div>
                <dt>{t.landing.buy}</dt>
                <dd>MIN</dd>
              </div>
              <div>
                <dt>{t.landing.slippage}</dt>
                <dd>3%</dd>
              </div>
            </dl>
          </From>
          <From at={2} step={step} className="checks">
            <h4>
              <Icon name="shield" /> {t.landing.vault}
            </h4>
            <ul>
              {t.landing.checks.map((c) => (
                <li key={c}>
                  <Icon name="check" /> {c}
                </li>
              ))}
            </ul>
          </From>
        </div>

        <div className={`trade ${column(2)}`}>
          <h3>
            {t.landing.market}
            <b>{candles.at(-1)?.close.toFixed(6) ?? "–"} ADA</b>
          </h3>
          {candles.length > 0 ? (
            <PriceChart
              candles={candles}
              line
              decimals={5}
              still
              marks={marks}
              label={t.chart.summary(
                "MIN/ADA",
                (candles[0]?.open ?? 0).toFixed(6),
                (candles.at(-1)?.close ?? 0).toFixed(6),
              )}
            />
          ) : (
            <p className="chart empty">{pool.failed === true ? t.chart.failed : t.chart.loading}</p>
          )}
          <From at={4} step={step} className="fill">
            <p>
              <span className="state filled">
                <Icon name="check" /> {t.landing.filled}
              </span>
              <b>5 ADA → {gets}</b>
            </p>
            <p className="soft">{t.landing.toYou}</p>
          </From>
        </div>
      </div>
    </section>
  );
}
