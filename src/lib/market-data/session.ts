import type { MarketInfo } from "./types";

export type SessionNow = { open: true } | { open: false; opensAtMs: number | null };

const DAY_MS = 24 * 60 * 60_000;

/**
 * Whether a market is inside its trading session at `now`, from the session
 * the venue listed it with. A market listed without one is open, as every
 * market was before sessions existed. The changes the list announced that
 * have since come are taken as made: a closed market past its opening time
 * reads open, and an open one past its closing time reads closed until the
 * reopening the list names, or with no known opening time when it names
 * none, never open, until a fresh list says when it opens. The list is asked
 * for again soon after each announced change (`followMarketList`).
 */
export function sessionAt(market: Pick<MarketInfo, "session">, now: number): SessionNow {
  const session = market.session;
  if (!session) return { open: true };
  const next = session.nextChangeAtMs;
  const following = session.followingChangeAtMs ?? null;
  if (next === null || now < next) {
    return session.open ? { open: true } : { open: false, opensAtMs: next };
  }
  if (following === null || now < following) {
    return session.open ? { open: false, opensAtMs: following } : { open: true };
  }
  return session.open ? { open: true } : { open: false, opensAtMs: null };
}

/**
 * Whether a market trades at the instant `atMs`, as far as its listed
 * session says: null past its next change when the list does not name the
 * one after, since whether and when it flips back is then not known.
 */
export function openAt(market: Pick<MarketInfo, "session">, atMs: number): boolean | null {
  const session = market.session;
  const pastWhatIsNamed =
    session !== undefined &&
    session.nextChangeAtMs !== null &&
    atMs >= session.nextChangeAtMs &&
    (session.followingChangeAtMs ?? null) === null;
  return pastWhatIsNamed ? null : sessionAt(market, atMs).open;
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
