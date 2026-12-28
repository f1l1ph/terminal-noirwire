import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { TicketLiquidationLine } from "@/components/TicketLiquidationLine";
import { estimateTicketLiquidation, heldPosition } from "@/lib/trading/ticketSizing";

/** Long 10 SOL bought at 150: the program's quote is -1,500. */
const HELD_LONG = { size: "10", quote: "-1500" };

const BUY_TEN = {
  side: "buy" as const,
  quantity: "10",
  entryPrice: "150",
  takerFeeBps: 5,
  maintenanceBps: 500,
  priceDecimals: 2,
};

const cross = (collateral: string, otherCrossPositions = false) => ({
  kind: "account" as const,
  collateral,
  otherCrossPositions,
});

describe("the ticket's liquidation estimate beside a position already held on the market", () => {
  it("is for the whole position after the order on a cross market", () => {
    // 20 long, quote -3,000, collateral 1,000 less a 0.75 fee:
    // 999.25 - 3,000 + 20p = 20p * 5%, so p = 2,000.75 / 19 = 105.3026, up to 105.31.
    const estimate = estimateTicketLiquidation({
      ...BUY_TEN,
      backing: cross("1000"),
      held: HELD_LONG,
    });
    expect(estimate).toEqual({ kind: "price", price: "105.31" });
  });

  it("is for the whole position after the order from its own margin on an isolated market", () => {
    // 20 long, quote -3,000, own margin 400 less the 0.75 fee:
    // 399.25 - 3,000 + 20p = p, so p = 2,600.75 / 19 = 136.8816, up to 136.89.
    const estimate = estimateTicketLiquidation({
      ...BUY_TEN,
      backing: { kind: "ownMargin", cash: "400" },
      held: HELD_LONG,
    });
    expect(estimate).toEqual({ kind: "price", price: "136.89" });
  });

  it("follows an order that turns the position around", () => {
    // Selling 15: 5 short, quote -1,500 + 2,250 = 750, fee 1.125:
    // 998.875 + 750 - 5p = 5p * 5%, so p = 1,748.875 / 5.25 = 333.1190, down to 333.11.
    const estimate = estimateTicketLiquidation({
      ...BUY_TEN,
      side: "sell",
      quantity: "15",
      backing: cross("1000"),
      held: HELD_LONG,
    });
    expect(estimate).toEqual({ kind: "price", price: "333.11" });
  });

  it("is none where the money left covers the whole position", () => {
    const estimate = estimateTicketLiquidation({
      ...BUY_TEN,
      backing: cross("5000"),
      held: HELD_LONG,
    });
    expect(estimate).toEqual({ kind: "none" });
  });

  it("says nothing for an order that closes the position or would leave it under water at once", () => {
    const closing = { ...BUY_TEN, side: "sell" as const, backing: cross("1000"), held: HELD_LONG };
    expect(estimateTicketLiquidation(closing)).toBeNull();
    // Own margin of 10 cannot hold 20 SOL at 150: its line would be above the price paid.
    const thin = { ...BUY_TEN, backing: { kind: "ownMargin" as const, cash: "10" } };
    expect(estimateTicketLiquidation({ ...thin, held: HELD_LONG })).toBeNull();
  });

  it("keeps the rule about other cross positions", () => {
    const beside = { ...BUY_TEN, backing: cross("1000", true), held: HELD_LONG };
    expect(estimateTicketLiquidation(beside)).toEqual({ kind: "otherPositions" });
  });

  it("is unchanged for a market with no position", () => {
    const flat = { ...BUY_TEN, backing: cross("1000") };
    expect(estimateTicketLiquidation({ ...flat, held: { size: "0", quote: "0" } })).toEqual(
      estimateTicketLiquidation(flat),
    );
  });
});

describe("the held position the ticket's estimate works from", () => {
  it("is the open position with the program's quote, and nothing otherwise", () => {
    const position = { market: "NSOL-PERP", size: "10", entryPrice: "150", quote: "-1500" };
    expect(heldPosition(position)).toEqual(HELD_LONG);
    expect(heldPosition({ ...position, size: "0" })).toBeNull();
    expect(heldPosition({ ...position, quote: undefined })).toBeNull();
    expect(heldPosition(undefined)).toBeNull();
  });
});

describe("the ticket's liquidation line beside a held position", () => {
  it("says the estimate is for the whole position after the order", () => {
    const html = renderToStaticMarkup(
      <TicketLiquidationLine
        liquidation={{ kind: "price", price: "105.31" }}
        decimals={2}
        quoteUnit="nUSD"
        afterOrder
      />,
    );
    expect(html).toContain(
      "Your whole position liquidates near 105.31 nUSD after this order (est.)",
    );
    const none = renderToStaticMarkup(
      <TicketLiquidationLine
        liquidation={{ kind: "none" }}
        decimals={2}
        quoteUnit="nUSD"
        afterOrder
      />,
    );
    expect(none).toContain("No liquidation price for your whole position after this order (est.)");
  });
});
