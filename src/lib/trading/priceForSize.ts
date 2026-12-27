import type { CurveLevel, PriceCurve } from "@/lib/market-data/curve";
import { BPS_SCALE, FIXED_POINT_SCALE, ceilDiv } from "./decimal";
import type { Side } from "./types";

/**
 * What the house maker's shown prices imply for an order of a given size.
 * Every figure is fixed-point at the trading scale (`decimal.ts`) and every
 * rounding goes against the trader, so an estimate never looks better than
 * the walk it comes from.
 */

/** The decimals the quote currency's sizes and costs are shown at. */
export const QUOTE_DISPLAY_DECIMALS = 2;

/** A size in the market's base units, or as a value in its quote currency. */
export interface SizeAmount {
  unit: "base" | "quote";
  amount: bigint;
}

export interface PriceForSize {
  /** The average fill price of the part with a shown price: a buyer's rounded up, a seller's down, at the display decimals. */
  averagePrice: bigint;
  /** The price of the furthest level the size reaches. */
  worstPrice: bigint;
  filledBase: bigint;
  /** The quote value of that part, rounded down. */
  filledQuote: bigint;
  /** The part of the size, in its own unit, that no shown price covers; zero when all of it is covered. */
  uncovered: bigint;
  /** The market price the distance is measured from (`marketPriceFor`). Null without one. */
  marketPrice: bigint | null;
  /** The average's distance from the market price in whole basis points, positive when worse for the trader, rounded toward worse. Null without a market price. */
  distanceBps: bigint | null;
  /** That distance as money over the filled part, rounded toward worse at the quote decimals. Null without a market price. */
  distanceCost: bigint | null;
}

export interface PriceForSizeInput {
  curve: PriceCurve;
  side: Side;
  size: SizeAmount;
  /** Only levels at this price or better are walked: a limit order's own price. */
  limitPrice?: bigint | null;
  /** At most this many levels are walked, best first; all of them when absent. */
  maxLevels?: number | null;
  /** The live mark, when a fresh one is known. */
  markPrice?: bigint | null;
  priceDecimals: number;
  quoteDecimals: number;
}

/**
 * The price a trader on `side` is measured against: of the live mark and the
 * curve's reference, whichever is worse for them (the lower for a buyer, the
 * higher for a seller), so a reference that lags the mark never makes a fill
 * look closer to the market than it is. Null with neither.
 */
export function marketPriceFor(
  curve: PriceCurve,
  side: Side,
  markPrice?: bigint | null,
): bigint | null {
  const known = [curve.referencePrice, markPrice ?? null].filter(
    (price): price is bigint => price !== null && price > 0n,
  );
  if (known.length === 0) return null;
  return known.reduce((best, price) =>
    (side === "buy" ? price < best : price > best) ? price : best,
  );
}

/** One unit of the last shown decimal, at the trading scale. */
function displayStep(decimals: number): bigint {
  const shown = Math.min(Math.max(Math.trunc(decimals), 0), 9);
  return 10n ** BigInt(9 - shown);
}

function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/** The levels a trader on `side` takes from, best first, cut at the limit price where there is one. */
export function levelsFor(
  curve: PriceCurve,
  side: Side,
  limitPrice?: bigint | null,
): readonly CurveLevel[] {
  const levels = side === "buy" ? curve.asks : curve.bids;
  if (limitPrice === null || limitPrice === undefined) return levels;
  return levels.filter((level) =>
    side === "buy" ? level.price <= limitPrice : level.price >= limitPrice,
  );
}

/**
 * How much of a level the quote still `left` (at the squared scale) takes: a
 * buyer gets the units rounded down and a seller gives them rounded up, so the
 * average is never better than the money allows.
 */
function takeForQuote(level: CurveLevel, left: bigint, side: Side): bigint {
  if (level.price * level.size <= left) return level.size;
  return side === "buy" ? left / level.price : ceilDiv(left, level.price);
}

/**
 * The price for `size` on `side`. A buyer walks the asks and a seller the
 * bids, best first, taking from each level until the size is covered or the
 * levels (at or better than `limitPrice`, at most `maxLevels` of them) run
 * out. Null when nothing fills: a size of zero or less, or no level to take
 * from.
 */
export function priceForSize(input: PriceForSizeInput): PriceForSize | null {
  const { curve, side, size, limitPrice, markPrice, priceDecimals, quoteDecimals } = input;
  if (size.amount <= 0n) return null;
  const target = targetOf(size);
  let filledBase = 0n;
  // Price times size: quote at the squared scale, exact.
  let spent = 0n;
  let worstPrice: bigint | null = null;
  let covered = false;
  const walked = levelsFor(curve, side, limitPrice).slice(0, input.maxLevels ?? undefined);
  for (const level of walked) {
    const take =
      size.unit === "base"
        ? minBigInt(level.size, target - filledBase)
        : takeForQuote(level, target - spent, side);
    if (take <= 0n) {
      covered = true;
      break;
    }
    filledBase += take;
    spent += level.price * take;
    worstPrice = level.price;
    if (take < level.size || (size.unit === "base" ? filledBase : spent) >= target) {
      covered = true;
      break;
    }
  }
  if (worstPrice === null) return null;

  const priceStep = displayStep(priceDecimals);
  const averageSteps =
    side === "buy" ? ceilDiv(spent, filledBase * priceStep) : spent / (filledBase * priceStep);
  const filledQuote = spent / FIXED_POINT_SCALE;
  const uncovered = covered ? 0n : size.amount - (size.unit === "base" ? filledBase : filledQuote);

  let distanceBps: bigint | null = null;
  let distanceCost: bigint | null = null;
  const marketPrice = marketPriceFor(curve, side, markPrice);
  if (marketPrice !== null) {
    const atMarket = marketPrice * filledBase;
    const adverse = side === "buy" ? spent - atMarket : atMarket - spent;
    distanceBps = ceilDiv(adverse * BPS_SCALE, atMarket);
    const quoteStep = displayStep(quoteDecimals);
    distanceCost = ceilDiv(adverse, quoteStep * FIXED_POINT_SCALE) * quoteStep;
  }

  return {
    averagePrice: averageSteps * priceStep,
    worstPrice,
    filledBase,
    filledQuote,
    uncovered,
    marketPrice,
    distanceBps,
    distanceCost,
  };
}

/** A distance in basis points as a percent with two decimals, without its sign: 8 reads "0.08%". */
export function bpsAsPercent(bps: bigint): string {
  const magnitude = bps < 0n ? -bps : bps;
  return `${magnitude / 100n}.${(magnitude % 100n).toString().padStart(2, "0")}%`;
}

/** Where the average sits against the market price: a distance worse for a buyer is above it, worse for a seller below it. Null at the market price. */
export function distanceDirection(side: Side, bps: bigint): "above" | "below" | null {
  if (bps === 0n) return null;
  return bps > 0n === (side === "buy") ? "above" : "below";
}

/** The size's own amount at the scale the walk adds up in: base units as they are, quote at the squared scale. */
function targetOf(size: SizeAmount): bigint {
  return size.unit === "base" ? size.amount : size.amount * FIXED_POINT_SCALE;
}
