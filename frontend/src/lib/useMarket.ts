import { useEffect, useState } from "react";
import { ADA, assetUnit, lpAssetName, MINSWAP_V2_PREPROD, PREPROD_MIN } from "t-rex-repo-off-chain";

import type { Chain } from "./chain";
import { type Candle, loadAdaUsd, loadPool, type PoolPoint } from "./market";

const UNITS = {
  authen: MINSWAP_V2_PREPROD.poolAuthenAsset,
  lp: assetUnit({
    policyId: MINSWAP_V2_PREPROD.lpPolicyId,
    assetName: lpAssetName(ADA, PREPROD_MIN),
  }),
  token: assetUnit(PREPROD_MIN),
};

export interface Loaded<T> {
  data?: T;
  failed?: boolean;
}

/** The MIN/ADA pool's history, read again whenever `round` changes. */
export function usePool(chain: Chain | undefined, round: number): Loaded<PoolPoint[]> {
  const [state, setState] = useState<Loaded<PoolPoint[]>>({});
  useEffect(() => {
    if (chain === undefined) return undefined;
    const run = { stale: false };
    loadPool(chain, UNITS, (data) => {
      if (!run.stale) setState({ data });
    }).catch(() => {
      // What was already read stays on screen.
      if (!run.stale) setState((s) => ({ ...s, failed: true }));
    });
    return () => {
      run.stale = true;
    };
  }, [chain, round]);
  return state;
}

/** ADA/USD, asked for only once it is `wanted`. */
export function useAdaUsd(wanted: boolean): Loaded<Candle[]> {
  const [state, setState] = useState<Loaded<Candle[]>>({});
  const waiting = wanted && state.data === undefined;
  useEffect(() => {
    if (!waiting) return undefined;
    const run = { stale: false };
    loadAdaUsd().then(
      (data) => {
        if (!run.stale) setState({ data });
      },
      () => {
        if (!run.stale) setState({ failed: true });
      },
    );
    return () => {
      run.stale = true;
    };
  }, [waiting]);
  return state;
}
