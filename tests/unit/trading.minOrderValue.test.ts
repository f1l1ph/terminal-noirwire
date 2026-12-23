import { describe, expect, it } from "vitest";
import { describeFieldError, minimumOrderValue, validateOrder } from "@/lib/trading/validation";
import type { MarketInfo } from "@/lib/market-data/types";

const NOW = 1_000_000;
const MARK = { price: "10.000000", time: NOW };

const MARKET: MarketInfo = {
  id: "NHYPE-PERP",
  kind: "perp",
  base: "HYPE",
  quote: "nUSD",
  tickSize: "0.002000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "10.000000",
  markPriceUpdatedAtMs: NOW,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
  minOrderNotional: "1.000000",
};

const check = (size: string, market: MarketInfo = MARKET) =>
  validateOrder({ price: "10.000", size }, market, MARK, NOW);

describe("the market's listed minimum order value", () => {
  it("accepts an order worth exactly the minimum", () => {
    expect(check("0.100").valid).toBe(true);
  });

  it("refuses an order one lot under it, through the quantity field", () => {
    const result = check("0.099");
    expect(result.valid).toBe(false);
    expect(result.errors.quantity).toBe("notionalBelowMinimum");
  });

  it("names the minimum and the quote asset in the refusal", () => {
    const text = describeFieldError("notionalBelowMinimum", MARKET);
    expect(text).toContain("1 nUSD");
  });

  it("checks nothing when the market lists no minimum", () => {
    expect(check("0.001", { ...MARKET, minOrderNotional: undefined }).valid).toBe(true);
  });
});

describe("the minimum order value enforced", () => {
  it("is the larger of the listed one and the market account's own", () => {
    expect(minimumOrderValue(MARKET, { minNotional: "5.000000" })).toBe("5.000000");
    expect(minimumOrderValue(MARKET, { minNotional: "0.500000" })).toBe("1.000000");
    expect(check("0.400").valid).toBe(true);
    expect(
      validateOrder({ price: "10.000", size: "0.400" }, MARKET, MARK, NOW, false, {
        bandBps: 10_000,
        minSize: "0",
        minNotional: "5.000000",
      }).errors.quantity,
    ).toBe("notionalBelowMinimum");
  });

  it("is whichever one is known, and none when neither is", () => {
    expect(minimumOrderValue({}, { minNotional: "2.000000" })).toBe("2.000000");
    expect(minimumOrderValue(MARKET)).toBe("1.000000");
    expect(minimumOrderValue({})).toBeNull();
  });

  it("ignores a listed minimum it cannot read rather than refusing every order", () => {
    expect(minimumOrderValue({ minOrderNotional: "one dollar" })).toBeNull();
    expect(check("0.001", { ...MARKET, minOrderNotional: "one dollar" }).valid).toBe(true);
  });
});
