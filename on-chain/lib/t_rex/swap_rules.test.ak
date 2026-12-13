use aiken/builtin
use cardano/address.{
  Address, Inline, Script, VerificationKey, from_script, from_verification_key,
  with_delegation_key,
}
use cardano/assets
use cardano/transaction.{
  DatumHash, InlineDatum, Input, Output, OutputReference, Transaction,
  placeholder,
}
use t_rex/swap_rules.{
  ExactAmount, NoReceiverDatum, Order, PairAsset, Pool, SignedBy, SwapIn,
  SwapLimits, amount_out, limits_valid, lp_name, order_output_deposit,
  swaps_only, within_slippage,
}

// ---------------------------------------------------------------- fixtures

const owner_key = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const owner_stake = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const agent_key = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const wallet_hash = #"22222222222222222222222222222222222222222222222222222222"

const wallet_token = "wallet"

const order_script = #"da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a"

const minswap = #"d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b"

const min_policy = #"e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72"

const ada = 1_000_000

/// 10 ADA in, at 1% fee, from a 1M ADA / 2M MIN pool.
const swap = 10_000_000

const quote = 19_799_803

/// Lowest minimum receive within 1% of `quote`: floor(quote * 9900 / 10000).
const floor = 19_601_804

const batcher_fee = 2_000_000

/// What an order holds on top of its swap: the batcher fee and the 2 ADA that
/// leave with the bought tokens. Written out, so a change of rule shows here.
const order_extra = 4_000_000

fn owner() -> Address {
  from_verification_key(owner_key) |> with_delegation_key(owner_stake)
}

fn agent() -> Address {
  from_verification_key(agent_key)
}

fn limits() -> SwapLimits {
  SwapLimits {
    order_script,
    minswap_policy: minswap,
    owner: owner(),
    max_swap: 50 * ada,
    max_batcher_fee: batcher_fee,
    max_slippage_bps: 100,
  }
}

fn ada_asset() -> PairAsset {
  PairAsset { policy: "", name: "" }
}

fn min_asset() -> PairAsset {
  PairAsset { policy: min_policy, name: "MIN" }
}

fn lp() -> PairAsset {
  PairAsset { policy: minswap, name: lp_name(ada_asset(), min_asset()) }
}

fn pool_datum() -> Pool {
  Pool {
    batching_stake: builtin.constr_data(0, []),
    asset_a: ada_asset(),
    asset_b: min_asset(),
    total_liquidity: 1_000_000,
    reserve_a: 1_000_000 * ada,
    reserve_b: 2_000_000 * ada,
    fee_a: 100,
    fee_b: 100,
    fee_sharing: builtin.constr_data(1, []),
    dynamic_fee: False,
  }
}

fn pool_with(datum: Pool, auth: Int) -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"01", output_index: 0 },
    output: Output {
      address: from_script(minswap),
      value: assets.from_lovelace(1_000_000 * ada)
        |> assets.add(minswap, "MSP", auth),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

fn pool() -> Input {
  pool_with(pool_datum(), 1)
}

fn order_datum() -> Order {
  Order {
    canceller: SignedBy(owner_key),
    refund_to: owner(),
    refund_datum: NoReceiverDatum,
    pay_to: owner(),
    pay_datum: NoReceiverDatum,
    lp: lp(),
    step: SwapIn {
      a_to_b: True,
      amount: ExactAmount(swap),
      minimum_receive: floor,
      killable: True,
    },
    batcher_fee,
    expiry: builtin.constr_data(1, []),
  }
}

/// The order datum's fields as raw data, to rebuild it with one field changed.
fn order_fields() -> List<Data> {
  let d: Data = order_datum()
  builtin.unconstr_fields(d)
}

fn order_address() -> Address {
  Address {
    payment_credential: Script(order_script),
    stake_credential: Some(Inline(VerificationKey(owner_stake))),
  }
}

fn order_raw(datum: Data, lovelace: Int) -> Output {
  Output {
    address: order_address(),
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn order_of(datum: Order) -> Output {
  order_raw(datum, swap + order_extra)
}

fn order() -> Output {
  order_of(order_datum())
}

fn wallet(lovelace: Int) -> Output {
  Output {
    address: from_script(wallet_hash),
    value: assets.from_lovelace(lovelace)
      |> assets.add(wallet_hash, wallet_token, 1),
    datum: InlineDatum(0),
    reference_script: None,
  }
}

fn tx(
  wallet_in: Output,
  outputs: List<Output>,
  reference_inputs: List<Input>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: OutputReference {
          transaction_id: #"02",
          output_index: 0,
        },
        output: wallet_in,
      },
    ],
    reference_inputs,
    outputs,
  }
}

/// The vault pays one order out of 100 ADA.
fn swap_tx(order_output: Output) -> Transaction {
  tx(
    wallet(100 * ada),
    [order_output, wallet(100 * ada - swap - order_extra)],
    [pool()],
  )
}

fn check(t: Transaction) -> Bool {
  swaps_only(t, Script(wallet_hash), wallet_token, limits())
}

// ---------------------------------------------------------------- maths

test amount_out_matches_the_off_chain_quote() {
  amount_out(1_000_000 * ada, 2_000_000 * ada, swap, 100) == quote
}

test lp_name_matches_the_preprod_ada_min_pool() {
  lp_name(ada_asset(), min_asset()) == #"6c3ea488e6ff940bb6fb1b18fd605b5931d9fefde6440117015ba484cf321200"
}

test slippage_floor_is_inclusive() {
  within_slippage(floor, quote, 100) && !within_slippage(floor - 1, quote, 100)
}

test limits_valid_accepts_the_fixture() {
  limits_valid(limits())
}

test limits_reject_a_script_owner() {
  !limits_valid(SwapLimits { ..limits(), owner: from_script(wallet_hash) })
}

test limits_reject_zero_max_swap() {
  !limits_valid(SwapLimits { ..limits(), max_swap: 0 })
}

test limits_reject_zero_batcher_fee() {
  !limits_valid(SwapLimits { ..limits(), max_batcher_fee: 0 })
}

test limits_reject_full_slippage() {
  !limits_valid(SwapLimits { ..limits(), max_slippage_bps: 10_000 })
}

// ---------------------------------------------------------------- accepted

test accepts_a_valid_swap() {
  check(swap_tx(order()))
}

test accepts_a_spend_with_no_outflow() {
  check(tx(wallet(100 * ada), [wallet(100 * ada)], []))
}

test accepts_the_agent_paying_its_own_change() {
  check(
    tx(
      wallet(100 * ada),
      [
        order(),
        wallet(100 * ada - swap - order_extra),
        Output {
          address: agent(),
          value: assets.from_lovelace(5 * ada),
          datum: transaction.NoDatum,
          reference_script: None,
        },
      ],
      [pool()],
    ),
  )
}

// ---------------------------------------------------------------- rejected: who gets paid

test rejects_vault_lovelace_sent_to_the_agent() fail {
  check(
    tx(
      wallet(100 * ada),
      [
        order(),
        wallet(90 * ada - swap - order_extra),
        Output {
          address: agent(),
          value: assets.from_lovelace(10 * ada),
          datum: transaction.NoDatum,
          reference_script: None,
        },
      ],
      [pool()],
    ),
  )
}

test rejects_a_token_taken_from_the_vault() fail {
  let wallet_in = Output {
    ..wallet(100 * ada),
    value: wallet(100 * ada).value |> assets.add(min_policy, "MIN", 5),
  }
  check(
    tx(wallet_in, [order(), wallet(100 * ada - swap - order_extra)], [pool()]),
  )
}

test rejects_a_foreign_canceller() fail {
  check(
    swap_tx(order_of(Order { ..order_datum(), canceller: SignedBy(agent_key) })),
  )
}

test rejects_a_foreign_refund_receiver() fail {
  check(swap_tx(order_of(Order { ..order_datum(), refund_to: agent() })))
}

test rejects_a_foreign_success_receiver() fail {
  check(swap_tx(order_of(Order { ..order_datum(), pay_to: agent() })))
}

test rejects_a_receiver_datum() fail {
  // success_receiver_datum = EODInlineDatum(hash): the owner would be paid to a
  // datum the agent chose.
  let fields = order_fields()
  expect [c, r, rd, p, _, l, s, f, e] = fields
  let pd = builtin.constr_data(2, [builtin.b_data(owner_key)])
  let raw = builtin.constr_data(0, [c, r, rd, p, pd, l, s, f, e])
  check(swap_tx(order_raw(raw, swap + order_extra)))
}

test accepts_the_raw_order_layout() {
  // Rebuilding the datum field by field keeps it valid: the negative tests
  // that swap one raw field change only that field.
  let fields = order_fields()
  expect [c, r, rd, p, pd, l, s, f, e] = fields
  let raw = builtin.constr_data(0, [c, r, rd, p, pd, l, s, f, e])
  check(swap_tx(order_raw(raw, swap + order_extra)))
}

test rejects_a_foreign_order_stake_credential() fail {
  check(
    swap_tx(
      Output {
        ..order(),
        address: Address { ..order_address(), stake_credential: None },
      },
    ),
  )
}

test rejects_an_order_with_a_reference_script() fail {
  check(swap_tx(Output { ..order(), reference_script: Some(wallet_hash) }))
}

test rejects_an_order_with_a_datum_hash() fail {
  check(swap_tx(Output { ..order(), datum: DatumHash(owner_key) }))
}

// ---------------------------------------------------------------- rejected: the trade

test rejects_b_to_a() fail {
  check(
    swap_tx(
      order_of(
        Order {
          ..order_datum(),
          step: SwapIn {
            a_to_b: False,
            amount: ExactAmount(swap),
            minimum_receive: floor,
            killable: True,
          },
        },
      ),
    ),
  )
}

test rejects_a_minimum_below_the_slippage_floor() fail {
  check(
    swap_tx(
      order_of(
        Order {
          ..order_datum(),
          step: SwapIn {
            a_to_b: True,
            amount: ExactAmount(swap),
            minimum_receive: floor - 1,
            killable: True,
          },
        },
      ),
    ),
  )
}

test rejects_a_swap_above_the_cap() fail {
  let big = 51 * ada
  let datum = Order {
    ..order_datum(),
    step: SwapIn {
      a_to_b: True,
      amount: ExactAmount(big),
      minimum_receive: amount_out(1_000_000 * ada, 2_000_000 * ada, big, 100),
      killable: True,
    },
  }
  check(
    tx(
      wallet(100 * ada),
      [
        order_raw(datum, big + order_extra),
        wallet(100 * ada - big - order_extra),
      ],
      [pool()],
    ),
  )
}

test rejects_orders_that_together_exceed_the_cap() fail {
  let part = 30 * ada
  let datum = Order {
    ..order_datum(),
    step: SwapIn {
      a_to_b: True,
      amount: ExactAmount(part),
      minimum_receive: amount_out(1_000_000 * ada, 2_000_000 * ada, part, 100),
      killable: True,
    },
  }
  let each = order_raw(datum, part + order_extra)
  check(
    tx(
      wallet(100 * ada),
      [each, each, wallet(100 * ada - 2 * ( part + order_extra ))],
      [pool()],
    ),
  )
}

test rejects_a_batcher_fee_above_the_cap() fail {
  let fee = batcher_fee + 1
  check(
    swap_tx(
      order_raw(
        Order { ..order_datum(), batcher_fee: fee },
        swap + fee + order_output_deposit,
      ),
    ),
  )
}

/// Batchers never fill such an order: the tokens would leave without their ADA.
test rejects_an_order_without_its_output_deposit() fail {
  check(swap_tx(order_raw(order_datum(), swap + batcher_fee)))
}

test rejects_an_order_one_lovelace_short() fail {
  check(swap_tx(order_raw(order_datum(), swap + order_extra - 1)))
}

test rejects_an_order_value_above_swap_fee_and_deposit() fail {
  check(swap_tx(order_raw(order_datum(), swap + order_extra + 1)))
}

test rejects_an_order_carrying_a_token() fail {
  check(
    swap_tx(
      Output {
        ..order(),
        value: order().value |> assets.add(min_policy, "MIN", 1),
      },
    ),
  )
}

test rejects_swap_all_amounts() fail {
  // step = SwapExactIn with SAOAll(0)
  let step = builtin.constr_data(
    0,
    [
      builtin.constr_data(1, []),
      builtin.constr_data(1, [builtin.i_data(0)]),
      builtin.i_data(floor),
      builtin.constr_data(1, []),
    ],
  )
  let fields = order_fields()
  expect [c, r, rd, p, pd, l, _, f, e] = fields
  let raw = builtin.constr_data(0, [c, r, rd, p, pd, l, step, f, e])
  check(swap_tx(order_raw(raw, swap + order_extra)))
}

test rejects_other_order_steps() fail {
  let fields = order_fields()
  expect [c, r, rd, p, pd, l, _, f, e] = fields
  let raw = builtin.constr_data(
    0,
    [c, r, rd, p, pd, l, builtin.constr_data(1, [builtin.i_data(0)]), f, e],
  )
  check(swap_tx(order_raw(raw, swap + order_extra)))
}

// ---------------------------------------------------------------- rejected: the pool

test rejects_a_missing_pool() fail {
  check(
    tx(wallet(100 * ada), [order(), wallet(100 * ada - swap - order_extra)], []),
  )
}

test rejects_an_unauthenticated_pool() fail {
  check(
    tx(
      wallet(100 * ada),
      [order(), wallet(100 * ada - swap - order_extra)],
      [pool_with(pool_datum(), 0)],
    ),
  )
}

test rejects_a_pool_of_another_pair() fail {
  let other = PairAsset { policy: min_policy, name: "OTHER" }
  check(
    swap_tx(order())
      |> fn(t) {
          Transaction {
            ..t,
            reference_inputs: [
              pool_with(Pool { ..pool_datum(), asset_b: other }, 1),
            ],
          }
        },
  )
}

test rejects_an_lp_of_another_policy() fail {
  check(
    swap_tx(
      order_of(
        Order { ..order_datum(), lp: PairAsset { ..lp(), policy: min_policy } },
      ),
    ),
  )
}

test rejects_a_pool_without_ada() fail {
  let a = PairAsset { policy: min_policy, name: "A" }
  let b = PairAsset { policy: min_policy, name: "B" }
  let datum = Order {
    ..order_datum(),
    lp: PairAsset { policy: minswap, name: lp_name(a, b) },
  }
  check(
    tx(
      wallet(100 * ada),
      [order_of(datum), wallet(100 * ada - swap - order_extra)],
      [pool_with(Pool { ..pool_datum(), asset_a: a, asset_b: b }, 1)],
    ),
  )
}
