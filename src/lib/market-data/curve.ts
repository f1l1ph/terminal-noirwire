import { toFixedPoint } from "@/lib/trading/decimal";
import type { CurveResponse, WireCurve } from "@/lib/sim-api/schema";
import { backoffDelayMs } from "./backoff";

/** A price and the size behind it, both fixed-point at the trading scale (`decimal.ts`). */
export interface CurveLevel {
  price: bigint;
  size: bigint;
}

/** The house market maker's shown prices for one market, read into fixed-point. */
export interface PriceCurve {
  sequence: number;
  /** The price the maker quoted around, or null where it has none. */
  referencePrice: bigint | null;
  /** Why there are no levels, or null while the curve is live. */
  reason: string | null;
  /** Highest price first. */
  bids: CurveLevel[];
  /** Lowest price first. */
  asks: CurveLevel[];
}

export interface HeldCurve {
  curve: PriceCurve;
  /** This browser's clock when the service last vouched for the curve: a pushed curve, or an answer that was not stale. */
  confirmedAtMs: number;
  maxAgeMs: number;
  /** The service itself said the maker has not confirmed it in time. */
  stale: boolean;
}

/** The service's own limit (price-curve.ts `CURVE_MAX_AGE_MS`), for a pushed curve before any answer has stated it. */
export const DEFAULT_CURVE_MAX_AGE_MS = 10_000;

/** The websocket pushes a curve only when it changes, so the route is asked this often to learn that an unchanged one still stands. */
export const CURVE_POLL_MS = 5_000;
const CURVE_POLL_MAX_DELAY_MS = 60_000;

/** How long to wait before asking for the curve again: the poll gap, doubled for each failed ask in a row, up to a minute. */
export function curvePollDelayMs(failuresInARow: number): number {
  return failuresInARow <= 0
    ? CURVE_POLL_MS
    : backoffDelayMs(failuresInARow + 1, CURVE_POLL_MS, CURVE_POLL_MAX_DELAY_MS, 2);
}

function readLevels(levels: WireCurve["bids"], highestFirst: boolean): CurveLevel[] {
  return levels
    .map((level) => ({ price: toFixedPoint(level.price), size: toFixedPoint(level.size) }))
    .filter((level) => level.price > 0n && level.size > 0n)
    .sort((a, b) => {
      if (a.price === b.price) return 0;
      return a.price < b.price === highestFirst ? 1 : -1;
    });
}

/** The curve in fixed-point, best price first on each side whatever order it came in; null if a figure in it is not a number. */
export function readCurve(wire: WireCurve): PriceCurve | null {
  try {
    const reference = wire.referencePrice === null ? null : toFixedPoint(wire.referencePrice);
    return {
      sequence: wire.sequence,
      referencePrice: reference !== null && reference > 0n ? reference : null,
      reason: wire.reason,
      bids: readLevels(wire.bids, true),
      asks: readLevels(wire.asks, false),
    };
  } catch {
    return null;
  }
}

/**
 * The held curve once `incoming` arrives at `nowMs`. A sequence lower than
 * the one held is taken as the service having restarted: nothing is held
 * until the next curve.
 */
export function receiveCurve(
  held: HeldCurve | null,
  incoming: { curve: PriceCurve; stale: boolean; maxAgeMs: number },
  nowMs: number,
): HeldCurve | null {
  if (held && incoming.curve.sequence < held.curve.sequence) return null;
  return {
    curve: incoming.curve,
    confirmedAtMs: nowMs,
    maxAgeMs: incoming.maxAgeMs,
    stale: incoming.stale,
  };
}

/** Whether the held curve is still vouched for at `nowMs`: not called stale, and confirmed within its limit. */
function isConfirmed(held: HeldCurve, nowMs: number): boolean {
  return !held.stale && nowMs - held.confirmedAtMs <= held.maxAgeMs;
}

/**
 * The held curve, from an answer of the curve route. An answer older than a
 * held curve that is still confirmed was overtaken on its way (by a push), so
 * the held curve stays; once the held one is no longer confirmed, an older
 * answer means the service restarted.
 */
export function receiveCurveAnswer(
  held: HeldCurve | null,
  answer: CurveResponse,
  nowMs: number,
): HeldCurve | null {
  const curve = readCurve(answer);
  if (!curve) return null;
  if (held && curve.sequence < held.curve.sequence && isConfirmed(held, nowMs)) return held;
  return receiveCurve(held, { curve, stale: answer.stale, maxAgeMs: answer.maxAgeMs }, nowMs);
}

/** The held curve, from a pushed one: a push is the maker's newest curve, under the limit the service last stated. */
export function receivePushedCurve(
  held: HeldCurve | null,
  pushed: WireCurve,
  nowMs: number,
): HeldCurve | null {
  const curve = readCurve(pushed);
  if (!curve) return null;
  const maxAgeMs = held?.maxAgeMs ?? DEFAULT_CURVE_MAX_AGE_MS;
  return receiveCurve(held, { curve, stale: false, maxAgeMs }, nowMs);
}

/** Whether the best bid is at or above the best ask. */
function isCrossed(curve: PriceCurve): boolean {
  const [bestBid] = curve.bids;
  const [bestAsk] = curve.asks;
  return bestBid !== undefined && bestAsk !== undefined && bestBid.price >= bestAsk.price;
}

/** Whether an ask sits below the mark or a bid above it. */
function isAcrossMark(curve: PriceCurve, mark: bigint): boolean {
  const [bestBid] = curve.bids;
  const [bestAsk] = curve.asks;
  return (
    (bestAsk !== undefined && bestAsk.price < mark) ||
    (bestBid !== undefined && bestBid.price > mark)
  );
}

/**
 * The curve to price from at `nowMs`, or null when there is none to trust:
 * nothing held, the service called it stale, this browser has not had it
 * confirmed within its limit, the maker gave a reason for showing no prices,
 * neither side holds a level, its sides cross, or a level sits on the wrong
 * side of the live mark (`markPrice`, null while no fresh mark is known).
 */
export function currentCurve(
  held: HeldCurve | null | undefined,
  nowMs: number,
  markPrice: bigint | null = null,
): PriceCurve | null {
  if (!held || !isConfirmed(held, nowMs)) return null;
  const { curve } = held;
  if (curve.reason !== null) return null;
  if (curve.bids.length === 0 && curve.asks.length === 0) return null;
  if (isCrossed(curve)) return null;
  if (markPrice !== null && isAcrossMark(curve, markPrice)) return null;
  return curve;
}
