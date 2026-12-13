import { useEffect, useState } from "react";
import { lovelaceOf } from "t-rex-repo-off-chain";

import logo from "../assets/logo.png";
import { useText } from "../i18n";
import type { Chain } from "../lib/chain";
import {
  BOT_URL,
  BOT_USERNAME,
  commandToTry,
  EXAMPLES,
  placedReply,
  preview,
} from "../lib/command";
import { errorText } from "../lib/errors";
import { formatAmount, minAmount } from "../lib/format";
import { useQuote } from "../lib/useQuote";
import type { VaultData } from "../lib/useVault";
import { DEMO_VAULT } from "../lib/vaults";
import { Icon } from "./Icon";

// Below the map: the bot's commands, a place to try them, and common questions.

const AUTHOR = {
  name: "Anouk Rímola",
  links: [
    ["GitHub", "https://github.com/AnoukRImola"],
    ["X", "https://x.com/Anouk_Rimola"],
    ["LinkedIn", "https://www.linkedin.com/in/anouk-r%C3%ADmola-b9915a223"],
  ],
} as const;

const LIMITS = {
  maxSwap: BigInt(DEMO_VAULT.limits.maxSwap),
  maxSlippageBps: DEMO_VAULT.limits.maxSlippageBps,
};

/** Runs a post through the bot's own parser and shows its reply. Nothing is sent. */
function TryIt(p: {
  chain: Chain | undefined;
  data: VaultData;
  command: string;
  onCommand: (command: string) => void;
}) {
  const texts = useText();
  const t = texts.guide;
  const result = preview(p.command, LIMITS);
  const order = result.kind === "swap" ? result : undefined;
  const quote = useQuote(p.chain, order?.lovelace, order?.slippageBps ?? 0);
  const good = result.kind !== "refused" && result.kind !== "over";

  let verdict: string;
  let reply: string;
  if (result.kind === "swap") {
    const minimum = quote !== undefined && "minimum" in quote ? quote.minimum : undefined;
    verdict = t.result.swap(
      formatAmount(result.lovelace, 6),
      minimum === undefined ? "… MIN" : minAmount(minimum),
    );
    reply =
      quote !== undefined && "error" in quote
        ? errorText(quote.error, texts)
        : minimum === undefined
          ? "…"
          : placedReply(result.lovelace, result.slippageBps, minimum);
  } else if (result.kind === "balance") {
    const { vault } = p.data;
    verdict = t.result.balance;
    reply = `Vault balance: ${vault ? formatAmount(lovelaceOf(vault), 6) : "…"} ADA`;
  } else {
    verdict = t.result[result.kind];
    reply = result.reply;
  }

  const chips = (title: string, commands: readonly string[]) => (
    <div>
      <h4 className="line">{title}</h4>
      <div className="chips">
        {commands.map((command) => (
          <button
            key={command}
            type="button"
            aria-pressed={command === p.command}
            onClick={() => {
              p.onCommand(command);
            }}
          >
            <code>{command}</code>
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <section className="panel try" id="try" aria-labelledby="try-title">
      <div>
        <h3 id="try-title">{t.tryTitle}</h3>
        <p className="line">{t.tryNote}</p>
      </div>
      <label htmlFor="command">
        <span className="handle">
          @{BOT_USERNAME} <span className="sr">{t.tryLabel}</span>
        </span>
        <input
          id="command"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={200}
          value={p.command}
          onChange={(e) => {
            p.onCommand(e.target.value);
          }}
        />
      </label>
      {chips(t.works, EXAMPLES.good)}
      {chips(t.fails, EXAMPLES.bad)}
      <div className="verdict" aria-live="polite">
        <p className={good ? "yes" : "no"}>
          <Icon name={good ? "check" : "no"} /> {verdict}
        </p>
        <div className="tweet" key={reply}>
          <img src={logo} alt="" width={192} height={192} />
          <div>
            <p className="who">
              <b>T-ReX Trading</b> <span>@{BOT_USERNAME}</span>
            </p>
            <p lang="en">{reply}</p>
          </div>
        </div>
      </div>
    </section>
  );
}

export function Guide({ chain, data }: { chain: Chain | undefined; data: VaultData }) {
  const t = useText().guide;
  const [command, setCommand] = useState<string>(() => {
    const linked = commandToTry(location.hash);
    return linked === undefined || linked === "" ? EXAMPLES.good[0] : linked;
  });
  // A practice link lands on the box, not on the map above it.
  useEffect(() => {
    if (commandToTry(location.hash) !== undefined) {
      document.getElementById("try")?.scrollIntoView({ block: "center" });
    }
  }, []);
  const { swap, balance, help } = t.list;
  const commands = [
    {
      syntax: "swap <amount> ADA to MIN [slippage <percent>%]",
      example: EXAMPLES.good[1],
      does: swap.does,
      parts: swap.parts,
    },
    { syntax: "balance", example: "balance", does: balance.does, parts: [] },
    { syntax: "help", example: "help", does: help.does, parts: [] },
  ];

  return (
    <>
      <section className="guide" id="commands" aria-labelledby="commands-title">
        <div>
          <h2 id="commands-title">{t.commands}</h2>
          <p className="lead">{t.lead}</p>
        </div>
        <div className="learn">
          <div>
            {commands.map((c) => (
              <article className="command" key={c.syntax}>
                <h3>
                  <code>{c.syntax}</code>
                </h3>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setCommand(c.example);
                    document.getElementById("try")?.scrollIntoView({ block: "nearest" });
                  }}
                >
                  {t.use} <span className="sr">{c.example}</span>
                </button>
                <p>{c.does}</p>
                {c.parts.length > 0 && (
                  <dl>
                    {c.parts.map(([part, meaning]) => (
                      <div key={part}>
                        <dt>
                          <code>{part}</code>
                        </dt>
                        <dd>{meaning}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </article>
            ))}
            <p className="line">{t.notPosts}</p>
          </div>
          <TryIt chain={chain} data={data} command={command} onCommand={setCommand} />
        </div>
      </section>

      <section className="guide" id="questions" aria-labelledby="questions-title">
        <h2 id="questions-title">{t.questions}</h2>
        <div className="faq">
          {t.faq.map(([question, answer]) => (
            <details key={question}>
              <summary>
                {question} <Icon name="down" />
              </summary>
              <p>{answer}</p>
            </details>
          ))}
        </div>
      </section>

      <footer className="credits">
        <p>
          {t.madeBy} <b>{AUTHOR.name}</b>
        </p>
        {AUTHOR.links.map(([name, url]) => (
          <a key={name} href={url} target="_blank" rel="noreferrer">
            {name}
          </a>
        ))}
        <a href={BOT_URL} target="_blank" rel="noreferrer">
          {t.botOnX}
        </a>
      </footer>
    </>
  );
}
