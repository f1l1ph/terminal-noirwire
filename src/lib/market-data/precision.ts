import type { MarketInfo } from "./types";

/** How many fraction digits a decimal string actually carries, trailing zeros stripped (`"0.010000"` -> 2, `"1.000000"` -> 0). */
export function decimalPlaces(value: string): number {
  const dot = value.indexOf(".");
  if (dot === -1) return 0;
  const fraction = value.slice(dot + 1).replace(/0+$/, "");
  return fraction.length;
}

/** The decimals of the market's tick: the precision an order's price is built, checked and sent at. */
export function priceDecimalsOf(market: Pick<MarketInfo, "tickSize">): number {
  return decimalPlaces(market.tickSize);
}

/**
 * The decimals a price of this market is shown with, wherever it is shown:
 * the venue's own `priceDecimals` where it sends one, else the tick's. Never
 * fewer than the tick's, so an order price (always on the tick) is shown
 * exactly, never rounded. Order math keeps `priceDecimalsOf`.
 */
export function shownPriceDecimals(market: Pick<MarketInfo, "tickSize" | "priceDecimals">): number {
  return Math.max(market.priceDecimals ?? 0, priceDecimalsOf(market));
}

export function sizeDecimalsOf(market: Pick<MarketInfo, "lotSize">): number {
  return decimalPlaces(market.lotSize);
}
