import type { MarketSession } from "@/lib/market-data/types";

/** Friday 2026-12-18, 20:00 in New York: Saturday 01:00 UTC. */
export const FRIDAY_CLOSE = Date.UTC(2026, 11, 19, 1, 0);
/** Friday 2026-12-18, 12:00 in New York. */
export const FRIDAY_NOON = Date.UTC(2026, 11, 18, 17, 0);
/** Thursday 2026-12-17, 21:00 in New York. */
export const THURSDAY_NIGHT = Date.UTC(2026, 11, 18, 2, 0);
/** Sunday 2026-12-20, 20:00 in New York. */
export const SUNDAY_OPEN = Date.UTC(2026, 11, 21, 1, 0);

/** Trades from Sunday evening to Friday evening, New York time. */
export const WEEK: MarketSession = {
  open: true,
  nextChangeAtMs: FRIDAY_CLOSE,
  followingChangeAtMs: SUNDAY_OPEN,
};
