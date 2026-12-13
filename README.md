# T-ReX Trading

Trade on Cardano by posting on X. You mention [@T_ReX_Trading](https://x.com/T_ReX_Trading/with_replies),
the bot orders the swap on Minswap V2, and the tokens arrive in your wallet. Your funds wait in a
smart contract, the **vault**: the bot can trade them within your limits, but never withdraw them.

> **Preprod only.** The contracts are not audited. Do not use this with real funds.

```
@T_ReX_Trading swap 5 ADA to MIN slippage 3%
```

## How it works

1. The **owner** opens a vault and deposits ADA. Only the owner can withdraw or close it.
2. The owner posts a command on X. The bot obeys only the accounts on its allowlist.
3. The bot signs with its own **agent** key and sends the vault's ADA to a Minswap V2 order.
4. The vault runs [`swap_policy`](spec/swap_policy.md) on that transaction. It must be an ADA swap on
   an authentic Minswap pool, pay the owner, and stay within the owner's size, fee and slippage limits.
5. Minswap's batcher fills the order and pays the tokens to the owner's wallet.

So a stolen agent key cannot take the funds or change who gets paid. It could still place unwanted
orders within the limits and waste batcher fees. There is no daily cap: the owner stops it by closing
the vault.

Today the bot trades ADA for MIN only, and one vault at a time.

## It works on preprod

On 2026-12-13 [this post on X](https://x.com/Anouk_Rimola/status/2132023526647632228) ordered a 5 ADA
swap, and the bot answered with its transaction:

<img src="docs/img/x-swap.png" width="480" alt="A post on X orders a swap of 5 ADA to MIN; the bot replies that the order is on chain, with its transaction hash" />

| Step                        | Transaction                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The vault places the order  | [`680f623f…825d`](https://preprod.cardanoscan.io/transaction/680f623fa5ded735079eee3ceb2bc9a6c5dbfdcf5769fabc05ce37bbdcac825d) |
| Minswap fills it 13 s later | [`cc8a1b1e…e6ed`](https://preprod.cardanoscan.io/transaction/cc8a1b1e83eb8cf9fb730cadb8b8f3aabb8d31baf0722891a40853341ff2e6ed) |

The owner received 418.303588 MIN. The vault's limit is 50 ADA per order, so the bot refused
[a post that asked for 80](https://x.com/Anouk_Rimola/status/2132022413185409493), and nothing moved:

<img src="docs/img/x-limit.png" width="480" alt="A post on X asks to swap 80 ADA; the bot replies that nothing was sent because the amount must be 50 ADA at most" />

Addresses and every other transaction are in
[Preprod deployment](#preprod-deployment).

## Business model

We propose a fee of **0.5 % per filled swap, with a 1 ADA minimum**, and no subscription. A 500 ADA swap
would bring in about $0.31 against $0.11 of variable costs. It is a proposal: the bot charges nothing
today. Costs, assumptions and scenarios: [`docs/business-model.md`](docs/business-model.md).
The pitch, in ten slides: [`docs/pitch.pdf`](docs/pitch.pdf).

## Quick start

You need [just](https://just.systems), Node.js 24 ([`.nvmrc`](.nvmrc)) and
[Aiken](https://aiken-lang.org) 1.1.24.

```bash
just frontend # Build what it needs and run the app on preprod: http://localhost:5173
just build    # Build all components (on-chain first, so the blueprint exists)
just test     # Run every component's tests, then the end-to-end tests on a local devnet
just lint     # Aiken formatting, ESLint, TypeScript type check and Prettier
just clean    # Remove build artifacts
```

The app needs no key and no account. The end-to-end tests also need Yaci DevKit
(`npm install -g @bloxbean/yaci-devkit@0.12.0`); without it they are skipped. The same checks run in CI
on every push and pull request ([`ci.yml`](.github/workflows/ci.yml)).

## Architecture

```
t-rex-repo/
├── on-chain/     # Aiken validators: swap_policy, plus the scaffold's gift card
├── off-chain/    # TypeScript + MeshJS: vault, Minswap client and X bot
├── frontend/     # Landing page and dashboard (Vite + React)
├── devnet/       # Local throwaway chain for the end-to-end tests (Yaci DevKit)
├── blueprint/    # CIP-57 Plutus blueprint, written by the on-chain build
├── spec/         # What each part does and why it is safe
└── docs/         # Pitch, business model and notes from experiments on preprod
```

The vault itself is the smart wallet of IOG's
[contracts-library](https://github.com/input-output-hk/contracts-library), used as published. It is a
beta and not audited. Our validator is `swap_policy`, which the vault runs on every spend.

Specs: [vault](spec/vault.md) · [swap policy](spec/swap_policy.md) · [bot](spec/bot.md).

## Frontend

The app is in English and Spanish. The landing page (`/`) follows one example order from the post on
X to the trade. `/#/how` plays six situations on a map of the vault, the contract and Minswap; below
it are the bot's commands, a box to try them against the bot's own parser (nothing is sent), and
common questions.

![The dashboard: the MIN/ADA chart, the order panel, the vault's filled orders and the bot's limits](docs/img/dashboard.png)

The dashboard (`/#/app`) is the real thing. Anyone can look around and practise an order, but the bot
trades the project's vault only for its owner: X bills every post it reads and answers. It charts the MIN/ADA pool from its
transactions on chain, quotes a swap and writes the post that orders it, and shows the vault, the
bot's limits and how each order ended. With a CIP-30 wallet on preprod, you can open your own
vault, deposit, and close it to recover the funds. It suggests Lace and Eternl, and does not offer
Brave's built-in wallet, which documents no preprod support.

MIN has no registered decimals on preprod: the app shows it with the 6 it has on mainnet. The
ADA/USD chart is Coinbase's public market, read only when you open it and only for reference: the
bot does not use it. Charts are drawn with TradingView's
[Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0).

It runs on **Koios without a key**. To use your own Koios, Blockfrost or Demeter key, click
**Provider** in the app (the key stays in that browser tab), or copy
[`frontend/.env.example`](frontend/.env.example) to `frontend/.env.local`. Never set a key for a
build you publish: it would end up in the page.

Koios sends no CORS header, so the app's server forwards `/koios/*` to
`https://preprod.koios.rest/*`. A static host of `frontend/dist` needs the same rewrite.

A vault opened in the app lists this project's agent. The bot trades one vault at a time: save the
vault's record from the app and run the bot with `VAULT_DEPLOYMENT=<record file>`.

## Bot

The bot reads commands from mentions of its X account and has the agent place vault swaps. It is not
always on: it answers while its operator runs it, and skips posts older than 15 minutes.
`swap_policy` still decides on chain what the agent may do. Commands:
`swap <amount> ADA to MIN [slippage <percent>%]`, `balance`, `help`. Rules, credentials and
costs: [`spec/bot.md`](spec/bot.md).

Configure it in `off-chain/.env.local` (see [`off-chain/.env.example`](off-chain/.env.example)):
`BOT_ALLOWED_AUTHORS`, and the bot account's X OAuth 2.0 client and tokens. Swaps are only
quoted unless `BOT_LIVE=1`.

```bash
just -f off-chain/Justfile bot-say "swap 5 ADA to MIN"   # local command, no X involved
just -f off-chain/Justfile bot-x-check                   # refresh the X token, check scopes
just -f off-chain/Justfile bot-x-run 3                   # poll X mentions 3 times, act, reply
```

The X API is prepaid per request: each run stops after `BOT_MAX_X_REQUESTS` billable requests.

## Configuration

Only the bot and the vault commands need secrets. Copy [`off-chain/.env.example`](off-chain/.env.example)
to `off-chain/.env.local` (gitignored) and set:

- `DEMETER_API_KEY`: a [Demeter](https://demeter.run) key for preprod.
- `MNEMONIC`: the owner's wallet. `AGENT_MNEMONIC`: the bot's wallet. Use throwaway test wallets.

The root [`.env`](.env) selects the network (`CARDANO_NETWORK=preprod`) and is committed: **never put
secrets there**.

## Preprod deployment

A vault guarded by `swap_policy` is live on **preprod**. Full record (seeds,
limits, transactions): [`off-chain/deployments/preprod-vault.json`](off-chain/deployments/preprod-vault.json).

| Item                              | Value                                                             |
| --------------------------------- | ----------------------------------------------------------------- |
| Vault (smart wallet) address      | `addr_test1wp779ph4vh32udk4xqm8fhe0nh0f6fmpkewr8lnkyrrk64s9u6mme` |
| Vault script hash / NFT policy ID | `7de286f565e2ae36d5303674df2f9dde9d2761b65c33fe7620c76d56`        |
| Vault NFT                         | policy above, name `5641554c54` (`VAULT`)                         |
| `swap_policy` script hash         | `541773680353facab31746ac21149f9c84ccd8461b1555391a9354fe`        |
| Config (Settings) address         | `addr_test1wzf9jzk5n9rlhex52xqxf0555j79x7tw28d37wm22653sug9e46zq` |
| Config (Settings) policy ID       | `92590ad49947fbe4d4518064be94a4bc53796e51db1f3b6a56a91871`        |
| Minswap V2 order script (target)  | `da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a`        |
| Minswap V2 pool / LP policy       | `d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b`        |

Transactions:

| Step                                 | Transaction                                                        |
| ------------------------------------ | ------------------------------------------------------------------ |
| Launch config (agent 1-of-1)         | `a839dddf44ad46e69213502b21d17ff43fe0f92df910e729a6f3f17fb106efae` |
| Mint vault, register `swap_policy`   | `22acd6770d143f723d38298e91903e4ecb7309e848e961f9393b9189ee554a3f` |
| Deposit 100 ADA                      | `f02547a78eb3d0480d8249f9c38a47a099a36928fd7af7c19c89435012cf0769` |
| Order 1: 10 ADA → MIN, local command | `019f13d39804512e6c980e004607442428b4b7b1b401c6111088b56f50f19f80` |
| Order 1 filled: 836.661886 MIN       | `94fc49bc0eeda5e6bff75f4abc688c34c055ea73bf1a8d72feb6e65e806e49be` |
| Order 2: 5 ADA → MIN, post on X      | `79babcc8f82e1598e0417500cf6353528640cb244ad5411950ec405b55580c7c` |
| Order 2 filled: 418.315531 MIN       | `fbaa83492230b4534fd911258f2771fcb218e99f076147a6c97b3af541a96e2b` |
| Order 3: 5 ADA → MIN, post on X      | `680f623fa5ded735079eee3ceb2bc9a6c5dbfdcf5769fabc05ce37bbdcac825d` |
| Order 3 filled: 418.303588 MIN       | `cc8a1b1e83eb8cf9fb730cadb8b8f3aabb8d31baf0722891a40853341ff2e6ed` |

Every fill also returned the order's 2 ADA output deposit to the owner. MIN amounts use 6 decimals,
as on mainnet.

The app was tried the same day with a real wallet, Eternl: it
[opened a vault with 50 ADA](https://preprod.cardanoscan.io/transaction/27bf836fab6ed25ce740758b3062ba0e1095ab237faffc18262c72e79f8736eb) in three
signatures, then [closed it](https://preprod.cardanoscan.io/transaction/c85a3f5b94b18a9164c586c8761594c0ccebd5c13421e38197526e8a30e7c95a) and got
the deposit back.

An earlier vault, `addr_test1wqdv0ql6k900xck5pscjg8z0jrl86at8qje6wee6t0r2p7g5pxf5h`, never got an
order filled. Its policy allowed only `swap + batcher fee` in an order, without the minimum ADA
that has to travel with the bought tokens, so the batcher left its orders waiting and refunded one
once the price had moved (`e3ae099216f74fb4c9c90e037f2457698ee5bb9b2242bb8346ec68ee9b953703`). The
current policy requires that deposit ([rule 6](spec/swap_policy.md#rule-withdraw-on-every-vault-spend)).

The `swap_policy` hash is per vault: it is parameterised by the vault's script hash and the owner's
limits. To deploy your own vault, run `just build`, configure both wallets (see
[Configuration](#configuration)) and fund the owner from the
[faucet](https://docs.cardano.org/cardano-testnets/tools/faucet). Then move
`off-chain/deployments/preprod-vault.json` away, since `vault-init` refuses to overwrite it:

```bash
just -f off-chain/Justfile vault-init 100      # config, vault + swap_policy, deposit
just -f off-chain/Justfile vault-status
just -f off-chain/Justfile vault-swap 10       # agent: vault -> Minswap ADA/MIN order
just -f off-chain/Justfile vault-close         # owner: close and recover funds
```

## Local devnet

`just test-integration` starts a throwaway chain with Yaci DevKit, runs the end-to-end tests and tears
it down. `just -f devnet/Justfile dev` starts a persistent one and writes its connection to `.env`, where
the off-chain component finds it. Minswap does not run on the devnet, so the swap tests use a stand-in
pool. Every component lists its other commands with `just -f <dir>/Justfile --list`.

## Gift card example

The project was scaffolded with [cardano-init](https://github.com/input-output-hk/cardano-init), which
ships a gift-card example ([spec](spec/giftcard.md)). It is not part of T-ReX Trading.

The gift card is gated by a **Settings** instance from IOG's contracts-library: while its
`pause_protocol` flag is `true`, no gift card can be redeemed. The Settings validator ships
precompiled in `@contracts-library/meshjs`, so it isn't in `blueprint/plutus.json`. Launch Settings
before creating any gift card:

```bash
just -f off-chain/Justfile settings-init          # launch Settings (unpaused); saves settings.json
just -f off-chain/Justfile create <name> <lovelace>
just -f off-chain/Justfile pause                  # redeeming now fails
just -f off-chain/Justfile unpause
just -f off-chain/Justfile redeem <create-tx-hash>
```

## Third-party components

| Component                                                                                 | Use                                                         | License      |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------ |
| [cardano-init](https://github.com/input-output-hk/cardano-init)                           | Project scaffold (first commit), gift-card example          | Apache-2.0   |
| [contracts-library](https://github.com/input-output-hk/contracts-library) (Aiken and npm) | Smart wallet (vault), Settings, withdraw-0 helpers          | Apache-2.0   |
| [MeshJS](https://meshjs.dev)                                                              | Transaction building                                        | Apache-2.0   |
| [Aiken](https://aiken-lang.org) and its stdlib                                            | Validators                                                  | Apache-2.0   |
| [Yaci DevKit](https://devkit.yaci.xyz)                                                    | Local devnet for tests                                      | MIT          |
| [Minswap V2](https://github.com/minswap/minswap-dex-v2)                                   | DEX the vault trades on; we only target its on-chain format | GPL-3.0      |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes)                                | SHA3 for LP token names                                     | MIT          |
| [React](https://react.dev)                                                                | User interface                                              | MIT          |
| [Vite](https://vite.dev) and vite-plugin-node-polyfills                                   | Frontend build and development server                       | MIT          |
| [Lightweight Charts](https://github.com/tradingview/lightweight-charts)                   | Price charts                                                | Apache-2.0   |
| [IBM Plex Sans](https://github.com/IBM/plex) (Fontsource)                                 | Typeface                                                    | OFL-1.1      |
| [dotenv](https://github.com/motdotla/dotenv)                                              | Reads the `.env` files                                      | BSD-2-Clause |
| [Demeter](https://demeter.run)                                                            | Hosted Blockfrost-compatible API for preprod                | Service      |
| [Koios](https://koios.rest)                                                               | Keyless chain API used by the app                           | Service      |
| [X API](https://docs.x.com)                                                               | Mentions and replies of the bot                             | Service      |
| Coinbase public market data                                                               | ADA/USD reference chart                                     | Service      |

Development tools (TypeScript, ESLint, Prettier, Vitest, tsx) are listed in each `package.json`. The code
in this repository outside the scaffold is our own; no Minswap code is copied.

## Team

T-ReX Trading is designed and built by one person, **Anouk Rímola**:
[GitHub](https://github.com/AnoukRImola) · [X](https://x.com/Anouk_Rimola) ·
[LinkedIn](https://www.linkedin.com/in/anouk-r%C3%ADmola-b9915a223).

## License

[Apache-2.0](LICENSE), © 2026 Anouk Rímola. Third-party components keep their own licenses.
