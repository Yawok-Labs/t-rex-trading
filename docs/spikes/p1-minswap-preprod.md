# Spike P1: Minswap V2 swap orders on preprod

Goal: place, track and cancel a real Minswap V2 swap order on preprod from a normal key wallet,
with code from this repository, before any vault work. Started 2026-12-11.

## Deployment used

Minswap V2 preprod, cross-checked against the
[contracts repository](https://github.com/minswap/minswap-dex-v2) (`deployed/preprod/references.json`),
the [SDK](https://github.com/minswap/sdk) (`DexV2Constant.CONFIG[TESTNET]`) and the chain. Values live
in [`off-chain/src/minswap/config.ts`](../../off-chain/src/minswap/config.ts).

| Item                       | Value                                                                          |
| -------------------------- | ------------------------------------------------------------------------------ |
| Order script hash          | `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a`                     |
| Order reference script     | `8c98f0530cba144d264fbd2731488af25257d7ce6a0cd1586fc7209363724f03#0` (unspent) |
| Pool authen asset          | `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b4d5350`               |
| Pair                       | ADA / MIN (`e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72.4d494e`)  |
| ADA/MIN LP asset name      | `6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200`             |
| Pool fee (ADA in / MIN in) | 1% / 0.3%                                                                      |
| Reserves at the time       | 403,483.95 tADA / 34,325,249,183,502 MIN base units                            |

## Findings

1. **The order datum must be exact.** Creating an order runs no validator, so a malformed datum
   would leave funds that neither a batcher nor the owner can spend. The encoder is checked by
   decoding four real orders that Minswap's batcher executed and re-encoding them: the bytes are
   identical (`datum.test.ts`).
2. **A pool must be identified by its datum.** Querying the pool address by the ADA/MIN LP token
   also returns a pool trading ADA against that LP token. The client requires the authen token, the
   exact pair in the datum and a single match (`client.test.ts`).
3. **Fee direction.** `base_fee_a` applies when asset A (ADA) is the input, `base_fee_b` otherwise
   (`order_validation.ak`). Pricing reproduces the validator's integer formula and Minswap's
   LP-name test vector (`math.test.ts`).
4. **Provider caching.** Demeter caches `/txs/{hash}/utxos` for minutes, so `consumed_by_tx` can
   report a spent order as unspent. Order status is decided from the unspent set at the order
   address instead.
5. **An order needs an output deposit.** Besides the swap amount and the batcher fee it must bring
   the minimum ADA of the output that carries the bought tokens; this client adds 2 ADA. The batcher
   leaves an order without it waiting, and placing an order is not a swap: execution has to be
   observed. This spike first blamed an intermittent batcher (corrected on 2026-12-13, see below).

## Evidence

Owner wallet (throwaway, preprod only):
`addr_test1qrg7y3etcvh9qjydh8er397rjg3uvjear9ul6ftjwlprnp3ws5xry5mnqzkjp8m6zvtjhhe7th6d3hp5hdgc99ze9f7sm64hag`,
funded with 10,000 tADA from the faucet.

| Step                   | Transaction                                                                                                                    | Result                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Order 1: swap 10 ADA   | [`51e17eb7…684a`](https://preprod.cardanoscan.io/transaction/51e17eb7d5b546bd4dd075f59f66523c04db656cc7157d15e762ab7920cd684a) | On chain, 12 ADA locked, min receive 833,771,727 MIN. Refunded by a batch on 2026-12-11 (see below) |
| Order 2: swap 5 ADA    | [`974632a9…d5de`](https://preprod.cardanoscan.io/transaction/974632a95138760d98370007f44c05fecd6577fb8b6096216f1702277326d5de) | On chain, 7 ADA locked                                                                              |
| Cancel order 2 (owner) | [`b99adbae…4073`](https://preprod.cardanoscan.io/transaction/b99adbaeb725779b6bfa7f3a84a98655c2109b6905278710138a0c51ca614073) | Accepted by the order validator; 7 ADA back, fee 0.228213 ADA                                       |

Balances: 10,000 → 9,987.817867 after order 1 (12 locked, fee 0.182133) → 9,980.635734 after
order 2 → 9,987.407521 after the cancel.

Order 1 waited 13 h 40 min. At 17:20:35 UTC another trade moved the pool by about 2,500 ADA; at
17:21:09 the batcher processed the order in
[`e3ae0992…3703`](https://preprod.cardanoscan.io/transaction/e3ae099216f74fb4c9c90e037f2457698ee5bb9b2242bb8346ec68ee9b953703).
The pool then gave 830,977,345 MIN, 0.34 % under the minimum, so it returned 10 ADA and kept the
2 ADA fee. `minswap-status` now tells filled, refunded and cancelled orders apart.

Correction, 2026-12-13: the wait came from the order itself, which locked 12 ADA for a 10 ADA swap
and so had no output deposit. Among the latest 400 preprod order transactions, the comparable ADA
orders that carried at least 1.5 ADA more were batched within five minutes. The same 10 ADA swap
with 14 ADA locked
([`af82e165…9dabc`](https://preprod.cardanoscan.io/transaction/af82e1650cb1ff861f3ccaa276b7997e45d3b7026d70526ebd9a0c882ac9dabc))
was filled in under a minute by
[`c1053e3c…0c68c`](https://preprod.cardanoscan.io/transaction/c1053e3c10bb4aa1c7601fd7fce8b06c07232e6f6534840440213a3f9100c68c):
836,702,941 MIN base units reached the owner.

## Reproduce

```bash
just -f off-chain/Justfile minswap-wallet
just -f off-chain/Justfile minswap-quote 10
just -f off-chain/Justfile minswap-swap 10        # prints the order tx hash
just -f off-chain/Justfile minswap-status <txhash>
just -f off-chain/Justfile minswap-cancel <txhash>
```

Needs `DEMETER_API_KEY` and `MNEMONIC` in `off-chain/.env.local`, and `CARDANO_NETWORK=preprod`.
