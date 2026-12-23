import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MarketEarnings } from "@/lib/market-data/earnings";
import type { PastMoves, UpcomingRelease } from "@/lib/trading/earningsAhead";
import {
  CLOSED_AT_RELEASE,
  OPEN_AT_RELEASE,
  companyName,
  pastMovesDetailsLine,
  pastMovesSentence,
  releaseMarketSentence,
  releaseSentence,
  sourceLinks,
  sourcesSentence,
} from "@/lib/trading/earningsCopy";

let zoneBefore: string | undefined;
beforeEach(() => {
  zoneBefore = process.env.TZ;
});
afterEach(() => {
  if (zoneBefore === undefined) delete process.env.TZ;
  else process.env.TZ = zoneBefore;
});

/** Released on Thursday 2026-12-17, after 4:00 PM New York time, confirmed. */
function upcoming(change: Partial<UpcomingRelease> = {}): UpcomingRelease {
  return {
    date: "2026-12-17",
    daysAway: 0,
    timing: "after-close",
    usual: false,
    confirmed: true,
    openAtRelease: true,
    ...change,
  };
}

describe("the release sentence", () => {
  it("names a release today after 4:00 PM New York time", () => {
    expect(releaseSentence("NVIDIA", upcoming())).toBe(
      "NVIDIA reports earnings today after 4:00 PM New York time.",
    );
  });

  it("names a release tomorrow before the US market opens", () => {
    expect(releaseSentence("NVIDIA", upcoming({ daysAway: 1, timing: "before-open" }))).toBe(
      "NVIDIA reports earnings tomorrow before the US market opens.",
    );
  });

  it("names the weekday of a release further off, in any time zone", () => {
    process.env.TZ = "Asia/Tokyo";
    expect(releaseSentence("NVIDIA", upcoming({ daysAway: 3 }))).toBe(
      "NVIDIA reports earnings on Thursday after 4:00 PM New York time.",
    );
    process.env.TZ = "America/Los_Angeles";
    expect(releaseSentence("NVIDIA", upcoming({ daysAway: 2 }))).toContain("on Thursday");
  });

  it("says the timing is the company's usual one when the release has none of its own", () => {
    expect(releaseSentence("NVIDIA", upcoming({ daysAway: 1, usual: true }))).toBe(
      "NVIDIA reports earnings tomorrow, usually after 4:00 PM New York time.",
    );
  });

  it("gives the day alone when no timing is known", () => {
    expect(releaseSentence("NVIDIA", upcoming({ daysAway: 3, timing: null }))).toBe(
      "NVIDIA reports earnings on Thursday.",
    );
  });

  it("says when the company has not confirmed the date", () => {
    expect(releaseSentence("NVIDIA", upcoming({ confirmed: false }))).toBe(
      "NVIDIA reports earnings today after 4:00 PM New York time (date not yet confirmed by the company).",
    );
  });
});

describe("what the market does at the release", () => {
  it("moves live when it stays open, and jumps at the reopening when it is closed", () => {
    expect(OPEN_AT_RELEASE).toBe(
      "This market stays open here, so the price can move sharply right after the release.",
    );
    expect(CLOSED_AT_RELEASE).toBe("The price can jump when the market reopens.");
    expect(releaseMarketSentence(upcoming())).toBe(OPEN_AT_RELEASE);
    expect(releaseMarketSentence(upcoming({ openAtRelease: false }))).toBe(CLOSED_AT_RELEASE);
  });

  it("is not said when the session does not say", () => {
    expect(releaseMarketSentence(upcoming({ openAtRelease: null }))).toBeNull();
  });
});

const moves = (count: number, largestBps: bigint, averageBps: bigint): PastMoves => ({
  count,
  largestBps,
  averageBps,
});

describe("the past moves sentence", () => {
  it("gives the count, the largest and the average to two decimals", () => {
    expect(pastMovesSentence(moves(8, 1452n, 542n))).toBe(
      "Its last 8 earnings moves: largest 14.52%, average 5.42%.",
    );
  });

  it("gives one move alone", () => {
    expect(pastMovesSentence(moves(1, 650n, 650n))).toBe("Its last earnings move: 6.50%.");
  });
});

describe("the market details line", () => {
  it("gives the count, the largest and the average", () => {
    expect(pastMovesDetailsLine(moves(8, 1452n, 542n))).toBe(
      "Past earnings moves (last 8): largest 14.52%, average 5.42%.",
    );
  });

  it("gives one move alone", () => {
    expect(pastMovesDetailsLine(moves(1, 650n, 650n))).toBe("Past earnings move (last 1): 6.50%.");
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

describe("the company's name", () => {
  it("is the venue's name for the market, else the ticker", () => {
    expect(companyName({ name: "NVIDIA" }, EARNINGS)).toBe("NVIDIA");
    expect(companyName({}, EARNINGS)).toBe("NVDA");
  });
});
