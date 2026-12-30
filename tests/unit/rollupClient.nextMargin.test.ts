import { describe, expect, it } from "vitest";
import { NEXT_PROGRAM_ERROR } from "@/lib/rollup/nextRefusals";
import { NEXT_GATE } from "@/lib/rollup/sdkNext";
import {
  OutcomeUnknown,
  RESULT_STATUS_CODE,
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
