# Bot: commands from X mentions to vault swaps

The bot turns a mention of its X account into at most one vault action and at most one reply.
It runs off chain and signs with the agent key only. Whatever the bot does, the vault's
`swap_policy` decides on chain what the agent may spend (see [`swap_policy.md`](swap_policy.md)):
a compromised bot can at worst place owner-paying Minswap orders within the vault's limits.

Code: `off-chain/src/bot/`.

## Actors

- **Owner**: holds the vault (`MNEMONIC`). Commands the bot from their personal X account.
- **Agent**: the bot's signing key (`AGENT_MNEMONIC`), the vault's only config member.
- **Bot account**: the X account the bot reads mentions of and replies from (OAuth 2.0).
- **Anyone else on X**: may mention the bot; is ignored.

## Commands

Parsed deterministically, case-insensitive, after the leading `@handles`:

| Command                                          | Action                                 |
| ------------------------------------------------ | -------------------------------------- |
| `swap <amount> ADA to MIN [slippage <percent>%]` | Place a vault swap order (default 1 %) |
| `balance`                                        | Reply with the vault's ADA balance     |
| `help`                                           | Reply with the usage line              |

- The amount is explicit, positive, with at most 6 decimals. An omitted amount or `all` is
  rejected: it never means the whole balance.
- Only ADA → MIN is accepted (allowlist). The pool is identified by policy ID and asset name.
- Amount and slippage are checked against the vault's limits before anything is signed; the
  validator checks them again on chain.

## Handling rules

1. **Once per post.** A mention is recorded by post ID before any action, and the record is
   saved to disk at once. A restart never handles it again; a swap interrupted by a crash is
   never retried (at most once).
2. **Ignored without a reply:** reposts, the bot's own posts, authors not in
   `BOT_ALLOWED_AUTHORS` (matched by X user ID, resolved once from usernames), and mentions
   older than `BOT_MAX_AGE_MIN`. No reply means no spam and no credits spent.
3. **Replies never overstate.** A swap reply says the order is on chain and pending the
   Minswap batcher, with its tx hash; it is sent only after the transaction is on chain. A dry
   run says nothing was sent. A failure reply gives the error's first line only.
4. **Replies carry no links.** X bills a post with a URL far above a plain one.
5. **Dry run by default.** Swaps are only quoted unless `BOT_LIVE=1`.

## Command sources

- **X mentions** (`just bot-x-run`): polls `GET /2/users/:id/mentions` with `since_id`, smallest
  page, no user expansions; replies with `POST /2/tweets`.
- **Local** (`just bot-say "<command>"`): the same pipeline with the reply printed. For
  development and as a demo fallback; it is not presented as X integration.

## X credentials and cost

- OAuth 2.0 user context, confidential client: X issues no OAuth 1.0a to apps created on or
  after 2026-12-01. Scopes: `tweet.read tweet.write users.read offline.access`, checked at every
  token refresh.
- Refresh tokens are single use. The rotated pair is written to `off-chain/.bot/x-tokens.json`
  (0600, gitignored) before it is used. `.env.local` only seeds that file, and seeds it again
  when its refresh token changes.
- The X API is prepaid per request. Each run stops after `BOT_MAX_X_REQUESTS` billable requests
  or at the first rate limit, and prints an estimate of what it spent. The bot's and the
  allowed authors' user IDs are looked up once and cached in `off-chain/.bot/x-state.json`.
- Tests use a fake `fetch`: no test, CI job or `just test` run calls X.

## Out of scope for the MVP

- Linking an X account to a vault through OAuth 2.0 PKCE in the frontend (the allowlist stands
  in for it); several vaults per bot.
- Following an order until the batcher fills it, and replying again then.
- Filtered Stream (polling is enough for the expected volume and costs less).
