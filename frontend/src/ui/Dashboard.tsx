import { useState } from "react";
import { lovelaceOf, type StoredDeployment } from "t-rex-repo-off-chain";

import { useText } from "../i18n";
import { type Chain, PROVIDERS, type ProviderSettings, saveSettings } from "../lib/chain";
import { BOT_URL, BOT_USERNAME, OWNER_USERNAME, PROOF_URL, tryUrl } from "../lib/command";
import { errorText } from "../lib/errors";
import { addressUrl, readable, short } from "../lib/format";
import type { PoolPoint } from "../lib/market";
import type { Loaded } from "../lib/useMarket";
import type { VaultData } from "../lib/useVault";
import { DEMO_VAULT, forgetOwnVault } from "../lib/vaults";
import type { ConnectedWallet } from "../lib/wallet";
import { Brand, LanguageSwitch } from "./Brand";
import { Icon, type IconName } from "./Icon";
import { Market } from "./Market";
import { Orders } from "./Orders";
import { Owner } from "./Owner";
import { ProviderForm } from "./Provider";
import { Ticket } from "./Ticket";

const PAGES = {
  overview: "chart",
  orders: "orders",
  vault: "shield",
  settings: "settings",
} as const satisfies Record<string, IconName>;
type Page = keyof typeof PAGES;

export function Dashboard(p: {
  chain: Chain | undefined;
  data: VaultData;
  pool: Loaded<PoolPoint[]>;
  stored: StoredDeployment;
  settings: ProviderSettings;
  own: StoredDeployment | undefined;
  onSettings: (s: ProviderSettings) => void;
  onOwn: (s: StoredDeployment | undefined) => void;
  onView: (v: "own" | "demo") => void;
  onRefresh: () => void;
}) {
  const texts = useText();
  const t = texts.dash;
  const { chain, data, stored, pool } = p;
  const [page, setPage] = useState<Page>("overview");
  const [wallet, setWallet] = useState<ConnectedWallet>();
  const { limits } = stored;
  const maxSwap = BigInt(limits.maxSwap);
  const maxBatcherFee = BigInt(limits.maxBatcherFee);
  const balance =
    data.vault === undefined || data.vault === null ? undefined : lovelaceOf(data.vault);
  const isDemo = stored === DEMO_VAULT;
  const depth = pool.data?.at(-1)?.ada;

  return (
    <div className="dash">
      <aside>
        <Brand />
        <nav aria-label={t.nav}>
          {(Object.keys(PAGES) as Page[]).map((id) => (
            <button
              key={id}
              type="button"
              aria-current={page === id ? "page" : undefined}
              onClick={() => {
                setPage(id);
              }}
            >
              <Icon name={PAGES[id]} /> {t.pages[id]}
            </button>
          ))}
        </nav>
      </aside>

      <div className="work">
        <header>
          <h1>{t.pages[page]}</h1>
          {p.own !== undefined && (
            <div className="tabs" role="group" aria-label={t.vaultShown}>
              {(["own", "demo"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={(v === "demo") === isDemo}
                  onClick={() => {
                    p.onView(v);
                  }}
                >
                  {t[v]}
                </button>
              ))}
            </div>
          )}
          <span className="net">
            <i className={data.problem === undefined ? "dot" : "dot off"} />
            {t.via(PROVIDERS[p.settings.kind].label)}
          </span>
          <button
            type="button"
            className="tag"
            title={wallet === undefined ? undefined : t.disconnect(wallet.name)}
            onClick={() => {
              if (wallet === undefined) setPage("vault");
              else setWallet(undefined);
            }}
          >
            <Icon name="wallet" />
            {wallet === undefined ? t.connect : short(wallet.address, 9, 4)}
            {wallet !== undefined && <Icon name="no" />}
          </button>
          <button type="button" className="square" title={t.refresh} onClick={p.onRefresh}>
            <Icon name="refresh" />
            <span className="sr">{t.refresh}</span>
          </button>
          <LanguageSwitch />
        </header>

        {data.problem !== undefined && (
          <p role="alert" className="alert">
            {errorText(data.problem, texts)}
            {page !== "settings" && (
              <button
                type="button"
                className="tag"
                onClick={() => {
                  setPage("settings");
                }}
              >
                {t.changeProvider}
              </button>
            )}
          </p>
        )}

        <div className="page overview" hidden={page !== "overview"}>
          {isDemo && (
            <section className="notice" aria-label={t.demo}>
              <Icon name="lock" />
              <p>
                <b>{t.demoTitle}</b> {t.demoText(`@${OWNER_USERNAME}`)}
              </p>
              <a href={tryUrl()}>{t.demoTry}</a>
              <a href={PROOF_URL} target="_blank" rel="noreferrer">
                {t.demoProof}
              </a>
            </section>
          )}
          <dl className="ticker">
            <div>
              <dt>{isDemo ? t.demo : t.own}</dt>
              <dd>
                <a href={addressUrl(stored.scripts.walletAddress)} target="_blank" rel="noreferrer">
                  {data.vault === null
                    ? t.closed
                    : balance === undefined
                      ? "…"
                      : `${readable(balance, 6)} ADA`}
                </a>
              </dd>
            </div>
            <div>
              <dt>{t.pool}</dt>
              <dd>
                {depth === undefined ? "…" : `${readable(BigInt(Math.round(depth / 1e6)))} ADA`}
              </dd>
            </div>
            <div>
              <dt>{t.bot}</dt>
              <dd>
                <a href={BOT_URL} target="_blank" rel="noreferrer">
                  @{BOT_USERNAME}
                </a>{" "}
                <span className="soft">
                  {data.agentAllowed === undefined
                    ? t.agentChecking
                    : data.agentAllowed
                      ? t.agentAllowed
                      : t.agentRefused}
                </span>
              </dd>
            </div>
          </dl>

          {/* Only drawn while visible: a hidden chart has no size to fit. */}
          {page === "overview" && <Market pool={pool} orders={data.orders} />}

          <Ticket
            chain={chain}
            balance={balance}
            maxSwap={maxSwap}
            maxBatcherFee={maxBatcherFee}
            maxSlippageBps={limits.maxSlippageBps}
            ownVault={!isDemo}
          />

          <section className="panel recent" aria-labelledby="recent-title">
            <h2 id="recent-title">
              {t.recent}
              {(data.orders?.length ?? 0) > 2 && (
                <button
                  type="button"
                  className="more"
                  onClick={() => {
                    setPage("orders");
                  }}
                >
                  {t.all}
                </button>
              )}
            </h2>
            <Orders orders={data.orders} error={data.ordersError} limit={2} />
          </section>

          <section className="panel rules" aria-labelledby="rules-title">
            <h2 id="rules-title">{t.rules}</h2>
            <dl className="rows">
              <div>
                <dt>{t.maxSwap}</dt>
                <dd>{t.upTo(`${readable(maxSwap, 6)} ADA`)}</dd>
              </div>
              <div>
                <dt>{t.maxSlippage}</dt>
                <dd>{t.upTo(`${limits.maxSlippageBps / 100}%`)}</dd>
              </div>
              <div>
                <dt>{t.maxFee}</dt>
                <dd>{t.upTo(`${readable(maxBatcherFee, 6)} ADA`)}</dd>
              </div>
              <div>
                <dt>{t.pays}</dt>
                <dd>{t.onlyOwner}</dd>
              </div>
            </dl>
          </section>
        </div>

        <div className="page" hidden={page !== "orders"}>
          <section className="panel" aria-label={t.pages.orders}>
            <Orders orders={data.orders} error={data.ordersError} />
            <p className="line">{t.decimals}</p>
          </section>
        </div>

        {/* Stays mounted: opening a vault takes minutes and must survive a change of page. */}
        <div className="page" hidden={page !== "vault"}>
          {data.vault === null && !isDemo && (
            <p className="alert">
              {t.vaultClosed}
              <button
                type="button"
                className="tag"
                onClick={() => {
                  forgetOwnVault();
                  p.onOwn(undefined);
                }}
              >
                {t.remove}
              </button>
            </p>
          )}
          {chain !== undefined && (
            <Owner
              chain={chain}
              stored={stored}
              vault={data.vault}
              wallet={wallet}
              hasOwnVault={p.own !== undefined}
              onWallet={setWallet}
              onOwnVault={p.onOwn}
              onChanged={p.onRefresh}
            />
          )}
          <p className="line aside">{t.rulesNote}</p>
        </div>

        <div className="page" hidden={page !== "settings"}>
          <ProviderForm
            key={`${p.settings.kind}/${p.settings.key}`}
            current={p.settings}
            onSave={(next) => {
              saveSettings(next);
              p.onSettings(next);
              // The wallet session submits through the old provider.
              setWallet(undefined);
              setPage("overview");
            }}
          />
        </div>
      </div>
    </div>
  );
}
