import { sessionAt } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";

/** A position is held through a close when its market closes within this long, or is closed already. */
export const HOLD_HORIZON_MS = 24 * 60 * 60_000;

/** A closure at least this long is worth a warning; a metal's daily hour is not. */
export const LONG_CLOSURE_MS = 4 * 60 * 60_000;

/** A closed market that reopens sooner than this gets one quiet line instead of the warning. */
export const SHORT_BREAK_MS = 30 * 60_000;

/** The groups whose closures are long, for a service that does not say when a market reopens. */
const LONG_CLOSURE_GROUPS: ReadonlySet<string> = new Set(["stock", "index"]);

/** The closure as far as the market's listed session tells it. */
export type CloseWindow =
  /** The market is open and closes at `closesAtMs`, and reopens at `reopensAtMs` when the session says. */
  | { kind: "closing"; closesAtMs: number; reopensAtMs: number | null }
  /** The market is closed, and reopens at `reopensAtMs` when the session says. */
  | { kind: "closed"; reopensAtMs: number | null }
  /** The market is closed for a short break and reopens at `reopensAtMs`. */
  | { kind: "reopeningSoon"; reopensAtMs: number };

/** Whether the coming closure is long enough to warn about: by its length when the reopening is known, else by the market's group. */
function longClosure(
  market: Pick<MarketInfo, "group">,
  closesAtMs: number,
  reopensAtMs: number | null,
): boolean {
  if (reopensAtMs === null) return LONG_CLOSURE_GROUPS.has(market.group ?? "");
  return reopensAtMs - closesAtMs >= LONG_CLOSURE_MS;
}

/**
 * What holding a position through its market's next close means, as far as
 * the session says: an open market that closes within 24 hours for at least
 * four hours, or a closed one and when it reopens. Null when the position is
 * not held through a close worth naming: its market has no session, has
 * reopened since it was listed, or does not close for long within a day.
 */
export function holdThroughClose({
  market,
  now,
}: {
  market: Pick<MarketInfo, "session" | "group">;
  now: number;
}): CloseWindow | null {
  const session = market.session;
  if (!session) return null;
  const state = sessionAt(market, now);
  if (!state.open) {
    const reopensAtMs = state.opensAtMs;
    return reopensAtMs !== null && reopensAtMs - now < SHORT_BREAK_MS
      ? { kind: "reopeningSoon", reopensAtMs }
      : { kind: "closed", reopensAtMs };
  }
  if (!session.open || session.nextChangeAtMs === null) return null;
  const closesAtMs = session.nextChangeAtMs;
  const reopensAtMs = session.followingChangeAtMs ?? null;
  if (closesAtMs - now > HOLD_HORIZON_MS) return null;
  return longClosure(market, closesAtMs, reopensAtMs)
    ? { kind: "closing", closesAtMs, reopensAtMs }
    : null;
}
