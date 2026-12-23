import {
  isDisplayableSource,
  type MarketEarnings,
  type ReleaseTiming,
} from "@/lib/market-data/earnings";
import type { MarketInfo } from "@/lib/market-data/types";
import type { PastMoves, UpcomingRelease } from "./earningsAhead";
import { percentOfBps } from "./liquidationCopy";

export const LARGEST_MOVE_LIQUIDATES = "A move that size against you would liquidate this account.";

export const OPEN_AT_RELEASE =
  "This market stays open here, so the price can move sharply right after the release.";

export const CLOSED_AT_RELEASE = "The price can jump when the market reopens.";

const UNCONFIRMED = " (date not yet confirmed by the company)";

const TIMING_TEXT: Record<ReleaseTiming, string> = {
  "before-open": "before the US market opens",
  "after-close": "after 4:00 PM New York time",
};

/** "today", "tomorrow" or "on Thursday", counted in New York days like the release date. */
function releaseDayText(release: UpcomingRelease): string {
  if (release.daysAway === 0) return "today";
  if (release.daysAway === 1) return "tomorrow";
  const weekday = new Date(`${release.date}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "long",
  });
  return `on ${weekday}`;
}

/** When the company reports: the day, then the timing it gave, or the one it usually keeps. */
export function releaseSentence(company: string, release: UpcomingRelease): string {
  const timing =
    release.timing === null
      ? ""
      : release.usual
        ? `, usually ${TIMING_TEXT[release.timing]}`
        : ` ${TIMING_TEXT[release.timing]}`;
  return `${company} reports earnings ${releaseDayText(release)}${timing}${release.confirmed ? "" : UNCONFIRMED}.`;
}

/** Whether the price moves live through the release or jumps at the reopening; null when the session does not say. */
export function releaseMarketSentence(release: UpcomingRelease): string | null {
  if (release.openAtRelease === null) return null;
  return release.openAtRelease ? OPEN_AT_RELEASE : CLOSED_AT_RELEASE;
}

export function pastMovesSentence(moves: PastMoves): string {
  if (moves.count === 1) return `Its last earnings move: ${percentOfBps(moves.largestBps)}.`;
  return `Its last ${moves.count} earnings moves: largest ${percentOfBps(moves.largestBps)}, average ${percentOfBps(moves.averageBps)}.`;
}

/** The market details' line on the company's past releases. */
export function pastMovesDetailsLine(moves: PastMoves): string {
  if (moves.count === 1) return `Past earnings move (last 1): ${percentOfBps(moves.largestBps)}.`;
  return `Past earnings moves (last ${moves.count}): largest ${percentOfBps(moves.largestBps)}, average ${percentOfBps(moves.averageBps)}.`;
}

/** A `YYYY-MM-DD` day as "Dec 23, 2026". */
function dayText(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function sourcesSentence(updated: string): string {
  return `Past moves from public filings and prices, updated ${dayText(updated)}.`;
}

export interface SourceLink {
  label: string;
  url: string;
}

export const PRICE_SOURCE_NOTE = "Prices from public daily closing data.";

/** The links worth opening: each past release's filing, then the next date's page, when its host is one shown to people. */
export function sourceLinks(earnings: MarketEarnings): SourceLink[] {
  const links = earnings.releases.flatMap((release) =>
    release.sources.filter(isDisplayableSource).map((url) => ({
      label: `${dayText(release.date)} results filing`,
      url,
    })),
  );
  const next = earnings.next.source;
  return next !== null && isDisplayableSource(next)
    ? [...links, { label: "Next release date", url: next }]
    : links;
}

/** The name a sentence calls the company by: the venue's name for the market, else its ticker. */
export function companyName(market: Pick<MarketInfo, "name">, earnings: MarketEarnings): string {
  return market.name ?? earnings.ticker;
}
