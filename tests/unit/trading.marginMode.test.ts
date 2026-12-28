import { describe, expect, it } from "vitest";
import { fromFixedPoint, toFixedPoint } from "@/lib/trading/decimal";
import type { IsolatedPositionState, MarketMarginState } from "@/lib/trading/marginAdapter";
import {
  checkMarginAmount,
  initialMarginRequirement,
  isolatedLeverage,
  isolatedLiquidation,
  isolatedMove,
  isolatedRoomLevel,
  isolatedUnavailable,
  lossLimitSentence,
  maxRemovableMargin,
  modeChange,
  MODE_EXPLANATION,
} from "@/lib/trading/marginMode";

const IDLE: MarketMarginState = {
  mode: "cross",
  holdsPosition: false,
  hasRestingOrder: false,
  hasExit: false,
  freeDirectSlots: 2,
};

/** Long 10 bought at 100: quote -1000, margin 200. */
const LONG: IsolatedPositionState = {
  mode: "isolated",
  bucketMargin: "200",
  size: "10",
  quote: "-1000",
  maintenanceBps: 500,
};

/** Short 10 sold at 100: quote +1000, margin 200. */
const SHORT: IsolatedPositionState = { ...LONG, size: "-10", quote: "1000" };

const fp = toFixedPoint;
const show = (value: bigint) => fromFixedPoint(value, 4);

describe("modeChange", () => {
  it("allows a change with no position, order or exit", () => {
    expect(modeChange(IDLE)).toEqual({ allowed: true });
  });

  it("names each reason in plain words", () => {
    const held = modeChange({ ...IDLE, holdsPosition: true });
    expect(held).toMatchObject({ allowed: false, reasons: ["position"] });
    expect(held.allowed === false && held.text).toContain("you hold a position here");
    const order = modeChange({ ...IDLE, hasRestingOrder: true });
    expect(order.allowed === false && order.text).toContain("you have an order waiting here");
    const exit = modeChange({ ...IDLE, hasExit: true });
    expect(exit.allowed === false && exit.text).toContain(
      "you have a take profit or stop loss set here",
    );
  });

  it("waits, saying so, while the exits are read again after the position changed", () => {
    expect(modeChange({ ...IDLE, hasExit: true, exitsChecking: true })).toEqual({
      allowed: false,
      checking: true,
      reasons: [],
      text: "Checking your exits.",
    });
    expect(modeChange({ ...IDLE, exitsChecking: true })).toEqual({ allowed: true });
    const held = modeChange({ ...IDLE, holdsPosition: true, hasExit: true, exitsChecking: true });
    expect(held).toMatchObject({ allowed: false, reasons: ["position"] });
    expect(held.allowed === false && held.text).not.toContain("take profit or stop loss");
  });

  it("lists every reason together", () => {
    const all = modeChange({ ...IDLE, holdsPosition: true, hasRestingOrder: true, hasExit: true });
    expect(all).toMatchObject({ allowed: false, reasons: ["position", "order", "exit"] });
    expect(all.allowed === false && all.text).toContain(
      "you hold a position here, you have an order waiting here and you have a take profit or stop loss set here",
    );
  });
});

describe("isolatedUnavailable", () => {
  it("explains a missing free slot only while the market is cross", () => {
    expect(isolatedUnavailable({ ...IDLE, freeDirectSlots: 0 })).toBe(
      "Isolated needs a free position slot, and all four of your account's slots are in use. Close a position to free one.",
    );
    expect(isolatedUnavailable(IDLE)).toBeNull();
    expect(isolatedUnavailable({ ...IDLE, mode: "isolated", freeDirectSlots: 0 })).toBeNull();
  });
});

describe("explanations and the loss limit", () => {
  it("explains both modes", () => {
    expect(MODE_EXPLANATION.cross).toContain("whole account");
    expect(MODE_EXPLANATION.isolated).toContain("its own margin");
  });

  it("states what an isolated loss is limited to", () => {
    expect(lossLimitSentence("isolated", "200", "nUSD")).toBe(
      "The most you can lose on this position is its margin, 200.00 nUSD. The rest of your account is not touched.",
    );
    expect(lossLimitSentence("cross", "200", "nUSD")).toContain("whole account");
    expect(lossLimitSentence("isolated", "x", "nUSD")).toContain("its own margin");
  });
});

describe("initial margin requirement", () => {
  it("is the market's own share of the notional at the mark, rounded up", () => {
    expect(show(initialMarginRequirement(fp("10"), fp("100"), 2000))).toBe("200.0000");
    expect(show(initialMarginRequirement(fp("10"), fp("100"), 1000))).toBe("100.0000");
    expect(show(initialMarginRequirement(fp("-0.000000003"), fp("1"), 2000))).toBe("0.0000");
    expect(initialMarginRequirement(fp("-0.000000003"), fp("1"), 2000)).toBe(1n);
  });
});

describe("maxRemovableMargin, on a market that keeps 20%", () => {
  const removable = (position: IsolatedPositionState, mark: string) =>
    maxRemovableMargin(position, mark, 2000);

  it("is zero when the margin only just meets the requirement", () => {
    expect(removable(LONG, "100")).toBe(0n);
  });

  it("removes the excess over the requirement, down to a whole cent", () => {
    // Margin 300, notional 1000, requirement 200: 100 removable.
    expect(show(removable({ ...LONG, bucketMargin: "300" }, "100")!)).toBe("100.0000");
    // Mark 100.005: equity 300.05, requirement 200.01, excess 100.04.
    expect(show(removable({ ...LONG, bucketMargin: "300" }, "100.005")!)).toBe("100.0400");
    // Mark 99.995: equity 299.95, requirement 199.99, excess 99.96.
    expect(show(removable({ ...LONG, bucketMargin: "300" }, "99.995")!)).toBe("99.9600");
  });

  it("counts a loss against the trader", () => {
    // Mark 95: equity 300 - 50 = 250, requirement 190, so 60 removable.
    expect(show(removable({ ...LONG, bucketMargin: "300" }, "95")!)).toBe("60.0000");
  });

  it("never offers more than the margin put in", () => {
    // Mark 120: equity 500, requirement 240: 260 is within the 300 put in.
    expect(show(removable({ ...LONG, bucketMargin: "300" }, "120")!)).toBe("260.0000");
    // Mark 200: equity 1250, requirement 400, but only the 250 put in can be taken out.
    expect(show(removable({ ...LONG, bucketMargin: "250" }, "200")!)).toBe("250.0000");
  });

  it("is null when a figure cannot be read", () => {
    expect(removable({ ...LONG, bucketMargin: "x" }, "100")).toBeNull();
    expect(removable(LONG, "")).toBeNull();
  });
});

describe("checkMarginAmount", () => {
  const limits = { maxRemovable: fp("50"), available: fp("100") };

  it("is empty until something is typed", () => {
    expect(checkMarginAmount({ direction: "add", text: " ", ...limits })).toEqual({
      kind: "empty",
    });
  });

  it("refuses zero, negative and unreadable amounts", () => {
    for (const text of ["0", "-5", "abc"]) {
      expect(checkMarginAmount({ direction: "add", text, ...limits })).toMatchObject({
        kind: "problem",
      });
    }
  });

  it("caps adding by the free funds and removing by the removable margin", () => {
    expect(checkMarginAmount({ direction: "add", text: "100", ...limits })).toEqual({
      kind: "ok",
      amount: fp("100"),
    });
    expect(checkMarginAmount({ direction: "add", text: "100.01", ...limits })).toMatchObject({
      kind: "problem",
    });
    expect(checkMarginAmount({ direction: "remove", text: "50", ...limits })).toEqual({
      kind: "ok",
      amount: fp("50"),
    });
    expect(checkMarginAmount({ direction: "remove", text: "50.01", ...limits })).toMatchObject({
      kind: "problem",
    });
  });

  it("does not cap adding while the free funds are unknown, and refuses removing without a limit", () => {
    expect(
      checkMarginAmount({ direction: "add", text: "5000", maxRemovable: null, available: null }),
    ).toEqual({ kind: "ok", amount: fp("5000") });
    expect(
      checkMarginAmount({ direction: "remove", text: "1", maxRemovable: null, available: null }),
    ).toMatchObject({ kind: "problem" });
  });
});

describe("isolatedLiquidation", () => {
  const tick = fp("0.01");

  it("puts a long's line below the entry and rounds it up", () => {
    // 200 - 1000 + 10p = 0.5 * ... : p * 10 * 0.95 = 800, p = 84.2105263...
    const result = isolatedLiquidation({
      position: LONG,
      mark: fp("100"),
      tick,
      extraMargin: 0n,
    });
    expect(result).toEqual({ kind: "price", price: fp("84.22") });
  });

  it("puts a short's line above the entry and rounds it down", () => {
    // 200 + 1000 = 10 p * 1.05, p = 114.2857...
    const result = isolatedLiquidation({
      position: SHORT,
      mark: fp("100"),
      tick,
      extraMargin: 0n,
    });
    expect(result).toEqual({ kind: "price", price: fp("114.28") });
  });

  it("moves the line away when margin is added and closer when it is removed", () => {
    const base = { position: LONG, mark: fp("100"), tick };
    const more = isolatedLiquidation({ ...base, extraMargin: fp("100") });
    const less = isolatedLiquidation({ ...base, extraMargin: fp("-100") });
    expect(more).toEqual({ kind: "price", price: fp("73.69") });
    expect(less).toEqual({ kind: "price", price: fp("94.74") });
  });

  it("has no line for a long whose margin covers the whole value", () => {
    const result = isolatedLiquidation({
      position: LONG,
      mark: fp("100"),
      tick,
      extraMargin: fp("900"),
    });
    expect(result).toEqual({ kind: "none" });
  });

  it("says now when the mark is already past the line", () => {
    expect(isolatedLiquidation({ position: LONG, mark: fp("80"), tick, extraMargin: 0n })).toEqual({
      kind: "now",
    });
    expect(
      isolatedLiquidation({ position: SHORT, mark: fp("120"), tick, extraMargin: 0n }),
    ).toEqual({ kind: "now" });
    expect(
      isolatedLiquidation({
        position: SHORT,
        mark: fp("100"),
        tick,
        extraMargin: fp("-1300"),
      }),
    ).toEqual({ kind: "now" });
  });

  it("works without a mark, and is unknown for unreadable inputs or no position", () => {
    expect(isolatedLiquidation({ position: LONG, mark: null, tick, extraMargin: 0n })).toEqual({
      kind: "price",
      price: fp("84.22"),
    });
    expect(
      isolatedLiquidation({ position: { ...LONG, size: "0" }, mark: null, tick, extraMargin: 0n }),
    ).toEqual({ kind: "unknown" });
    expect(
      isolatedLiquidation({ position: { ...LONG, quote: "?" }, mark: null, tick, extraMargin: 0n }),
    ).toEqual({ kind: "unknown" });
  });
});

describe("an isolated position's own risk", () => {
  const tick = fp("0.01");

  it("measures the move to its own liquidation price, cut down to a whole basis point", () => {
    expect(isolatedMove({ position: LONG, mark: fp("100"), tick })).toEqual({
      kind: "move",
      bps: 1578n,
    });
    expect(isolatedMove({ position: SHORT, mark: fp("100"), tick })).toEqual({
      kind: "move",
      bps: 1428n,
    });
  });

  it("is reached past the line, none when its margin covers the value, unknown without a mark", () => {
    expect(isolatedMove({ position: LONG, mark: fp("80"), tick })).toEqual({ kind: "reached" });
    expect(
      isolatedMove({ position: { ...LONG, bucketMargin: "1100" }, mark: fp("100"), tick }),
    ).toEqual({ kind: "none" });
    expect(isolatedMove({ position: LONG, mark: null, tick })).toEqual({ kind: "unknown" });
  });

  it("rates how close it stands from its own margin, on the account room's scale", () => {
    expect(isolatedRoomLevel(LONG, fp("100"))).toBe("normal");
    expect(isolatedRoomLevel(LONG, fp("84.5"))).toBe("warning");
    expect(isolatedRoomLevel(LONG, fp("84.3"))).toBe("danger");
    expect(isolatedRoomLevel(LONG, fp("80"))).toBe("danger");
    expect(isolatedRoomLevel(LONG, null)).toBeNull();
    expect(isolatedRoomLevel({ ...LONG, quote: "?" }, fp("100"))).toBeNull();
  });

  it("gives its leverage against its own margin, and none once that margin is used up", () => {
    expect(isolatedLeverage(LONG, fp("100"))).toBe(5);
    expect(isolatedLeverage(SHORT, fp("100"))).toBe(5);
    expect(isolatedLeverage(LONG, fp("80"))).toBeNull();
    expect(isolatedLeverage(LONG, null)).toBeNull();
  });
});
