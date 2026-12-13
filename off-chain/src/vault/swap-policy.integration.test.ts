import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import type { MeshWallet, NativeScript, NetworkInput, PartEntry } from "@meshsdk/core";
import {
  deserializeAddress,
  mConStr0,
  mConStr1,
  mint,
  output,
  referenceInput,
  resolveNativeScriptHash,
  TxBuilder,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { bundledBlueprint } from "../contract.js";
import { MinswapV2Client } from "../minswap/client.js";
import type { MinswapV2Deployment } from "../minswap/config.js";
import {
  parseSwapExactInOrderDatum,
  type SwapExactInOrder,
  swapExactInOrderDatum,
} from "../minswap/datum.js";
import { amountOut, applySlippage, type Asset, lpAssetName } from "../minswap/math.js";
import { resolveNetwork, waitForTx } from "../node.js";
import { canRun, fundedWallet, indexerUrl, adminUrl, signAndSubmit } from "../testing/devnet.js";
import { type SwapLimits, swapOnlyDatum, swapPolicyScript, vaultSwapParts } from "./swap-policy.js";
import {
  agentSpendParts,
  closeVaultParts,
  depositParts,
  findByToken,
  launchConfigParts,
  mintVaultParts,
  vaultScripts,
} from "./vault.js";

// Gate P3 on a local Yaci devnet: a vault whose only spender is `swap_policy`.
// Minswap does not run on the devnet, so the test stands in a pool: a UTxO
// carrying a pool authentication token ("MSP") under a policy the test
// controls, with a Minswap V2 pool datum. The owner's limits name that policy.
// The agent places a valid order; every way of bending it is rejected.

const ADA = 1_000_000n;
const MSP = "4d5350";
const TOKEN: Asset = {
  policyId: "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72",
  assetName: "4d494e",
};
const LOVELACE: Asset = { policyId: "", assetName: "" };
const RESERVE_A = 1_000_000n * ADA;
const RESERVE_B = 2_000_000n * ADA;
const FEE_A = 100n;
const SLIPPAGE_BPS = 100;

const keyHashOf = (address: string) => deserializeAddress(address).pubKeyHash;

function poolDatum() {
  return mConStr0([
    mConStr0([]),
    mConStr0([LOVELACE.policyId, LOVELACE.assetName]),
    mConStr0([TOKEN.policyId, TOKEN.assetName]),
    1_000_000n,
    RESERVE_A,
    RESERVE_B,
    FEE_A,
    FEE_A,
    mConStr1([]),
    mConStr0([]),
  ]);
}

(canRun ? describe : describe.skip)("swap_policy on a Yaci devnet", () => {
  it("lets the agent swap from the vault only into owner-paying Minswap orders", async () => {
    if (bundledBlueprint === null) throw new Error("no bundled blueprint");
    const blueprint = bundledBlueprint;
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const owner = await fundedWallet(provider);
    const agent = await fundedWallet(provider, "100");
    const ownerKeyHash = keyHashOf(owner.address);
    const agentKeyHash = keyHashOf(agent.address);

    const network: NetworkInput = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: owner.words,
      },
      provider,
    );
    const builder = new TxBuilder({ network, provider });
    const submit = async (payer: MeshWallet, parts: PartEntry[]) => {
      const hash = await signAndSubmit(await builder.build(parts, { payer }));
      await waitForTx(provider, hash);
      return hash;
    };
    const outputOf = async (txHash: string, address: string, unit: string) => {
      const found = findByToken(await provider.fetchUTxOs(txHash), address, unit);
      if (found === undefined) throw new Error(`no ${unit} output at ${address} in ${txHash}`);
      return found;
    };

    // 1. A stand-in pool, authenticated by a token under the owner's policy.
    const poolPolicyScript: NativeScript = { type: "sig", keyHash: ownerKeyHash };
    const poolPolicy = resolveNativeScriptHash(poolPolicyScript);
    const poolHash = await submit(owner.wallet, [
      mint.native({ script: poolPolicyScript, assets: { [MSP]: 1n } }),
      output({
        address: owner.address,
        value: { lovelace: 5n * ADA, [poolPolicy + MSP]: 1n },
        datum: { type: "inline", data: poolDatum() },
      }),
    ]);
    const pool = await outputOf(poolHash, owner.address, poolPolicy + MSP);

    const minswap: MinswapV2Deployment = {
      orderScriptHash: "da9525463841173ad1230b1d5a1b5d0a3116bbdeb4412327148a1b7a",
      orderEnterpriseAddress: "",
      orderReferenceScript: { txHash: "", outputIndex: 0 },
      poolAddress: owner.address,
      poolAuthenAsset: poolPolicy + MSP,
      lpPolicyId: poolPolicy,
      defaultBatcherFee: 2n * ADA,
    };
    const client = new MinswapV2Client(minswap, provider, network, 0);
    const orderAddress = client.orderAddressFor(owner.address);

    // 2. The owner's config (agent 1-of-1) and a vault guarded by swap_policy.
    const [configSeed] = await owner.wallet.getUtxos();
    if (configSeed === undefined) throw new Error("owner has no UTxO");
    const base = { configSeed: configSeed.input, ownerKeyHash, applyDelayMs: 0 };
    const configScripts = vaultScripts({ ...base, vaultSeed: configSeed.input }, 0);
    const configUnit = configScripts.configPolicy + SETTINGS_TOKEN_NAME;
    const launchHash = await submit(
      owner.wallet,
      launchConfigParts({
        scripts: configScripts,
        seedUtxo: configSeed,
        ownerKeyHash,
        config: { members: [agentKeyHash], threshold: 1 },
      }),
    );
    const configUtxo = await outputOf(launchHash, configScripts.configAddress, configUnit);

    const [vaultSeed] = await owner.wallet.getUtxos();
    if (vaultSeed === undefined) throw new Error("owner has no UTxO");
    const scripts = vaultScripts({ ...base, vaultSeed: vaultSeed.input }, 0);
    const limits: SwapLimits = {
      orderScriptHash: minswap.orderScriptHash,
      minswapPolicy: poolPolicy,
      owner: owner.address,
      maxSwap: 50n * ADA,
      maxBatcherFee: 2n * ADA,
      maxSlippageBps: SLIPPAGE_BPS,
    };
    const policy = swapPolicyScript(blueprint, scripts.walletHash, limits);
    const datum = swapOnlyDatum(policy);

    const mintHash = await submit(
      owner.wallet,
      mintVaultParts({
        scripts,
        seedUtxo: vaultSeed,
        ownerKeyHash,
        datum,
        spenderScripts: [policy],
        networkId: 0,
      }),
    );
    let vault = await outputOf(mintHash, scripts.walletAddress, scripts.vaultUnit);
    const depositHash = await submit(
      owner.wallet,
      depositParts({ scripts, walletUtxo: vault, datum, lovelace: 100n * ADA }),
    );
    vault = await outputOf(depositHash, scripts.walletAddress, scripts.vaultUnit);

    // 3. Orders: the honest one, and variations of it.
    const lpAsset: Asset = { policyId: poolPolicy, assetName: lpAssetName(LOVELACE, TOKEN) };
    const orderFor = (swap: bigint, slippageBps = SLIPPAGE_BPS): SwapExactInOrder => ({
      cancellerKeyHash: ownerKeyHash,
      refundReceiver: owner.address,
      successReceiver: owner.address,
      lpAsset,
      aToB: true,
      swapAmount: swap,
      minimumReceive: applySlippage(
        amountOut({
          reserveIn: RESERVE_A,
          reserveOut: RESERVE_B,
          amountIn: swap,
          feeNumerator: FEE_A,
        }),
        slippageBps,
      ),
      maxBatcherFee: 2n * ADA,
      killable: true,
    });
    const swapParts = (order: SwapExactInOrder, withPool = true) => {
      const parts = vaultSwapParts({
        scripts,
        walletUtxo: vault,
        configUtxo,
        datum,
        policy,
        pool,
        orderAddress,
        order,
        agentKeyHash,
      });
      return withPool ? parts : parts.slice(0, -1);
    };

    // Rejected: the agent is paid instead of the owner.
    await expect(
      submit(agent.wallet, swapParts({ ...orderFor(10n * ADA), successReceiver: agent.address })),
    ).rejects.toThrow();
    // Rejected: the agent may cancel the order (and so redirect its refund).
    await expect(
      submit(agent.wallet, swapParts({ ...orderFor(10n * ADA), cancellerKeyHash: agentKeyHash })),
    ).rejects.toThrow();
    // Rejected: the minimum output is further below the pool's quote than allowed.
    await expect(
      submit(agent.wallet, swapParts(orderFor(10n * ADA, SLIPPAGE_BPS + 1))),
    ).rejects.toThrow();
    // Rejected: more than the owner's per-transaction cap.
    await expect(submit(agent.wallet, swapParts(orderFor(51n * ADA)))).rejects.toThrow();
    // Rejected: no pool to check the price against.
    await expect(submit(agent.wallet, swapParts(orderFor(10n * ADA), false))).rejects.toThrow();
    // Rejected: an order without the ADA its output needs, which no batcher would fill.
    const short = orderFor(10n * ADA);
    await expect(
      submit(agent.wallet, [
        ...agentSpendParts({
          scripts,
          walletUtxo: vault,
          configUtxo,
          datum,
          payouts: [
            {
              address: orderAddress,
              value: [
                {
                  unit: "lovelace",
                  quantity: (short.swapAmount + short.maxBatcherFee).toString(),
                },
              ],
              datum: swapExactInOrderDatum(short),
            },
          ],
          signers: [agentKeyHash],
          spenderScripts: [policy],
        }),
        referenceInput({ utxo: pool }),
      ]),
    ).rejects.toThrow();
    // Rejected: vault lovelace paid straight to the agent.
    await expect(
      submit(
        agent.wallet,
        agentSpendParts({
          scripts,
          walletUtxo: vault,
          configUtxo,
          datum,
          payouts: [
            {
              address: agent.address,
              value: [{ unit: "lovelace", quantity: (5n * ADA).toString() }],
            },
          ],
          signers: [agentKeyHash],
          spenderScripts: [policy],
        }),
      ),
    ).rejects.toThrow();

    // Accepted: the honest order, signed by the agent alone.
    const order = orderFor(10n * ADA);
    const swapHash = await submit(agent.wallet, swapParts(order));
    const outs = await provider.fetchUTxOs(swapHash);
    const placed = outs.find((u) => u.output.address === orderAddress);
    if (placed?.output.plutusData === undefined) throw new Error("no order output");
    expect(parseSwapExactInOrderDatum(placed.output.plutusData, 0)).toEqual(order);
    vault = await outputOf(swapHash, scripts.walletAddress, scripts.vaultUnit);

    // 4. The owner closes the vault and deregisters the spender.
    const closeHash = await submit(
      owner.wallet,
      closeVaultParts({ scripts, walletUtxo: vault, ownerKeyHash, spenderScripts: [policy] }),
    );
    const left = await provider.fetchUTxOs(closeHash);
    expect(left.some((u) => u.output.address === scripts.walletAddress)).toBe(false);
  }, 900_000);
});
