import {
  RELEASE_DATE_ZONE,
  type MarketEarnings,
  type ReleaseTiming,
} from "@/lib/market-data/earnings";
import { sessionAt } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import type { LiquidationMove } from "./liquidationRoom";

/** A position is held through a close when its market closes within this long, or is closed already. */
export const HOLD_HORIZON_MS = 24 * 60 * 60_000;

/**
 * The closure as far as the market's listed session tells it. A session
 * names only its next change, so an open market's reopening is not known,
 * and no exchange calendar is worked out to guess it.
 */
export type CloseWindow =
  /** The market is open and closes at `closesAtMs`. */
  | { kind: "closing"; closesAtMs: number }
  /** The market is closed, and reopens at `reopensAtMs` when the session says. */
  | { kind: "closed"; reopensAtMs: number | null };

export interface ReleaseInClosure {
  timing: ReleaseTiming;
  /** The company itself has confirmed the date. */
  confirmed: boolean;
}

/** The absolute moves of the company's listed past releases, in basis points. */
export interface PastMoves {
  count: number;
  largestBps: bigint;
  /** Rounded to the nearest basis point, halves up. */
  averageBps: bigint;
}

export interface CloseHold {
  window: CloseWindow;
  /** The company's next release, when it falls inside this closure. */
  release: ReleaseInClosure | null;
  /** Null when no past release is listed. */
  pastMoves: PastMoves | null;
  /** Whether the largest past move, against the position, is more than the move that liquidates the account; null while either is unknown. */
  largestLiquidates: boolean | null;
  /** The largest past move rounded up to a whole percent: the move a safe size is offered for. Null without one. */
  survivePercent: number | null;
}

function closeWindow(market: Pick<MarketInfo, "session">, now: number): CloseWindow | null {
  const session = market.session;
  if (!session) return null;
  const state = sessionAt(market, now);
  if (!state.open) return { kind: "closed", reopensAtMs: state.opensAtMs };
  if (!session.open || session.nextChangeAtMs === null) return null;
  return session.nextChangeAtMs - now <= HOLD_HORIZON_MS
    ? { kind: "closing", closesAtMs: session.nextChangeAtMs }
    : null;
}

const releaseDayFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: RELEASE_DATE_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The release-date calendar day, `YYYY-MM-DD`, at the instant `ms`. */
function releaseDayOf(ms: number): string {
  const parts = releaseDayFormat.formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/**
 * The next release's timing, which the data gives only for past releases:
 * the timing of the latest one, since a company keeps its release slot.
 * Null when none is listed.
 */
function nextTiming(earnings: MarketEarnings): ReleaseTiming | null {
  let latest: MarketEarnings["releases"][number] | null = null;
  for (const release of earnings.releases) {
    if (latest === null || release.date > latest.date) latest = release;
  }
  return latest?.timing ?? null;
}

/** The next release when it lands while the market is shut: after the close on the closing day, or before the open on the reopening day. */
function releaseInClosure(window: CloseWindow, earnings: MarketEarnings): ReleaseInClosure | null {
  const date = earnings.next.date;
  const timing = nextTiming(earnings);
  if (date === null || timing === null) return null;
  const inside =
    window.kind === "closing"
      ? timing === "after-close" && date === releaseDayOf(window.closesAtMs)
      : timing === "before-open" &&
        window.reopensAtMs !== null &&
        date === releaseDayOf(window.reopensAtMs);
  return inside ? { timing, confirmed: earnings.next.confirmed } : null;
}

/** The size of a listed move in basis points, its sign dropped. */
function moveBps(movePercent: string): bigint {
  const [whole, fraction = ""] = movePercent.replace("-", "").split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function pastMovesOf(earnings: MarketEarnings): PastMoves | null {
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
 * What holding a position through its market's next close means: when the
 * market closes or reopens as far as the session says, whether the
 * company's next earnings release lands while it is shut, how large its
 * past earnings moves were, and whether the largest of them would liquidate
 * the account. Null when the position is not held through a close: its
 * market is open and does not close within 24 hours, or has no session.
 */
export function holdThroughClose({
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
}): CloseHold | null {
  const window = closeWindow(market, now);
  if (window === null) return null;
  const pastMoves = earnings ? pastMovesOf(earnings) : null;
  const largest = pastMoves?.largestBps ?? 0n;
  return {
    window,
    release: earnings ? releaseInClosure(window, earnings) : null,
    pastMoves,
    largestLiquidates: pastMoves ? liquidatedBy(largest, move) : null,
    survivePercent: largest > 0n ? Number((largest + 99n) / 100n) : null,
  };
}
