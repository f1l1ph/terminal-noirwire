import {
  RELEASE_DATE_ZONE,
  type MarketEarnings,
  type ReleaseTiming,
} from "@/lib/market-data/earnings";
import { openAt } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import type { LiquidationMove } from "./liquidationRoom";

/** A release is named from this many New York calendar days ahead: today, tomorrow and the two days after. */
export const RELEASE_HORIZON_DAYS = 3;

const DAY_MS = 24 * 60 * 60_000;

/** The New York clock time each timing is said against: the US market's open, and its close. */
const RELEASE_CLOCK: Record<ReleaseTiming, { hour: number; minute: number }> = {
  "before-open": { hour: 9, minute: 30 },
  "after-close": { hour: 16, minute: 0 },
};

export interface UpcomingRelease {
  /** The release day, `YYYY-MM-DD` in New York. */
  date: string;
  /** New York calendar days from today to the release day: 0 is today. */
  daysAway: number;
  /** Null when neither this release nor any past one gives a timing. */
  timing: ReleaseTiming | null;
  /** The timing is the company's latest past release's, not given for this one. */
  usual: boolean;
  /** The company itself has confirmed the date. */
  confirmed: boolean;
  /** Whether the market trades at the release, as far as its session says; null when it does not say, or the timing is not known. */
  openAtRelease: boolean | null;
}

/** The absolute moves of the company's listed past releases, in basis points. */
export interface PastMoves {
  count: number;
  largestBps: bigint;
  /** Rounded to the nearest basis point, halves up. */
  averageBps: bigint;
}

export interface EarningsAhead {
  earnings: MarketEarnings;
  release: UpcomingRelease;
  /** Null when no past release is listed. */
  pastMoves: PastMoves | null;
  /** Whether the largest past move, against the position, is more than the move that liquidates the account; null while either is unknown. */
  largestLiquidates: boolean | null;
  /** The largest past move rounded up to a whole percent: the move a safe size is offered for. Null without one. */
  survivePercent: number | null;
}

const newYorkClock = new Intl.DateTimeFormat("en-US", {
  timeZone: RELEASE_DATE_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function newYorkParts(ms: number): Record<"year" | "month" | "day" | "hour" | "minute", number> {
  const parts = newYorkClock.formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return {
    year: part("year"),
    month: part("month"),
    day: part("day"),
    hour: part("hour"),
    minute: part("minute"),
  };
}

/** The release-date calendar day, `YYYY-MM-DD`, at the instant `ms`. */
function releaseDayOf(ms: number): string {
  const { year, month, day } = newYorkParts(ms);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

/** The instant New York's clock reads `hour:minute` on `date`. */
function newYorkInstant(date: string, hour: number, minute: number): number {
  const guess = dayNumber(date) * DAY_MS + (hour * 60 + minute) * 60_000;
  const shown = newYorkParts(guess);
  const shownAsUtc = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute);
  return guess - (shownAsUtc - guess);
}

function latestRelease(earnings: MarketEarnings): MarketEarnings["releases"][number] | null {
  let latest: MarketEarnings["releases"][number] | null = null;
  for (const release of earnings.releases) {
    if (latest === null || release.date > latest.date) latest = release;
  }
  return latest;
}

function upcomingRelease(
  market: Pick<MarketInfo, "session">,
  earnings: MarketEarnings,
  now: number,
): UpcomingRelease | null {
  const { date, confirmed } = earnings.next;
  if (date === null) return null;
  const daysAway = dayNumber(date) - dayNumber(releaseDayOf(now));
  if (daysAway < 0 || daysAway > RELEASE_HORIZON_DAYS) return null;
  const given = earnings.next.timing ?? null;
  const timing = given ?? latestRelease(earnings)?.timing ?? null;
  const clock = timing === null ? null : RELEASE_CLOCK[timing];
  return {
    date,
    daysAway,
    timing,
    usual: given === null && timing !== null,
    confirmed,
    openAtRelease:
      clock === null ? null : openAt(market, newYorkInstant(date, clock.hour, clock.minute)),
  };
}

/** The size of a listed move in basis points, its sign dropped. */
function moveBps(movePercent: string): bigint {
  const [whole, fraction = ""] = movePercent.replace("-", "").split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

/** The largest and the average size of the company's listed past moves; null when none is listed. */
export function pastMovesOf(earnings: MarketEarnings): PastMoves | null {
  const moves = earnings.releases.map((release) => moveBps(release.movePercent));
  if (moves.length === 0) return null;
  const count = BigInt(moves.length);
  const total = moves.reduce((sum, move) => sum + move, 0n);
  return {
    count: moves.length,
    largestBps: moves.reduce((largest, move) => (move > largest ? move : largest)),
    averageBps: (2n * total + count) / (2n * count),
  };
}

function liquidatedBy(largestBps: bigint, move: LiquidationMove): boolean | null {
  switch (move.kind) {
    case "move":
      return largestBps > move.bps;
    case "reached":
      return largestBps > 0n;
    case "none":
      return false;
    case "unknown":
      return null;
  }
}

/**
 * The company's next earnings release when it falls within the next three
 * New York days: when it comes, whether the market trades through it, how
 * large the company's past earnings moves were, and whether the largest of
 * them would liquidate the account. Null without data, without a known next
 * date, or with the date further off or already past.
 */
export function earningsAhead({
  market,
  earnings,
  move,
  now,
}: {
  market: Pick<MarketInfo, "session">;
  earnings: MarketEarnings | null;
  /** How far the market can move against the position before the account is liquidated. */
  move: LiquidationMove;
  now: number;
}): EarningsAhead | null {
  const release = earnings ? upcomingRelease(market, earnings, now) : null;
  if (!earnings || release === null) return null;
  const pastMoves = pastMovesOf(earnings);
  const largest = pastMoves?.largestBps ?? 0n;
  return {
    earnings,
    release,
    pastMoves,
    largestLiquidates: pastMoves ? liquidatedBy(largest, move) : null,
    survivePercent: largest > 0n ? Number((largest + 99n) / 100n) : null,
  };
}
