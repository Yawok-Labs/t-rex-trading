import {
  agentVaultSwap,
  connect,
  currentState,
  lovelaceOf,
  quoteVaultSwap,
  rebuild,
  type StoredDeployment,
  type VaultSession,
} from "../vault/session.js";
import type { Target } from "./command.js";
import type { SwapReceipt, VaultExecutor } from "./pipeline.js";

// The bot's vault actions on preprod, signed by the agent key (AGENT_MNEMONIC). swap_policy
// enforces the amount, slippage, pool and receiver limits on chain whatever this code does.

export class PreprodVaultExecutor implements VaultExecutor {
  private session: Promise<VaultSession> | undefined;

  /** With `live` false the swap is only quoted: nothing is signed or sent. */
  constructor(
    private readonly stored: StoredDeployment,
    private readonly live: boolean,
  ) {
    // Fails at start-up, not at the first command, if the deployment does not match.
    rebuild(stored);
  }

  private connect(): Promise<VaultSession> {
    this.session ??= connect();
    return this.session;
  }

  async balance(): Promise<bigint> {
    const { vault } = await currentState(await this.connect(), this.stored);
    return lovelaceOf(vault);
  }

  /** `target` is always MIN: the only allowlisted pair, and the pool quoteVaultSwap uses. */
  async swap(lovelace: bigint, _target: Target, slippageBps: number): Promise<SwapReceipt> {
    const c = await this.connect();
    if (!this.live) {
      const { limits } = rebuild(this.stored);
      if (lovelace > limits.maxSwap) throw new Error("The amount is above the vault's swap limit");
      if (slippageBps > limits.maxSlippageBps) {
        throw new Error("The slippage is above the vault's limit");
      }
      const { quote } = await quoteVaultSwap(c, lovelace, slippageBps);
      return { kind: "dry-run", minimumReceive: quote.minimumReceive };
    }
    const { txHash, quote } = await agentVaultSwap(c, this.stored, lovelace, slippageBps);
    return { kind: "submitted", txHash, minimumReceive: quote.minimumReceive };
  }
}
