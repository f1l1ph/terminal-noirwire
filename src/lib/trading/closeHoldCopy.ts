import type { MarketEarnings } from "@/lib/market-data/earnings";
import { opensAtText } from "@/lib/market-data/session";
import type { MarketInfo } from "@/lib/market-data/types";
import {
  holdThroughClose,
  type CloseWindow,
  type PastMoves,
  type ReleaseInClosure,
} from "./closeHold";
import { percentOfBps } from "./liquidationCopy";

export const LARGEST_MOVE_LIQUIDATES = "A move that size against you would liquidate this account.";

const UNCONFIRMED = " (date not yet confirmed by the company)";

/** The block's first sentence: when the market closes or reopens, and that the price can jump in between. */
export function closeWindowSentence(window: CloseWindow, now: number): string {
  if (window.kind === "closing") {
    return `This market closes at ${opensAtText(window.closesAtMs, now)} and reopens later. The price can jump when it reopens, and you cannot trade in between.`;
  }
  const reopens = window.reopensAtMs === null ? "later" : opensAtText(window.reopensAtMs, now);
  return `This market is closed and reopens ${reopens}. The price can jump when it reopens.`;
}

/** "today", "tomorrow" or "on Monday": the trader's own day of `atMs`, seen from `now`. */
function dayWord(atMs: number, now: number): string {
  const at = new Date(atMs).toDateString();
  if (at === new Date(now).toDateString()) return "today";
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (at === tomorrow.toDateString()) return "tomorrow";
  return `on ${new Date(atMs).toLocaleDateString("en-US", { weekday: "long" })}`;
}

/** The company's release inside the closure: after the close on the closing day, or before the market reopens. */
export function releaseSentence(
  company: string,
  release: ReleaseInClosure,
  window: CloseWindow,
  now: number,
): string {
  const when =
    window.kind === "closing"
      ? `after the close ${dayWord(window.closesAtMs, now)}`
      : "before it reopens";
  return `${company} reports earnings ${when}${release.confirmed ? "" : UNCONFIRMED}.`;
}

export function pastMovesSentence(moves: PastMoves): string {
  if (moves.count === 1) return `Its last earnings move: ${percentOfBps(moves.largestBps)}.`;
  return `Its last ${moves.count} earnings moves: largest ${percentOfBps(moves.largestBps)}, average ${percentOfBps(moves.averageBps)}.`;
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

/** Every source the figures come from: each past release's, then the next date's. */
export function sourceLinks(earnings: MarketEarnings): SourceLink[] {
  const host = (url: string) => new URL(url).hostname;
  const links = earnings.releases.flatMap((release) =>
    release.sources.map((url) => ({
      label: `${dayText(release.date)} release: ${host(url)}`,
      url,
    })),
  );
  const next = earnings.next.source;
  return next === null
    ? links
    : [...links, { label: `Next release date: ${host(next)}`, url: next }];
}

/** The name a sentence calls the company by: the venue's name for the market, else its ticker. */
export function companyName(market: Pick<MarketInfo, "name">, earnings: MarketEarnings): string {
  return market.name ?? earnings.ticker;
}

/**
 * The ticket's note when an order opens or adds to a position in a market
 * that closes within 24 hours with the company's earnings release inside
 * the closure; null otherwise. It does not stop the order.
 */
export function ticketEarningsNotice(
  market: Pick<MarketInfo, "name" | "session">,
  earnings: MarketEarnings | null,
  now: number,
): string | null {
  if (!earnings) return null;
  const hold = holdThroughClose({ market, earnings, move: { kind: "unknown" }, now });
  if (hold?.window.kind !== "closing" || !hold.release) return null;
  const release = releaseSentence(companyName(market, earnings), hold.release, hold.window, now);
  return `${release} The price can jump when the market reopens.`;
}
