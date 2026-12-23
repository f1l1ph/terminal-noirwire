import { describe, expect, it } from "vitest";
import type { PriceCurve } from "@/lib/market-data/curve";
import { SOL, levels } from "./support/curveFixtures";
import { FIXED_POINT_SCALE, toFixedPoint } from "@/lib/trading/decimal";
import {
  bpsAsPercent,
  distanceDirection,
  priceForSize,
  type PriceForSizeInput,
} from "@/lib/trading/priceForSize";

const fp = toFixedPoint;

function walk(overrides: Partial<PriceForSizeInput>) {
  return priceForSize({
    curve: SOL,
    side: "buy",
    size: { unit: "base", amount: fp("0.333") },
    priceDecimals: 2,
    quoteDecimals: 2,
    ...overrides,
  });
}

describe("the price for a size in base units", () => {
  it("is the level's own price for a size exactly one level deep", () => {
    const result = walk({});
    expect(result?.averagePrice).toBe(fp("150.08"));
    expect(result?.worstPrice).toBe(fp("150.08"));
    expect(result?.filledBase).toBe(fp("0.333"));
    expect(result?.uncovered).toBe(0n);
  });

  it("averages across levels and names the furthest one reached", () => {
    const result = walk({ size: { unit: "base", amount: fp("0.666") } });
    expect(result?.averagePrice).toBe(fp("150.12"));
    expect(result?.worstPrice).toBe(fp("150.16"));
    expect(result?.distanceBps).toBe(8n);
    expect(result?.distanceCost).toBe(fp("0.08"));
  });

  it("takes only part of a level when the size ends inside it", () => {
    const result = walk({ size: { unit: "base", amount: fp("0.5") } });
    expect(result?.filledBase).toBe(fp("0.5"));
    expect(result?.worstPrice).toBe(fp("150.16"));
    expect(result?.uncovered).toBe(0n);
  });

  it("says how much of a size larger than every level together has no shown price", () => {
    const result = walk({ size: { unit: "base", amount: fp("1.5") } });
    expect(result?.filledBase).toBe(fp("0.999"));
    expect(result?.uncovered).toBe(fp("0.501"));
    expect(result?.worstPrice).toBe(fp("150.24"));
    expect(result?.averagePrice).toBe(fp("150.16"));
  });

  it("covers a size exactly as deep as every level together in full", () => {
    expect(walk({ size: { unit: "base", amount: fp("0.999") } })?.uncovered).toBe(0n);
  });

  it("prices nothing for a size of zero or less", () => {
    expect(walk({ size: { unit: "base", amount: 0n } })).toBeNull();
    expect(walk({ size: { unit: "base", amount: -fp("1") } })).toBeNull();
  });

  it("walks the bids for a seller, best first, and measures the distance below the market", () => {
    const result = walk({ side: "sell", size: { unit: "base", amount: fp("0.666") } });
    expect(result?.averagePrice).toBe(fp("149.88"));
    expect(result?.worstPrice).toBe(fp("149.84"));
    expect(result?.distanceBps).toBe(8n);
    expect(result?.distanceCost).toBe(fp("0.08"));
  });

  it("prices nothing on a side with no levels", () => {
    expect(walk({ curve: { ...SOL, asks: [] } })).toBeNull();
    expect(walk({ curve: { ...SOL, bids: [] }, side: "sell" })).toBeNull();
  });
});

describe("the price for a size given as a value in the quote currency", () => {
  it("spends the value across levels, the last one only in part", () => {
    const result = walk({ size: { unit: "quote", amount: fp("100") } });
    expect(result?.uncovered).toBe(0n);
    expect(result?.worstPrice).toBe(fp("150.24"));
    expect(result?.filledQuote).toBeLessThanOrEqual(fp("100"));
    expect(result?.filledQuote).toBeGreaterThan(fp("99.99"));
  });

  it("stops at a level that the value spends exactly", () => {
    const value = fp("150.08") * fp("0.333");
    const result = walk({
      size: { unit: "quote", amount: value / FIXED_POINT_SCALE },
    });
    expect(result?.filledBase).toBe(fp("0.333"));
    expect(result?.worstPrice).toBe(fp("150.08"));
    expect(result?.uncovered).toBe(0n);
  });

  it("says how much of a value beyond every level has no shown price", () => {
    const result = walk({ size: { unit: "quote", amount: fp("500") } });
    const shown = (fp("150.08") + fp("150.16") + fp("150.24")) * fp("0.333");
    expect(result?.filledQuote).toBe(shown / FIXED_POINT_SCALE);
    expect(result?.uncovered).toBe(fp("500") - shown / FIXED_POINT_SCALE);
  });

  it("gives a buyer the units rounded down and takes a seller's rounded up", () => {
    const curve: PriceCurve = {
      ...SOL,
      asks: levels(["3", "10"]),
      bids: levels(["3", "10"]),
    };
    const bought = walk({ curve, size: { unit: "quote", amount: fp("1") } });
    const sold = walk({ curve, side: "sell", size: { unit: "quote", amount: fp("1") } });
    expect(bought?.filledBase).toBe(333_333_333n);
    expect(sold?.filledBase).toBe(333_333_334n);
  });
});

describe("a limit price", () => {
  it("walks only the levels at or better than it", () => {
    const result = walk({
      size: { unit: "base", amount: fp("0.666") },
      limitPrice: fp("150.10"),
    });
    expect(result?.filledBase).toBe(fp("0.333"));
    expect(result?.uncovered).toBe(fp("0.333"));
  });

  it("includes a level exactly at the limit", () => {
    const result = walk({ size: { unit: "base", amount: fp("0.666") }, limitPrice: fp("150.16") });
    expect(result?.uncovered).toBe(0n);
  });

  it("prices nothing when no level reaches it, on either side", () => {
    expect(walk({ limitPrice: fp("150") })).toBeNull();
    expect(walk({ side: "sell", limitPrice: fp("150") })).toBeNull();
  });
});

describe("rounding, always against the trader", () => {
  /** Averages that land between display steps: a buy at 10.661, a sell at 10.669. */
  const BETWEEN: PriceCurve = {
    sequence: 1,
    referencePrice: fp("10.665"),
    reason: null,
    asks: levels(["10.66", "0.9"], ["10.67", "0.1"]),
    bids: levels(["10.67", "0.9"], ["10.66", "0.1"]),
  };

  it("rounds a buyer's average up and a seller's down at 2 decimals, never to the nearest", () => {
    const at = (side: "buy" | "sell") =>
      walk({ curve: BETWEEN, side, size: { unit: "base", amount: fp("1") } })?.averagePrice;
    expect(at("buy")).toBe(fp("10.67"));
    expect(at("sell")).toBe(fp("10.66"));
  });

  /** A third of the way: 32 / 3 for a buyer, 31 / 3 for a seller. */
  const THIRDS: PriceCurve = {
    sequence: 1,
    referencePrice: fp("10.5"),
    reason: null,
    asks: levels(["10", "1"], ["11", "2"]),
    bids: levels(["11", "1"], ["10", "2"]),
  };

  it.each([
    [2, "10.67", "10.33"],
    [3, "10.667", "10.333"],
    [5, "10.66667", "10.33333"],
    [8, "10.66666667", "10.33333333"],
  ])("rounds at %i display decimals", (decimals, buy, sell) => {
    const at = (side: "buy" | "sell") =>
      walk({
        curve: THIRDS,
        side,
        size: { unit: "base", amount: fp("3") },
        priceDecimals: decimals,
      })?.averagePrice;
    expect(at("buy")).toBe(fp(buy));
    expect(at("sell")).toBe(fp(sell));
  });

  it("rounds the distance up to the next whole basis point", () => {
    expect(walk({})?.distanceBps).toBe(6n);
    expect(walk({ side: "sell" })?.distanceBps).toBe(6n);
  });

  it("rounds the cost of the distance up to the cent", () => {
    expect(walk({})?.distanceCost).toBe(fp("0.03"));
  });

  it("claims less than the full improvement when the shown price beats the market", () => {
    const result = walk({ curve: { ...SOL, referencePrice: fp("150.1") } });
    expect(result?.distanceBps).toBe(-1n);
    expect(result?.distanceCost).toBe(0n);
  });

  it("never shows a buyer's total below what the levels cost, nor a seller's above", () => {
    let seed = 7;
    const next = (bound: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return BigInt(1 + (seed % bound));
    };
    for (let round = 0; round < 200; round += 1) {
      const asks = [0n, 1n, 2n].map((step) => ({
        price: 100n * FIXED_POINT_SCALE + step * next(999_999),
        size: next(5_000_000_000),
      }));
      const bids = [0n, 1n, 2n].map((step) => ({
        price: 100n * FIXED_POINT_SCALE - step * next(999_999),
        size: next(5_000_000_000),
      }));
      const curve = { ...SOL, referencePrice: 100n * FIXED_POINT_SCALE, asks, bids };
      const amount = next(9_000_000_000);
      for (const side of ["buy", "sell"] as const) {
        const priceDecimals = Number(next(8));
        const result = walk({ curve, side, size: { unit: "base", amount }, priceDecimals });
        if (!result) throw new Error("expected a fill");
        let left = amount;
        let exact = 0n;
        for (const level of side === "buy" ? asks : bids) {
          const taken = level.size < left ? level.size : left;
          exact += level.price * taken;
          left -= taken;
        }
        const shown = result.averagePrice * result.filledBase;
        if (side === "buy") expect(shown).toBeGreaterThanOrEqual(exact);
        else expect(shown).toBeLessThanOrEqual(exact);
      }
    }
  });
});

describe("without a reference price", () => {
  it("still prices the size, with no distance and no cost", () => {
    const result = walk({ curve: { ...SOL, referencePrice: null } });
    expect(result?.averagePrice).toBe(fp("150.08"));
    expect(result?.distanceBps).toBeNull();
    expect(result?.distanceCost).toBeNull();
  });
});

describe("the market price a distance is measured from", () => {
  const LAGGING: PriceCurve = {
    ...SOL,
    referencePrice: fp("150"),
    asks: levels(["150.06", "0.5"]),
    bids: levels(["149.94", "0.5"]),
  };

  it("measures the distance from the live mark when the curve's reference lags it", () => {
    const result = walk({ curve: LAGGING, markPrice: fp("149.83") });
    expect(result?.distanceBps).toBe(16n);
    expect(result?.distanceCost).toBe(fp("0.08"));
    expect(result?.marketPrice).toBe(fp("149.83"));
  });

  it("measures a seller's distance from a live mark above the reference", () => {
    const result = walk({ curve: LAGGING, side: "sell", markPrice: fp("150.2") });
    expect(result?.marketPrice).toBe(fp("150.2"));
    expect(result?.distanceBps).toBe(18n);
  });

  it("keeps the reference when the live mark is better for the trader", () => {
    expect(walk({ curve: LAGGING, markPrice: fp("150.03") })?.marketPrice).toBe(fp("150"));
    const sold = walk({ curve: LAGGING, side: "sell", markPrice: fp("149.97") });
    expect(sold?.marketPrice).toBe(fp("150"));
    expect(sold?.distanceBps).toBe(4n);
  });

  it("measures from the live mark alone when the curve has no reference", () => {
    const result = walk({ curve: { ...LAGGING, referencePrice: null }, markPrice: fp("150.03") });
    expect(result?.marketPrice).toBe(fp("150.03"));
    expect(result?.distanceBps).toBe(2n);
  });
});

describe("how a distance reads", () => {
  it("is a two-decimal percent without its sign", () => {
    expect(bpsAsPercent(8n)).toBe("0.08%");
    expect(bpsAsPercent(150n)).toBe("1.50%");
    expect(bpsAsPercent(-3n)).toBe("0.03%");
  });

  it("is above the market for a buyer paying more and below it for a seller getting less", () => {
    expect(distanceDirection("buy", 8n)).toBe("above");
    expect(distanceDirection("sell", 8n)).toBe("below");
    expect(distanceDirection("buy", -2n)).toBe("below");
    expect(distanceDirection("sell", -2n)).toBe("above");
    expect(distanceDirection("buy", 0n)).toBeNull();
  });
});
