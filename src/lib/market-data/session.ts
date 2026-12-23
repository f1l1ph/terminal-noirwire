import type { MarketInfo } from "./types";

export type SessionNow = { open: true } | { open: false; opensAtMs: number | null };

const DAY_MS = 24 * 60 * 60_000;

/**
 * Whether a market is inside its trading session at `now`, from the session
 * the venue listed it with. A market listed without one is open, as every
 * market was before sessions existed. One change the list announced that has
 * since come is taken as made: a closed market past its opening time reads
 * open, and an open one past its closing time reads closed with no known
 * opening time, never open, until a fresh list says when it opens. The list is
 * asked for again soon after each announced change (`followMarketList`).
 */
export function sessionAt(market: Pick<MarketInfo, "session">, now: number): SessionNow {
  const session = market.session;
  if (!session) return { open: true };
  const changed = session.nextChangeAtMs !== null && now >= session.nextChangeAtMs;
  if (session.open) return changed ? { open: false, opensAtMs: null } : { open: true };
  return changed ? { open: true } : { open: false, opensAtMs: session.nextChangeAtMs };
}

/** When a market opens or closes, in the trader's own time zone: the time alone today, with the weekday within the week, with the date beyond it. */
export function opensAtText(opensAtMs: number, now: number): string {
  const opens = new Date(opensAtMs);
  const time = opens.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (opens.toDateString() === new Date(now).toDateString()) return time;
  const day = opens.toLocaleDateString(
    "en-US",
    opensAtMs - now < 6 * DAY_MS ? { weekday: "short" } : { month: "short", day: "numeric" },
  );
  return `${day} ${time}`;
}

/** The markets list's mark for a closed market. */
export function closedBadgeText(opensAtMs: number | null, now: number): string {
  return opensAtMs === null ? "Closed" : `Closed until ${opensAtText(opensAtMs, now)}`;
}

/** The order ticket's one line for a closed market. */
export function closedTicketText(opensAtMs: number | null, now: number): string {
  return opensAtMs === null
    ? "This market is closed, so no order can be placed."
    : `This market is closed until ${opensAtText(opensAtMs, now)}.`;
}

/** How long before an open market's close the ticket says it is closing. */
export const CLOSING_SOON_MS = 15 * 60_000;

/** When an open market closes, if that is within the next 15 minutes; null otherwise. */
export function closesSoonAt(market: Pick<MarketInfo, "session">, now: number): number | null {
  const session = market.session;
  if (!session?.open || session.nextChangeAtMs === null) return null;
  const left = session.nextChangeAtMs - now;
  return left > 0 && left <= CLOSING_SOON_MS ? session.nextChangeAtMs : null;
}

/** The order ticket's line for an open market about to close; it does not stop an order. */
export function closingSoonTicketText(closesAtMs: number, now: number): string {
  return `This market closes at ${opensAtText(closesAtMs, now)}. You will not be able to trade it until it reopens.`;
}

/** A held position's line while its market is closed. */
export function closedPositionText(opensAtMs: number | null, now: number): string {
  const until = opensAtMs === null ? "" : ` until ${opensAtText(opensAtMs, now)}`;
  return `Market closed${until}. You can close or change this position once it reopens.`;
}
