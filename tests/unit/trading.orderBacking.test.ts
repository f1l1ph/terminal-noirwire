import { describe, expect, it } from "vitest";
import { toFixedPoint } from "@/lib/trading/decimal";
import {
  backingAvailableText,
  backingConfirmText,
  backingLeftLabel,
  backingOverAmountText,
  backingShortfallText,
  backingUnknownText,
  orderBacking,
} from "@/lib/trading/orderBacking";
import type { IsolatedPositionState } from "@/lib/trading/marginAdapter";
import type { PositionMargin } from "@/lib/trading/positionRisk";
import { orderFunds } from "@/lib/trading/sizing";
import { maxAmount } from "@/lib/trading/ticketSizing";

/** Long 10 SOL bought for 1,500 with 300 of its own margin. */
const OWN: IsolatedPositionState = {
  mode: "isolated",
  bucketMargin: "300",
  size: "10",
  quote: "-1500",
  maintenanceBps: 500,
};

const ISOLATED: PositionMargin = { mode: "isolated", own: OWN, tick: toFixedPoint("0.01") };
const ACCOUNT = { available: "5000.000000", unknown: false };
const HELD = { position: "10" };

function backing(over: Partial<Parameters<typeof orderBacking>[0]> = {}) {
  return orderBacking({
    margin: ISOLATED,
    flatCash: null,
    exposure: HELD,
    mark: toFixedPoint("150"),
    imBps: 1000,
    maxLeverage: 10,
    account: ACCOUNT,
    ...over,
  });
}

const money = (value: string) => `${Number(value).toFixed(2)} USDC`;

describe("what an order on a cross market draws on", () => {
  it("is the account's shared available collateral, known or not", () => {
    expect(backing({ margin: { mode: "cross" } })).toEqual({
      source: "account",
      available: "5000.000000",
      unknown: false,
    });
    const unknown = { available: "0", unknown: true };
    expect(backing({ margin: { mode: "cross" }, account: unknown })).toEqual({
      source: "account",
      available: "0",
      unknown: true,
    });
  });
});

describe("what an order on an isolated market draws on", () => {
  it("is the position's own margin less the initial margin its position already holds", () => {
    // Equity 300 + 10 * 150 - 1,500 = 300; initial margin 10 * 150 * 10% = 150.
    expect(backing()).toEqual({ source: "ownMargin", available: "150.000000", unknown: false });
  });

  it("follows the mark, and never goes below zero", () => {
    // At 140: equity 200, initial margin 140.
    expect(backing({ mark: toFixedPoint("140") }).available).toBe("60.000000");
    // At 120: equity 0 against an initial margin of 120.
    expect(backing({ mark: toFixedPoint("120") }).available).toBe("0.000000");
  });

  it("counts the position's resting orders at their worst case", () => {
    // A resting buy of 2 makes the worst case 12: initial margin 180.
    const resting = backing({ exposure: { position: "10", openBids: "2" } });
    expect(resting.available).toBe("120.000000");
  });

  it("takes nothing from the account, however much the account has", () => {
    const poor = backing({ account: { available: "0", unknown: false } });
    const rich = backing({ account: { available: "90000", unknown: false } });
    expect(poor).toEqual(rich);
  });

  it("is unknown while the position's own margin has not been read, or without a fresh mark", () => {
    const unread: PositionMargin = { mode: "isolated", own: null, tick: null };
    expect(backing({ margin: unread })).toEqual({
      source: "ownMargin",
      available: "0",
      unknown: true,
    });
    expect(backing({ mark: null }).unknown).toBe(true);
  });

  it("is the market's own margin cash before any position is held there", () => {
    const flat: PositionMargin = { mode: "isolated", own: null, tick: null };
    const opening = backing({ margin: flat, exposure: { position: "0" }, flatCash: "250" });
    expect(opening).toEqual({ source: "ownMargin", available: "250.000000", unknown: false });
    const unread = backing({ margin: flat, exposure: { position: "0" }, flatCash: null });
    expect(unread.unknown).toBe(true);
    const owing = backing({ margin: flat, exposure: { position: "0" }, flatCash: "-40" });
    expect(owing.available).toBe("0.000000");
  });

  it("is what the funds check and the Max button work from", () => {
    const { available } = backing();
    const order = {
      mode: "perp" as const,
      side: "buy" as const,
      price: "150",
      markPrice: "150",
      maxLeverage: 10,
      availableQuote: available,
      exposure: HELD,
      imBps: 1000,
      takerFeeBps: 5,
    };
    // One more SOL: 15 of margin and a 0.075 fee, inside the 150 free.
    expect(orderFunds({ ...order, quantity: "1" }).shortfall).toBeNull();
    // Ten more: 150 of margin and a 0.75 fee, past it.
    expect(orderFunds({ ...order, quantity: "10" }).shortfall).toEqual({
      asset: "quote",
      needed: "150.750000",
      available: "150.000000",
    });
    // Reducing needs nothing, whatever is free.
    const closing = orderFunds({
      ...order,
      side: "sell",
      quantity: "10",
      reduceOnly: true,
      availableQuote: "0",
    });
    expect(closing).toMatchObject({ requiredQuote: 0n, shortfall: null });
    // 150 free backs 150 / 0.1005 = 1,492.53 of notional; at 10x that is 149.25 committed.
    expect(
      maxAmount({
        available,
        leverage: 10,
        maxLeverage: 10,
        boundPrice: "150",
        refPrice: "150",
        imBps: 1000,
        takerFeeBps: 5,
      }),
    ).toBe("149.25");
  });
});

describe("the words for what backs an order", () => {
  const own = { source: "ownMargin" as const, available: "150.000000", unknown: false };
  const account = { source: "account" as const, available: "5000.000000", unknown: false };

  it("name the position's own margin on an isolated market and the account on a cross one", () => {
    expect(backingAvailableText(own, money)).toBe("This position's own margin: 150.00 USDC free");
    expect(backingAvailableText({ ...own, unknown: true }, money)).toBe(
      "This position's own margin: unknown",
    );
    expect(backingLeftLabel(own)).toBe("Left in its own margin");
    expect(backingLeftLabel(account)).toBe("Left available");
    expect(backingOverAmountText(own, money)).toBe(
      "More than this position's own margin, 150.00 USDC free",
    );
    expect(backingOverAmountText(account, money)).toBe("More than your available 5000.00 USDC");
    expect(backingConfirmText("ownMargin", "over")).toBe(
      "Your amount is more than this position's own margin.",
    );
    expect(backingConfirmText("ownMargin", "short")).toBe(
      "This position's own margin no longer covers this order.",
    );
    expect(backingConfirmText("account", "over")).toBe(
      "Your amount is more than your available balance.",
    );
    expect(backingConfirmText("account", "short")).toBe(
      "Your available balance no longer covers this order.",
    );
  });

  it("say where the missing money comes from", () => {
    const short = { needed: "150.750000", available: "150.000000" };
    expect(backingShortfallText({ ...short, source: "account", holdsPosition: true, money })).toBe(
      "Needs up to 150.75 USDC for margin and fees, your account has 150.00 USDC. Lower the amount or leverage",
    );
    expect(
      backingShortfallText({ ...short, source: "ownMargin", holdsPosition: true, money }),
    ).toBe(
      "Needs up to 150.75 USDC for margin and fees, this position's own margin has 150.00 USDC. Add margin to it or lower the amount",
    );
    expect(
      backingShortfallText({ ...short, source: "ownMargin", holdsPosition: false, money }),
    ).toBe(
      "Needs up to 150.75 USDC for margin and fees, this position's own margin has 150.00 USDC. Switch to Cross to use your account",
    );
  });

  it("say only a reducing order can go while the position's own margin is unknown", () => {
    expect(backingUnknownText).toBe(
      "This position's own margin is unknown right now. Only an order that reduces the position can be placed.",
    );
  });
});
