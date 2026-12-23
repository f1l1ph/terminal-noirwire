import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderSummary } from "@/components/OrderSummary";
import { PriceForSizeLine, SHOWN_PRICES_SOURCE } from "@/components/PriceForSizeLine";
import { toFixedPoint } from "@/lib/trading/decimal";
import { ticketSizePrice, type TicketSizePrice } from "@/lib/trading/ticketSizePrice";
import { SOL, levels } from "./support/curveFixtures";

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

  it("bounds a market sell from below, and has no estimate when no level is inside the bound", () => {
    const sell = (bound: string) =>
      decide({ side: "sell", quantity: fp("0.666"), limitPrice: fp(bound) });
    expect(sell("149.84")?.fill).toBe("full");
    expect(sell("149.85")?.fill).toBe("partial");
    expect(decide({ limitPrice: fp("150.07") })).toMatchObject({ fill: "none", estimate: null });
  });

  it("tells a size cut short by the order's own price from one the shown prices run out on", () => {
    expect(decide({ quantity: fp("0.999"), limitPrice: fp("150.23") })?.cutByPrice).toBe(true);
    expect(decide({ limitPrice: fp("150.07") })?.cutByPrice).toBe(true);
    expect(decide({ quantity: fp("2") })?.cutByPrice).toBe(false);
    expect(decide({ quantity: fp("2"), limitPrice: fp("150.50") })?.cutByPrice).toBe(false);
    expect(decide({ quantity: fp("0.999"), limitPrice: fp("150.24") })?.cutByPrice).toBe(false);
  });

  it("measures from the live mark when the curve's reference lags it", () => {
    const lagging = { ...SOL, asks: levels(["150.06", "1"]) };
    const result = decide({ curve: lagging, quantity: fp("0.5"), markPrice: fp("149.83") });
    expect(result?.estimate?.marketPrice).toBe(fp("149.83"));
    expect(result?.estimate?.distanceBps).toBe(16n);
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

function line(
  result: TicketSizePrice,
  quantity = fp("0.666"),
  side: "buy" | "sell" = "buy",
  detailsOpen = false,
) {
  return renderToStaticMarkup(
    <PriceForSizeLine
      result={result}
      side={side}
      quantity={quantity}
      baseName="SOL"
      quoteUnit="nUSD"
      priceDecimals={2}
      sizeDecimals={3}
      detailsOpen={detailsOpen}
      onDetailsOpenChange={() => {}}
    />,
  );
}

/** The breakdown's rows, label to value, as the open details show them. */
function details(html: string): Record<string, string> {
  const rows = [...html.matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)];
  return Object.fromEntries(rows.map(([, label, value]) => [label, value]));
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

  it("for a market order with no shown price inside its worst price shows a line and no breakdown", () => {
    const result = decide({ limitPrice: fp("150.07") });
    expect(result).not.toBeNull();
    const html = line(result!);
    expect(html).toContain("worst price");
    expect(html).not.toContain("limit");
    expect(html).not.toContain("Details");
  });

  it("for a market order cut short by its worst price says only part fits inside it", () => {
    const result = decide({ quantity: fp("0.999"), limitPrice: fp("150.23") })!;
    const html = line(result, fp("0.999"), "buy", true);
    expect(html).toContain("worst price");
    expect(details(html)["Outside your worst price"]).toBe("0.333 SOL");
    expect(details(html)["Without a shown price"]).toBeUndefined();
  });

  it("names the price the distance is measured from as the market price", () => {
    const lagging = { ...SOL, asks: levels(["150.06", "1"]) };
    const result = decide({ curve: lagging, quantity: fp("0.5"), markPrice: fp("149.83") })!;
    const rows = details(line(result, fp("0.5"), "buy", true));
    expect(rows["Market price"]).toBe("149.83 nUSD");
    expect(rows["From the market price"]).toContain("16 bps");
  });

  it("rounds the furthest price and the market price against the trader, like the average", () => {
    const odd = {
      ...SOL,
      referencePrice: fp("150.005"),
      asks: levels(["150.087", "1"]),
      bids: levels(["149.913", "1"]),
    };
    const bought = details(line(decide({ curve: odd })!, fp("0.666"), "buy", true));
    expect(bought["Average price"]).toBe("150.09 nUSD");
    expect(bought["Furthest price reached"]).toBe("150.09 nUSD");
    expect(bought["Market price"]).toBe("150.00 nUSD");
    const sold = details(line(decide({ curve: odd, side: "sell" })!, fp("0.666"), "sell", true));
    expect(sold["Average price"]).toBe("149.91 nUSD");
    expect(sold["Furthest price reached"]).toBe("149.91 nUSD");
    expect(sold["Market price"]).toBe("150.01 nUSD");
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
