import type { PriceCurve } from "@/lib/market-data/curve";
import { levelsFor, priceForSize, type PriceForSize } from "./priceForSize";
import type { OrderType, Side } from "./types";

/** The order ticket's current size: its side, base quantity, that quantity's value in the quote currency, and the price no level beyond is priced (`ticketSizePrice`'s `limitPrice`). */
export interface TicketSize {
  side: Side;
  quantity: bigint;
  notional: bigint;
  limitPrice: bigint | null;
}

export interface TicketSizePrice {
  orderType: OrderType;
  /** A market order: how much of the size has a shown price inside its worst price. A limit order: how much would fill now at the shown prices. */
  fill: "full" | "partial" | "none";
  /** True when shown prices beyond the order's own price were left out and the size is not all covered: what does not fit stops at that price, not at the end of the shown prices. */
  cutByPrice: boolean;
  /** True when the walk stopped at the most resting orders one order fills against while more shown prices were inside the order's own price: what does not fit would not fill in this order. */
  cutByFillLimit: boolean;
  /** Null when no shown price is inside the order's own price. */
  estimate: PriceForSize | null;
}

/**
 * What the ticket says about its order at the house maker's shown prices, or
 * null when it says nothing: no curve, no size, no price on the order's side,
 * or a limit order without a price yet.
 */
export function ticketSizePrice(input: {
  curve: PriceCurve | null;
  side: Side;
  orderType: OrderType;
  quantity: bigint | null;
  /** A limit order's price, or a market order's worst price ("Fills up to"); levels beyond it are not priced. */
  limitPrice: bigint | null;
  /** The live mark, when a fresh one is known. */
  markPrice?: bigint | null;
  priceDecimals: number;
  quoteDecimals: number;
  /** The most resting orders one order fills against, where the exchange has such a limit; each shown price is counted as one. */
  makersPerOrder?: number | null;
}): TicketSizePrice | null {
  const { curve, side, orderType, quantity, limitPrice, markPrice } = input;
  if (!curve || quantity === null || quantity <= 0n) return null;
  const shown = levelsFor(curve, side);
  if (shown.length === 0) return null;
  const limit = limitPrice !== null && limitPrice > 0n ? limitPrice : null;
  if (orderType === "limit" && limit === null) return null;
  const inside = levelsFor(curve, side, limit).length;
  const leftOut = inside < shown.length;
  const makers = input.makersPerOrder ?? null;
  const capped = makers !== null && inside > makers;
  const estimate = priceForSize({
    curve,
    side,
    size: { unit: "base", amount: quantity },
    limitPrice: limit,
    maxLevels: makers,
    markPrice,
    priceDecimals: input.priceDecimals,
    quoteDecimals: input.quoteDecimals,
  });
  if (!estimate) {
    return { orderType, fill: "none", cutByPrice: leftOut, cutByFillLimit: false, estimate: null };
  }
  const partial = estimate.uncovered > 0n;
  return {
    orderType,
    fill: partial ? "partial" : "full",
    cutByPrice: partial && leftOut && !capped,
    cutByFillLimit: partial && capped,
    estimate,
  };
}
