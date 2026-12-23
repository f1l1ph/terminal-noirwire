import { describe, expect, it } from "vitest";
import type { MarketInfo, MarketSession } from "@/lib/market-data/types";
import {
  HOLD_HORIZON_MS,
  LONG_CLOSURE_MS,
  SHORT_BREAK_MS,
  holdThroughClose,
} from "@/lib/trading/closeHold";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Friday 2026-12-18, 20:00 in New York: Saturday 01:00 UTC. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);
/** Friday 2026-12-18, 12:00 in New York. */
const FRIDAY_NOON = Date.UTC(2026, 11, 18, 17, 0);

type Market = Pick<MarketInfo, "session" | "group">;

function open(closesAtMs: number, reopensAtMs?: number | null): MarketSession {
  return reopensAtMs === undefined
    ? { open: true, nextChangeAtMs: closesAtMs }
    : { open: true, nextChangeAtMs: closesAtMs, followingChangeAtMs: reopensAtMs };
}

function closed(opensAtMs: number | null): MarketSession {
  return { open: false, nextChangeAtMs: opensAtMs };
}

const stock = (session: MarketSession): Market => ({ group: "stock", session });
const metal = (session: MarketSession): Market => ({ group: "metal", session });

const hold = (market: Market, now: number) => holdThroughClose({ market, now });

describe("an open market's coming closure", () => {
  it("is named with the reopening the session gives, within a day of a weekend close", () => {
    expect(hold(stock(open(FRIDAY_CLOSE, SUNDAY_OPEN)), FRIDAY_NOON)).toEqual({
      kind: "closing",
      closesAtMs: FRIDAY_CLOSE,
      reopensAtMs: SUNDAY_OPEN,
    });
  });

  it("is named at exactly 24 hours before the close, and not one minute earlier", () => {
    expect(HOLD_HORIZON_MS).toBe(DAY);
    const market = stock(open(FRIDAY_CLOSE, SUNDAY_OPEN));
    expect(hold(market, FRIDAY_CLOSE - DAY)?.kind).toBe("closing");
    expect(hold(market, FRIDAY_CLOSE - DAY - MINUTE)).toBeNull();
  });
});

describe("how long the closure must last", () => {
  const now = FRIDAY_CLOSE - HOUR;
  const lasting = (length: number) => hold(metal(open(FRIDAY_CLOSE, FRIDAY_CLOSE + length)), now);

  it("is named at exactly four hours, whatever the market's group", () => {
    expect(LONG_CLOSURE_MS).toBe(4 * HOUR);
    expect(lasting(4 * HOUR)?.kind).toBe("closing");
  });

  it("is named one second past four hours", () => {
    expect(lasting(4 * HOUR + SECOND)?.kind).toBe("closing");
  });

  it("is not named one second short of four hours, even for a stock", () => {
    expect(lasting(4 * HOUR - SECOND)).toBeNull();
    expect(hold(stock(open(FRIDAY_CLOSE, FRIDAY_CLOSE + 4 * HOUR - SECOND)), now)).toBeNull();
  });

  it("is not named for a metal's one-hour daily break", () => {
    expect(lasting(HOUR)).toBeNull();
  });
});

describe("a closure whose reopening the session does not give", () => {
  const now = FRIDAY_CLOSE - HOUR;
  const grouped = (group: string | undefined, session: MarketSession) =>
    hold({ group, session }, now);

  it("is named for a stock or an index, with no reopening", () => {
    for (const group of ["stock", "index"]) {
      expect(grouped(group, open(FRIDAY_CLOSE))).toEqual({
        kind: "closing",
        closesAtMs: FRIDAY_CLOSE,
        reopensAtMs: null,
      });
      expect(grouped(group, open(FRIDAY_CLOSE, null))?.kind).toBe("closing");
    }
  });

  it("is not named for a metal, a crypto market or a market without a group", () => {
    for (const group of ["metal", "crypto", undefined]) {
      expect(grouped(group, open(FRIDAY_CLOSE))).toBeNull();
      expect(grouped(group, open(FRIDAY_CLOSE, null))).toBeNull();
    }
  });
});

describe("a closed market", () => {
  const reopensIn = (left: number) => hold(metal(closed(SUNDAY_OPEN)), SUNDAY_OPEN - left);

  it("is named as closed with 31 or 30 minutes to the reopening", () => {
    expect(SHORT_BREAK_MS).toBe(30 * MINUTE);
    expect(reopensIn(31 * MINUTE)).toEqual({ kind: "closed", reopensAtMs: SUNDAY_OPEN });
    expect(reopensIn(30 * MINUTE)).toEqual({ kind: "closed", reopensAtMs: SUNDAY_OPEN });
  });

  it("is a short break with 29 minutes to the reopening", () => {
    expect(reopensIn(29 * MINUTE)).toEqual({ kind: "reopeningSoon", reopensAtMs: SUNDAY_OPEN });
  });

  it("is named as closed when the reopening is not known", () => {
    expect(hold(stock(closed(null)), FRIDAY_CLOSE + HOUR)).toEqual({
      kind: "closed",
      reopensAtMs: null,
    });
  });

  it("is closed until the reopening the session names once an open market's close has passed", () => {
    const gold = metal(open(FRIDAY_CLOSE, FRIDAY_CLOSE + HOUR));
    expect(hold(gold, FRIDAY_CLOSE + 10 * MINUTE)).toEqual({
      kind: "closed",
      reopensAtMs: FRIDAY_CLOSE + HOUR,
    });
    expect(hold(gold, FRIDAY_CLOSE + 31 * MINUTE)?.kind).toBe("reopeningSoon");
  });

  it("is closed with no known reopening once a close has passed that names none", () => {
    expect(hold(stock(open(FRIDAY_CLOSE)), FRIDAY_CLOSE)).toEqual({
      kind: "closed",
      reopensAtMs: null,
    });
  });
});

describe("no closure is named", () => {
  it("for a market without session changes, or one that has reopened since it was listed", () => {
    expect(hold({ group: "stock" }, FRIDAY_NOON)).toBeNull();
    expect(hold(stock({ open: true, nextChangeAtMs: null }), FRIDAY_NOON)).toBeNull();
    expect(hold(stock(closed(SUNDAY_OPEN)), SUNDAY_OPEN + HOUR)).toBeNull();
  });
});
