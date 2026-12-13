# Swap policy

`swap_policy` (`on-chain/validators/swap_policy.ak`, logic in
`on-chain/lib/t_rex/swap_rules.ak`) is a delegated spender of the
[vault](vault.md): a withdraw-0 script that the vault's smart wallet runs on
every spend. It turns "the agent may spend" into "the agent may only buy tokens
on Minswap V2 for the owner".

## Parameters

| Parameter                 | Meaning                                                         |
| ------------------------- | --------------------------------------------------------------- |
| `wallet`                  | The vault's payment credential (`Script(wallet hash)`).         |
| `wallet_token_name`       | The vault NFT's name (`VAULT`).                                 |
| `limits.order_script`     | Minswap V2 order validator hash.                                |
| `limits.minswap_policy`   | Policy of Minswap V2 pool authentication (`MSP`) and LP tokens. |
| `limits.owner`            | Address paid by every order. Its payment part must be a key.    |
| `limits.max_swap`         | Most lovelace swapped per transaction, all orders together.     |
| `limits.max_batcher_fee`  | Most lovelace an order may promise its batcher.                 |
| `limits.max_slippage_bps` | Most an order's minimum output may sit below the pool's quote.  |

## Registration (`publish`)

Accepted when the limits are usable (key owner, `max_swap > 0`,
`max_batcher_fee > 0`, `0 <= max_slippage_bps < 10000`) and the wallet datum
gives the script the canonical stateless data `0`.

## Rule (`withdraw`, on every vault spend)

Let an **order** be any output at the order script. Every order must:

1. sit at `Script(order_script)` with the owner's stake credential, an inline
   datum and no reference script;
2. decode as a Minswap V2 order whose canceller is the owner's key, whose
   refund and success receivers are both the owner with no receiver datum, and
   whose step is "swap exact amount in", from asset A to asset B;
3. name an LP token under `minswap_policy` that matches a reference input
   carrying the pool authentication token, whose asset A is ADA;
4. promise a batcher fee in `(0, max_batcher_fee]`;
5. ask for at least `quote * (10000 - max_slippage_bps) / 10000`, rounded
   down, where `quote` is the pool's constant-product output with its fee on
   asset A, rounded down (the same integer maths as the off-chain client);
6. hold exactly `swap amount + batcher fee + 2 ADA` and nothing else. The 2 ADA
   are the output deposit: the minimum ADA of the output that takes the bought
   tokens to the owner.

And for the transaction as a whole:

7. the orders together swap at most `max_swap`;
8. the lovelace leaving the vault is at most the lovelace held by the orders;
9. no token leaves the vault.

## Why this is enough

- Funds can only reach the owner: an order pays out (or refunds) only to the
  owner, and only the owner can cancel it. Rule 8 stops vault lovelace from
  reaching any other output, including the agent's change.
- A compromised agent cannot sell the owner's ADA cheaply: rule 5 ties each
  order's minimum to the live pool state, which the agent cannot forge (the
  pool must carry Minswap's authentication token; reference inputs must be
  unspent, so the state is current).
- An order cannot get stuck for lack of ADA: Minswap's batcher leaves an order
  without the output deposit unfilled, so rule 6 refuses it. The deposit is
  fixed and goes to the owner with the tokens or the refund.
- Size is bounded per transaction by rule 7; the wallet's own spending limits
  (e.g. `lovelace_spending_period_limit`) can bound it per period.

## Known limits

- The quote uses the pool's base fee. A pool with a dynamic fee may charge more
  at batch time; the order then waits or is refunded, never filled below its
  minimum.
- Each order costs the vault up to `max_batcher_fee`, paid to Minswap's
  batcher. A compromised agent could waste fees with many small orders; a
  period spending limit on the vault bounds that.

## Tested

- `on-chain/lib/t_rex/swap_rules.test.ak`: one accepted case per rule and one
  rejected case per way of breaking it.
- `on-chain/validators/swap_policy.test.ak`: registration and spend wiring.
- `off-chain/src/vault/swap-policy.integration.test.ts`: on a Yaci devnet, with
  a stand-in pool, the agent places a valid order from the vault, and is
  refused for a foreign receiver, a foreign canceller, a minimum below the
  slippage floor, an order without its output deposit, a swap above the cap, a missing pool, and a direct payout.
