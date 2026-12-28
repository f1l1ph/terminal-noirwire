import { describe, expect, it, vi } from "vitest";
import { toFixedPoint } from "@/lib/trading/decimal";
import type { AdapterResult } from "@/lib/trading/marginAdapter";
import {
  accountTopUpRoom,
  cashAfterMove,
  MARGIN_TOP_UP_LABEL,
  marginLeftNote,
  marginMoveFailedText,
  marginTopUp,
  marginTopUpNote,
  moveOutcomeOf,
  placeWithMarginFirst,
  reviewedMoveProblem,
} from "@/lib/trading/marginTopUp";
import { UNCONFIRMED_PLACE_RESULT } from "@/lib/rollup/outcome";
import {
  backingConfirmText,
  backingOverAmountText,
  backingShortfallText,
  type OrderBacking,
} from "@/lib/trading/orderBacking";
import { orderFunds } from "@/lib/trading/sizing";
import type { OrderStatus } from "@/lib/trading/types";

const fp = toFixedPoint;
const money = (value: string) => `${Number(value).toFixed(2)} USDC`;
const ACCOUNT = { available: "5000", unknown: false };
const own = (available: string): OrderBacking => ({
  source: "ownMargin",
  available,
  unknown: false,
});

/** Buy 10 SOL at 150 on a market that keeps 10% and charges 5 bps: 150 of margin and a 0.75 fee. */
const FUNDS = orderFunds({
  mode: "perp",
  side: "buy",
  quantity: "10",
  price: "150",
  markPrice: "150",
  maxLeverage: 10,
  availableQuote: "0",
  imBps: 1000,
  takerFeeBps: 5,
});

function topUp(over: Partial<Parameters<typeof marginTopUp>[0]> = {}) {
  const backing = over.backing ?? own("0");
  return marginTopUp({
    backing,
    room: accountTopUpRoom({ backing, account: ACCOUNT, reducing: false }),
    funds: FUNDS,
    leverage: 5,
    imBps: 1000,
    ...over,
  });
}

describe("what an order on an isolated market moves from the account first", () => {
  it("is the order's margin at the chosen leverage plus its fee, less what its own margin has free", () => {
    expect(FUNDS).toMatchObject({ marginQuote: fp("150"), requiredQuote: fp("150.75") });
    // 1,500 at 5x is 300 of margin, plus the 0.75 fee.
    expect(topUp()).toEqual({ amount: fp("300.75"), covers: true });
    expect(topUp({ backing: own("100") })).toEqual({ amount: fp("200.75"), covers: true });
    // 2.5x: 600 plus the fee.
    expect(topUp({ leverage: 2.5 })).toEqual({ amount: fp("600.75"), covers: true });
  });

  it("is never less than the market's own initial margin plus the fee", () => {
    expect(topUp({ leverage: 10 })).toEqual({ amount: fp("150.75"), covers: true });
    expect(topUp({ leverage: 20 })).toEqual({ amount: fp("150.75"), covers: true });
  });

  it("rounds up to the cent, and never moves more than the account has free to the cent", () => {
    expect(topUp({ backing: own("100.004") })).toEqual({ amount: fp("200.75"), covers: true });
    const poor = (available: string, ownFree = "0") => {
      const backing = own(ownFree);
      return marginTopUp({
        backing,
        room: accountTopUpRoom({
          backing,
          account: { available, unknown: false },
          reducing: false,
        }),
        funds: FUNDS,
        leverage: 5,
        imBps: 1000,
      });
    };
    // 120.50 moved does not reach the 150.75 the order needs.
    expect(poor("120.505")).toEqual({ amount: fp("120.5"), covers: false });
    // With 40 already there it does.
    expect(poor("120.505", "40")).toEqual({ amount: fp("120.5"), covers: true });
  });

  it("is nothing when the order's own margin already covers it", () => {
    expect(topUp({ backing: own("150.75") })).toBeNull();
  });

  it("is nothing for a reducing order, a cross order, or while a figure is unknown", () => {
    const backing = own("0");
    expect(accountTopUpRoom({ backing, account: ACCOUNT, reducing: true })).toBe(0n);
    const unknownAccount = { available: "0", unknown: true };
    expect(accountTopUpRoom({ backing, account: unknownAccount, reducing: false })).toBe(0n);
    const unread = { ...backing, unknown: true };
    expect(accountTopUpRoom({ backing: unread, account: ACCOUNT, reducing: false })).toBe(0n);
    const cross: OrderBacking = { source: "account", available: "5000", unknown: false };
    expect(accountTopUpRoom({ backing: cross, account: ACCOUNT, reducing: false })).toBe(0n);
    expect(topUp({ room: 0n })).toBeNull();
    expect(topUp({ backing: cross })).toBeNull();
    expect(topUp({ funds: null })).toBeNull();
    expect(topUp({ funds: { requiredQuote: 0n, marginQuote: 0n } })).toBeNull();
  });
});

describe("the words for an order that moves margin first", () => {
  it("name the move in the summary and say it is two steps", () => {
    expect(MARGIN_TOP_UP_LABEL).toBe("Moves from your account first");
    expect(marginTopUpNote(fp("300.75"), money)).toBe(
      "This takes two steps: first 300.75 USDC moves from your account into this market's own margin, then the order is sent.",
    );
  });

  it("say where the money is and how to take it back when the order did not go through", () => {
    const flat = { amount: fp("300.75"), holdsPosition: false, money };
    const left =
      "300.75 USDC was moved into this market's own margin and stays there. To move it back to your account, switch this market to Cross.";
    for (const outcome of ["rejected", "cancelled"] as const) {
      expect(marginLeftNote({ ...flat, outcome })).toBe(left);
    }
    expect(marginLeftNote({ ...flat, outcome: "notSent" })).toBe(`The order was not sent. ${left}`);
    expect(marginLeftNote({ ...flat, holdsPosition: true, outcome: "rejected" })).toBe(
      "300.75 USDC was moved into this position's own margin and stays there. To take it back, use Add or remove margin on the position.",
    );
    expect(marginLeftNote({ ...flat, outcome: "unknown" })).toBe(
      "300.75 USDC was moved into this market's own margin first. If the order did not go through, it stays there. To move it back to your account, switch this market to Cross.",
    );
  });

  it("say nothing more once the order filled or rests", () => {
    const flat = { amount: fp("300.75"), holdsPosition: false, money };
    const used: OrderStatus[] = ["open", "partiallyFilled", "filled"];
    for (const outcome of used) expect(marginLeftNote({ ...flat, outcome })).toBeNull();
  });

  it("say the order was not sent when the move did not land", () => {
    expect(marginMoveFailedText("Refused: not enough collateral.")).toBe(
      "The order was not sent, because moving margin from your account did not go through. Refused: not enough collateral.",
    );
  });

  it("offer lowering the amount or leverage, never Cross or adding margin, when even the account falls short", () => {
    const short = { needed: "300.750000", available: "120.500000", money };
    expect(backingShortfallText({ ...short, source: "ownMargin", withAccount: true })).toBe(
      "Needs up to 300.75 USDC for margin and fees, this position's own margin and your account have 120.50 USDC free together. Lower the amount or leverage",
    );
    expect(backingShortfallText({ ...short, source: "ownMargin", withAccount: false })).toBe(
      "Needs up to 300.75 USDC for margin and fees, this position's own margin has 120.50 USDC. Lower the amount or leverage",
    );
    expect(backingShortfallText({ ...short, source: "account", withAccount: false })).toBe(
      "Needs up to 300.75 USDC for margin and fees, your account has 120.50 USDC. Lower the amount or leverage",
    );
    expect(backingOverAmountText(own("0"), money, "120.5")).toBe(
      "More than this position's own margin and your account, 120.50 USDC free together",
    );
    expect(backingConfirmText("ownMargin", "short", true)).toBe(
      "This position's own margin and your account no longer cover this order.",
    );
    expect(backingConfirmText("ownMargin", "over", true)).toBe(
      "Your amount is more than this position's own margin and your account have free.",
    );
  });
});

describe("whether a reviewed move still stands when the order is sent", () => {
  const now = { room: fp("5000"), ownFree: "0", requiredQuote: fp("150.75") };

  it("stands while the reviewed move still covers the order and fits the account", () => {
    expect(reviewedMoveProblem({ ...now, reviewed: fp("300.75"), needed: null })).toBeNull();
    expect(reviewedMoveProblem({ ...now, reviewed: null, needed: null })).toBeNull();
  });

  it("does not stand once the order needs a move the review did not show", () => {
    const needed = { amount: fp("300.75"), covers: true };
    expect(reviewedMoveProblem({ ...now, reviewed: null, needed })).toBe(
      "This order now needs margin moved from your account first.",
    );
  });

  it("does not stand once the account no longer has it free or it no longer covers the order", () => {
    expect(
      reviewedMoveProblem({ ...now, room: fp("300"), reviewed: fp("300.75"), needed: null }),
    ).toBe("Your account no longer has free the margin this order moves.");
    expect(
      reviewedMoveProblem({
        ...now,
        requiredQuote: fp("301"),
        reviewed: fp("300.75"),
        needed: null,
      }),
    ).toBe("The margin this order moves no longer covers it.");
  });
});

describe("the market's own margin cash the ticket's liquidation estimate works from", () => {
  it("counts the move, and stays unknown while the cash is not read", () => {
    expect(cashAfterMove("40", fp("120.5"))).toBe("160.500000000");
    expect(cashAfterMove("40", 0n)).toBe("40.000000000");
    expect(cashAfterMove(null, fp("120.5"))).toBeNull();
  });
});

describe("what became of the order after the move", () => {
  it("is the settled status, or unknown where the settle could not be confirmed", () => {
    expect(moveOutcomeOf(UNCONFIRMED_PLACE_RESULT)).toBe("unknown");
    expect(moveOutcomeOf({ ...UNCONFIRMED_PLACE_RESULT, reason: "Refused." })).toBe("rejected");
  });
});

describe("placing an order that moves margin first", () => {
  const placed = { result: { status: "filled" as OrderStatus } };

  it("moves the margin, then places the order", async () => {
    const calls: string[] = [];
    const addMargin = vi.fn(async (market: string, amount: string): Promise<AdapterResult> => {
      calls.push(`move ${market} ${amount}`);
      return { ok: true };
    });
    const place = vi.fn(async () => {
      calls.push("place");
      return placed;
    });
    const outcome = await placeWithMarginFirst({
      move: { market: "NSOL-PERP", amount: fp("300.75") },
      addMargin,
      place,
    });
    expect(outcome).toEqual({ kind: "placed", moved: true, value: placed });
    expect(calls).toEqual(["move NSOL-PERP 300.75", "place"]);
  });

  it("sends no order when the move is refused or its outcome is not known", async () => {
    const place = vi.fn(async () => placed);
    const refused = await placeWithMarginFirst({
      move: { market: "NSOL-PERP", amount: fp("300.75") },
      addMargin: async () => ({ ok: false, reason: "Refused." }),
      place,
    });
    expect(refused).toEqual({ kind: "notMoved", reason: "Refused." });
    const thrown = await placeWithMarginFirst({
      move: { market: "NSOL-PERP", amount: fp("300.75") },
      addMargin: async () => {
        throw new Error("socket closed");
      },
      place,
    });
    expect(thrown).toEqual({ kind: "notMoved", reason: null });
    expect(place).not.toHaveBeenCalled();
  });

  it("places at once when nothing needs to move", async () => {
    const addMargin = vi.fn();
    const outcome = await placeWithMarginFirst({
      move: null,
      addMargin,
      place: async () => placed,
    });
    expect(outcome).toEqual({ kind: "placed", moved: false, value: placed });
    expect(addMargin).not.toHaveBeenCalled();
  });

  it("lets an order that could not be placed throw, once the move has landed", async () => {
    const failure = new Error("not sent");
    await expect(
      placeWithMarginFirst({
        move: { market: "NSOL-PERP", amount: fp("300.75") },
        addMargin: async () => ({ ok: true }),
        place: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
  });
});
