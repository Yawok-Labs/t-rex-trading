# Vault

The vault holds a user's trading funds on chain. An **agent** key places trades
from it without the owner signing each one, and cannot take the funds for
itself. The vault is a smart wallet from the IOG
[contracts-library](https://github.com/input-output-hk/contracts-library)
(beta, not audited), used as published: this project adds no code to the
wallet validator. What the agent may do with a spend is narrowed further by
delegated spender scripts registered on the wallet (see
[`swap_policy.md`](swap_policy.md)).

## Actors

| Actor  | Role                                                                                  |
| ------ | ------------------------------------------------------------------------------------- |
| Owner  | Creates, funds, reconfigures and closes the vault. Their key is the wallet's `admin`. |
| Agent  | The backend's hot key. Listed as the only member of the vault's config (1-of-1).      |
| Anyone | May deposit into the vault (its `depositors` list is empty, so deposits are open).    |

## Assets

- **Vault NFT** (`VAULT`, hex `5641554c54`): a one-shot token under the wallet
  script's own policy, minted from the `vaultSeed` UTxO. The vault is the
  single UTxO at the wallet address that carries it.
- **Config NFT**: the Settings instance's token, minted from `configSeed`.

## Scripts (all from `@contracts-library/meshjs`, precompiled)

- **Config**: a Settings instance whose `current` value is
  `WalletConfig { members: [agent key hash], threshold: 1 }`. Only the owner's
  key may propose and apply a new value; a proposal applies after
  `applyDelayMs`.
- **Wallet**: `smart_wallet(seedUtxo = vaultSeed, settingsPolicy = config
policy, walletTokenName = VAULT, admin = owner key)`.

## Transactions

| Transaction   | Signed by | Effect                                                                          |
| ------------- | --------- | ------------------------------------------------------------------------------- |
| Launch config | Owner     | Mints the config NFT with `members = [agent]`, `threshold = 1`.                 |
| Mint vault    | Owner     | Mints the vault NFT; registers the spender scripts listed in the wallet datum.  |
| Deposit       | Anyone    | Adds value; the vault UTxO and its datum carry over.                            |
| Spend         | Agent     | Pays out; reads the config as a reference input; runs every registered spender. |
| Revoke        | Owner     | Propose, then apply, a config without the agent: the agent's spends then fail.  |
| Close         | Owner     | Burns the vault NFT and releases everything to any address.                     |

## Invariants

1. Only the owner can close the vault, change its spender scripts, or change
   who may spend (wallet `admin` and config authority).
2. A spend keeps the vault alive: one continuation output at the wallet address
   with the NFT, the same datum, and no more value than the input.
3. A spend needs `threshold` distinct signatures from the config's `members`,
   and passes every registered spender script.
4. Revocation is not instant: it takes effect `applyDelayMs` after the proposal
   window. For an immediate stop the owner closes the vault.

## Tested

`off-chain/src/vault/vault.integration.test.ts` runs this on a Yaci devnet:
the agent spends alone; a stranger cannot; the agent cannot move the vault NFT
or close the vault; after revocation the agent cannot spend; the owner closes
the vault.
