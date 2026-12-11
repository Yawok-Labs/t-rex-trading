//// Delegated spender (withdraw-0) of the vault: an IOG contracts-library smart
//// wallet. Registered on the vault by its owner, it runs on every vault spend
//// and allows only Minswap V2 swaps that pay the owner, within the owner's
//// limits. Stateless: its entry in the wallet datum is the canonical `0`.

use cardano/address.{Credential, Script}
use cardano/assets.{AssetName}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use t_rex/swap_rules.{SwapLimits, limits_valid, swaps_only}

validator swap_policy(
  wallet: Credential,
  wallet_token_name: AssetName,
  limits: SwapLimits,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      fn(d) { limits_valid(limits) && withdrawal.stateless_data_valid(d) },
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(t) { swaps_only(t, wallet, wallet_token_name, limits) },
    )
  }

  else(_) {
    fail
  }
}
