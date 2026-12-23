import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderSummary } from "@/components/OrderSummary";
import { PriceForSizeLine, SHOWN_PRICES_SOURCE } from "@/components/PriceForSizeLine";
import { toFixedPoint } from "@/lib/trading/decimal";
import { ticketSizePrice, type TicketSizePrice } from "@/lib/trading/ticketSizePrice";
import { SOL } from "./support/curveFixtures";

const fp = toFixedPoint;

type Input = Parameters<typeof ticketSizePrice>[0];

function decide(overrides: Partial<Input>) {
  return ticketSizePrice({
    curve: SOL,
    side: "buy",
    orderType: "market",
    quantity: fp("0.666"),
    limitPrice: null,
    priceDecimals: 2,
    quoteDecimals: 2,
    ...overrides,
  });
}

describe("what the ticket says about its size at the shown prices", () => {
  it("says nothing without a curve, a size, or a price on the order's side", () => {
    expect(decide({ curve: null })).toBeNull();
    expect(decide({ quantity: null })).toBeNull();
    expect(decide({ quantity: 0n })).toBeNull();
    expect(decide({ curve: { ...SOL, asks: [] } })).toBeNull();
    expect(decide({ curve: { ...SOL, bids: [] }, side: "sell" })).toBeNull();
  });

  it("gives a market order the whole size's price when the levels cover it", () => {
    const result = decide({});
    expect(result?.fill).toBe("full");
    expect(result?.estimate?.averagePrice).toBe(fp("150.12"));
  });

  it("marks a market order larger than every level together as partly shown", () => {
    const result = decide({ quantity: fp("2") });
    expect(result?.fill).toBe("partial");
    expect(result?.estimate?.uncovered).toBe(fp("2") - fp("0.999"));
  });

  it("counts a market order's levels only up to its worst price, at the bound and a tick either side", () => {
    const at = (bound: string) => decide({ quantity: fp("0.999"), limitPrice: fp(bound) });
    const below = at("150.23");
    expect(below?.fill).toBe("partial");
    expect(below?.estimate?.filledBase).toBe(fp("0.666"));
    expect(below?.estimate?.worstPrice).toBe(fp("150.16"));
    expect(at("150.24")?.fill).toBe("full");
    expect(at("150.24")?.estimate?.worstPrice).toBe(fp("150.24"));
    expect(at("150.25")?.fill).toBe("full");
  });

  it("bounds a market sell from below, and says nothing when no level is inside the bound", () => {
    const sell = (bound: string) =>
      decide({ side: "sell", quantity: fp("0.666"), limitPrice: fp(bound) });
    expect(sell("149.84")?.fill).toBe("full");
    expect(sell("149.85")?.fill).toBe("partial");
    expect(decide({ limitPrice: fp("150.07") })).toBeNull();
  });

  it("says nothing for a limit order until it has a price", () => {
    expect(decide({ orderType: "limit", limitPrice: null })).toBeNull();
    expect(decide({ orderType: "limit", limitPrice: 0n })).toBeNull();
  });

  it("tells a limit order whether it would fill now in full, in part, or not at all", () => {
    expect(decide({ orderType: "limit", limitPrice: fp("150.50") })?.fill).toBe("full");
    expect(decide({ orderType: "limit", limitPrice: fp("150.10") })?.fill).toBe("partial");
    const none = decide({ orderType: "limit", limitPrice: fp("149.50") });
    expect(none?.fill).toBe("none");
    expect(none?.estimate).toBeNull();
  });

  it("walks a sell limit down the bids to its price", () => {
    expect(decide({ side: "sell", orderType: "limit", limitPrice: fp("149.90") })?.fill).toBe(
      "partial",
    );
    expect(decide({ side: "sell", orderType: "limit", limitPrice: fp("150.50") })?.fill).toBe(
      "none",
    );
  });
});

function line(result: TicketSizePrice, quantity = fp("0.666"), side: "buy" | "sell" = "buy") {
  return renderToStaticMarkup(
    <PriceForSizeLine
      result={result}
      side={side}
      quantity={quantity}
      referencePrice={fp("150")}
      baseName="SOL"
      quoteUnit="nUSD"
      priceDecimals={2}
      sizeDecimals={3}
    />,
  );
}

describe("the ticket's price-for-size line", () => {
  it("is one labelled group with the average price, its source, and the breakdown closed", () => {
    const html = line(decide({})!);
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Price for your size"');
    expect(html).toContain("150.12");
    expect(html).toContain("0.08%");
    expect(html).toContain(SHOWN_PRICES_SOURCE.replace("'", "&#x27;"));
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Details<\/button>/);
    expect(html).not.toContain("Furthest price reached");
  });

  it("for a size only partly shown gives the shown part against the whole size", () => {
    const html = line(decide({ quantity: fp("2") })!, fp("2"));
    expect(html).toContain("0.999");
    expect(html).toContain("2.000");
  });

  it("for a limit no shown price reaches still names its source, with nothing to break down", () => {
    const html = line(decide({ orderType: "limit", limitPrice: fp("149.50") })!);
    expect(html).toContain(SHOWN_PRICES_SOURCE.replace("'", "&#x27;"));
    expect(html).not.toContain("Details");
  });

  it("for a sell reads the price it gets", () => {
    const html = line(decide({ side: "sell" })!, fp("0.666"), "sell");
    expect(html).toContain("149.88");
  });
});

describe("the order summary's footer", () => {
  const rows = [{ label: "Fee", value: "0.05 nUSD" }];

  it("sits under the rows inside the same block", () => {
    const html = renderToStaticMarkup(<OrderSummary rows={rows} footer={<p>below</p>} />);
    expect(html.indexOf("</dl>")).toBeLessThan(html.indexOf("below"));
    expect(html.match(/border-t/g)).toHaveLength(1);
  });

  it("leaves the summary a single ruled list without one", () => {
    const html = renderToStaticMarkup(<OrderSummary rows={rows} footer={null} />);
    expect(html.startsWith("<dl")).toBe(true);
    expect(html.match(/border-t/g)).toHaveLength(1);
  });
});
