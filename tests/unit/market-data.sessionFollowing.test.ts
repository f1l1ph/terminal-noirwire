import { describe, expect, it } from "vitest";
import { openAt, sessionAt } from "@/lib/market-data/session";
import type { MarketSession } from "@/lib/market-data/types";
import { marketInfoSchema } from "@/lib/sim-api/schema";
import { solPerp } from "./support/marketFixtures";

const NOW = Date.UTC(2026, 11, 18, 17, 0);
const HOUR = 3_600_000;

/** Open now, closing in an hour and reopening two days later. */
const WEEKEND: MarketSession = {
  open: true,
  nextChangeAtMs: NOW + HOUR,
  followingChangeAtMs: NOW + 49 * HOUR,
};

/** Closed now, opening in an hour and closing again five days later. */
const WEEK_AHEAD: MarketSession = {
  open: false,
  nextChangeAtMs: NOW + HOUR,
  followingChangeAtMs: NOW + 121 * HOUR,
};

describe("the session's following change in the market list", () => {
  it("is read when the service sends it, as a time or as null", () => {
    const listed = (session: unknown) => marketInfoSchema.safeParse({ ...solPerp(), session });
    expect(listed(WEEKEND).data?.session?.followingChangeAtMs).toBe(NOW + 49 * HOUR);
    expect(listed({ ...WEEKEND, followingChangeAtMs: null }).success).toBe(true);
  });

  it("is not needed from a service that predates it", () => {
    const older = marketInfoSchema.safeParse({
      ...solPerp(),
      session: { open: true, nextChangeAtMs: NOW + HOUR },
    });
    expect(older.success).toBe(true);
    expect(older.data?.session?.followingChangeAtMs).toBeUndefined();
  });
});

describe("a market past its next change, when the list names the one after", () => {
  it("reads closed until the named reopening once an open market's close has passed", () => {
    expect(sessionAt({ session: WEEKEND }, NOW + 2 * HOUR)).toEqual({
      open: false,
      opensAtMs: NOW + 49 * HOUR,
    });
  });

  it("reads open again once that reopening has come too", () => {
    expect(sessionAt({ session: WEEKEND }, NOW + 49 * HOUR)).toEqual({ open: true });
  });

  it("reads closed with no known opening once a closed market has opened and closed again", () => {
    expect(sessionAt({ session: WEEK_AHEAD }, NOW + 2 * HOUR)).toEqual({ open: true });
    expect(sessionAt({ session: WEEK_AHEAD }, NOW + 121 * HOUR)).toEqual({
      open: false,
      opensAtMs: null,
    });
  });

  it("reads as before when the list names none", () => {
    const named = { ...WEEKEND, followingChangeAtMs: null };
    expect(sessionAt({ session: named }, NOW + 2 * HOUR)).toEqual({ open: false, opensAtMs: null });
  });
});

describe("whether a market trades at a later instant", () => {
  it("follows both changes the list names", () => {
    expect(openAt({ session: WEEKEND }, NOW + HOUR - 1)).toBe(true);
    expect(openAt({ session: WEEKEND }, NOW + HOUR)).toBe(false);
    expect(openAt({ session: WEEKEND }, NOW + 49 * HOUR)).toBe(true);
    expect(openAt({ session: WEEK_AHEAD }, NOW)).toBe(false);
    expect(openAt({ session: WEEK_AHEAD }, NOW + 2 * HOUR)).toBe(true);
  });

  it("is not known past the next change when the list does not name the one after", () => {
    const older: MarketSession = { open: true, nextChangeAtMs: NOW + HOUR };
    expect(openAt({ session: older }, NOW)).toBe(true);
    expect(openAt({ session: older }, NOW + HOUR)).toBeNull();
    expect(openAt({ session: { ...older, followingChangeAtMs: null } }, NOW + HOUR)).toBeNull();
  });

  it("is always for a market listed without a session or one that never changes", () => {
    expect(openAt({}, NOW + 100 * HOUR)).toBe(true);
    expect(openAt({ session: { open: true, nextChangeAtMs: null } }, NOW + 100 * HOUR)).toBe(true);
  });
});
