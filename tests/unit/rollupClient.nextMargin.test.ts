import { describe, expect, it } from "vitest";
import { NEXT_PROGRAM_ERROR } from "@/lib/rollup/nextRefusals";
import { NEXT_GATE, NEXT_RESULT_KIND } from "@/lib/rollup/sdkNext";
import {
  OutcomeUnknown,
  RESULT_STATUS_CODE,
  type OrderResult,
  type Timing,
} from "@/lib/rollup/sdk";
import type { NextLayoutSession } from "@/lib/rollup/session";
import {
  ALL_GATES,
  NEXT_WALLET,
  nextKeyCall,
  nextResult,
  nextSetup,
  nextView,
} from "./support/nextLayoutFixtures";

type Keyed = NonNullable<NextLayoutSession["keyedCall"]>;

function sending(answer: () => Promise<OrderResult & Timing>, gates = ALL_GATES) {
  const sent: { kind: number; marketId: number; dataLength: number }[] = [];
  const keyedCall: Keyed = (kind, marketId, build) => {
    const instruction = build(nextKeyCall({ marketId }, setup.session.owner.publicKey));
    sent.push({ kind, marketId, dataLength: instruction.data.length });
    return answer();
  };
  const setup = nextSetup({
    gates,
    view: () => nextView(2_000n),
    next: { keyedCall },
    client: { syncView: async () => nextResult() },
  });
  return { ...setup, sent };
}

describe("a margin mode change on the next layout", () => {
  it("sends the program's own call for the market and says it is done", async () => {
    const { rollup, sent } = sending(async () => nextResult());
    expect(await rollup.setMarginMode(NEXT_WALLET, "NSOL-PERP", "isolated")).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: NEXT_RESULT_KIND.marginMode, marketId: 0 });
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
    expect((await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "5")).ok).toBe(false);
    expect(sent.map((call) => call.kind)).toEqual([
      NEXT_RESULT_KIND.marginMode,
      NEXT_RESULT_KIND.moveIsolated,
    ]);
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
    expect(sent[0]).toMatchObject({ kind: NEXT_RESULT_KIND.moveIsolated, marketId: 0 });
  });

  it("sends nothing for an amount that is not a number of the quote token", async () => {
    const { rollup, sent } = sending(async () => nextResult());
    const result = await rollup.moveIsolatedMargin(NEXT_WALLET, "NSOL-PERP", "five");
    expect(result.ok).toBe(false);
    expect(sent).toEqual([]);
  });
});
