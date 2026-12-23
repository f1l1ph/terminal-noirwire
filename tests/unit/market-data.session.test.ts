import { describe, expect, it } from "vitest";
import {
  closedBadgeText,
  closedTicketText,
  opensAtText,
  sessionAt,
} from "@/lib/market-data/session";

const NOW = new Date(2026, 11, 23, 10, 0).getTime();
const HOUR = 3_600_000;

describe("whether a market is in its session", () => {
  it("is open for a market listed without a session", () => {
    expect(sessionAt({}, NOW)).toEqual({ open: true });
  });

  it("is open around the clock for an open session that never changes", () => {
    expect(sessionAt({ session: { open: true, nextChangeAtMs: null } }, NOW)).toEqual({
      open: true,
    });
  });

  it("is closed until the opening time the venue gave", () => {
    const session = { open: false, nextChangeAtMs: NOW + 2 * HOUR };
    expect(sessionAt({ session }, NOW)).toEqual({ open: false, opensAtMs: NOW + 2 * HOUR });
    expect(sessionAt({ session }, NOW + 2 * HOUR - 1)).toMatchObject({ open: false });
  });

  it("opens by itself once that time comes, without asking the venue again", () => {
    const session = { open: false, nextChangeAtMs: NOW + 2 * HOUR };
    expect(sessionAt({ session }, NOW + 2 * HOUR)).toEqual({ open: true });
  });

  it("closes once an open session's closing time passes, with no known opening", () => {
    const session = { open: true, nextChangeAtMs: NOW + HOUR };
    expect(sessionAt({ session }, NOW)).toEqual({ open: true });
    expect(sessionAt({ session }, NOW + HOUR)).toEqual({ open: false, opensAtMs: null });
  });

  it("stays closed with no known opening when the venue gives none", () => {
    expect(sessionAt({ session: { open: false, nextChangeAtMs: null } }, NOW)).toEqual({
      open: false,
      opensAtMs: null,
    });
  });
});

describe("when a closed market opens, as shown", () => {
  it("is the time alone later today", () => {
    expect(opensAtText(NOW + 3 * HOUR, NOW)).toBe(
      new Date(NOW + 3 * HOUR).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }),
    );
  });

  it("carries the weekday within the week, and the date beyond it", () => {
    const tomorrow = NOW + 24 * HOUR;
    expect(opensAtText(tomorrow, NOW)).toContain(
      new Date(tomorrow).toLocaleDateString("en-US", { weekday: "short" }),
    );
    const later = NOW + 10 * 24 * HOUR;
    expect(opensAtText(later, NOW)).toContain(
      new Date(later).toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    );
  });

  it("names the opening time in the list badge and the ticket line when it is known", () => {
    const opens = opensAtText(NOW + 3 * HOUR, NOW);
    expect(closedBadgeText(NOW + 3 * HOUR, NOW)).toContain(opens);
    expect(closedTicketText(NOW + 3 * HOUR, NOW)).toContain(opens);
    expect(closedTicketText(null, NOW)).not.toContain(opens);
  });
});
