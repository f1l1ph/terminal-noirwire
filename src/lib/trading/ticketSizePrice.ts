import type { PriceCurve } from "@/lib/market-data/curve";
import { levelsFor, priceForSize, type PriceForSize } from "./priceForSize";
import type { OrderType, Side } from "./types";

/** The order ticket's current size: its base quantity and that quantity's value in the quote currency. */
export interface TicketSize {
  quantity: bigint;
  notional: bigint;
}

export interface TicketSizePrice {
  orderType: OrderType;
  /** A market order: how much of the size has a shown price. A limit order: how much would fill now at the shown prices. */
  fill: "full" | "partial" | "none";
  /** Null only for a limit order no shown price reaches. */
  estimate: PriceForSize | null;
}

/**
 * What the ticket says about its order at the house maker's shown prices, or
 * null when it says nothing: no curve, no size, no price on the order's side,
 * or a limit order without a price yet. A market order whose side has prices
 * always gets some of them; a limit order may get none.
 */
export function ticketSizePrice(input: {
  curve: PriceCurve | null;
  side: Side;
  orderType: OrderType;
  quantity: bigint | null;
  /** A limit order's price, or a market order's worst price ("Fills up to"); levels beyond it are not priced. */
  limitPrice: bigint | null;
  priceDecimals: number;
  quoteDecimals: number;
}): TicketSizePrice | null {
  const { curve, side, orderType, quantity, limitPrice, priceDecimals, quoteDecimals } = input;
  if (!curve || quantity === null || quantity <= 0n) return null;
  if (levelsFor(curve, side).length === 0) return null;
  const limit = limitPrice !== null && limitPrice > 0n ? limitPrice : null;
  if (orderType === "limit" && limit === null) return null;
  const estimate = priceForSize({
    curve,
    side,
    size: { unit: "base", amount: quantity },
    limitPrice: limit,
    priceDecimals,
    quoteDecimals,
  });
  if (!estimate) return orderType === "limit" ? { orderType, fill: "none", estimate: null } : null;
  return { orderType, fill: estimate.uncovered > 0n ? "partial" : "full", estimate };
}
