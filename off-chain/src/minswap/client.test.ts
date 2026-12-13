import type { UTxO } from "@meshsdk/core";
import {
  deserializeAddress,
  mBool,
  mConStr0,
  mConStr1,
  pubKeyAddress,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { consumedBy, MinswapV2Client, settlementOf, paymentKeyHashOf } from "./client.js";
import { MINSWAP_V2_PREPROD as D, PREPROD_MIN } from "./config.js";
import { swapExactInOrderDatum } from "./datum.js";
import realPool from "./fixtures/preprod-ada-min-pool.json" with { type: "json" };
import { ADA, type Asset, lpAssetName } from "./math.js";

const KEY = "9493315cd92eb5d8c4304e67b7e16ae36d61d34502694657811a2c8e";
const STAKE = "b2c728d3861e164cab28cb8f006448139c8f1740ffb8e7aa9e5232dc";
const OWNER = serializeAddressObj(pubKeyAddress(KEY, STAKE), 0);
const LP_UNIT = D.lpPolicyId + lpAssetName(ADA, PREPROD_MIN);

function poolDatum(a: Asset, b: Asset, reserveA: bigint, reserveB: bigint): string {
  const asset = (x: Asset) => mConStr0([x.policyId, x.assetName]);
  return serializeData(
    mConStr0([
      mConStr0([mConStr1([STAKE])]),
      asset(a),
      asset(b),
      1_000n,
      reserveA,
      reserveB,
      100n,
      30n,
      mConStr1([]),
      mBool(false),
    ]),
    "Mesh",
  );
}

function utxo(
  txHash: string,
  amount: { unit: string; quantity: string }[],
  plutusData?: string,
): UTxO {
  return {
    input: { txHash, outputIndex: 1 },
    output: { address: D.poolAddress, amount, ...(plutusData === undefined ? {} : { plutusData }) },
  };
}

function clientWith(utxos: UTxO[]): MinswapV2Client {
  const provider = {
    fetchAddressUTxOs: (_address: string, asset?: string) =>
      Promise.resolve(
        utxos.filter((u) => asset === undefined || u.output.amount.some((a) => a.unit === asset)),
      ),
  };
  return new MinswapV2Client(D, provider as never, "preprod", 0);
}

const authen = { unit: D.poolAuthenAsset, quantity: "1" };
const lp = { unit: LP_UNIT, quantity: "9223370070247104112" };

describe("MinswapV2Client.findAdaPool", () => {
  const real = utxo(
    "aa".repeat(32),
    [{ unit: "lovelace", quantity: "1" }, authen, lp],
    realPool.cbor,
  );
  // A pool trading ADA against the ADA/MIN LP token holds that LP token too.
  const decoy = utxo(
    "bb".repeat(32),
    [{ unit: "lovelace", quantity: "1" }, authen, lp],
    poolDatum(ADA, { policyId: D.lpPolicyId, assetName: lpAssetName(ADA, PREPROD_MIN) }, 5n, 6n),
  );
  // Holds the LP token but is not authenticated as a pool.
  const fake = utxo(
    "cc".repeat(32),
    [{ unit: "lovelace", quantity: "1" }, lp],
    poolDatum(ADA, PREPROD_MIN, 1n, 1n),
  );

  it("picks the pool whose datum names exactly ADA and the token", async () => {
    const pool = await clientWith([decoy, fake, real]).findAdaPool(PREPROD_MIN);
    expect(pool.utxo.input.txHash).toBe("aa".repeat(32));
    expect(pool.state.reserveA).toBe(403_483_953_207n);
  });

  it("fails when only decoys or unauthenticated outputs hold the LP token", async () => {
    await expect(clientWith([decoy, fake]).findAdaPool(PREPROD_MIN)).rejects.toThrow(/No Minswap/);
  });

  it("fails when two authenticated pools claim the pair", async () => {
    const twin = utxo("dd".repeat(32), real.output.amount, realPool.cbor);
    await expect(clientWith([real, twin]).findAdaPool(PREPROD_MIN)).rejects.toThrow(/Several/);
  });
});

describe("MinswapV2Client quotes and orders", () => {
  const client = clientWith([]);
  const pool = {
    utxo: utxo("aa".repeat(32), []),
    state: {
      assetA: ADA,
      assetB: PREPROD_MIN,
      totalLiquidity: 1n,
      reserveA: 1_000_000_000n,
      reserveB: 2_000_000_000n,
      feeANumerator: 100n,
      feeBNumerator: 30n,
      allowDynamicFee: false,
    },
    lpAsset: { policyId: D.lpPolicyId, assetName: lpAssetName(ADA, PREPROD_MIN) },
  };

  it("quotes with fee A for ADA in and applies slippage", () => {
    const quote = client.quoteAdaIn(pool, 10_000_000n, 100);
    // 9900 * 1e7 * 2e9 / (10000 * 1e9 + 9900 * 1e7) = 19605901.5..., rounded down
    expect(quote.expectedOut).toBe(19_605_901n);
    expect(quote.minimumReceive).toBe(19_409_841n);
    expect(quote.feeNumerator).toBe(100n);
  });

  it("refuses a swap too small to receive anything", () => {
    const shallow = { ...pool, state: { ...pool.state, reserveB: 1_000n } };
    expect(() => client.quoteAdaIn(shallow, 1n, 0)).toThrow(/too small/);
  });

  it("places the order at the order script with the owner's stake credential", () => {
    const address = deserializeAddress(client.orderAddressFor(OWNER));
    expect(address.scriptHash).toBe(D.orderScriptHash);
    expect(address.stakeCredentialHash).toBe(STAKE);
  });

  it("uses the enterprise order address for an owner without stake credential", () => {
    const enterprise = serializeAddressObj(pubKeyAddress(KEY), 0);
    expect(client.orderAddressFor(enterprise)).toBe(D.orderEnterpriseAddress);
  });

  it("makes the owner the canceller and both receivers", () => {
    const quote = client.quoteAdaIn(pool, 10_000_000n, 100);
    const order = client.swapOrderFor(OWNER, pool, quote);
    expect(order).toMatchObject({
      cancellerKeyHash: KEY,
      refundReceiver: OWNER,
      successReceiver: OWNER,
      aToB: true,
      killable: true,
      maxBatcherFee: D.defaultBatcherFee,
    });
    // 10 ADA swapped, 2 ADA batcher fee, 2 ADA for the output that carries the tokens.
    expect(MinswapV2Client.lockedLovelace(order)).toBe(14_000_000n);
  });

  it("refuses to cancel an order whose canceller is someone else", async () => {
    const quote = client.quoteAdaIn(pool, 10_000_000n, 100);
    const order = { ...client.swapOrderFor(OWNER, pool, quote), cancellerKeyHash: "00".repeat(28) };
    const orderUtxo = utxo(
      "ee".repeat(32),
      [],
      serializeData(swapExactInOrderDatum(order), "Mesh"),
    );
    await expect(client.buildCancel({} as never, OWNER, orderUtxo)).rejects.toThrow(
      /not the canceller/,
    );
  });
});

describe("MinswapV2Client.orderStatus", () => {
  const ORDER_TX = "11".repeat(32);
  const orderAddress = clientWith([]).orderAddressFor(OWNER);
  const order = {
    cancellerKeyHash: KEY,
    refundReceiver: OWNER,
    successReceiver: OWNER,
    lpAsset: { policyId: D.lpPolicyId, assetName: lpAssetName(ADA, PREPROD_MIN) },
    aToB: true,
    swapAmount: 10_000_000n,
    minimumReceive: 1n,
    maxBatcherFee: 2_000_000n,
    killable: true,
  };
  const orderUtxo: UTxO = {
    input: { txHash: ORDER_TX, outputIndex: 0 },
    output: {
      address: orderAddress,
      amount: [{ unit: "lovelace", quantity: "12000000" }],
      plutusData: serializeData(swapExactInOrderDatum(order), "Mesh"),
    },
  };
  const change: UTxO = {
    input: { txHash: ORDER_TX, outputIndex: 1 },
    output: { address: OWNER, amount: [{ unit: "lovelace", quantity: "5" }] },
  };

  function statusClient(opts: {
    unspent: boolean;
    consumedBy?: string;
    spenderTouchesPool?: boolean;
  }) {
    const spender = "22".repeat(32);
    const provider = {
      fetchUTxOs: (hash: string) =>
        Promise.resolve(
          hash === ORDER_TX
            ? [orderUtxo, change]
            : [
                {
                  input: { txHash: spender, outputIndex: 0 },
                  output: {
                    address: opts.spenderTouchesPool === true ? D.poolAddress : OWNER,
                    amount: [],
                  },
                },
              ],
        ),
      fetchAddressUTxOs: (address: string) =>
        Promise.resolve(address === orderAddress && opts.unspent ? [orderUtxo] : []),
      // A provider may still report the output as unspent here after it was spent.
      get: () =>
        Promise.resolve({
          outputs: [{ output_index: 0, consumed_by_tx: opts.consumedBy ?? null }],
        }),
    };
    return new MinswapV2Client(D, provider as never, "preprod", 0);
  }

  it("reports a pending order with its decoded datum", async () => {
    const status = await statusClient({ unspent: true }).orderStatus(ORDER_TX);
    expect(status).toMatchObject({ kind: "pending", order: { swapAmount: 10_000_000n } });
  });

  it("trusts the unspent set over a stale consumed_by_tx", async () => {
    const status = await statusClient({ unspent: false }).orderStatus(ORDER_TX);
    expect(status).toEqual({ kind: "spent" });
  });

  it("tells a refund by a batch from a cancel by the pool output", async () => {
    const spender = "22".repeat(32);
    await expect(
      statusClient({ unspent: false, consumedBy: spender, spenderTouchesPool: true }).orderStatus(
        ORDER_TX,
      ),
    ).resolves.toEqual({ kind: "spent", spentBy: spender, settlement: "refunded" });
    await expect(
      statusClient({ unspent: false, consumedBy: spender }).orderStatus(ORDER_TX),
    ).resolves.toEqual({ kind: "spent", spentBy: spender, settlement: "cancelled" });
  });

  it("calls an order filled only when its receiver got at least the minimum", () => {
    const out = (address: string, amount: UTxO["output"]["amount"]): UTxO => ({
      input: { txHash: "33".repeat(32), outputIndex: 0 },
      output: { address, amount },
    });
    const pool = out(D.poolAddress, []);
    const min = { ...order, minimumReceive: 100n };
    const paid = (quantity: string, to = OWNER) => [
      out(to, [
        { unit: "lovelace", quantity: "2000000" },
        { unit: PREPROD_MIN.policyId + PREPROD_MIN.assetName, quantity },
      ]),
      pool,
    ];
    expect(settlementOf(min, paid("100"), D.poolAddress)).toBe("filled");
    expect(settlementOf(min, paid("99"), D.poolAddress)).toBe("refunded");
    expect(settlementOf(min, paid("100", D.orderEnterpriseAddress), D.poolAddress)).toBe(
      "refunded",
    );
    // The ADA refund is larger than the token minimum: lovelace must not count as a fill.
    const refund = [out(OWNER, [{ unit: "lovelace", quantity: "10000000" }]), pool];
    expect(settlementOf(min, refund, D.poolAddress)).toBe("refunded");
  });

  it("finds no order in a transaction without an order output", async () => {
    const provider = { fetchUTxOs: () => Promise.resolve([change]) };
    const client = new MinswapV2Client(D, provider as never, "preprod", 0);
    await expect(client.orderStatus(ORDER_TX)).resolves.toEqual({ kind: "not-found" });
  });
});

describe("helpers", () => {
  it("reads the payment key hash of a key address", () => {
    expect(paymentKeyHashOf(OWNER)).toBe(KEY);
  });

  it("reads consumed_by_tx for one output", () => {
    const body = {
      outputs: [
        { output_index: 0, consumed_by_tx: null },
        { output_index: 1, consumed_by_tx: "ff".repeat(32) },
      ],
    };
    expect(consumedBy(body, 1)).toBe("ff".repeat(32));
    expect(consumedBy(body, 0)).toBeUndefined();
    expect(consumedBy(null, 0)).toBeUndefined();
  });
});
