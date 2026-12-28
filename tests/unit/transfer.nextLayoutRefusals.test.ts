import { describe, expect, it } from "vitest";
import { opensAtText } from "@/lib/market-data/session";
import type { NextTransferLayout } from "@/lib/transfer/nextLayout";
import { nextDepositWhy, nextWithdrawRefusal } from "@/lib/transfer/nextLayoutRefusals";

const SETTLED_AT = 1_800_000_000n;
const WAIT_SECONDS = 3_600;
const FREES_AT_MS = (Number(SETTLED_AT) + WAIT_SECONDS) * 1000;

const LAYOUT: NextTransferLayout = {
  pages: { riskPages: [0], poolPages: undefined, principal: true, woundDown: [] },
  profitWaitSeconds: WAIT_SECONDS,
  settledAt: [0n, SETTLED_AT, SETTLED_AT - 50n],
};

const PROFIT_WAITING = 6311;

describe("a withdrawal the next layout holds while profit waits", () => {
  it("says only what was paid in can leave now, and from about when the rest can", () => {
    const now = FREES_AT_MS - 20 * 60_000;
    const refusal = nextWithdrawRefusal(PROFIT_WAITING, LAYOUT, now);
    expect(refusal?.reason).toBe("profit-waiting");
    expect(refusal?.message).toContain("only up to what you paid in can be withdrawn now");
    expect(refusal?.message).toContain(`from about ${opensAtText(FREES_AT_MS, now)}`);
    expect(refusal?.message).toMatch(/Nothing moved\.$/);
  });

  it("names no time once that time has passed, or where no market was ever unsettled", () => {
    const passed = nextWithdrawRefusal(PROFIT_WAITING, LAYOUT, FREES_AT_MS + 1);
    expect(passed?.message).toContain("once every market has settled");
    const never = nextWithdrawRefusal(PROFIT_WAITING, { ...LAYOUT, settledAt: [0n] }, 0);
    expect(never?.message).toContain("once every market has settled");
    expect(nextWithdrawRefusal(PROFIT_WAITING, null, 0)?.message).toContain(
      "once every market has settled",
    );
  });
});

describe("the other refusals a withdrawal meets only on the next layout", () => {
  it("are the program's own sentences", () => {
    expect(nextWithdrawRefusal(6302, LAYOUT, 0)).toEqual({
      reason: "rollup-refused",
      message: expect.stringContaining("cannot pay this out right now"),
    });
    expect(nextWithdrawRefusal(6192, LAYOUT, 0)?.message).toContain("Reload the page");
  });

  it("leave every other code, and none, to the withdrawal's own wording", () => {
    expect(nextWithdrawRefusal(6038, LAYOUT, 0)).toBeNull();
    expect(nextWithdrawRefusal(6155, LAYOUT, 0)).toBeNull();
    expect(nextWithdrawRefusal(311, LAYOUT, 0)).toBeNull();
    expect(nextWithdrawRefusal(null, LAYOUT, 0)).toBeNull();
  });
});

describe("why a deposit refused on the next layout was not credited", () => {
  it("is said in plain words for the codes only that layout gives", () => {
    expect(nextDepositWhy(6194)).toMatch(/takes no deposits into accounts right now/);
    expect(nextDepositWhy(6306)).toMatch(/settling funding after a pause/);
    expect(nextDepositWhy(6313)).toMatch(/changed a setting/);
  });

  it("is nothing for any other code", () => {
    expect(nextDepositWhy(6150)).toBeNull();
    expect(nextDepositWhy(194)).toBeNull();
    expect(nextDepositWhy(null)).toBeNull();
  });
});
