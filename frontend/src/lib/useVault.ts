import type { UTxO } from "@meshsdk/core";
import { useEffect, useMemo, useState } from "react";
import { configMembers, fetchVaultState, type StoredDeployment } from "t-rex-repo-off-chain";

import { type Chain, checkChain, createChain, type ProviderSettings } from "./chain";
import { listOrders, type VaultOrder } from "./orders";

export interface VaultData {
  /** Undefined while loading; null when the vault is not on chain. */
  vault?: UTxO | null;
  agentAllowed?: boolean;
  orders?: VaultOrder[];
  ordersError?: unknown;
  /** Why nothing could be read: a bad key, or a provider that does not answer. */
  problem?: unknown;
}

function connect(settings: ProviderSettings): { chain?: Chain; error?: unknown } {
  try {
    return { chain: createChain(settings) };
  } catch (err) {
    return { error: err };
  }
}

/** The chain the settings name, and what it says about `stored`. */
export function useVault(settings: ProviderSettings, stored: StoredDeployment) {
  const [round, setRound] = useState(0);
  const [loaded, setLoaded] = useState<{ id: string; data: VaultData }>();
  const { chain, error } = useMemo(() => connect(settings), [settings]);
  const id = `${settings.kind}/${settings.key}/${stored.scripts.walletHash}/${round}`;

  useEffect(() => {
    if (chain === undefined) return undefined;
    const run = { stale: false };
    const show = (change: VaultData) => {
      if (run.stale) return;
      // Only answers to the current question are merged; older ones are dropped.
      setLoaded((old) => ({ id, data: { ...(old?.id === id ? old.data : {}), ...change } }));
    };
    const load = async () => {
      try {
        await checkChain(chain);
        const { vault, config } = await fetchVaultState(chain.provider, stored);
        show({
          vault: vault ?? null,
          agentAllowed: config !== undefined && configMembers(config).includes(stored.agentKeyHash),
        });
      } catch (err) {
        show({ problem: err });
        return;
      }
      try {
        show({ orders: await listOrders(chain, stored) });
      } catch (err) {
        show({ ordersError: err });
      }
    };
    void load();
    return () => {
      run.stale = true;
    };
  }, [chain, stored, id]);

  const data: VaultData =
    error !== undefined ? { problem: error } : loaded?.id === id ? loaded.data : {};
  return {
    chain,
    data,
    round,
    refresh: () => {
      setRound((r) => r + 1);
    },
  };
}
