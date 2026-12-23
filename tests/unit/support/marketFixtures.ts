import type { MarketInfo } from "@/lib/market-data/types";

/** The SOL perpetual at a mark of 150, with `overrides` applied. */
export function solPerp(overrides: Partial<MarketInfo> = {}): MarketInfo {
  return {
    id: "NSOL-PERP",
    kind: "perp",
    base: "SOL",
    quote: "nUSD",
    tickSize: "0.010000",
    lotSize: "0.001000",
    maxLeverage: 5,
    markPrice: "150.000000",
    markPriceUpdatedAtMs: 0,
    change24hPercent: 0,
    volume24h: "0",
    openInterest: "0",
    ...overrides,
  };
}
