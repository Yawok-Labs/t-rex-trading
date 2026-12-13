import { useState } from "react";
import { ORDER_OUTPUT_DEPOSIT, parseAda, parseCommand } from "t-rex-repo-off-chain";

import { useText } from "../i18n";
import type { Chain } from "../lib/chain";
import { BOT_USERNAME, OWNER_USERNAME, postUrl, swapCommand, tryUrl } from "../lib/command";
import { errorText } from "../lib/errors";
import { formatAmount, minAmount, readable } from "../lib/format";
import { useQuote } from "../lib/useQuote";
import { Icon } from "./Icon";

const SLIPPAGES = [50, 100, 200, 300];
/** ADA left in the vault by "Max": what its own UTxO needs to exist, with room to spare. */
const VAULT_KEEPS = 5_000_000n;

/** The order the bot's own parser reads in a post, or undefined if it would refuse it. */
function post(lovelace: bigint, bps: number) {
  const command = swapCommand(lovelace, bps);
  const text = `@${BOT_USERNAME} ${command}`;
  return parseCommand(text).ok
    ? { text, url: postUrl(command), practice: tryUrl(command) }
    : undefined;
}

/** Writes the order, quotes it on the live pool and hands it to X. */
export function Ticket(p: {
  chain: Chain | undefined;
  balance: bigint | undefined;
  maxSwap: bigint;
  maxBatcherFee: bigint;
  maxSlippageBps: number;
  ownVault: boolean;
}) {
  const t = useText();
  const [amount, setAmount] = useState("5");
  const [bps, setBps] = useState(Math.min(300, p.maxSlippageBps));
  const [copied, setCopied] = useState<string>();

  let lovelace: bigint | undefined;
  try {
    lovelace = parseAda(amount.trim(), p.maxSwap);
  } catch {
    lovelace = undefined;
  }
  const spare =
    p.balance === undefined ? 0n : p.balance - p.maxBatcherFee - ORDER_OUTPUT_DEPOSIT - VAULT_KEEPS;
  const max = spare < p.maxSwap ? spare : p.maxSwap;
  const short = lovelace !== undefined && p.balance !== undefined && lovelace > spare;
  const quote = useQuote(p.chain, lovelace, bps);
  const price = quote !== undefined && "expected" in quote ? quote : undefined;
  const problem =
    lovelace === undefined
      ? t.ticket.amountError(readable(p.maxSwap, 6))
      : short
        ? t.ticket.tooMuch
        : quote !== undefined && "error" in quote
          ? errorText(quote.error, t)
          : undefined;
  const blank = problem === undefined ? "…" : "–";
  const order = lovelace === undefined || short ? undefined : post(lovelace, bps);

  return (
    <section className="panel ticket" aria-labelledby="ticket-title">
      <h2 id="ticket-title">{t.ticket.title}</h2>
      <div className="leg">
        <label htmlFor="amount">{t.ticket.sell}</label>
        <input
          id="amount"
          inputMode="decimal"
          autoComplete="off"
          value={amount}
          aria-invalid={lovelace === undefined || short}
          aria-describedby="problem"
          onChange={(e) => {
            setAmount(e.target.value);
          }}
        />
        <button
          type="button"
          disabled={max <= 0n}
          onClick={() => {
            setAmount(formatAmount(max, 6));
          }}
        >
          {t.ticket.max}
        </button>
        <b>ADA</b>
      </div>
      <div className="slippage" role="radiogroup" aria-labelledby="slippage">
        <span id="slippage" className="soft">
          {t.ticket.slippage}
        </span>
        <div className="tabs">
          {SLIPPAGES.filter((s) => s <= p.maxSlippageBps).map((s) => (
            <label key={s}>
              <input
                type="radio"
                name="slippage"
                checked={bps === s}
                onChange={() => {
                  setBps(s);
                }}
              />
              <span>{s / 100}%</span>
            </label>
          ))}
        </div>
      </div>
      <dl className="rows">
        <div>
          <dt>{t.ticket.buy}</dt>
          <dd>{price === undefined ? blank : minAmount(price.expected)}</dd>
        </div>
        <div>
          <dt>{t.ticket.least}</dt>
          <dd>{price === undefined ? blank : minAmount(price.minimum)}</dd>
        </div>
        <div>
          <dt>
            {t.ticket.total}{" "}
            <small>
              {t.ticket.back(readable(p.maxBatcherFee, 6), readable(ORDER_OUTPUT_DEPOSIT, 6))}
            </small>
          </dt>
          <dd>
            {lovelace === undefined
              ? "–"
              : `${readable(lovelace + p.maxBatcherFee + ORDER_OUTPUT_DEPOSIT, 6)} ADA`}
          </dd>
        </div>
      </dl>
      <p id="problem" className="line bad" aria-live="polite">
        {problem}
      </p>
      <div className="draft">
        <div>
          <h3>{t.ticket.post}</h3>
          <p>{order?.text ?? t.ticket.noPost}</p>
        </div>
        <button
          type="button"
          className="square"
          disabled={order === undefined}
          onClick={() => {
            if (order === undefined) return;
            void navigator.clipboard.writeText(order.text).then(() => {
              setCopied(order.text);
            });
          }}
        >
          <Icon name={copied !== undefined && copied === order?.text ? "check" : "copy"} />
          <span className="sr">{copied === order?.text ? t.ticket.copied : t.ticket.copy}</span>
        </button>
      </div>
      <p className="only">
        <Icon name="lock" />
        {p.ownVault ? t.ticket.noteOwn : t.ticket.noteDemo(`@${OWNER_USERNAME}`)}
      </p>
      {order === undefined ? (
        <button type="button" className="button" disabled>
          {t.ticket.practice}
        </button>
      ) : (
        <div className="choices">
          <a className="button" href={order.practice}>
            {t.ticket.practice} <Icon name="arrow" />
          </a>
          <a className="ghost" href={order.url} target="_blank" rel="noreferrer">
            {t.ticket.send} <Icon name="open" />
          </a>
        </div>
      )}
    </section>
  );
}
