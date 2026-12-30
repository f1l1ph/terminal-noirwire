import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FillLimitNotice } from "@/components/FillLimitNotice";
import { PriceForSizeLine } from "@/components/PriceForSizeLine";
import type { PriceCurve } from "@/lib/market-data/curve";
import { placedToResult } from "@/lib/rollup/outcome";
import { RESULT_STATUS_CODE, type OrderResult, type Placed, type View } from "@/lib/rollup/sdk";
import { marketUnitsFromLotSize } from "@/lib/rollup/units";
import { toFixedPoint } from "@/lib/trading/decimal";
import {
  FILL_LIMIT_LINE,
  fillableSize,
  fillLimitNotice,
  fillLimitRest,
  MAKERS_PER_ORDER,
  restPrefill,
} from "@/lib/trading/fillLimit";
import { priceForSize } from "@/lib/trading/priceForSize";
import { ticketSizePrice, type TicketSizePrice } from "@/lib/trading/ticketSizePrice";
import type { NewOrderInput, PlaceOrderResult } from "@/lib/trading/types";

const fp = toFixedPoint;

/** Ten asks of one SOL each, from 100.00 up by 0.10, and one bid. */
const TEN_ASKS: PriceCurve = {
  sequence: 1,
  referencePrice: fp("99.95"),
  reason: null,
  bids: [{ price: fp("99.90"), size: fp("1") }],
  asks: Array.from({ length: 10 }, (_, index) => ({
    price: fp((100 + index / 10).toFixed(2)),
    size: fp("1"),
  })),
};

function sizePrice(quantity: string, over: Partial<Parameters<typeof ticketSizePrice>[0]> = {}) {
  return ticketSizePrice({
    curve: TEN_ASKS,
    side: "buy",
    orderType: "market",
    quantity: fp(quantity),
    limitPrice: fp("110"),
    priceDecimals: 2,
    quoteDecimals: 2,
    makersPerOrder: MAKERS_PER_ORDER,
    ...over,
  });
}

describe("the most resting orders one order fills against", () => {
  it("is six, as the package states for the next layout's step bound", () => {
    expect(MAKERS_PER_ORDER).toBe(6);
  });
});

describe("the price for a size, walking at most so many resting orders", () => {
  it("stops after that many and leaves the rest uncovered", () => {
    const walk = priceForSize({
      curve: TEN_ASKS,
      side: "buy",
      size: { unit: "base", amount: fp("9.5") },
      maxLevels: 8,
      priceDecimals: 2,
      quoteDecimals: 2,
    });
    expect(walk?.filledBase).toBe(fp("8"));
    expect(walk?.worstPrice).toBe(fp("100.70"));
    expect(walk?.uncovered).toBe(fp("1.5"));
  });

  it("walks every order without a limit", () => {
    const walk = priceForSize({
      curve: TEN_ASKS,
      side: "buy",
      size: { unit: "base", amount: fp("9.5") },
      priceDecimals: 2,
      quoteDecimals: 2,
    });
    expect(walk?.uncovered).toBe(0n);
  });
});

describe("the ticket's price for its size on the next layout", () => {
  it("shows the size one order can fill and says the rest is past the limit", () => {
    const result = sizePrice("9.5");
    expect(result).toMatchObject({ fill: "partial", cutByFillLimit: true, cutByPrice: false });
    expect(result?.estimate?.filledBase).toBe(fp("6"));
  });

  it("says nothing of the limit for a size six orders cover", () => {
    expect(sizePrice("5.5")).toMatchObject({ fill: "full", cutByFillLimit: false });
  });

  it("puts the order's own price first when it stops the walk before the limit does", () => {
    const result = sizePrice("9.5", { limitPrice: fp("100.40") });
    expect(result).toMatchObject({ fill: "partial", cutByFillLimit: false, cutByPrice: true });
    expect(result?.estimate?.filledBase).toBe(fp("5"));
  });

  it("walks every shown price where no limit applies", () => {
    expect(sizePrice("9.5", { makersPerOrder: null })).toMatchObject({
      fill: "full",
      cutByFillLimit: false,
    });
  });

  it("offers the fillable size in whole lots, only when the limit cut the size", () => {
    const cut = sizePrice("9.5") as TicketSizePrice;
    expect(fillableSize(cut, fp("0.001"))).toBe(fp("6"));
    expect(fillableSize(cut, fp("4"))).toBe(fp("4"));
    expect(fillableSize(sizePrice("5.5") as TicketSizePrice, fp("0.001"))).toBeNull();
  });
});

describe("the line under the ticket's price for its size", () => {
  const line = (result: TicketSizePrice, onUseFillable?: () => void) =>
    renderToStaticMarkup(
      createElement(PriceForSizeLine, {
        result,
        side: "buy",
        quantity: fp("9.5"),
        baseName: "SOL",
        quoteUnit: "USDC",
        priceDecimals: 2,
        sizeDecimals: 3,
        detailsOpen: false,
        onDetailsOpenChange: () => {},
        fillableSize: fillableSize(result, fp("0.001")),
        onUseFillable,
      }),
    );

  it("names the size one order fills, the rest in one short line, and the size as a tap", () => {
    const html = line(sizePrice("9.5") as TicketSizePrice, () => {});
    expect(html).toContain("Only 6.000 of 9.500 SOL can fill in one order at the shown prices.");
    expect(html).toContain(FILL_LIMIT_LINE);
    expect(FILL_LIMIT_LINE).toBe(
      "The rest will not fill in this order: one order fills against at most 6 resting orders.",
    );
    expect(html).toMatch(/<button[^>]*>Use 6.000 SOL<\/button>/);
  });

  it("says nothing of the limit when the size fits", () => {
    const html = line(sizePrice("5.5") as TicketSizePrice, () => {});
    expect(html).not.toContain(FILL_LIMIT_LINE);
    expect(html).not.toContain("Use 6.000 SOL");
  });
});

const UNITS = marketUnitsFromLotSize("0.001000");

function stopped(over: Partial<OrderResult> = {}): Placed {
  return {
    outcome: "placed",
    clientOrderId: 1n,
    result: {
      clientOrderId: 1n,
      orderSeq: 0n,
      filled: 6_000n,
      filledNotional: 0n,
      rested: 0n,
      cancelled: 3_500n,
      fee: 0n,
      kind: 1,
      status: RESULT_STATUS_CODE.remainderCancelledStepLimit,
      code: 0,
      ...over,
    },
    secret: new Uint8Array(16),
    view: {} as View,
    sentAt: 100,
    resultAt: 142,
  };
}

describe("an order that ended at the limit", () => {
  it("is marked, with the cancelled rest, and says why on the next layout", () => {
    const result = placedToResult(stopped(), UNITS, 3, undefined, { makerLimit: true });
    expect(result).toMatchObject({
      status: "partiallyFilled",
      filledSize: "6.000",
      remainingSize: "3.500",
      endedAtFillLimit: true,
      reason: "The rest was cancelled because one order fills against at most 6 resting orders.",
    });
  });

  it("says so plainly when nothing filled", () => {
    const result = placedToResult(stopped({ filled: 0n, cancelled: 9_500n }), UNITS, 3, undefined, {
      makerLimit: true,
    });
    expect(result.status).toBe("cancelled");
    expect(result.reason).toBe(
      "Nothing filled. The order was cancelled because one order fills against at most 6 resting orders.",
    );
  });

  it("keeps the current layout's words and is not marked there", () => {
    const result = placedToResult(stopped(), UNITS, 3);
    expect(result.endedAtFillLimit).toBeUndefined();
    expect(result.reason).toContain("per-order fill limit");
  });
});

const SENT: NewOrderInput = {
  market: "NSOL-PERP",
  side: "buy",
  type: "limit",
  price: "100.70",
  size: "9.500",
  reduceOnly: undefined,
};

const ENDED: PlaceOrderResult = {
  orderId: "",
  tag: "",
  status: "partiallyFilled",
  filledSize: "6.000",
  remainingSize: "3.500",
  reason: "The rest was cancelled because one order fills against at most 6 resting orders.",
  endedAtFillLimit: true,
};

describe("the ticket's notice for an order that ended at the limit", () => {
  it("says how much filled and why the rest was cancelled", () => {
    const rest = fillLimitRest(ENDED);
    expect(rest).toEqual({ filled: "6.000", rest: "3.500" });
    expect(fillLimitNotice(rest!, "SOL", 3)).toBe(
      "6.000 SOL filled. The rest was cancelled because one order fills against at most 6 resting orders.",
    );
  });

  it("offers nothing for any other outcome, or when nothing filled or nothing is left", () => {
    expect(fillLimitRest({ ...ENDED, endedAtFillLimit: undefined })).toBeNull();
    expect(fillLimitRest({ ...ENDED, filledSize: "0.000" })).toBeNull();
    expect(fillLimitRest({ ...ENDED, remainingSize: "0.000" })).toBeNull();
  });

  it("shows the notice with the rest offered as a tap that fills the ticket in", () => {
    const html = renderToStaticMarkup(
      createElement(FillLimitNotice, {
        ended: fillLimitRest(ENDED)!,
        baseName: "SOL",
        sizeDecimals: 3,
        onSendRest: () => {},
      }),
    );
    expect(html).toContain(
      "6.000 SOL filled. The rest was cancelled because one order fills against at most 6 resting orders.",
    );
    expect(html).toMatch(/<button[^>]*>Send the rest \(3.500 SOL\)<\/button>/);
  });

  it("pre-fills the rest as the same order, without sending it", () => {
    expect(restPrefill(SENT, "1.500")).toEqual({
      side: "buy",
      type: "limit",
      price: "100.70",
      size: "1.500",
      reduceOnly: false,
    });
    expect(restPrefill({ ...SENT, type: "market", reduceOnly: true }, "1.500")).toEqual({
      side: "buy",
      type: "market",
      price: null,
      size: "1.500",
      reduceOnly: true,
    });
  });
});
