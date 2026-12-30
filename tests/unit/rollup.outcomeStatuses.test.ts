import { describe, expect, it } from "vitest";
import { MAX_SKIPS, RESULT_STATUS } from "@noirwire/orderbook";
import { placedToResult, UNRECOGNISED_RESULT_REASON } from "@/lib/rollup/outcome";
import type { RefusalContext } from "@/lib/rollup/refusals";
import type { OrderResult, Placed, View } from "@/lib/rollup/sdk";
import { marketUnitsFromLotSize } from "@/lib/rollup/units";

const UNITS = marketUnitsFromLotSize("0.001000");

function placed(over: Partial<OrderResult>): Placed {
  return {
    outcome: "placed",
    clientOrderId: 1n,
    result: {
      clientOrderId: 1n,
      orderSeq: 0n,
      filled: 0n,
      filledNotional: 0n,
      rested: 0n,
      cancelled: 0n,
      fee: 0n,
      kind: 1,
      status: RESULT_STATUS.filled,
      code: 0,
      ...over,
    },
    secret: new Uint8Array(16),
    view: {} as View,
    sentAt: 100,
    resultAt: 142,
  };
}

const LAYOUTS: [string, RefusalContext][] = [
  ["the current layout", {}],
  ["the next layout", { makerLimit: true }],
];

/** The statuses an order can be refused with: nothing at all ran. */
const REFUSALS = new Set<number>([RESULT_STATUS.refusedPostOnlyWouldMatch, RESULT_STATUS.refused]);

describe("every order result status the exchange's client defines", () => {
  for (const [layout, market] of LAYOUTS) {
    for (const [name, code] of Object.entries(RESULT_STATUS)) {
      it(`has its own wording for ${name} (${code}) on ${layout}`, () => {
        const parts = [
          { filled: 300n, cancelled: 700n },
          { filled: 0n, cancelled: 1_000n },
          { filled: 300n, rested: 700n, orderSeq: 9n },
          { filled: 1_000n },
        ];
        for (const part of parts) {
          const result = placedToResult(placed({ status: code, ...part }), UNITS, 3, undefined, {
            ...market,
            side: "buy",
          });
          expect(result.reason).not.toBe(UNRECOGNISED_RESULT_REASON);
          if (!REFUSALS.has(code)) expect(result.status).not.toBe("rejected");
        }
      });
    }
  }
});

describe("an order that passed the most resting orders it may pass without filling", () => {
  const walked = (filled: bigint, market: RefusalContext = { makerLimit: true }) =>
    placedToResult(
      placed({
        status: RESULT_STATUS.remainderCancelledWalkLimit,
        filled,
        cancelled: 1_000n - filled,
      }),
      UNITS,
      3,
      undefined,
      market,
    );

  it("says the rest was cancelled for that, and keeps the part that filled", () => {
    const result = walked(300n);
    expect(result).toMatchObject({
      status: "partiallyFilled",
      filledSize: "0.300",
      remainingSize: "0.700",
      restCancelled: true,
    });
    expect(result.reason).toBe(
      `The rest was cancelled because, while only closing orders are allowed or the price is old, an order fills only against orders that also close a position, and this one passed ${MAX_SKIPS} resting orders that do not, the most one order may pass.`,
    );
    expect(result.endedAtFillLimit).toBeUndefined();
  });

  it("says nothing filled when nothing did, on either layout", () => {
    for (const market of [{}, { makerLimit: true }]) {
      const result = walked(0n, market);
      expect(result.status).toBe("cancelled");
      expect(result.reason).toBe(
        `Nothing filled. The order was cancelled because, while only closing orders are allowed or the price is old, an order fills only against orders that also close a position, and this one passed ${MAX_SKIPS} resting orders that do not, the most one order may pass.`,
      );
    }
  });
});

describe("an order result marked done", () => {
  const done = (over: Partial<OrderResult>) =>
    placedToResult(placed({ status: RESULT_STATUS.done, ...over }), UNITS, 3);
  const WORDING =
    "The exchange marked this order done without its usual detail. Check your open orders and positions to see what happened.";

  it("reads the sizes the exchange reported rather than calling it refused", () => {
    expect(done({ filled: 1_000n })).toMatchObject({ status: "filled", reason: WORDING });
    expect(done({ filled: 300n, cancelled: 700n })).toMatchObject({
      status: "partiallyFilled",
      reason: WORDING,
    });
    expect(done({ rested: 1_000n, orderSeq: 4n })).toMatchObject({
      status: "open",
      reason: WORDING,
    });
    expect(done({ cancelled: 1_000n })).toMatchObject({ status: "cancelled", reason: WORDING });
  });
});

describe("whether the rest of a part filled order was cancelled", () => {
  it("is marked only when part filled and the rest did not rest", () => {
    const cancelled = placed({
      status: RESULT_STATUS.remainderCancelled,
      filled: 300n,
      cancelled: 700n,
    });
    expect(placedToResult(cancelled, UNITS, 3).restCancelled).toBe(true);
    const resting = placed({ status: RESULT_STATUS.rested, filled: 300n, rested: 700n });
    expect(placedToResult(resting, UNITS, 3).restCancelled).toBeUndefined();
    const nothing = placed({ status: RESULT_STATUS.remainderCancelled, cancelled: 1_000n });
    expect(placedToResult(nothing, UNITS, 3).restCancelled).toBeUndefined();
  });
});
