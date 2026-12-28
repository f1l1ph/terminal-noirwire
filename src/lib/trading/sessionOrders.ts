import { closedBadgeText, opensAtText, type SessionNow } from "@/lib/market-data/session";
import { parseFixed, withoutSign } from "./decimal";
import type { MarketSessionState } from "./sessionAdapter";

type Side = "buy" | "sell";

export interface SessionDecisionInput {
  /** The market's session state; null where none is available. */
  state: MarketSessionState | null;
  side: Side;
  /** The ticket's size as typed, in the market's units; empty while none is entered. */
  size: string;
  /** The ticket's order is marked reduce-only. */
  reduceOnly: boolean;
  /** The trader's signed position on this market (long positive); null with none. */
  position: string | null;
  now: number;
}

export type SessionDecision =
  /** The order may go ahead as it is. `session` says what is known: a closed market still takes a reduce-only order that shrinks the position. */
  | { kind: "allowed"; session: "open" | "closed" | "unknown" }
  /** The market is closed and only a reduce-only order, up to `maxSize`, is taken. */
  | { kind: "reduceOnly"; maxSize: string; reason: string; rule: string }
  /** The market is closed and no order of this kind is taken. */
  | { kind: "refused"; reason: string; rule: string };

const UNKNOWN_NOTICE =
  "This market's hours could not be read, so an order that opens a position may be refused.";

/** The one line a market being closed for good shows wherever its status is shown. */
export function windDownText(price: string): string {
  return `This market is being closed. Your position will be settled at ${price}.`;
}

/** The ticket's notice for a market that is closed or whose hours are unknown; null otherwise. */
export function sessionNoticeText(state: MarketSessionState | null, now: number): string | null {
  if (state?.windDownPrice !== undefined) return windDownText(state.windDownPrice);
  if (!state || state.state === "open") return null;
  if (state.state === "unknown") return UNKNOWN_NOTICE;
  return state.reopensAt === null
    ? "Market closed."
    : `Market closed. Reopens ${opensAtText(state.reopensAt, now)}.`;
}

/** The small "Closed until ..." tag a market list row or header wears, or null. The state, where there is one, wins over the listed session; an unknown state defers to the listing. */
export function closedTagText(
  listed: SessionNow,
  state: MarketSessionState | null,
  now: number,
): string | null {
  if (state?.windDownPrice !== undefined) return windDownText(state.windDownPrice);
  if (state?.state === "closed") return closedBadgeText(state.reopensAt, now);
  if (state?.state === "open") return null;
  return listed.open ? null : closedBadgeText(listed.opensAtMs, now);
}

/**
 * The listed session as the older closed-market check should see it. Where
 * the exchange itself says the market is open or closed, that check gives
 * way and `sessionDecision` decides, so a closed market still takes the
 * reduce-only order the exchange accepts. Where the exchange states nothing,
 * or its session could not be read, the listing stands.
 */
export function listedSessionUnder(
  listed: SessionNow,
  state: MarketSessionState | null,
): SessionNow {
  return state && state.state !== "unknown" ? { open: true } : listed;
}

/**
 * What a market's session allows for this order. While a market is closed it
 * takes only a reduce-only order on the side opposite the position, no larger
 * than the position. An unknown state lets the order through but is never
 * reported as open.
 */
export function sessionDecision(input: SessionDecisionInput): SessionDecision {
  const { state } = input;
  if (state?.windDownPrice !== undefined) {
    const line = windDownText(state.windDownPrice);
    return { kind: "refused", reason: line, rule: line };
  }
  if (!state || state.state === "open") return { kind: "allowed", session: "open" };
  if (state.state === "unknown") return { kind: "allowed", session: "unknown" };

  const lead = sessionNoticeText(state, input.now) ?? "Market closed.";
  const position = input.position === null ? 0n : (parseFixed(input.position) ?? 0n);
  if (position === 0n) {
    const rule = "Orders can be placed once it reopens.";
    return { kind: "refused", reason: `${lead} ${rule}`, rule };
  }
  const closesPosition = input.side === "buy" ? position < 0n : position > 0n;
  if (!closesPosition) {
    const rule = "Only an order that reduces your position can be placed.";
    return { kind: "refused", reason: `${lead} ${rule}`, rule };
  }
  const maxSize = withoutSign(input.position ?? "0");
  const size = parseFixed(input.size);
  const largest = position < 0n ? -position : position;
  const tooLarge = size !== null && size > largest;
  if (!input.reduceOnly || tooLarge) {
    const rule = `Only a reduce-only order of up to ${maxSize} can be placed.`;
    return { kind: "reduceOnly", maxSize, reason: `${lead} ${rule}`, rule };
  }
  return { kind: "allowed", session: "closed" };
}
