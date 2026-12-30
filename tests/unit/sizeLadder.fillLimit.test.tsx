import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PriceForSizePanel } from "@/components/PriceForSizePanel";
import { ExchangeLayoutProvider } from "@/components/UpgradePause";
import type { ExchangeLayout } from "@/lib/rollup/layout";
import type { PriceCurve } from "@/lib/market-data/curve";
import { toFixedPoint } from "@/lib/trading/decimal";
import { FILL_LIMIT_LINE, MAKERS_PER_ORDER, makersPerOrder } from "@/lib/trading/fillLimit";
import { sizeLadder } from "@/lib/trading/sizeLadder";
import { ticketSizePrice, type TicketSize } from "@/lib/trading/ticketSizePrice";
import { levels } from "./support/curveFixtures";
import { solPerp } from "./support/marketFixtures";

const fp = toFixedPoint;
const NOW = new Date(2026, 11, 23, 10, 0).getTime();

/** Ten shown prices a side, a cent apart, each 0.1 SOL (about 15 of the quote token). */
const DEEP: PriceCurve = {
  sequence: 1,
  referencePrice: fp("150"),
  reason: null,
  asks: levels(
    ...Array.from({ length: 10 }, (_, i): [string, string] => [
      (150.01 + i / 100).toFixed(2),
      "0.1",
    ]),
  ),
  bids: levels(
    ...Array.from({ length: 10 }, (_, i): [string, string] => [
      (149.99 - i / 100).toFixed(2),
      "0.1",
    ]),
  ),
};

const TICKET: TicketSize = {
  side: "buy",
  quantity: fp("0.9"),
  notional: fp("135"),
  limitPrice: null,
};

describe("the most resting orders one order fills against, per layout", () => {
  it("is the exchange's limit on the next layout and none on the current one", () => {
    expect(makersPerOrder(true)).toBe(MAKERS_PER_ORDER);
    expect(makersPerOrder(false)).toBeNull();
  });
});

describe("the size ladder under that limit", () => {
  const capped = sizeLadder(DEEP, TICKET, 2, 2, null, MAKERS_PER_ORDER);
  const row = (value: string) => capped.find((each) => each.value === fp(value) && !each.yours);

  it("prices a size no further than one order fills, as the ticket's estimate does", () => {
    // 500 reaches all ten prices; one order fills against six: 0.6 SOL for 90.021.
    expect(row("500")?.buy).toMatchObject({ filledBase: fp("0.6"), filledQuote: fp("90.021") });
    expect(row("500")?.cutByFillLimit).toEqual({ buy: true, sell: true });
    const yours = capped.find((each) => each.yours);
    const ticket = ticketSizePrice({
      curve: DEEP,
      side: "buy",
      orderType: "market",
      quantity: TICKET.quantity,
      limitPrice: null,
      priceDecimals: 2,
      quoteDecimals: 2,
      makersPerOrder: MAKERS_PER_ORDER,
    });
    expect(yours?.buy).toEqual(ticket?.estimate);
    expect(yours?.cutByFillLimit.buy).toBe(ticket?.cutByFillLimit);
  });

  it("leaves a size inside the limit as it was", () => {
    // 10 needs one price; 100 needs seven, one past the limit.
    expect(row("10")?.cutByFillLimit).toEqual({ buy: false, sell: false });
    expect(row("10")?.buy).toEqual(sizeLadder(DEEP, null, 2, 2)[0].buy);
    expect(row("100")?.cutByFillLimit).toEqual({ buy: true, sell: true });
  });

  it("walks every shown price without the limit", () => {
    const free = sizeLadder(DEEP, null, 2, 2);
    expect(free.find((each) => each.value === fp("500"))?.buy?.filledBase).toBe(fp("1"));
    expect(free.every((each) => !each.cutByFillLimit.buy && !each.cutByFillLimit.sell)).toBe(true);
  });
});

describe("the price for your size panel under that limit", () => {
  const panel = (layout: ExchangeLayout) =>
    renderToStaticMarkup(
      <ExchangeLayoutProvider layout={layout}>
        <PriceForSizePanel
          market={solPerp({ markPriceUpdatedAtMs: NOW })}
          curve={DEEP}
          markPrice={null}
          ticketSize={null}
          quoteSymbol="nUSD"
          now={NOW}
        />
      </ExchangeLayoutProvider>,
    );

  it("caps the sizes and says why in the ticket's own words on the next layout", () => {
    const html = panel("next");
    expect(html).toContain("90 only");
    expect(html).not.toContain("150 only");
    expect(html).toContain(FILL_LIMIT_LINE);
    expect(html).toContain(`title="${FILL_LIMIT_LINE}"`);
  });

  it("says nothing of it on the current layout", () => {
    const html = panel("current");
    expect(html).toContain("150 only");
    expect(html).not.toContain(FILL_LIMIT_LINE);
  });
});
