//// Rule of the vault's `swap_policy` spender: every lovelace that leaves the
//// vault in a transaction must go into Minswap V2 "swap exact ADA in" orders
//// that pay the owner, on an authenticated Minswap pool, within the owner's
//// size, batcher-fee and slippage limits.
////
//// The types below describe the on-chain data layout of Minswap V2 orders and
//// pools (constructor indices and field order), which is the public interface
//// of that protocol. Constructors we do not accept are left out, so decoding
//// them fails the transaction.

use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash, sha3_256}
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{AssetName, Lovelace, PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}
use contracts_library/smart_wallet/checks.{sum_at_credential}

/// Name of the token that authenticates a Minswap V2 pool UTxO ("MSP").
pub const pool_auth_name: AssetName = "MSP"

/// Denominator of Minswap trading fees and of our slippage limit (basis points).
pub const fee_denominator: Int = 10_000

/// Lovelace every order holds on top of its swap and batcher fee: the minimum
/// ADA of the output that takes the bought tokens to the owner. Batchers leave
/// an order without it unfilled. It is fixed, so an order can neither get stuck
/// for lack of it nor take more out of the vault.
pub const order_output_deposit: Lovelace = 2_000_000

/// The owner's limits, fixed when the spender is registered on the vault.
pub type SwapLimits {
  /// Minswap V2 order validator.
  order_script: ScriptHash,
  /// Policy of Minswap V2 pool authentication and LP tokens.
  minswap_policy: PolicyId,
  /// Where bought tokens and refunds go. Its payment part must be a key: that
  /// key alone may cancel an order.
  owner: Address,
  /// Most lovelace the agent may swap in one transaction, all orders together.
  max_swap: Lovelace,
  /// Most lovelace an order may promise its batcher.
  max_batcher_fee: Lovelace,
  /// Most an order's minimum output may fall below the pool's quote, in bps.
  max_slippage_bps: Int,
}

// ---------------------------------------------------------------- data layout

pub type Canceller {
  SignedBy(VerificationKeyHash)
}

pub type ReceiverDatum {
  NoReceiverDatum
}

pub type PairAsset {
  policy: PolicyId,
  name: AssetName,
}

pub type SwapAmount {
  ExactAmount(Int)
}

pub type Step {
  SwapIn {
    a_to_b: Bool,
    amount: SwapAmount,
    minimum_receive: Int,
    killable: Bool,
  }
}

pub type Order {
  canceller: Canceller,
  refund_to: Address,
  refund_datum: ReceiverDatum,
  pay_to: Address,
  pay_datum: ReceiverDatum,
  lp: PairAsset,
  step: Step,
  batcher_fee: Int,
  expiry: Data,
}

pub type Pool {
  batching_stake: Data,
  asset_a: PairAsset,
  asset_b: PairAsset,
  total_liquidity: Int,
  reserve_a: Int,
  reserve_b: Int,
  fee_a: Int,
  fee_b: Int,
  fee_sharing: Data,
  dynamic_fee: Bool,
}

// ---------------------------------------------------------------- pure maths

/// Output of a constant-product swap of `amount_in` with a trading fee of
/// `fee / fee_denominator`, rounded down: what a Minswap V2 batch pays.
pub fn amount_out(
  reserve_in: Int,
  reserve_out: Int,
  amount_in: Int,
  fee: Int,
) -> Int {
  let in_with_fee = ( fee_denominator - fee ) * amount_in
  in_with_fee * reserve_out / ( fee_denominator * reserve_in + in_with_fee )
}

/// LP token name of the pair `(a, b)`: sha3(sha3(a) ++ sha3(b)), where each
/// asset is its policy id followed by its name.
pub fn lp_name(a: PairAsset, b: PairAsset) -> AssetName {
  sha3_256(
    bytearray.concat(
      sha3_256(bytearray.concat(a.policy, a.name)),
      sha3_256(bytearray.concat(b.policy, b.name)),
    ),
  )
}

/// `minimum` is at least `quote` less `max_slippage_bps`, rounded down: the
/// same integer floor the off-chain client computes.
pub fn within_slippage(minimum: Int, quote: Int, max_slippage_bps: Int) -> Bool {
  minimum >= quote * ( fee_denominator - max_slippage_bps ) / fee_denominator
}

/// The limits are usable: a key owner, positive caps, slippage in [0, 10000).
pub fn limits_valid(l: SwapLimits) -> Bool {
  when l.owner.payment_credential is {
    VerificationKey(_) ->
      l.max_swap > 0 && l.max_batcher_fee > 0 && l.max_slippage_bps >= 0 && l.max_slippage_bps < fee_denominator
    Script(_) -> False
  }
}

// ---------------------------------------------------------------- the rule

/// The authenticated pool among the reference inputs whose LP token is `lp`.
fn find_pool(self: Transaction, l: SwapLimits, lp: PairAsset) -> Pool {
  expect Some(found) = list.find(
    self.reference_inputs,
    fn(input) {
      assets.quantity_of(input.output.value, l.minswap_policy, pool_auth_name) == 1
    },
  )
  expect InlineDatum(raw) = found.output.datum
  expect pool: Pool = raw
  expect lp.policy == l.minswap_policy
  expect lp.name == lp_name(pool.asset_a, pool.asset_b)
  pool
}

/// Lovelace swapped by `output`, a valid order under `l`. Fails otherwise.
fn order_swap(self: Transaction, l: SwapLimits, output: Output) -> Int {
  expect VerificationKey(owner_key) = l.owner.payment_credential
  expect output.address.stake_credential == l.owner.stake_credential
  expect None = output.reference_script
  expect InlineDatum(raw) = output.datum
  expect order: Order = raw
  let SignedBy(canceller) = order.canceller
  let SwapIn { a_to_b, amount, minimum_receive, .. } = order.step
  let ExactAmount(swap) = amount
  let pool = find_pool(self, l, order.lp)
  let quote = amount_out(pool.reserve_a, pool.reserve_b, swap, pool.fee_a)
  expect and {
      canceller == owner_key,
      order.refund_to == l.owner,
      order.pay_to == l.owner,
      a_to_b,
      pool.asset_a.policy == "",
      pool.asset_a.name == "",
      swap > 0,
      order.batcher_fee > 0,
      order.batcher_fee <= l.max_batcher_fee,
      within_slippage(minimum_receive, quote, l.max_slippage_bps),
      assets.flatten(output.value) == [
        ("", "", swap + order.batcher_fee + order_output_deposit),
      ],
    }
  swap
}

/// The whole-transaction rule run on every vault spend.
pub fn swaps_only(
  self: Transaction,
  wallet: Credential,
  wallet_token_name: AssetName,
  l: SwapLimits,
) -> Bool {
  let wallet_in = sum_at_credential(
    list.map(self.inputs, fn(input) { input.output }),
    wallet,
    wallet_token_name,
  )
  let wallet_out = sum_at_credential(self.outputs, wallet, wallet_token_name)
  let orders = list.filter(
    self.outputs,
    fn(output) { output.address.payment_credential == Script(l.order_script) },
  )
  let swapped = list.foldl(
    orders,
    0,
    fn(output, total) { total + order_swap(self, l, output) },
  )
  let ordered = list.foldl(
    orders,
    0,
    fn(output, total) { total + assets.lovelace_of(output.value) },
  )
  and {
    swapped <= l.max_swap,
    assets.lovelace_of(wallet_in) - assets.lovelace_of(wallet_out) <= ordered,
    assets.flatten(assets.without_lovelace(wallet_in)) == assets.flatten(
      assets.without_lovelace(wallet_out),
    ),
  }
}
