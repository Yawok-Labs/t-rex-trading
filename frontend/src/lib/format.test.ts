import { describe, expect, it } from "vitest";

import { en } from "../i18n/en";
import { ago, minAmount } from "./format";

describe("ago", () => {
  const now = 1_000_000_000_000;
  const before = (seconds: number) => ago(now / 1000 - seconds, en.ago, now);

  it("uses the largest whole unit", () => {
    expect([30, 90, 3600 * 5, 3600 * 49].map(before)).toEqual([
      "just now",
      "1 min ago",
      "5 h ago",
      "2 d ago",
    ]);
  });

  it("does not show a block from a clock slightly ahead as negative", () => {
    expect(before(-20)).toBe("just now");
  });
});

describe("minAmount", () => {
  it("cuts to two decimals without ever showing more than there is", () => {
    expect(minAmount(420_669_999n)).toBe("420.66 MIN");
    expect(minAmount(1_234_000_000n)).toBe("1,234 MIN");
    expect(minAmount(999_999n)).toBe("0.999999 MIN");
  });
});
