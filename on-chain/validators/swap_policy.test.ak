use aiken/crypto.{ScriptHash}
use cardano/address.{Script, from_script, from_verification_key}
use cardano/assets
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/smart_wallet/types.{WalletDatum}
use swap_policy
use t_rex/swap_rules.{SwapLimits}

// Wiring of the validator: registration checks the limits and the canonical
// data, and a spend runs the swap rule with the wallet's own parameters. The
// rule itself is covered by lib/t_rex/swap_rules.test.ak.

const own = #"11111111111111111111111111111111111111111111111111111111"

const wallet_hash = #"22222222222222222222222222222222222222222222222222222222"

const owner_key = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const agent_key = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const wallet_token = "wallet"

fn limits() -> SwapLimits {
  SwapLimits {
    order_script: #"da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a",
    minswap_policy: #"d6aae2059baee188f74917493cf7637e679cd219bdfbbf4dcbeb1d0b",
    owner: from_verification_key(owner_key),
    max_swap: 50_000_000,
    max_batcher_fee: 2_000_000,
    max_slippage_bps: 100,
  }
}

fn spenders(data: Data) -> Pairs<ScriptHash, Data> {
  [Pair(own, data)]
}

fn wallet(lovelace: Int, data: Data) -> Output {
  Output {
    address: from_script(wallet_hash),
    value: assets.from_lovelace(lovelace)
      |> assets.add(wallet_hash, wallet_token, 1),
    datum: InlineDatum(WalletDatum { spenders: spenders(data), depositors: [] }),
    reference_script: None,
  }
}

fn publish(l: SwapLimits, data: Data) -> Bool {
  let tx = Transaction { ..placeholder, outputs: [wallet(2_000_000, data)] }
  let certificate: Certificate = RegisterCredential {
    credential: Script(own),
    deposit: Never,
  }
  swap_policy.swap_policy.publish(
    Script(wallet_hash),
    wallet_token,
    l,
    0,
    certificate,
    tx,
  )
}

fn spend(out_lovelace: Int, out_data: Data, extra: List<Output>) -> Bool {
  let tx = Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: OutputReference {
          transaction_id: #"02",
          output_index: 0,
        },
        output: wallet(100_000_000, 0),
      },
    ],
    outputs: [wallet(out_lovelace, out_data), ..extra],
  }
  swap_policy.swap_policy.withdraw(
    Script(wallet_hash),
    wallet_token,
    limits(),
    0,
    Script(own),
    tx,
  )
}

test publish_accepts_valid_limits() {
  publish(limits(), 0)
}

test publish_rejects_invalid_limits() fail {
  publish(SwapLimits { ..limits(), max_slippage_bps: 10_000 }, 0)
}

test publish_rejects_non_canonical_data() fail {
  publish(limits(), 1)
}

test withdraw_accepts_a_spend_without_outflow() {
  spend(100_000_000, 0, [])
}

test withdraw_rejects_lovelace_paid_to_the_agent() fail {
  let to_agent = Output {
    address: from_verification_key(agent_key),
    value: assets.from_lovelace(5_000_000),
    datum: NoDatum,
    reference_script: None,
  }
  spend(95_000_000, 0, [to_agent])
}

test withdraw_rejects_rewritten_data() fail {
  spend(100_000_000, 1, [])
}
