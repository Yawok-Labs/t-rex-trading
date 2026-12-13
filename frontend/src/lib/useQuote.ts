import { useEffect, useState } from "react";
import { MINSWAP_V2_PREPROD, MinswapV2Client, PREPROD_MIN } from "t-rex-repo-off-chain";

import type { Chain } from "./chain";

export type Quote = { expected: bigint; minimum: bigint } | { error: unknown };

/** The live pool's quote for selling `lovelace`; undefined while it is being read. */
export function useQuote(chain: Chain | undefined, lovelace: bigint | undefined, bps: number) {
  const [answer, setAnswer] = useState<{ id: string; chain: Chain; quote: Quote }>();
  const id = `${lovelace ?? ""}/${bps}`;

  useEffect(() => {
    if (chain === undefined || lovelace === undefined) return undefined;
    const run = { stale: false };
    const show = (quote: Quote) => {
      if (!run.stale) setAnswer({ id, chain, quote });
    };
    const timer = setTimeout(() => {
      const client = new MinswapV2Client(MINSWAP_V2_PREPROD, chain.provider, "preprod", 0);
      client
        .findAdaPool(PREPROD_MIN)
        .then((pool) => client.quoteAdaIn(pool, lovelace, bps))
        .then(
          (q) => {
            show({ expected: q.expectedOut, minimum: q.minimumReceive });
          },
          (err: unknown) => {
            show({ error: err });
          },
        );
    }, 350);
    return () => {
      run.stale = true;
      clearTimeout(timer);
    };
  }, [chain, lovelace, bps, id]);

  return answer?.id === id && answer.chain === chain ? answer.quote : undefined;
}
