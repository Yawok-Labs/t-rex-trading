# Business model

**Status: proposal.** Nothing here is implemented: the bot charges no fee and the project has no
revenue. Figures were collected on 2026-12-13.

## Who it is for

People who already trade on Cardano and follow the market on X. Later, projects that want to offer
trading from X to their own community (white label).

## What we charge

- **0.5 % of each filled swap, with a 1 ADA minimum.** The rate is a hypothesis to test with users.
- No subscription and no project token.
- No T-ReX fee when an order is refunded, cancelled or fails. We absorb our cost of that attempt.

`fee = max(1 ADA, 0.5 % of the ADA swapped)`

The minimum matters on small swaps, so the app must show the fee before the user trades. The user also
pays Minswap's batcher, 2 ADA per order:

| Swap    | T-ReX fee | Batcher | Total   | Share of the swap |
| ------- | --------- | ------- | ------- | ----------------- |
| 10 ADA  | 1 ADA     | 2 ADA   | 3 ADA   | 30 %              |
| 50 ADA  | 1 ADA     | 2 ADA   | 3 ADA   | 6 %               |
| 200 ADA | 1 ADA     | 2 ADA   | 3 ADA   | 1.5 %             |
| 500 ADA | 2.5 ADA   | 2 ADA   | 4.5 ADA | 0.9 %             |

The pool's own trading fee comes on top (1 % in the preprod pool we use). The product makes sense
from about 200 ADA per swap. Today's vaults allow 50 ADA per order: a limit the owner sets when
opening a vault, not a constant of the contract.

## What a swap costs us

| Cost per attempt | Amount        | Source                                                                   |
| ---------------- | ------------- | ------------------------------------------------------------------------ |
| Network fee      | 0.755 ADA     | Measured on preprod orders `019f13d3…19f80` and `79babcc8…5c7c`          |
| X API            | $0.020        | The bot's own estimate: one post read and one reply                      |
| **Total**        | **$0.114375** | With ADA at $0.125 (Coinbase spot price), equal to 0.915 ADA per attempt |

Fixed costs, support, top-ups of the prepaid balance and any mainnet differences are not included.

| Swap      | Our fee | In USD  | Margin per filled swap |
| --------- | ------- | ------- | ---------------------- |
| 50 ADA    | 1 ADA   | $0.1250 | $0.0106                |
| 200 ADA   | 1 ADA   | $0.1250 | $0.0106                |
| 500 ADA   | 2.5 ADA | $0.3125 | $0.1981                |
| 1,000 ADA | 5 ADA   | $0.6250 | $0.5106                |

- At the minimum fee, at least 91.5 % of attempts must fill to cover these costs.
- At the minimum fee we lose money if ADA falls below about $0.082: we earn ADA, but X costs dollars.
- Much of the network fee pays for sending the contracts' code in every transaction. Reading it from
  on-chain reference scripts should lower it. We have not measured by how much.

## What it could become

Cardano DEXs traded $51.8M in 30 days, $29.7M of it on Minswap
([DefiLlama](https://defillama.com/dexs/chains/cardano)). These are illustrations, not forecasts. They
assume 500 ADA per swap, ten swaps per user and month, and 95 % of attempts filled:

| Share of Cardano DEX volume | Volume per month | Swaps  | Users | Revenue | Margin before fixed costs |
| --------------------------- | ---------------- | ------ | ----- | ------- | ------------------------- |
| 0.1 %                       | $51,800          | 829    | 83    | $259    | $159                      |
| 1 %                         | $518,000         | 8,288  | 829   | $2,590  | $1,592                    |
| 5 %                         | $2,590,000       | 41,440 | 4,144 | $12,950 | $7,961                    |

Three orders have been placed since the output deposit was fixed, and all three filled. That is too
few to estimate a real fill rate.

## How we would collect the fee

With a **prepaid balance**, separate from the vault. The user tops it up, for example with 20 ADA. We
reserve the fee before placing an order, take it only when the chain shows the swap was filled, and
release it otherwise.

This charges only for success, avoids a tiny payment on chain for every swap, and leaves the vault's
contract unchanged. The trade-off: the operator holds that small balance, so this part would be
custodial even though the vault is not. Before mainnet it needs refund rules, segregation of funds, a
security review and legal advice.

## Next steps

1. Publish reference scripts and measure the new network fee.
2. Support more pairs and DEXs. Each one needs a review of the vault's rules.
3. Build and review the prepaid balance, then test the price with users.
4. Ask Minswap about partner terms. Its [aggregator API](https://docs.minswap.org/developer/aggregator-api)
   accepts a partner identifier, but we found no published terms and do not use that API today.
