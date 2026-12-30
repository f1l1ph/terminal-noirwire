import { describe, expect, it } from "vitest";
import { NEXT_PROGRAM_ERROR } from "@/lib/rollup/nextRefusals";
import { NEXT_GATE } from "@/lib/rollup/sdkNext";
import {
  OutcomeUnknown,
  RESULT_STATUS_CODE,
  TransactionFailed,
  type OrderResult,
  type Timing,
} from "@/lib/rollup/sdk";
import {
  ALL_GATES,
  NEXT_WALLET,
  nextResult,
  nextSetup,
  nextView,
} from "./support/nextLayoutFixtures";

type MarginSent =
  | { call: "marginMode"; marketId: number; isolated: boolean }
  | { call: "moveIsolated"; marketId: number; amount: bigint };

function sending(answer: () => Promise<OrderResult & Timing>, gates = ALL_GATES) {
  const sent: MarginSent[] = [];
  const setup = nextSetup({
    gates,
    view: () => nextView(2_000n),
    client: {
      syncView: async () => nextResult(),
      setMarginMode: async (marketId, isolated) => {
        sent.push({ call: "marginMode", marketId, isolated });
        return answer();
      },
      moveIsolated: async (marketId, amount) => {
        sent.push({ call: "moveIsolated", marketId, amount });
        return answer();
      },
    },
  });
  return { ...setup, sent };
}

describe("a margin mode change on the next layout", () => {
  it("sends the package's own margin mode call for the market and says it is done", async () => {
    const { rollup, sent } = sending(async () => nextResult());
    expect(await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "isolated")).toEqual({ ok: true });
    expect(sent).toEqual([{ call: "marginMode", marketId: 0, isolated: true }]);
  });

  it("gives the program's reason when it refuses, in plain words", async () => {
    const { rollup } = sending(async () =>
      nextResult({
        status: RESULT_STATUS_CODE.refused,
        code: NEXT_PROGRAM_ERROR.marginModeLocked,
      }),
    );
    const result = await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "cross");
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).not.toMatch(/\d{3}/);
  });

  it("sends nothing where the program has margin modes switched off", async () => {
    const { rollup, sent } = sending(
      async () => nextResult(),
      ALL_GATES & ~NEXT_GATE.isolatedMargin,
    );
    const result = await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "isolated");
    expect(result.ok).toBe(false);
    expect(sent).toEqual([]);
  });

  it("still returns a market to cross and takes margin out while margin modes are switched off", async () => {
    const { rollup, sent } = sending(
      async () => nextResult(),
      ALL_GATES & ~NEXT_GATE.isolatedMargin,
    );
    expect(await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "cross")).toEqual({ ok: true });
    expect(await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "-5")).toEqual({ ok: true });
    expect(sent.map((each) => each.call)).toEqual(["marginMode", "moveIsolated"]);
  });

  it("sends a repayment of a bucket's debt while margin modes are switched off", async () => {
    const { rollup, sent } = sending(
      async () => nextResult(),
      ALL_GATES & ~NEXT_GATE.isolatedMargin,
    );
    expect(await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "0.000100")).toEqual({
      ok: true,
    });
    expect(sent).toEqual([{ call: "moveIsolated", marketId: 0, amount: 100n }]);
  });

  it("says why money beyond the debt is refused while margin modes are switched off", async () => {
    const { rollup, sent } = sending(
      async () =>
        nextResult({
          status: RESULT_STATUS_CODE.refused,
          code: NEXT_PROGRAM_ERROR.isolatedInflowClosed,
        }),
      ALL_GATES & ~NEXT_GATE.isolatedMargin,
    );
    expect(await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "0.000101")).toEqual({
      ok: false,
      reason:
        "Isolated margin is switched off right now, so money goes in only to repay a debt. Nothing moved.",
    });
    expect(sent).toEqual([{ call: "moveIsolated", marketId: 0, amount: 101n }]);
  });

  it("does not call a change done while its outcome is not known", async () => {
    const { rollup } = sending(async () => {
      throw new OutcomeUnknown(1n, new Promise(() => {}));
    });
    const result = await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "isolated");
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reason).toContain("Do not send it again");
  });
});

describe("margin moved into or out of an isolated position", () => {
  it("sends the signed amount in the quote token's smallest unit", async () => {
    const { rollup, sent } = sending(async () => nextResult());
    expect(await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "-5.5")).toEqual({ ok: true });
    expect(sent).toEqual([{ call: "moveIsolated", marketId: 0, amount: -5_500_000n }]);
  });

  it("sends nothing for an amount that is not a number of the quote token", async () => {
    const { rollup, sent } = sending(async () => nextResult());
    const result = await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "five");
    expect(result.ok).toBe(false);
    expect(sent).toEqual([]);
  });
});

const refusedWith = (code: number) => async () =>
  nextResult({ status: RESULT_STATUS_CODE.refused, code });

describe("a refused margin call says what was refused, not an order", () => {
  const moveRefusals: [string, number, string][] = [
    [
      "margin the rest of the account needs",
      24,
      "Your other positions and orders need that money as margin, so it cannot move. Add funds or close a position, then try again. Nothing moved.",
    ],
    [
      "more than is free",
      23,
      "You do not have that much free in your account. Add funds, then try again. Nothing moved.",
    ],
    [
      "a stale price",
      38,
      "A price needed to check this is too old. Wait for a fresh price and try again. Nothing moved.",
    ],
    [
      "a market with no price",
      39,
      "A market has no price yet, so this cannot be checked. Try again in a minute. Nothing moved.",
    ],
    [
      "missing price data",
      44,
      "The exchange is missing price data for a market where you hold a position, so it cannot check your margin. Try again in a minute. Nothing moved.",
    ],
    [
      "a dislocated price",
      77,
      "The on-chain price is too far from the market, so margin cannot be checked until it catches up. Try again shortly. Nothing moved.",
    ],
    [
      "an unpaid loss on record",
      64,
      "A market has an unpaid loss on record, so adding isolated margin is paused for everyone until it is covered. Repaying a debt still works. Your funds are safe and nothing moved.",
    ],
    [
      "an open price problem",
      78,
      "A price problem is open on a perpetual market, so adding isolated margin is paused until it clears. Repaying a debt still works. Your funds are safe and nothing moved.",
    ],
    [
      "a request that arrived too late",
      133,
      "The request reached the venue after its time limit and was not run. Try again. Nothing was changed.",
    ],
    [
      "an account that is not open",
      11,
      "Your account is not open on the exchange yet. Open your account first. Nothing was changed.",
    ],
    [
      "a market that is not a perpetual",
      60,
      "Margin modes work on perpetual markets only. Nothing was changed.",
    ],
  ];

  it.each(moveRefusals)("for %s", async (_case, code, reason) => {
    const { rollup } = sending(refusedWith(code));
    expect(await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "5")).toEqual({
      ok: false,
      reason,
    });
  });

  it("when the transaction itself fails", async () => {
    const { rollup } = sending(async () => {
      throw new TransactionFailed("sig", { InstructionError: [0, { Custom: 6000 + 24 }] });
    });
    const result = await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "5");
    expect(result.ok ? "" : result.reason).toBe(moveRefusals[0][2]);
  });

  it("for a mode change on a paused venue", async () => {
    const { rollup } = sending(refusedWith(30));
    expect(await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "isolated")).toEqual({
      ok: false,
      reason:
        "The venue is paused, so the margin mode cannot change right now. Nothing was changed.",
    });
  });

  it("for a return to cross while the market owes money", async () => {
    const { rollup } = sending(refusedWith(NEXT_PROGRAM_ERROR.isolatedDebtOutstanding));
    expect(await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "cross")).toEqual({
      ok: false,
      reason:
        "This market's isolated margin is in debt. Repay it under Positions before going back to cross margin. Nothing was changed.",
    });
  });
});
