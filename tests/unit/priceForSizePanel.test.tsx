import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NO_SHOWN_PRICES, PriceForSizePanel } from "@/components/PriceForSizePanel";
import type { CurveLevel, PriceCurve } from "@/lib/market-data/curve";
import type { MarketInfo } from "@/lib/market-data/types";
import { toFixedPoint } from "@/lib/trading/decimal";
import { LADDER_VALUES, sizeLadder } from "@/lib/trading/sizeLadder";
import type { TicketSize } from "@/lib/trading/ticketSizePrice";

const fp = toFixedPoint;
const NOW = new Date(2026, 11, 23, 10, 0).getTime();

function levels(...pairs: [string, string][]): CurveLevel[] {
  return pairs.map(([price, size]) => ({ price: fp(price), size: fp(size) }));
}

const SOL: PriceCurve = {
  sequence: 1,
  referencePrice: fp("150"),
  reason: null,
  asks: levels(["150.08", "0.333"], ["150.16", "0.333"], ["150.24", "0.333"]),
  bids: levels(["149.92", "0.333"], ["149.84", "0.333"], ["149.76", "0.333"]),
};

const MARKET: MarketInfo = {
  id: "NSOL-PERP",
  kind: "perp",
  base: "SOL",
  quote: "nUSD",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "150.000000",
  markPriceUpdatedAtMs: NOW,
  change24hPercent: 0,
  volume24h: "0",
  openInterest: "0",
};

const TICKET: TicketSize = { quantity: fp("1.666"), notional: fp("249.9") };

function panel(
  curve: PriceCurve | null,
  ticketSize: TicketSize | null = null,
  market: MarketInfo = MARKET,
) {
  return renderToStaticMarkup(
    <PriceForSizePanel
      market={market}
      curve={curve}
      ticketSize={ticketSize}
      quoteSymbol="nUSD"
      now={NOW}
    />,
  );
}

function bodyRows(html: string): string[] {
  const body = html.match(/<tbody>(.*)<\/tbody>/)?.[1] ?? "";
  return [...body.matchAll(/<tr[^>]*>.*?<\/tr>/g)].map((match) => match[0]);
}

describe("the size ladder", () => {
  it("prices the round values on both sides, smallest first", () => {
    const rows = sizeLadder(SOL, null, 2, 2);
    expect(rows.map((row) => row.value)).toEqual(LADDER_VALUES);
    expect(rows.every((row) => row.buy !== null && row.sell !== null)).toBe(true);
    expect(rows.some((row) => row.yours)).toBe(false);
  });

  it("puts the ticket's own size in its place by value, priced at its exact quantity", () => {
    const rows = sizeLadder(SOL, TICKET, 2, 2);
    expect(rows.map((row) => row.value)).toEqual([
      fp("10"),
      fp("100"),
      fp("249.9"),
      fp("500"),
      fp("1000"),
    ]);
    const yours = rows.find((row) => row.yours);
    expect(yours?.buy?.filledBase).toBe(fp("0.999"));
    expect(yours?.buy?.uncovered).toBe(fp("1.666") - fp("0.999"));
  });

  it("shows the ticket's size once when it equals a round value", () => {
    const rows = sizeLadder(SOL, { quantity: fp("0.666"), notional: fp("100") }, 2, 2);
    expect(rows).toHaveLength(LADDER_VALUES.length);
    expect(rows.filter((row) => row.value === fp("100")).map((row) => row.yours)).toEqual([true]);
  });

  it("leaves a side with no levels unpriced", () => {
    const rows = sizeLadder({ ...SOL, bids: [] }, null, 2, 2);
    expect(rows.every((row) => row.sell === null && row.buy !== null)).toBe(true);
  });
});

describe("the price for your size panel", () => {
  it("says only that there are no shown prices while there is no curve", () => {
    const html = panel(null);
    expect(html).toContain(NO_SHOWN_PRICES.replace("'", "&#x27;"));
    expect(html).not.toContain("<table");
  });

  it("says the same while the market is closed, whatever curve is held", () => {
    const closed = { ...MARKET, session: { open: false, nextChangeAtMs: NOW + 3_600_000 } };
    expect(panel(SOL, null, closed)).not.toContain("<table");
  });

  it("lists one row per round value with a buy and a sell price, and no order book", () => {
    const rows = bodyRows(panel(SOL));
    expect(rows).toHaveLength(LADDER_VALUES.length);
    expect(rows[0]).toContain("150.08");
    expect(rows[0]).toContain("149.92");
    expect(rows[1]).toContain("150.13");
    expect(rows[1]).toContain("149.87");
  });

  it("highlights the ticket's own size as the current row", () => {
    const rows = bodyRows(panel(SOL, TICKET));
    expect(rows).toHaveLength(LADDER_VALUES.length + 1);
    expect(rows.filter((row) => row.includes('aria-current="true"'))).toHaveLength(1);
    expect(rows[2]).toContain('aria-current="true"');
    expect(rows[2]).toContain("249.90");
  });

  it("for a value beyond every level says how much of it is shown", () => {
    const thousand = bodyRows(panel(SOL)).at(-1) ?? "";
    expect(thousand).toContain("only 150 shown");
  });

  it("prices only the side that has levels", () => {
    const rows = bodyRows(panel({ ...SOL, asks: [] }));
    expect(rows.every((row) => !row.includes("150.") && row.includes("149."))).toBe(true);
  });
});
