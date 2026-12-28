import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OrderNotice } from "@/components/OrderNotice";
import {
  partialFillEnded,
  partialFillStep,
  WitnessRail,
  type OrderDescriptor,
  type RailStep,
} from "@/components/WitnessRail";
import { placedToResult } from "@/lib/rollup/outcome";
import { RESULT_STATUS_CODE, type Placed, type View } from "@/lib/rollup/sdk";
import { marketUnitsFromLotSize } from "@/lib/rollup/units";
import { FILL_LIMIT_REASON, fillLimitNotice, fillLimitRest } from "@/lib/trading/fillLimit";
import type { PlaceOrderResult } from "@/lib/trading/types";

const UNITS = marketUnitsFromLotSize("0.001000");
const AT = new Date(2026, 11, 27, 14, 0, 5).getTime();

const ORDER: OrderDescriptor = {
  market: "NSOL-PERP",
  side: "buy",
  type: "market",
  price: "184.00",
  size: "10.500",
  kind: "perp",
  baseUnit: "SOL",
  quoteUnit: "USDC",
  priceDecimals: 2,
  sizeDecimals: 3,
};

function endedAtTheLimit(): PlaceOrderResult {
  const placed: Placed = {
    outcome: "placed",
    clientOrderId: 1n,
    result: {
      clientOrderId: 1n,
      orderSeq: 0n,
      filled: 8_000n,
      filledNotional: 0n,
      rested: 0n,
      cancelled: 2_500n,
      fee: 0n,
      kind: 1,
      status: RESULT_STATUS_CODE.remainderCancelledStepLimit,
      code: 0,
    },
    secret: new Uint8Array(16),
    view: {} as View,
    sentAt: 100,
    resultAt: 142,
  };
  return placedToResult(placed, UNITS, 3, undefined, { makerLimit: true });
}

describe("the rail's step for an order that part filled and had the rest cancelled", () => {
  it("carries the same reason line the ticket's notice shows", () => {
    const result = endedAtTheLimit();
    const step = partialFillStep(result);
    expect(step).toEqual({ type: "partiallyFilled", detail: FILL_LIMIT_REASON });
    expect(fillLimitNotice(fillLimitRest(result)!, "SOL", 3)).toBe(
      `8.000 SOL filled. ${step?.detail}`,
    );
  });

  it("is none for an order that filled, rests, or filled nothing", () => {
    const result = endedAtTheLimit();
    expect(partialFillStep({ ...result, status: "filled", restCancelled: undefined })).toBeNull();
    expect(partialFillStep({ ...result, restCancelled: undefined, reason: null })).toBeNull();
    expect(
      partialFillStep({ ...result, status: "cancelled", restCancelled: undefined }),
    ).toBeNull();
  });

  it("stays the rail's last word once the fills arrive", () => {
    const step = partialFillStep(endedAtTheLimit())!;
    expect(partialFillEnded({ ...step, at: AT })).toBe(true);
    expect(partialFillEnded({ type: "partiallyFilled", at: AT })).toBe(false);
    expect(partialFillEnded({ type: "filled", at: AT })).toBe(false);
  });
});

describe("the last order's notice for a partial fill", () => {
  const steps: RailStep[] = [
    { type: "submitted", at: AT - 1_000 },
    { type: "confirmed", at: AT - 500 },
    { type: "partiallyFilled", at: AT, detail: FILL_LIMIT_REASON },
  ];

  it("shows why the rest was cancelled under the ticket's button", () => {
    const html = renderToStaticMarkup(<OrderNotice order={ORDER} steps={steps} compact />);
    expect(html).toContain("Partially filled");
    expect(html).toContain(FILL_LIMIT_REASON);
  });

  it("shows it in the full notice and on the rail too", () => {
    expect(renderToStaticMarkup(<OrderNotice order={ORDER} steps={steps} />)).toContain(
      FILL_LIMIT_REASON,
    );
    const rail = renderToStaticMarkup(
      <WitnessRail
        market={ORDER.market}
        order={ORDER}
        steps={steps}
        openOrder={null}
        ownFills={[]}
        clientDurationMs={null}
        network="devnet"
        recentMarkets={[]}
        onSelectMarket={() => {}}
        hasAccountHistory={false}
        onViewFills={() => {}}
        onCancelAll={() => {}}
        onCancelOrder={null}
        cancelling={false}
        now={AT}
      />,
    );
    expect(rail).toContain(FILL_LIMIT_REASON);
  });
});
