import { formatDecimal } from "../format";
import { toFixedPoint } from "./decimal";
import { levelsFor, priceForSize, type PriceForSize, type PriceForSizeInput } from "./priceForSize";
import type { TicketSizePrice } from "./ticketSizePrice";
import type { NewOrderInput, OrderType, PlaceOrderResult, Side } from "./types";

/**
 * The most resting orders one order fills against on the next layout; the rest
 * of the order is cancelled. A call takes at most 15 steps, every order gives up
 * two of them and one more on a market with an extension, and a fill takes two.
 */
export const MAKERS_PER_ORDER = 6;

/** The most resting orders one order fills against on the layout the exchange runs, or null where there is no such limit. */
export function makersPerOrder(nextLayout: boolean): number | null {
  return nextLayout ? MAKERS_PER_ORDER : null;
}

export interface PriceWithinFillLimit {
  estimate: PriceForSize | null;
  /** True when the walk stopped at `makersPerOrder` shown prices while more were inside the order's own price and part of the size had no price: that part would not fill in this order. */
  cutByFillLimit: boolean;
}

/** The price for a size as one order fills it: through at most `makersPerOrder` shown prices, each counted as one resting order, where the exchange has that limit. */
export function priceWithinFillLimit(
  input: Omit<PriceForSizeInput, "maxLevels"> & { makersPerOrder: number | null },
): PriceWithinFillLimit {
  const { makersPerOrder: makers, ...walk } = input;
  const estimate = priceForSize({ ...walk, maxLevels: makers });
  const capped =
    makers !== null && levelsFor(walk.curve, walk.side, walk.limitPrice).length > makers;
  return { estimate, cutByFillLimit: capped && estimate !== null && estimate.uncovered > 0n };
}

const WHY = `one order fills against at most ${MAKERS_PER_ORDER} resting orders`;

/** Why the rest of an order that filled in part was cancelled. */
export const FILL_LIMIT_REASON = `The rest was cancelled because ${WHY}.`;

/** Why an order that ended at the limit with nothing filled was cancelled. */
export const FILL_LIMIT_NOTHING_REASON = `Nothing filled. The order was cancelled because ${WHY}.`;

/** The ticket's line under a size more than one order can fill. */
export const FILL_LIMIT_LINE = `The rest will not fill in this order: ${WHY}.`;

/** The size one order can fill at the shown prices, in whole lots, where the limit cut the ticket's size; null otherwise. */
export function fillableSize(result: TicketSizePrice, lot: bigint): bigint | null {
  if (!result.cutByFillLimit || !result.estimate || lot <= 0n) return null;
  const size = (result.estimate.filledBase / lot) * lot;
  return size > 0n ? size : null;
}

/** How much of a sent order filled and how much is left, where it ended at the limit with some of each; null otherwise. */
export function fillLimitRest(result: PlaceOrderResult): { filled: string; rest: string } | null {
  if (!result.endedAtFillLimit) return null;
  if (toFixedPoint(result.filledSize) <= 0n || toFixedPoint(result.remainingSize) <= 0n) {
    return null;
  }
  return { filled: result.filledSize, rest: result.remainingSize };
}

/** The ticket's notice for an order that ended at the limit. */
export function fillLimitNotice(
  ended: { filled: string },
  baseName: string,
  sizeDecimals: number,
): string {
  return `${formatDecimal(ended.filled, sizeDecimals)} ${baseName} filled. ${FILL_LIMIT_REASON}`;
}

export interface RestPrefill {
  side: Side;
  type: OrderType;
  /** A limit order's own price; null for a market order, whose worst price follows the mark again. */
  price: string | null;
  size: string;
  reduceOnly: boolean;
}

/** The rest of a sent order as the ticket is filled in again with it, to check and send by hand. */
export function restPrefill(sent: NewOrderInput, rest: string): RestPrefill {
  return {
    side: sent.side,
    type: sent.type,
    price: sent.type === "limit" ? sent.price : null,
    size: rest,
    reduceOnly: sent.reduceOnly === true,
  };
}
