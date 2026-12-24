import { describe, expect, it } from "vitest";
import { UNCONFIRMED_PLACE_RESULT } from "@/lib/rollup/outcome";
import { fromFixedPoint, toFixedPoint } from "@/lib/trading/decimal";
import {
  editExitInput,
  exitOutcome,
  exitPercent,
  exitsNotice,
  liquidationRoomLoss,
  maxLossOnStop,
  NOT_FILLED_NOTE,
  planExitsAfterOrder,
  PROTECT_DISTANCE_SHARE_PERCENT,
  protectStop,
  RESTING_NOTE,
  resolveExit,
  settledPlaceResult,
  stopPastLiquidation,
  ticketExitsView,
  UNKNOWN_OUTCOME_NOTE,
  validateExits,
  type ExitInputs,
} from "@/lib/trading/ticketExits";
import { DEFAULT_TRIGGER_SLIPPAGE_BPS, worstPriceFor } from "@/lib/trading/triggers";
import type { MarketLimits, PlaceOrderResult } from "@/lib/trading/types";

const TICK = "0.01";
const DECIMALS = 2;

const LIMITS: MarketLimits = {
  imBps: 1000,
  mmBps: 500,
  takerFeeBps: 5,
  liqPenaltyBps: 200,
  bandBps: 400,
  minSize: "0.001",
  minNotional: "1",
  positionCap: "1000",
  maxOpenOrders: 32,
};

const NO_INPUTS: ExitInputs = { takeProfit: null, stopLoss: null };

function result(overrides: Partial<PlaceOrderResult>): PlaceOrderResult {
  return {
    orderId: "1",
    tag: "t",
    status: "filled",
    filledSize: "2",
    remainingSize: "0",
    reason: null,
    ...overrides,
  };
}

describe("price and percent from the estimated entry", () => {
  const base = { entry: "150", tick: TICK, priceDecimals: DECIMALS };

  it("turns a percent into a price on the profit side for a take profit", () => {
    const input = { source: "percent", text: "5" } as const;
    expect(resolveExit({ ...base, kind: "takeProfit", long: true, input }).price).toBe("157.50");
    expect(resolveExit({ ...base, kind: "takeProfit", long: false, input }).price).toBe("142.50");
  });

  it("turns a percent into a price on the loss side for a stop loss", () => {
    const input = { source: "percent", text: "3" } as const;
    expect(resolveExit({ ...base, kind: "stopLoss", long: true, input }).price).toBe("145.50");
    expect(resolveExit({ ...base, kind: "stopLoss", long: false, input }).price).toBe("154.50");
  });

  it("turns a price back into the same percent", () => {
    const tp = resolveExit({
      ...base,
      kind: "takeProfit",
      long: true,
      input: { source: "price", text: "157.5" },
    });
    expect(tp).toEqual({ price: "157.5", percent: "5" });
    const sl = resolveExit({
      ...base,
      kind: "stopLoss",
      long: false,
      input: { source: "price", text: "154.5" },
    });
    expect(sl).toEqual({ price: "154.5", percent: "3" });
  });

  it("shows a price on the wrong side as a negative percent", () => {
    expect(exitPercent("takeProfit", true, "140", "150")).toBe("-6.66");
    expect(exitPercent("stopLoss", true, "160", "150")).toBe("-6.66");
  });

  it("rounds a percent's price to the market's tick", () => {
    const input = { source: "percent", text: "1.234" } as const;
    expect(resolveExit({ ...base, kind: "takeProfit", long: true, input }).price).toBe("151.85");
  });

  it("never rounds a take profit percent toward less profit", () => {
    const coarse = { ...base, tick: "0.05" };
    const input = { source: "percent", text: "1.21" } as const;
    expect(resolveExit({ ...coarse, kind: "takeProfit", long: true, input }).price).toBe("151.85");
    expect(resolveExit({ ...coarse, kind: "takeProfit", long: false, input }).price).toBe("148.15");
  });

  it("never rounds a stop loss percent toward more loss", () => {
    const coarse = { ...base, tick: "0.05" };
    const input = { source: "percent", text: "1.23" } as const;
    expect(resolveExit({ ...coarse, kind: "stopLoss", long: true, input }).price).toBe("148.20");
    expect(resolveExit({ ...coarse, kind: "stopLoss", long: false, input }).price).toBe("151.80");
  });

  it("reports the real percent of the rounded price", () => {
    const coarse = { ...base, tick: "0.05" };
    const input = { source: "percent", text: "1.21" } as const;
    expect(resolveExit({ ...coarse, kind: "takeProfit", long: true, input })).toEqual({
      price: "151.85",
      percent: "1.23",
    });
  });

  it("gives no price for an unreadable percent or without an entry", () => {
    expect(
      resolveExit({
        ...base,
        kind: "stopLoss",
        long: true,
        input: { source: "percent", text: "abc" },
      }).price,
    ).toBeNull();
    expect(
      resolveExit({
        ...base,
        entry: null,
        kind: "stopLoss",
        long: true,
        input: { source: "percent", text: "3" },
      }),
    ).toEqual({ price: null, percent: null });
    expect(resolveExit({ ...base, kind: "stopLoss", long: true, input: null })).toEqual({
      price: null,
      percent: null,
    });
  });
});

describe("which side of the entry an exit may sit on", () => {
  const long = { long: true, entry: "150", tick: TICK };
  const short = { long: false, entry: "150", tick: TICK };

  it("accepts a long's take profit above and stop loss below the entry", () => {
    expect(validateExits({ ...long, prices: { takeProfit: "160", stopLoss: "140" } })).toEqual({});
  });

  it("refuses a long's take profit below and stop loss above the entry", () => {
    expect(validateExits({ ...long, prices: { takeProfit: "140", stopLoss: "160" } })).toEqual({
      takeProfit: "priceWrongSide",
      stopLoss: "priceWrongSide",
    });
  });

  it("mirrors both for a short", () => {
    expect(validateExits({ ...short, prices: { takeProfit: "140", stopLoss: "160" } })).toEqual({});
    expect(validateExits({ ...short, prices: { takeProfit: "160", stopLoss: "140" } })).toEqual({
      takeProfit: "priceWrongSide",
      stopLoss: "priceWrongSide",
    });
  });

  it("refuses a price equal to the entry", () => {
    expect(validateExits({ ...long, prices: { takeProfit: "150", stopLoss: null } })).toEqual({
      takeProfit: "priceWrongSide",
    });
  });

  it("refuses a price off the tick and one that is not a number", () => {
    expect(validateExits({ ...long, prices: { takeProfit: "160.005", stopLoss: "abc" } })).toEqual({
      takeProfit: "priceNotOnTick",
      stopLoss: "priceNotANumber",
    });
  });

  it("leaves an empty field alone and reports a missing entry only for a filled one", () => {
    expect(validateExits({ ...long, prices: { takeProfit: null, stopLoss: null } })).toEqual({});
    expect(
      validateExits({ ...long, entry: null, prices: { takeProfit: "160", stopLoss: null } }),
    ).toEqual({ takeProfit: "entryUnavailable" });
  });
});

describe("the stop loss the protect switch fills in", () => {
  const base = { tick: TICK, priceDecimals: DECIMALS };

  it("names its rule in one constant", () => {
    expect(PROTECT_DISTANCE_SHARE_PERCENT).toBe(20n);
  });

  it("sits a fifth of the way from the liquidation price toward the entry", () => {
    expect(protectStop({ ...base, long: true, entry: "150", liquidation: "120" })).toBe("126.00");
    expect(protectStop({ ...base, long: false, entry: "150", liquidation: "180" })).toBe("174.00");
  });

  it("keeps the closing order's worst price clear of the liquidation price", () => {
    expect(protectStop({ ...base, long: true, entry: "100", liquidation: "97" })).toBe("97.98");
    const stop = protectStop({ ...base, long: true, entry: "100", liquidation: "98.5" });
    const worst = worstPriceFor({
      triggerPrice: stop ?? "0",
      long: true,
      slippageBps: DEFAULT_TRIGGER_SLIPPAGE_BPS,
      tick: TICK,
      priceDecimals: DECIMALS,
    });
    expect(toFixedPoint(worst ?? "0")).toBeGreaterThanOrEqual(toFixedPoint("98.5"));
    const shortStop = protectStop({ ...base, long: false, entry: "100", liquidation: "101.5" });
    const shortWorst = worstPriceFor({
      triggerPrice: shortStop ?? "0",
      long: false,
      slippageBps: DEFAULT_TRIGGER_SLIPPAGE_BPS,
      tick: TICK,
      priceDecimals: DECIMALS,
    });
    expect(toFixedPoint(shortWorst ?? "999")).toBeLessThanOrEqual(toFixedPoint("101.5"));
  });

  it("rounds toward the entry, never toward the liquidation price", () => {
    expect(protectStop({ ...base, long: true, entry: "150.01", liquidation: "120.003" })).toBe(
      "126.01",
    );
  });

  it("gives nothing when no stop fits between the liquidation price and the entry", () => {
    expect(protectStop({ ...base, long: true, entry: "100.5", liquidation: "100" })).toBeNull();
    expect(protectStop({ ...base, long: true, entry: "100", liquidation: "100" })).toBeNull();
    expect(protectStop({ ...base, long: true, entry: "100", liquidation: "110" })).toBeNull();
    expect(protectStop({ ...base, long: false, entry: "100", liquidation: "90" })).toBeNull();
  });
});

describe("a stop loss at or past the liquidation price", () => {
  const protect = "126.00";

  it("warns for a long at or below it and offers the safe stop", () => {
    expect(stopPastLiquidation({ long: true, stop: "120", liquidation: "120", protect })).toEqual({
      suggested: protect,
    });
    expect(stopPastLiquidation({ long: true, stop: "110", liquidation: "120", protect })).toEqual({
      suggested: protect,
    });
  });

  it("warns for a long stop whose worst price is past it, up to the slippage above it", () => {
    for (const stop of ["120.01", "121", "121.21"]) {
      expect(stopPastLiquidation({ long: true, stop, liquidation: "120", protect })).toEqual({
        suggested: protect,
      });
    }
  });

  it("is quiet for a long stop whose worst price stays clear of it", () => {
    for (const stop of ["121.22", "126"]) {
      expect(stopPastLiquidation({ long: true, stop, liquidation: "120", protect })).toBe(null);
    }
  });

  it("mirrors for a short", () => {
    const short = { long: false, liquidation: "180", protect: "174.00" };
    expect(stopPastLiquidation({ ...short, stop: "180" })).toEqual({ suggested: "174.00" });
    for (const stop of ["179.99", "179", "178.21"]) {
      expect(stopPastLiquidation({ ...short, stop })).toEqual({ suggested: "174.00" });
    }
    for (const stop of ["178.2", "178.19", "174"]) {
      expect(stopPastLiquidation({ ...short, stop })).toBe(null);
    }
  });

  it("is quiet once the warning's own fix is used, long or short", () => {
    const base = { tick: TICK, priceDecimals: DECIMALS };
    const cases = [
      { long: true, entry: "100", liquidation: "97" },
      { long: true, entry: "100", liquidation: "98.5" },
      { long: true, entry: "150", liquidation: "120" },
      { long: false, entry: "100", liquidation: "101.5" },
      { long: false, entry: "150", liquidation: "180" },
    ];
    for (const item of cases) {
      const protect = protectStop({ ...base, ...item });
      expect(protect).not.toBeNull();
      const stop = protect ?? "";
      expect(
        stopPastLiquidation({ long: item.long, stop, liquidation: item.liquidation, protect }),
      ).toBe(null);
    }
  });

  it("warns without a fix when no safe stop exists", () => {
    expect(
      stopPastLiquidation({ long: true, stop: "100", liquidation: "120", protect: null }),
    ).toEqual({ suggested: null });
  });

  it("says nothing without a liquidation price", () => {
    expect(stopPastLiquidation({ long: true, stop: "100", liquidation: null, protect: null })).toBe(
      null,
    );
  });
});

describe("what an exit is worth", () => {
  it("is the move at the ticket's size less the fee to open and the fee to close", () => {
    const profit = exitOutcome({
      long: true,
      entry: "150",
      price: "160",
      size: "2",
      takerFeeBps: 5,
    });
    expect(profit && fromFixedPoint(profit, 2)).toBe("19.69");
    const loss = exitOutcome({
      long: true,
      entry: "150",
      price: "140",
      size: "2",
      takerFeeBps: 5,
    });
    expect(loss && fromFixedPoint(loss, 2)).toBe("-20.29");
  });

  it("mirrors for a short", () => {
    const profit = exitOutcome({
      long: false,
      entry: "150",
      price: "140",
      size: "2",
      takerFeeBps: 5,
    });
    expect(profit && fromFixedPoint(profit, 2)).toBe("19.71");
  });

  it("is unknown without a size", () => {
    expect(
      exitOutcome({ long: true, entry: "150", price: "160", size: "", takerFeeBps: 5 }),
    ).toBeNull();
  });
});

describe("the most a trade can lose", () => {
  const stopped = { entry: "150", size: "2", takerFeeBps: 5, tick: TICK, priceDecimals: DECIMALS };

  it("is the stop's loss at the closing order's worst price when a stop is set", () => {
    const loss = maxLossOnStop({ ...stopped, long: true, stop: "140" });
    expect(loss).toBeGreaterThanOrEqual(toFixedPoint("23.0886"));
    expect(loss && fromFixedPoint(loss, 2)).toBe("23.08");
  });

  it("covers the worst price for a short too", () => {
    const loss = maxLossOnStop({ ...stopped, long: false, stop: "160" });
    expect(loss).toBeGreaterThanOrEqual(toFixedPoint("23.5116"));
  });

  it("rounds a fraction of an atom up, never down", () => {
    const loss = maxLossOnStop({
      long: true,
      entry: "1.000000001",
      stop: "1",
      size: "0.000000003",
      takerFeeBps: 5,
      tick: "0.000000001",
      priceDecimals: 9,
    });
    expect(loss).toBeGreaterThan(0n);
  });

  const unstopped = {
    entry: "150",
    size: "2",
    collateral: "100",
    lot: "0.001",
    limits: LIMITS,
  };

  it("is the room before liquidation plus the liquidation penalty without a stop", () => {
    const loss = liquidationRoomLoss({ ...unstopped, long: true });
    expect(loss && fromFixedPoint(loss, 2)).toBe("90.85");
  });

  it("charges the penalty the market states, and none where it is not stated", () => {
    const without = liquidationRoomLoss({
      ...unstopped,
      long: true,
      limits: { ...LIMITS, liqPenaltyBps: 0 },
    });
    const withPenalty = liquidationRoomLoss({ ...unstopped, long: true });
    expect(without && fromFixedPoint(without, 2)).toBe("84.85");
    expect(withPenalty! - without!).toBeGreaterThanOrEqual(toFixedPoint("6"));
    expect(withPenalty! - without!).toBeLessThan(toFixedPoint("6.01"));
  });

  it("takes a short's penalty on its larger value at the liquidation price", () => {
    const short = liquidationRoomLoss({ ...unstopped, long: false });
    const noPenalty = liquidationRoomLoss({
      ...unstopped,
      long: false,
      limits: { ...LIMITS, liqPenaltyBps: 0 },
    });
    expect(short! - noPenalty!).toBeGreaterThan(toFixedPoint("6.5"));
  });

  it("never exceeds the collateral", () => {
    const loss = liquidationRoomLoss({
      ...unstopped,
      long: true,
      limits: { ...LIMITS, liqPenaltyBps: 5000 },
    });
    expect(loss).toBe(toFixedPoint("100"));
  });

  it("is unknown when the market's settings are not read", () => {
    expect(
      liquidationRoomLoss({
        long: true,
        entry: "150",
        size: "2",
        collateral: "100",
        lot: "0.001",
        limits: undefined,
      }),
    ).toBeNull();
  });
});

describe("the exits view", () => {
  const base = {
    long: true,
    entry: "150",
    size: "2",
    tick: TICK,
    priceDecimals: DECIMALS,
    takerFeeBps: 5,
    liquidation: "120.00",
    collateral: "100",
    lot: "0.001",
    limits: LIMITS,
    inputs: NO_INPUTS,
    protect: false,
  };

  it("fills the stop loss with the protect price while it is empty and the switch is on", () => {
    const view = ticketExitsView({ ...base, protect: true });
    expect(view.fields.stopLoss.priceText).toBe("126.00");
    expect(view.fields.stopLoss.percentText).toBe("16");
    expect(view.prices.stopLoss).toBe("126.00");
    expect(view.protectFilled).toBe(true);
  });

  it("leaves a typed stop loss alone, and an emptied one empty", () => {
    const typed = ticketExitsView({
      ...base,
      protect: true,
      inputs: { takeProfit: null, stopLoss: { source: "price", text: "130" } },
    });
    expect(typed.prices.stopLoss).toBe("130");
    expect(typed.protectFilled).toBe(false);
    const emptied = ticketExitsView({
      ...base,
      protect: true,
      inputs: { takeProfit: null, stopLoss: { source: "price", text: "" } },
    });
    expect(emptied.prices.stopLoss).toBeNull();
  });

  it("sets no stop loss with the switch off", () => {
    expect(ticketExitsView(base).prices.stopLoss).toBeNull();
  });

  it("keeps both the typed text and the other field in step", () => {
    const view = ticketExitsView({
      ...base,
      inputs: { takeProfit: { source: "percent", text: "10" }, stopLoss: null },
    });
    expect(view.fields.takeProfit.percentText).toBe("10");
    expect(view.fields.takeProfit.priceText).toBe("165.00");
    expect(view.prices.takeProfit).toBe("165.00");
    const outcome = view.fields.takeProfit.outcome;
    expect(outcome && fromFixedPoint(outcome, 2)).toBe("29.68");
  });

  it("warns when the stop loss is at or past the liquidation price and offers the safe stop", () => {
    const view = ticketExitsView({
      ...base,
      inputs: { takeProfit: null, stopLoss: { source: "price", text: "119" } },
    });
    expect(view.pastLiquidation).toEqual({ suggested: "126.00" });
    expect(view.maxLoss?.basis).toBe("stop");
  });

  it("reports a wrong-side price as a message, not a price to send", () => {
    const view = ticketExitsView({
      ...base,
      inputs: { takeProfit: { source: "price", text: "140" }, stopLoss: null },
    });
    expect(view.fields.takeProfit.message).toContain("above");
    expect(view.prices.takeProfit).toBeNull();
    expect(view.hasError).toBe(true);
  });

  it("states the loss from the stop when there is one and from liquidation when there is not", () => {
    const withStop = ticketExitsView({
      ...base,
      inputs: { takeProfit: null, stopLoss: { source: "price", text: "140" } },
    });
    expect(withStop.maxLoss?.basis).toBe("stop");
    expect(fromFixedPoint(withStop.maxLoss?.amount ?? 0n, 2)).toBe("23.08");
    const without = ticketExitsView(base);
    expect(without.maxLoss?.basis).toBe("liquidation");
    expect(fromFixedPoint(without.maxLoss?.amount ?? 0n, 2)).toBe("90.85");
  });

  it("moves with size, and drops out without one", () => {
    const small = ticketExitsView({ ...base, size: "1", collateral: "50" });
    expect(small.maxLoss?.amount ?? toFixedPoint("1000")).toBeLessThan(
      ticketExitsView(base).maxLoss?.amount ?? toFixedPoint("0"),
    );
    expect(ticketExitsView({ ...base, size: "" }).maxLoss).toBeNull();
  });
});

describe("setting the exits once the order has an outcome", () => {
  const plan = {
    long: true,
    orderSize: "2",
    exits: { takeProfit: "160", stopLoss: "140" },
    tick: TICK,
    priceDecimals: DECIMALS,
  };

  it("sets both on exactly what filled after a full fill, so a position that was there before is not covered", () => {
    const outcome = planExitsAfterOrder({ ...plan, outcome: result({}) });
    expect(outcome.note).toBeNull();
    expect(outcome.requests).toEqual([
      { kind: "takeProfit", price: "160", worstPrice: "158.40", size: "2" },
      { kind: "stopLoss", price: "140", worstPrice: "138.60", size: "2" },
    ]);
  });

  it("sets only the one that was entered", () => {
    const outcome = planExitsAfterOrder({
      ...plan,
      exits: { takeProfit: null, stopLoss: "140" },
      outcome: result({}),
    });
    expect(outcome.requests.map((request) => request.kind)).toEqual(["stopLoss"]);
  });

  it("sizes them to what filled after a partial fill and says so", () => {
    const outcome = planExitsAfterOrder({
      ...plan,
      outcome: result({ status: "partiallyFilled", filledSize: "1.5", remainingSize: "0.5" }),
    });
    expect(outcome.requests.every((request) => request.size === "1.5")).toBe(true);
    expect(outcome.note).toContain("1.5 of 2");
  });

  it("sets nothing when the order was rejected or cancelled", () => {
    for (const status of ["rejected", "cancelled"] as const) {
      const outcome = planExitsAfterOrder({
        ...plan,
        outcome: result({ status, filledSize: "0", remainingSize: "0" }),
      });
      expect(outcome.requests).toEqual([]);
      expect(outcome.note).toBe(NOT_FILLED_NOTE);
    }
  });

  it("sets nothing while the order only rests", () => {
    const outcome = planExitsAfterOrder({
      ...plan,
      outcome: result({ status: "open", filledSize: "0", remainingSize: "2" }),
    });
    expect(outcome.requests).toEqual([]);
    expect(outcome.note).toBe(RESTING_NOTE);
  });

  it("sets nothing and says so when the outcome is unknown", () => {
    for (const unknown of ["unknown", UNCONFIRMED_PLACE_RESULT] as const) {
      const outcome = planExitsAfterOrder({ ...plan, outcome: unknown });
      expect(outcome.requests).toEqual([]);
      expect(outcome.note).toBe(UNKNOWN_OUTCOME_NOTE);
    }
  });

  it("does nothing, quietly, when no exit was entered", () => {
    expect(
      planExitsAfterOrder({
        ...plan,
        exits: { takeProfit: null, stopLoss: null },
        outcome: "unknown",
      }),
    ).toEqual({ requests: [], note: null });
  });

  it("mirrors the worst price for a short", () => {
    const outcome = planExitsAfterOrder({
      ...plan,
      long: false,
      exits: { takeProfit: "140", stopLoss: "160" },
      outcome: result({}),
    });
    expect(outcome.requests.map((request) => request.worstPrice)).toEqual(["141.40", "161.60"]);
  });
});

describe("waiting for an order that is still being checked", () => {
  it("returns a settled result as it is", async () => {
    const settled = result({});
    expect(await settledPlaceResult(settled)).toBe(settled);
  });

  it("waits for what the order came to", async () => {
    const final = result({ status: "filled" });
    const provisional = result({
      status: "open",
      filledSize: "0",
      pending: { expiresAtMs: 0, settled: Promise.resolve(final) },
    });
    expect(await settledPlaceResult(provisional)).toBe(final);
  });

  it("treats an answer that never came as unconfirmed", async () => {
    const provisional = result({
      status: "open",
      pending: { expiresAtMs: 0, settled: Promise.reject(new Error("gone")) },
    });
    expect(await settledPlaceResult(provisional)).toBe(UNCONFIRMED_PLACE_RESULT);
  });
});

describe("editing the exits with the protect switch on", () => {
  function viewOf(inputs: ExitInputs, protect: boolean) {
    return ticketExitsView({
      long: true,
      entry: "150",
      size: "2",
      tick: TICK,
      priceDecimals: DECIMALS,
      takerFeeBps: 5,
      liquidation: "120.00",
      collateral: "100",
      lot: "0.001",
      limits: LIMITS,
      inputs,
      protect,
    });
  }

  it("turns the switch off when the filled stop is cleared", () => {
    expect(viewOf(NO_INPUTS, true).protectFilled).toBe(true);
    const next = editExitInput({ inputs: NO_INPUTS, protect: true }, "stopLoss", "price", "");
    expect(next).toEqual({ inputs: NO_INPUTS, protect: false });
  });

  it("turns the switch off when the filled stop is cleared from the percent field", () => {
    const next = editExitInput({ inputs: NO_INPUTS, protect: true }, "stopLoss", "percent", " ");
    expect(next.protect).toBe(false);
    expect(next.inputs.stopLoss).toBeNull();
  });

  it("keeps what is typed over the filled stop, and the switch does not take it back", () => {
    const typed = editExitInput({ inputs: NO_INPUTS, protect: true }, "stopLoss", "price", "130");
    expect(typed.inputs.stopLoss).toEqual({ source: "price", text: "130" });
    for (const protect of [true, false, true]) {
      expect(viewOf(typed.inputs, protect).prices.stopLoss).toBe("130");
    }
  });

  it("leaves the switch alone when the take profit is cleared or the stop is edited", () => {
    const start = { inputs: NO_INPUTS, protect: true };
    expect(editExitInput(start, "takeProfit", "price", "").protect).toBe(true);
    expect(editExitInput(start, "stopLoss", "price", "1").protect).toBe(true);
  });
});

describe("telling the trader how the exits came out", () => {
  const set = ["Take profit set at 165.", "Stop loss set at 140."];

  it("lists what was set and says nothing is wrong", () => {
    const plan = { requests: [], note: null };
    expect(exitsNotice(plan, { done: set, failure: null })).toEqual({ lines: set, failure: null });
  });

  it("names what a partial fill leaves uncovered beside what was set", () => {
    const plan = {
      requests: [],
      note: "Only 1 of 2 filled, so the stops cover the 1 that filled.",
    };
    expect(exitsNotice(plan, { done: set, failure: null })).toEqual({
      lines: [plan.note, ...set],
      failure: null,
    });
  });

  it("says the order went through when setting an exit failed", () => {
    const plan = { requests: [], note: null };
    const notice = exitsNotice(plan, { done: [set[0]], failure: "The stop loss was refused." });
    expect(notice.lines).toEqual([set[0]]);
    expect(notice.failure).toBe("Your order went through. The stop loss was refused.");
  });

  it("gives the reason as the problem when nothing was set", () => {
    expect(exitsNotice({ requests: [], note: NOT_FILLED_NOTE }, null)).toEqual({
      lines: [],
      failure: NOT_FILLED_NOTE,
    });
  });
});
