import { describe, expect, it } from "vitest";
import type { MarketEarnings } from "@/lib/market-data/earnings";
import type { MarketSession } from "@/lib/market-data/types";
import { RELEASE_HORIZON_DAYS, earningsAhead, pastMovesOf } from "@/lib/trading/earningsAhead";
import type { LiquidationMove } from "@/lib/trading/liquidationRoom";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Monday 2026-12-14, 12:00 in New York. */
const MONDAY_NOON = Date.UTC(2026, 11, 14, 17, 0);
/** Friday 2026-12-18, 20:00 in New York. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

/** Trades from Sunday evening to Friday evening, New York time. */
const WEEK: MarketSession = {
  open: true,
  nextChangeAtMs: FRIDAY_CLOSE,
  followingChangeAtMs: SUNDAY_OPEN,
};

const UNKNOWN: LiquidationMove = { kind: "unknown" };

type Release = MarketEarnings["releases"][number];

function release(date: string, timing: Release["timing"], movePercent: string): Release {
  return { date, timing, movePercent, sources: [`https://example.com/${date}`] };
}

/** Sample data for a test company: four past releases after the close, largest 6.50%. */
function sample(next: Partial<MarketEarnings["next"]> = {}, releases?: Release[]): MarketEarnings {
  return {
    ticker: "TEST",
    updated: "2026-12-01",
    releases: releases ?? [
      release("2026-02-25", "after-close", "-6.50"),
      release("2026-05-27", "after-close", "4.25"),
      release("2026-08-26", "after-close", "-1.75"),
      release("2026-11-18", "after-close", "3.00"),
    ],
    next: { date: "2026-12-16", confirmed: true, source: null, ...next },
  };
}

function ahead({
  session = WEEK,
  earnings = sample(),
  move = UNKNOWN,
  now = MONDAY_NOON,
}: {
  session?: MarketSession | undefined;
  earnings?: MarketEarnings | null;
  move?: LiquidationMove;
  now?: number;
} = {}) {
  return earningsAhead({ market: { session }, earnings, move, now });
}

const on = (date: string, next: Partial<MarketEarnings["next"]> = {}) => sample({ date, ...next });

describe("which release is named", () => {
  it("names one today", () => {
    expect(ahead({ earnings: on("2026-12-14") })?.release.daysAway).toBe(0);
  });

  it("names one in three days, and none in four", () => {
    expect(RELEASE_HORIZON_DAYS).toBe(3);
    expect(ahead({ earnings: on("2026-12-17") })?.release.daysAway).toBe(3);
    expect(ahead({ earnings: on("2026-12-18") })).toBeNull();
  });

  it("names none already past", () => {
    expect(ahead({ earnings: on("2026-12-13") })).toBeNull();
  });

  it("counts New York days, not UTC ones, late in the New York evening", () => {
    // Monday 23:30 in New York is already Tuesday in UTC.
    const lateMonday = Date.UTC(2026, 11, 15, 4, 30);
    expect(ahead({ earnings: on("2026-12-14"), now: lateMonday })?.release.daysAway).toBe(0);
    expect(ahead({ earnings: on("2026-12-18"), now: lateMonday })).toBeNull();
  });

  it("names none without data or without a next date, whatever the past moves", () => {
    expect(ahead({ earnings: null })).toBeNull();
    expect(ahead({ earnings: sample({ date: null }) })).toBeNull();
  });

  it("says whether the company has confirmed the date", () => {
    expect(ahead({ earnings: sample({ confirmed: false }) })?.release.confirmed).toBe(false);
    expect(ahead()?.release.confirmed).toBe(true);
  });
});

describe("the release's timing", () => {
  it("is the one the data gives for this release", () => {
    expect(ahead({ earnings: sample({ timing: "before-open" }) })?.release).toMatchObject({
      timing: "before-open",
      usual: false,
    });
  });

  it("is the latest past release's when none is given, whatever order they are listed in", () => {
    const switched = sample({}, [
      release("2026-11-18", "after-close", "3.00"),
      release("2026-02-25", "before-open", "-6.50"),
    ]);
    expect(ahead({ earnings: switched })?.release).toMatchObject({
      timing: "after-close",
      usual: true,
    });
  });

  it("is unknown when none is given and no release is listed, and so is the market at the release", () => {
    expect(ahead({ earnings: sample({}, []) })?.release).toMatchObject({
      timing: null,
      usual: false,
      openAtRelease: null,
    });
  });
});

describe("whether the market trades at the release", () => {
  it("does when the release comes before the close", () => {
    expect(ahead({ earnings: on("2026-12-17") })?.release.openAtRelease).toBe(true);
  });

  it("does on the Monday after a weekend the session names both ends of", () => {
    const friday = Date.UTC(2026, 11, 18, 17, 0);
    expect(ahead({ earnings: on("2026-12-21"), now: friday })?.release.openAtRelease).toBe(true);
  });

  it("does not when the release falls inside a closure", () => {
    // Closed from Thursday 15:00 to Friday 09:00, New York time.
    const holiday: MarketSession = {
      open: true,
      nextChangeAtMs: Date.UTC(2026, 11, 17, 20, 0),
      followingChangeAtMs: Date.UTC(2026, 11, 18, 14, 0),
    };
    const thursday = on("2026-12-17", { timing: "after-close" });
    expect(ahead({ session: holiday, earnings: thursday })?.release.openAtRelease).toBe(false);
    const fridayMorning = on("2026-12-18", { timing: "before-open" });
    const tuesday = Date.UTC(2026, 11, 15, 17, 0);
    expect(
      ahead({ session: holiday, earnings: fridayMorning, now: tuesday })?.release.openAtRelease,
    ).toBe(true);
  });

  it("does not while the market is closed until after the release", () => {
    const closed: MarketSession = { open: false, nextChangeAtMs: SUNDAY_OPEN };
    const saturday = Date.UTC(2026, 11, 19, 17, 0);
    const sunday = on("2026-12-20", { timing: "after-close" });
    expect(ahead({ session: closed, earnings: sunday, now: saturday })?.release.openAtRelease).toBe(
      false,
    );
  });

  it("is not known past the close when the session does not say when it reopens", () => {
    const friday = Date.UTC(2026, 11, 18, 17, 0);
    const older: MarketSession = { open: true, nextChangeAtMs: FRIDAY_CLOSE };
    expect(
      ahead({ session: older, earnings: on("2026-12-21"), now: friday })?.release.openAtRelease,
    ).toBeNull();
  });

  it("does for a market that trades around the clock", () => {
    const unlisted = earningsAhead({
      market: {},
      earnings: sample(),
      move: UNKNOWN,
      now: MONDAY_NOON,
    });
    expect(unlisted?.release.openAtRelease).toBe(true);
    const always: MarketSession = { open: true, nextChangeAtMs: null };
    expect(ahead({ session: always })?.release.openAtRelease).toBe(true);
  });

  it("is checked at 4:00 PM New York time after the close, on either side of New York's clock change", () => {
    const closesAt = (ms: number): MarketSession => ({
      open: true,
      nextChangeAtMs: ms,
      followingChangeAtMs: ms + 4 * HOUR,
    });
    const friday = on("2026-10-30", { timing: "after-close" });
    const fridayNoon = Date.UTC(2026, 9, 30, 16, 0);
    // 20:30 UTC is 16:30 in New York on daylight time: the release at 16:00 comes first.
    expect(
      ahead({ session: closesAt(Date.UTC(2026, 9, 30, 20, 30)), earnings: friday, now: fridayNoon })
        ?.release.openAtRelease,
    ).toBe(true);
    const monday = on("2026-11-02", { timing: "after-close" });
    const mondayNoon = Date.UTC(2026, 10, 2, 17, 0);
    // 20:30 UTC is 15:30 in New York on standard time: the release at 16:00 falls in the closure.
    expect(
      ahead({ session: closesAt(Date.UTC(2026, 10, 2, 20, 30)), earnings: monday, now: mondayNoon })
        ?.release.openAtRelease,
    ).toBe(false);
  });

  it("is checked at 9:30 AM New York time before the open", () => {
    const reopensAt = (ms: number): MarketSession => ({
      open: false,
      nextChangeAtMs: ms,
      followingChangeAtMs: ms + 96 * HOUR,
    });
    const morning = on("2026-12-15", { timing: "before-open" });
    const opensBefore = reopensAt(Date.UTC(2026, 11, 15, 14, 29));
    const opensAfter = reopensAt(Date.UTC(2026, 11, 15, 14, 31));
    expect(ahead({ session: opensBefore, earnings: morning })?.release.openAtRelease).toBe(true);
    expect(ahead({ session: opensAfter, earnings: morning })?.release.openAtRelease).toBe(false);
  });
});

describe("past earnings moves", () => {
  it("are the largest and the average size of every listed move, the average rounded halves up", () => {
    // 6.50 + 4.25 + 1.75 + 3.00 = 15.50 over 4 is 3.875%.
    expect(ahead()?.pastMoves).toEqual({ count: 4, largestBps: 650n, averageBps: 388n });
    expect(pastMovesOf(sample())).toEqual({ count: 4, largestBps: 650n, averageBps: 388n });
  });

  it("are none when no release is listed, and then nothing is compared or offered", () => {
    const result = ahead({ earnings: sample({}, []), move: { kind: "move", bps: 100n } });
    expect(result?.pastMoves).toBeNull();
    expect(result?.largestLiquidates).toBeNull();
    expect(result?.survivePercent).toBeNull();
  });
});

describe("the largest past move against the move that liquidates", () => {
  const liquidates = (move: LiquidationMove) => ahead({ move })?.largestLiquidates;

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
  const percentFor = (movePercent: string) =>
    ahead({ earnings: sample({}, [release("2026-11-18", "after-close", movePercent)]) })
      ?.survivePercent;

  it("is the largest past move rounded up to the next whole percent", () => {
    expect(percentFor("8.74")).toBe(9);
    expect(percentFor("-14.52")).toBe(15);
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
