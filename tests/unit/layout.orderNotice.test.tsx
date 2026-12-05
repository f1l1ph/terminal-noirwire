import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OrderNotice } from "../../src/components/OrderNotice";
import type { OrderDescriptor } from "../../src/components/WitnessRail";

const order: OrderDescriptor = {
  market: "SOL-PERP",
  side: "sell",
  type: "market",
  price: "80",
  size: "0.289",
  kind: "perp",
  baseUnit: "SOL",
  quoteUnit: "USDC",
  priceDecimals: 2,
  sizeDecimals: 3,
};

const at = new Date(2026, 0, 1, 17, 30, 1).getTime();

function render(type: "filled" | "rejected", detail?: string) {
  return renderToStaticMarkup(
    createElement(OrderNotice, { order, steps: [{ type, at, detail }], compact: true }),
  );
}

describe("OrderNotice, compact", () => {
  it("is one status line with no heading", () => {
    const html = render("filled");
    expect(html).toContain('role="status"');
    expect(html).toContain("Filled");
    expect(html).toContain("Short 0.289 SOL");
    expect(html).toContain("17:30:01");
    expect(html).not.toContain("Last order");
  });

  it("keeps the alert role and puts the reason on its own line for a rejection", () => {
    const html = render("rejected", "Price moved outside the band");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Rejected");
    expect(html).toContain("Price moved outside the band");
  });

  it("renders nothing without an order", () => {
    expect(
      renderToStaticMarkup(createElement(OrderNotice, { order: null, steps: [], compact: true })),
    ).toBe("");
  });
});
