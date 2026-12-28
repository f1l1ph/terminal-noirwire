import { describe, expect, it } from "vitest";
import { maxRemovable as programMaxRemovable } from "@noirwire/orderbook";
import { mostRemovable } from "@/components/IsolatedMargin";
import { toFixedPoint } from "@/lib/trading/decimal";
import type { IsolatedPositionState } from "@/lib/trading/marginAdapter";
import { maxRemovableMargin } from "@/lib/trading/marginMode";

const fp = toFixedPoint;
/** One lot is 0.001 of the base; quote atoms are millionths. */
const LOTS_PER_UNIT = 1_000n;
const ATOMS = 1_000n;
const CENT_ATOMS = 10_000n;

/** Long 10 bought at 100: quote -1000, with 300 of its own margin. */
const LONG: IsolatedPositionState = {
  mode: "isolated",
  bucketMargin: "300",
  size: "10",
  quote: "-1000",
  maintenanceBps: 500,
};

/** What the program lets `move_isolated_v4` take out, in this terminal's fixed-point, cut to a whole cent as the dialog shows it. */
function programAllows(
  position: IsolatedPositionState,
  mark: string,
  imBps: number,
  open: { openBids?: string; openAsks?: string } = {},
): bigint {
  const lots = (size: string) => (fp(size) * LOTS_PER_UNIT) / fp("1");
  const atoms = (amount: string) => fp(amount) / ATOMS;
  const removable = programMaxRemovable(
    {
      cash: atoms(position.bucketMargin),
      base: lots(position.size),
      quote: atoms(position.quote),
      unpaidFunding: 0n,
    },
    atoms(mark) / LOTS_PER_UNIT,
    BigInt(imBps),
    { openBidLots: lots(open.openBids ?? "0"), openAskLots: lots(open.openAsks ?? "0") },
  );
  return (removable / CENT_ATOMS) * CENT_ATOMS * ATOMS;
}

describe("the most margin that can be taken out of an isolated position", () => {
  it("keeps the market's own initial margin, not a fixed one", () => {
    // Equity 300; at 10% the position keeps 100, so 200 can come out.
    expect(maxRemovableMargin(LONG, "100", 1000)).toBe(fp("200"));
    expect(maxRemovableMargin(LONG, "100", 1000)).toBe(programAllows(LONG, "100", 1000));
    expect(maxRemovableMargin(LONG, "100", 2500)).toBe(programAllows(LONG, "100", 2500));
  });

  it("counts the position's resting orders at their worst case, as the program does", () => {
    const open = { openBids: "2" };
    // Worst case 12 at 100 and 10%: 120 kept, 180 can come out.
    expect(maxRemovableMargin(LONG, "100", 1000, open)).toBe(fp("180"));
    expect(maxRemovableMargin(LONG, "100", 1000, open)).toBe(
      programAllows(LONG, "100", 1000, open),
    );
    const short: IsolatedPositionState = { ...LONG, size: "-10", quote: "1000" };
    const asks = { openAsks: "3", openBids: "1" };
    expect(maxRemovableMargin(short, "99.995", 1000, asks)).toBe(
      programAllows(short, "99.995", 1000, asks),
    );
  });

  it("agrees with the program away from round figures", () => {
    for (const mark of ["100.005", "99.995", "95", "120", "200"]) {
      expect(maxRemovableMargin(LONG, mark, 1000)).toBe(programAllows(LONG, mark, 1000));
    }
  });

  it("is unknown without the market's setting", () => {
    expect(maxRemovableMargin(LONG, "100", null)).toBeNull();
  });
});

describe("the margin dialog's most you can take out", () => {
  it("works from the market's own initial margin and the position's resting orders", () => {
    const target = {
      position: LONG,
      mark: "100",
      initialMarginBps: 1000,
      openBids: "2",
      openAsks: "0",
    };
    expect(mostRemovable(target)).toBe(programAllows(LONG, "100", 1000, { openBids: "2" }));
    expect(mostRemovable({ ...target, initialMarginBps: null })).toBeNull();
    expect(mostRemovable({ ...target, mark: null })).toBeNull();
  });
});
