import type { CurveLevel, PriceCurve } from "@/lib/market-data/curve";
import { toFixedPoint } from "@/lib/trading/decimal";

export function levels(...pairs: [string, string][]): CurveLevel[] {
  return pairs.map(([price, size]) => ({ price: toFixedPoint(price), size: toFixedPoint(size) }));
}

/** Three levels a side about 5 bps apart, each about 50 of the quote token, around 150. */
export const SOL: PriceCurve = {
  sequence: 1,
  referencePrice: toFixedPoint("150"),
  reason: null,
  asks: levels(["150.08", "0.333"], ["150.16", "0.333"], ["150.24", "0.333"]),
  bids: levels(["149.92", "0.333"], ["149.84", "0.333"], ["149.76", "0.333"]),
};
