import { describe, expect, it } from "vitest";
import type { MarketEarnings } from "@/lib/market-data/earnings";
import type { MarketSession } from "@/lib/market-data/types";
import { HOLD_HORIZON_MS, holdThroughClose } from "@/lib/trading/closeHold";
import type { LiquidationMove } from "@/lib/trading/liquidationRoom";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Friday 2026-12-18, 20:00 in New York: Saturday 01:00 UTC. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

const UNKNOWN: LiquidationMove = { kind: "unknown" };

const open = (closesAtMs: number): { session: MarketSession } => ({
  session: { open: true, nextChangeAtMs: closesAtMs },
});
const closed = (opensAtMs: number | null): { session: MarketSession } => ({
  session: { open: false, nextChangeAtMs: opensAtMs },
});

type Release = MarketEarnings["releases"][number];

function release(date: string, timing: Release["timing"], movePercent: string): Release {
  return { date, timing, movePercent, sources: [`https://example.com/${date}`] };
}

/** Sample data for a test company: four past releases after the close, largest 6.50%. */
function sample(overrides: Partial<MarketEarnings> = {}): MarketEarnings {
  return {
    ticker: "TEST",
    updated: "2026-12-01",
    releases: [
      release("2026-02-25", "after-close", "-6.50"),
      release("2026-05-27", "after-close", "4.25"),
      release("2026-08-26", "after-close", "-1.75"),
      release("2026-11-18", "after-close", "3.00"),
    ],
    next: { date: "2026-12-18", confirmed: true, source: "https://example.com/next" },
    ...overrides,
  };
}

function hold(
  market: { session?: MarketSession },
  now: number,
  earnings: MarketEarnings | null = sample(),
  move: LiquidationMove = UNKNOWN,
) {
  return holdThroughClose({ market, earnings, move, now });
}

describe("whether a position is held through a close", () => {
  it("is while an open market closes within 23:59", () => {
    const now = FRIDAY_CLOSE - (DAY - MINUTE);
    expect(hold(open(FRIDAY_CLOSE), now)?.window).toEqual({
      kind: "closing",
      closesAtMs: FRIDAY_CLOSE,
    });
  });

  it("is at exactly 24 hours before the close", () => {
    expect(HOLD_HORIZON_MS).toBe(DAY);
    expect(hold(open(FRIDAY_CLOSE), FRIDAY_CLOSE - DAY)?.window.kind).toBe("closing");
  });

  it("is not at 24:01 before the close", () => {
    expect(hold(open(FRIDAY_CLOSE), FRIDAY_CLOSE - DAY - MINUTE)).toBeNull();
  });

  it("is while the market is closed, with the reopening the session gives or none", () => {
    expect(hold(closed(SUNDAY_OPEN), FRIDAY_CLOSE + HOUR)?.window).toEqual({
      kind: "closed",
      reopensAtMs: SUNDAY_OPEN,
    });
    expect(hold(closed(null), FRIDAY_CLOSE + HOUR)?.window).toEqual({
      kind: "closed",
      reopensAtMs: null,
    });
  });

  it("is once an open market's listed close has passed, with no reopening known", () => {
    expect(hold(open(FRIDAY_CLOSE), FRIDAY_CLOSE)?.window).toEqual({
      kind: "closed",
      reopensAtMs: null,
    });
  });

  it("is not for a market without session changes, or one that has reopened since it was listed", () => {
    expect(hold({}, FRIDAY_CLOSE - HOUR)).toBeNull();
    expect(hold({ session: { open: true, nextChangeAtMs: null } }, FRIDAY_CLOSE - HOUR)).toBeNull();
    expect(hold(closed(SUNDAY_OPEN), SUNDAY_OPEN + HOUR)).toBeNull();
  });
});

describe("an earnings release inside the closure", () => {
  const closing = open(FRIDAY_CLOSE);
  const beforeClose = FRIDAY_CLOSE - 2 * HOUR;

  it("counts a release after the close on the closing day, by the New York day not the UTC one", () => {
    expect(hold(closing, beforeClose)?.release).toEqual({ timing: "after-close", confirmed: true });
  });

  it("does not count a release a day either side of the closing day", () => {
    for (const date of ["2026-12-17", "2026-12-19"]) {
      const earnings = sample({ next: { date, confirmed: true, source: null } });
      expect(hold(closing, beforeClose, earnings)?.release).toBeNull();
    }
  });

  it("does not count a release before the open on the closing day: the market trades after it", () => {
    const beforeOpen = sample({
      releases: [release("2026-11-18", "before-open", "3.00")],
    });
    expect(hold(closing, beforeClose, beforeOpen)?.release).toBeNull();
  });

  it("counts a release before the open on the reopening day while the market is closed", () => {
    const earnings = sample({
      releases: [release("2026-11-18", "before-open", "3.00")],
      next: { date: "2026-12-20", confirmed: true, source: null },
    });
    expect(hold(closed(SUNDAY_OPEN), FRIDAY_CLOSE + HOUR, earnings)?.release).toEqual({
      timing: "before-open",
      confirmed: true,
    });
  });

  it("does not count a release a day after the reopening day, or one whose reopening is unknown", () => {
    const later = sample({
      releases: [release("2026-11-18", "before-open", "3.00")],
      next: { date: "2026-12-21", confirmed: true, source: null },
    });
    expect(hold(closed(SUNDAY_OPEN), FRIDAY_CLOSE + HOUR, later)?.release).toBeNull();
    const onTheDay = { ...later, next: { ...later.next, date: "2026-12-20" } };
    expect(hold(closed(null), FRIDAY_CLOSE + HOUR, onTheDay)?.release).toBeNull();
  });

  it("does not count a release after the close while the market is closed: its closing day is not known", () => {
    expect(hold(closed(SUNDAY_OPEN), FRIDAY_CLOSE + HOUR)?.release).toBeNull();
  });

  it("takes the timing of the latest past release, whatever order they are listed in", () => {
    const switched = sample({
      releases: [
        release("2026-11-18", "after-close", "3.00"),
        release("2026-02-25", "before-open", "-6.50"),
      ],
    });
    expect(hold(closing, beforeClose, switched)?.release?.timing).toBe("after-close");
  });

  it("says whether the company has confirmed the date", () => {
    const unconfirmed = sample({ next: { date: "2026-12-18", confirmed: false, source: null } });
    expect(hold(closing, beforeClose, unconfirmed)?.release).toEqual({
      timing: "after-close",
      confirmed: false,
    });
  });

  it("is none without a next date, without past releases to time it by, or without data", () => {
    const noDate = sample({ next: { date: null, confirmed: false, source: null } });
    expect(hold(closing, beforeClose, noDate)?.release).toBeNull();
    expect(hold(closing, beforeClose, sample({ releases: [] }))?.release).toBeNull();
    expect(hold(closing, beforeClose, null)?.release).toBeNull();
  });
});

describe("past earnings moves", () => {
  const closing = open(FRIDAY_CLOSE);
  const now = FRIDAY_CLOSE - 2 * HOUR;

  it("are the largest and the average size of every listed move, the average rounded halves up", () => {
    // 6.50 + 4.25 + 1.75 + 3.00 = 15.50 over 4 is 3.875%.
    expect(hold(closing, now)?.pastMoves).toEqual({
      count: 4,
      largestBps: 650n,
      averageBps: 388n,
    });
  });

  it("are none when no release is listed, and then nothing is compared or offered", () => {
    const result = hold(closing, now, sample({ releases: [] }), { kind: "move", bps: 100n });
    expect(result?.pastMoves).toBeNull();
    expect(result?.largestLiquidates).toBeNull();
    expect(result?.survivePercent).toBeNull();
  });

  it("are none without data", () => {
    expect(hold(closing, now, null)?.pastMoves).toBeNull();
  });
});

describe("the largest past move against the move that liquidates", () => {
  const closing = open(FRIDAY_CLOSE);
  const now = FRIDAY_CLOSE - 2 * HOUR;
  const liquidates = (move: LiquidationMove) =>
    hold(closing, now, sample(), move)?.largestLiquidates;

  it("does not liquidate at exactly the move shown, which stops short of the line", () => {
    expect(liquidates({ kind: "move", bps: 650n })).toBe(false);
  });

  it("liquidates when the liquidating move is one hundredth smaller", () => {
    expect(liquidates({ kind: "move", bps: 649n })).toBe(true);
  });

  it("does not liquidate when the liquidating move is one hundredth larger", () => {
    expect(liquidates({ kind: "move", bps: 651n })).toBe(false);
  });

  it("liquidates an account at its line, never one no move can take, and is unknown without a move", () => {
    expect(liquidates({ kind: "reached" })).toBe(true);
    expect(liquidates({ kind: "none" })).toBe(false);
    expect(liquidates(UNKNOWN)).toBeNull();
  });
});

describe("the move a safe size is offered for", () => {
  const closing = open(FRIDAY_CLOSE);
  const now = FRIDAY_CLOSE - 2 * HOUR;
  const percentFor = (movePercent: string) =>
    hold(closing, now, sample({ releases: [release("2026-11-18", "after-close", movePercent)] }))
      ?.survivePercent;

  it("is the largest past move rounded up to the next whole percent", () => {
    expect(percentFor("8.74")).toBe(9);
    expect(percentFor("-9.01")).toBe(10);
    expect(percentFor("0.01")).toBe(1);
  });

  it("stays as it is when the largest move is a whole percent", () => {
    expect(percentFor("9.00")).toBe(9);
    expect(percentFor("-12")).toBe(12);
  });

  it("is none when the largest move is zero", () => {
    expect(percentFor("0.00")).toBeNull();
  });
});

describe("the release day across the daylight-saving weeks", () => {
  const afterClose = (date: string) => sample({ next: { date, confirmed: true, source: null } });

  it("is New York's Friday for a Friday 20:00 close in the week Europe has changed its clocks and New York has not", () => {
    const close = Date.UTC(2026, 9, 31, 0, 0);
    expect(hold(open(close), close - HOUR, afterClose("2026-10-30"))?.release).not.toBeNull();
    expect(hold(open(close), close - HOUR, afterClose("2026-10-31"))?.release).toBeNull();
  });

  it("is New York's Friday for a Friday 20:00 close the week after New York changes", () => {
    const close = Date.UTC(2026, 10, 7, 1, 0);
    expect(hold(open(close), close - HOUR, afterClose("2026-11-06"))?.release).not.toBeNull();
    expect(hold(open(close), close - HOUR, afterClose("2026-11-07"))?.release).toBeNull();
  });

  it("is New York's Friday for a Friday 20:00 close in the March week New York has changed and Europe has not", () => {
    const close = Date.UTC(2026, 2, 14, 0, 0);
    expect(hold(open(close), close - HOUR, afterClose("2026-03-13"))?.release).not.toBeNull();
  });
});
