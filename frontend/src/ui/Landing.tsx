import { lovelaceOf } from "t-rex-repo-off-chain";

import { useText } from "../i18n";
import type { Chain } from "../lib/chain";
import { BOT_URL } from "../lib/command";
import { readable } from "../lib/format";
import type { PoolPoint } from "../lib/market";
import type { Loaded } from "../lib/useMarket";
import type { VaultData } from "../lib/useVault";
import { SiteHeader } from "./Brand";
import { Film } from "./Film";
import { Icon } from "./Icon";

export function Landing(p: {
  chain: Chain | undefined;
  data: VaultData;
  pool: Loaded<PoolPoint[]>;
}) {
  const t = useText();
  const { vault } = p.data;
  const balance = vault === undefined || vault === null ? "…" : readable(lovelaceOf(vault), 6);
  return (
    <main className="landing">
      <div className="first">
        <SiteHeader />
        <div className="top">
          <div className="pitch">
            <h1>
              {t.landing.h1[0]} <br />
              {t.landing.h1[1]}
            </h1>
            <div>
              <p className="lead">{t.landing.lead}</p>
              <p className="actions">
                <a className="button" href="#/app">
                  {t.landing.open} <Icon name="arrow" />
                </a>
                <a href={BOT_URL} target="_blank" rel="noreferrer">
                  {t.landing.bot}
                </a>
              </p>
              <p className="only">
                <Icon name="lock" /> {t.landing.only}
              </p>
            </div>
          </div>
          <Film chain={p.chain} pool={p.pool} />
        </div>
        <div className="fine">
          <p>{t.landing.footer(`${balance} ADA`)}</p>
          <p>{t.landing.example}</p>
        </div>
      </div>
    </main>
  );
}
