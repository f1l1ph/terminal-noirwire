import { describe, expect, it } from "vitest";
import { priceDecimalsOf, shownPriceDecimals } from "@/lib/market-data/precision";
import { formatDecimal } from "@/lib/format";

describe("the decimals a market's prices are shown with", () => {
  it.each([
    { tickSize: "0.010000", priceDecimals: 2, price: "150.123456", shown: "150.12" },
    { tickSize: "0.002000", priceDecimals: 3, price: "22.123456", shown: "22.123" },
    { tickSize: "0.000010", priceDecimals: 5, price: "0.123456", shown: "0.12346" },
    { tickSize: "0.00000001", priceDecimals: 8, price: "0.000123456", shown: "0.00012346" },
  ])(
    "uses the venue's $priceDecimals when it sends them",
    ({ tickSize, priceDecimals, price, shown }) => {
      const market = { tickSize, priceDecimals };
      expect(shownPriceDecimals(market)).toBe(priceDecimals);
      expect(formatDecimal(price, shownPriceDecimals(market))).toBe(shown);
    },
  );

  it("shows more digits than the tick when the venue asks for them", () => {
    expect(shownPriceDecimals({ tickSize: "10.000000", priceDecimals: 2 })).toBe(2);
  });

  it("falls back to the tick's decimals when the venue sends none", () => {
    expect(shownPriceDecimals({ tickSize: "0.010000" })).toBe(2);
    expect(shownPriceDecimals({ tickSize: "0.250000" })).toBe(2);
    expect(shownPriceDecimals({ tickSize: "10.000000" })).toBe(0);
  });

  it("never shows fewer digits than the tick has, so an order price is never rounded", () => {
    expect(shownPriceDecimals({ tickSize: "0.001000", priceDecimals: 2 })).toBe(3);
  });

  it("leaves the order math on the tick's decimals", () => {
    expect(priceDecimalsOf({ tickSize: "10.000000" })).toBe(0);
  });
});
