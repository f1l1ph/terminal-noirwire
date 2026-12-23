import type { MarketEarnings } from "@/lib/market-data/earnings";

type Release = MarketEarnings["releases"][number];

/** A past release after the close, with one source unless given others. */
export function release(date: string, movePercent: string, change: Partial<Release> = {}): Release {
  return {
    date,
    timing: "after-close",
    movePercent,
    sources: [`https://example.com/${date}`],
    ...change,
  };
}

/** A company's earnings with the given past releases and no next date. */
export function earningsOf(releases: Release[]): MarketEarnings {
  return {
    ticker: "NVDA",
    updated: "2026-12-01",
    releases,
    next: { date: null, confirmed: false, source: null },
  };
}
