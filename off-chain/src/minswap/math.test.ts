import { describe, expect, it } from "vitest";

import { ADA, amountOut, applySlippage, assetUnit, lpAssetName, sortAssets } from "./math.js";

describe("amountOut", () => {
  it("matches the constant-product formula with the fee on the input", () => {
    // 9970 * 1e6 * 2e6 / (10000 * 1e6 + 9970 * 1e6) = 998497.7..., rounded down
    expect(
      amountOut({
        reserveIn: 1_000_000n,
        reserveOut: 2_000_000n,
        amountIn: 1_000_000n,
        feeNumerator: 30n,
      }),
    ).toBe(998_497n);
  });

  it("rounds down", () => {
    expect(amountOut({ reserveIn: 3n, reserveOut: 10n, amountIn: 1n, feeNumerator: 0n })).toBe(2n);
  });

  it("never drains the pool", () => {
    const out = amountOut({
      reserveIn: 10n,
      reserveOut: 1_000n,
      amountIn: 10n ** 30n,
      feeNumerator: 0n,
    });
    expect(out).toBeLessThan(1_000n);
  });

  it.each([
    [{ reserveIn: 0n, reserveOut: 1n, amountIn: 1n, feeNumerator: 0n }, /Reserves/],
    [{ reserveIn: 1n, reserveOut: 1n, amountIn: 0n, feeNumerator: 0n }, /Amount in/],
    [{ reserveIn: 1n, reserveOut: 1n, amountIn: 1n, feeNumerator: 10_000n }, /Fee/],
    [{ reserveIn: 1n, reserveOut: 1n, amountIn: 1n, feeNumerator: -1n }, /Fee/],
  ])("rejects invalid input %#", (params, error) => {
    expect(() => amountOut(params)).toThrow(error);
  });
});

describe("applySlippage", () => {
  it("reduces by basis points, rounding down", () => {
    expect(applySlippage(10_000n, 50)).toBe(9_950n);
    expect(applySlippage(999n, 100)).toBe(989n);
    expect(applySlippage(1_000n, 0)).toBe(1_000n);
  });

  it.each([-1, 10_000, 0.5])("rejects %s", (bps) => {
    expect(() => applySlippage(1n, bps)).toThrow(RangeError);
  });
});

describe("lpAssetName", () => {
  // Vector from Minswap's own test, `test_compute_lp_asset_name` in lib/amm_dex_v2/utils.ak
  // (mainnet MIN).
  const MAINNET_MIN = {
    policyId: "29d222ce763455e3d7a09a665ce554f00ac89d2e99a1a83d267170c6",
    assetName: "4d494e",
  };

  it("matches Minswap's on-chain test vector", () => {
    expect(lpAssetName(ADA, MAINNET_MIN)).toBe(
      "82e2b1fd27a7712a1a9cf750dfbea1a5778611b20e06dd6a611df7a643f8cb75",
    );
  });

  it("does not depend on argument order", () => {
    expect(lpAssetName(MAINNET_MIN, ADA)).toBe(lpAssetName(ADA, MAINNET_MIN));
  });
});

describe("sortAssets and assetUnit", () => {
  it("puts ADA first", () => {
    const token = { policyId: "00".repeat(28), assetName: "" };
    expect(sortAssets(token, ADA)).toEqual([ADA, token]);
  });

  it("names ADA lovelace and tokens by policy id + name", () => {
    expect(assetUnit(ADA)).toBe("lovelace");
    expect(assetUnit({ policyId: "ab", assetName: "cd" })).toBe("abcd");
  });
});
