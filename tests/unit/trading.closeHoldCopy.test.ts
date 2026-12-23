import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MarketEarnings } from "@/lib/market-data/earnings";
import type { CloseWindow, PastMoves } from "@/lib/trading/closeHold";
import {
  closeWindowSentence,
  pastMovesSentence,
  releaseSentence,
  sourceLinks,
  sourcesSentence,
  ticketEarningsNotice,
} from "@/lib/trading/closeHoldCopy";

const HOUR = 3_600_000;

/** Friday 2026-12-18, 20:00 in New York. */
const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Friday 2026-12-18, 12:00 in New York. */
const FRIDAY_NOON = Date.UTC(2026, 11, 18, 17, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

const AFTER_CLOSE = { timing: "after-close", confirmed: true } as const;
const BEFORE_OPEN = { timing: "before-open", confirmed: true } as const;

let zoneBefore: string | undefined;
beforeEach(() => {
  zoneBefore = process.env.TZ;
});
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

function inZone(zone: string): void {
  process.env.TZ = zone;
}

const closing = (closesAtMs: number): CloseWindow => ({ kind: "closing", closesAtMs });

describe("the closing sentence", () => {
  it("names the close and says the reopening is later, since the session gives only the next change", () => {
    inZone("America/New_York");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE), FRIDAY_NOON)).toBe(
      "This market closes at 8:00 PM and reopens later. The price can jump when it reopens, and you cannot trade in between.",
    );
  });

  it("names the reopening of a closed market, or says later when the session gives none", () => {
    inZone("America/New_York");
    expect(
      closeWindowSentence({ kind: "closed", reopensAtMs: SUNDAY_OPEN }, FRIDAY_CLOSE + HOUR),
    ).toBe("This market is closed and reopens Sun 8:00 PM. The price can jump when it reopens.");
    expect(closeWindowSentence({ kind: "closed", reopensAtMs: null }, FRIDAY_CLOSE + HOUR)).toBe(
      "This market is closed and reopens later. The price can jump when it reopens.",
    );
  });
});

describe("the release sentence", () => {
  it("says the release comes after today's close", () => {
    inZone("America/New_York");
    expect(releaseSentence("NVIDIA", AFTER_CLOSE, closing(FRIDAY_CLOSE), FRIDAY_NOON)).toBe(
      "NVIDIA reports earnings after the close today.",
    );
  });

  it("says the release comes before a closed market reopens", () => {
    const window: CloseWindow = { kind: "closed", reopensAtMs: SUNDAY_OPEN };
    expect(releaseSentence("NVIDIA", BEFORE_OPEN, window, FRIDAY_CLOSE + HOUR)).toBe(
      "NVIDIA reports earnings before it reopens.",
    );
  });

  it("says when the company has not confirmed the date", () => {
    inZone("America/New_York");
    const unconfirmed = { ...AFTER_CLOSE, confirmed: false };
    expect(releaseSentence("NVIDIA", unconfirmed, closing(FRIDAY_CLOSE), FRIDAY_NOON)).toBe(
      "NVIDIA reports earnings after the close today (date not yet confirmed by the company).",
    );
  });
});

describe("the trader's own day and time", () => {
  it("in Europe, a Friday 20:00 New York close is early on Saturday, tomorrow", () => {
    inZone("Europe/Bratislava");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE), FRIDAY_NOON)).toContain(
      "closes at Sat 2:00 AM",
    );
    expect(releaseSentence("NVIDIA", AFTER_CLOSE, closing(FRIDAY_CLOSE), FRIDAY_NOON)).toContain(
      "after the close tomorrow",
    );
  });

  it("on the US Pacific coast, the same close is Friday 5:00 PM, today", () => {
    inZone("America/Los_Angeles");
    expect(closeWindowSentence(closing(FRIDAY_CLOSE), FRIDAY_NOON)).toContain("closes at 5:00 PM");
    expect(releaseSentence("NVIDIA", AFTER_CLOSE, closing(FRIDAY_CLOSE), FRIDAY_NOON)).toContain(
      "after the close today",
    );
  });

  it("a Sunday 20:00 New York reopening is Monday in Europe and Sunday on the Pacific coast", () => {
    const window: CloseWindow = { kind: "closed", reopensAtMs: SUNDAY_OPEN };
    inZone("Europe/Bratislava");
    expect(closeWindowSentence(window, FRIDAY_CLOSE + HOUR)).toContain("reopens Mon 2:00 AM");
    inZone("America/Los_Angeles");
    expect(closeWindowSentence(window, FRIDAY_CLOSE + HOUR)).toContain("reopens Sun 5:00 PM");
  });

  it("in the week Europe has changed its clocks and New York has not, the close is an hour nearer in Europe", () => {
    const close = Date.UTC(2026, 9, 31, 0, 0);
    const now = close - 6 * HOUR;
    inZone("Europe/Bratislava");
    expect(closeWindowSentence(closing(close), now)).toContain("closes at Sat 1:00 AM");
    inZone("America/Los_Angeles");
    expect(closeWindowSentence(closing(close), now)).toContain("closes at 5:00 PM");
  });

  it("the week after New York changes, the gap is back to the usual hours", () => {
    const close = Date.UTC(2026, 10, 7, 1, 0);
    const now = close - 6 * HOUR;
    inZone("Europe/Bratislava");
    expect(closeWindowSentence(closing(close), now)).toContain("closes at Sat 2:00 AM");
    inZone("America/Los_Angeles");
    expect(closeWindowSentence(closing(close), now)).toContain("closes at 5:00 PM");
  });

  it("names the weekday when the clocks go forward overnight and the close is two days away", () => {
    inZone("America/Los_Angeles");
    // Saturday 2026-03-07 23:59 Pacific; 24 hours on is 00:59 on Monday.
    const now = Date.UTC(2026, 2, 8, 7, 59);
    const close = now + 24 * HOUR;
    expect(releaseSentence("NVIDIA", AFTER_CLOSE, closing(close), now)).toContain(
      "after the close on Monday",
    );
  });
});

describe("the past moves sentence", () => {
  const moves = (count: number, largestBps: bigint, averageBps: bigint): PastMoves => ({
    count,
    largestBps,
    averageBps,
  });

  it("gives the count, the largest and the average to two decimals", () => {
    expect(pastMovesSentence(moves(8, 874n, 432n))).toBe(
      "Its last 8 earnings moves: largest 8.74%, average 4.32%.",
    );
  });

  it("gives one move alone", () => {
    expect(pastMovesSentence(moves(1, 650n, 650n))).toBe("Its last earnings move: 6.50%.");
  });
});

const EARNINGS: MarketEarnings = {
  ticker: "NVDA",
  updated: "2026-12-01",
  releases: [
    {
      date: "2026-11-18",
      timing: "after-close",
      movePercent: "3.00",
      sources: ["https://filings.example.com/q3", "https://prices.example.com/q3"],
    },
  ],
  next: { date: "2026-12-18", confirmed: true, source: "https://ir.example.com/calendar" },
};

describe("the sources", () => {
  it("are dated by the day the data was last updated", () => {
    expect(sourcesSentence("2026-12-01")).toBe(
      "Past moves from public filings and prices, updated Dec 1, 2026.",
    );
  });

  it("list every past release's links, then the next date's", () => {
    expect(sourceLinks(EARNINGS)).toEqual([
      { label: "Nov 18, 2026 release: filings.example.com", url: "https://filings.example.com/q3" },
      { label: "Nov 18, 2026 release: prices.example.com", url: "https://prices.example.com/q3" },
      { label: "Next release date: ir.example.com", url: "https://ir.example.com/calendar" },
    ]);
    expect(sourceLinks({ ...EARNINGS, next: { ...EARNINGS.next, source: null } })).toHaveLength(2);
  });
});

describe("the ticket's earnings note", () => {
  const market = { name: "NVIDIA", session: { open: true, nextChangeAtMs: FRIDAY_CLOSE } };

  it("names the company's release inside the coming closure", () => {
    inZone("America/New_York");
    expect(ticketEarningsNotice(market, EARNINGS, FRIDAY_NOON)).toBe(
      "NVIDIA reports earnings after the close today. The price can jump when the market reopens.",
    );
  });

  it("calls the company by its ticker when the venue gives no name", () => {
    expect(ticketEarningsNotice({ session: market.session }, EARNINGS, FRIDAY_NOON)).toMatch(
      /^NVDA reports earnings/,
    );
  });

  it("is absent when the close is more than a day away, the release falls outside it, or there is no data", () => {
    expect(ticketEarningsNotice(market, EARNINGS, FRIDAY_CLOSE - 25 * HOUR)).toBeNull();
    const elsewhere = { ...EARNINGS, next: { ...EARNINGS.next, date: "2026-12-17" } };
    expect(ticketEarningsNotice(market, elsewhere, FRIDAY_NOON)).toBeNull();
    expect(ticketEarningsNotice(market, null, FRIDAY_NOON)).toBeNull();
  });

  it("is absent once the market has closed: the ticket says it is closed instead", () => {
    const shut = { name: "NVIDIA", session: { open: false, nextChangeAtMs: SUNDAY_OPEN } };
    const beforeOpen = {
      ...EARNINGS,
      releases: [{ ...EARNINGS.releases[0], timing: "before-open" as const }],
      next: { ...EARNINGS.next, date: "2026-12-20" },
    };
    expect(ticketEarningsNotice(shut, beforeOpen, FRIDAY_CLOSE + HOUR)).toBeNull();
  });
});
