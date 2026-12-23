import type { MarketInfo } from "../market-data/types";
import { marketDisplayName } from "../market-data/displayName";
import { isStale, STALE_MARK_MS } from "../market-data/selectors";
import { mulFixedPoint, toFixedPoint } from "./decimal";
import type { MarketLimits, NewOrderInput, Side } from "./types";

export type OrderFieldError =
  | "quantityRequired"
  | "quantityNotMultipleOfLot"
  | "quantityBelowMinimum"
  | "notionalBelowMinimum"
  | "priceRequired"
  | "priceNotMultipleOfTick"
  | "priceNotPositive"
  | "priceTooFarFromMark"
  | "bidAboveBand"
  | "askBelowBand"
  | "markUnavailable"
  | "markStale";

/** The furthest a submitted price (limit price or market bound) may sit from the current mark. */
export const MAX_LIMIT_PRICE_DEVIATION_BPS = 1000;

export interface OrderValidationResult {
  valid: boolean;
  errors: Partial<Record<"quantity" | "price", OrderFieldError>>;
}

function isMultipleOf(value: bigint, step: bigint): boolean {
  if (step <= 0n) return true;
  return value % step === 0n;
}

/** How far the live mark may move from the one an order was reviewed at before the review no longer stands. */
export const MAX_REVIEW_MARK_MOVE_BPS = 50;

export interface OrderMark {
  price: string;
  time: number;
}

/** Whether the mark has moved materially from `reviewedPrice`. An unreadable price on either side counts as moved. */
export function markMovedMaterially(reviewedPrice: string, livePrice: string | undefined): boolean {
  try {
    const reviewed = toFixedPoint(reviewedPrice);
    const live = toFixedPoint(livePrice ?? "");
    if (reviewed <= 0n) return true;
    const distance = live > reviewed ? live - reviewed : reviewed - live;
    return distance * 10_000n > reviewed * BigInt(MAX_REVIEW_MARK_MOVE_BPS);
  } catch {
    return true;
  }
}

function priceDeviationError(
  price: bigint,
  mark: OrderMark | null | undefined,
  now: number,
  allowStaleMark: boolean,
  side: Side | undefined,
  bandBps: number | undefined,
): OrderFieldError | null {
  let markPrice: bigint;
  try {
    markPrice = toFixedPoint(mark?.price ?? "");
  } catch {
    return "markUnavailable";
  }
  if (markPrice <= 0n) return "markUnavailable";
  if (!allowStaleMark && isStale(mark?.time, now, STALE_MARK_MS)) return "markStale";
  return distanceError(price, markPrice) ?? crossingBandError(price, markPrice, side, bandBps);
}

/**
 * Whether `priceText` is outside the crossing band around `markText` for
 * this side: a price the program would refuse. False when either price
 * cannot be read, which other checks catch.
 */
export function priceOutsideBand(
  side: Side,
  priceText: string,
  markText: string,
  bandBps: number,
): boolean {
  try {
    return (
      crossingBandError(toFixedPoint(priceText), toFixedPoint(markText), side, bandBps) !== null
    );
  } catch {
    return false;
  }
}

/** The program refuses a bid more than `bandBps` above the mark and an ask more than `bandBps` below it. */
function crossingBandError(
  price: bigint,
  mark: bigint,
  side: Side | undefined,
  bandBps: number | undefined,
): OrderFieldError | null {
  if (side === undefined || bandBps === undefined) return null;
  const band = BigInt(bandBps);
  if (side === "buy") return price * 10_000n > mark * (10_000n + band) ? "bidAboveBand" : null;
  return price * 10_000n < mark * (10_000n - band) ? "askBelowBand" : null;
}

function distanceError(price: bigint, mark: bigint): OrderFieldError | null {
  const distance = price > mark ? price - mark : mark - price;
  return distance * 10_000n > mark * BigInt(MAX_LIMIT_PRICE_DEVIATION_BPS)
    ? "priceTooFarFromMark"
    : null;
}

/**
 * Checks an order draft against the market's own settings: lot size (which
 * is also the minimum size sim-noirwire accepts; there is no separate
 * maximum in its wire contract) and tick size. Every order type requires a
 * price (see `NewOrderInput`), so the price check always runs. The price
 * must also sit within MAX_LIMIT_PRICE_DEVIATION_BPS of the mark, for a
 * limit order as much as a market one; without a usable, fresh mark (see
 * STALE_MARK_MS) there is nothing to check it against, so the order is
 * refused. `allowStaleMark` lets a stale mark through (the distance check
 * still runs against it) for an order the venue accepts without a fresh price.
 * Once the market account's own `limits` are known, the order must also meet
 * its minimum size, and a bid or ask (when `side` is given) must sit inside
 * its crossing band. The order's value must meet `minimumOrderValue`, from
 * the market list or those limits, whichever is known.
 */
export function validateOrder(
  input: Pick<NewOrderInput, "price" | "size"> & { side?: Side },
  market: MarketInfo,
  mark: OrderMark | null | undefined,
  now: number,
  allowStaleMark = false,
  limits?: Pick<MarketLimits, "bandBps" | "minSize" | "minNotional">,
): OrderValidationResult {
  const errors: OrderValidationResult["errors"] = {};
  const minimumValue = minimumOrderValue(market, limits);

  const quantityText = input.size?.trim();
  if (!quantityText) {
    errors.quantity = "quantityRequired";
  } else {
    let quantity: bigint;
    try {
      quantity = toFixedPoint(quantityText);
    } catch {
      quantity = -1n;
    }
    const lot = toFixedPoint(market.lotSize);
    const chainMinimum = limits ? toFixedPoint(limits.minSize) : 0n;
    const minimum = chainMinimum > lot ? chainMinimum : lot;
    if (quantity <= 0n) {
      errors.quantity = "quantityRequired";
    } else if (!isMultipleOf(quantity, lot)) {
      errors.quantity = "quantityNotMultipleOfLot";
    } else if (quantity < minimum) {
      errors.quantity = "quantityBelowMinimum";
    } else if (
      minimumValue !== null &&
      orderValueBelowMinimum(quantity, input.price, minimumValue)
    ) {
      errors.quantity = "notionalBelowMinimum";
    }
  }

  const priceText = input.price?.trim();
  if (!priceText) {
    errors.price = "priceRequired";
  } else {
    try {
      const price = toFixedPoint(priceText);
      const tick = toFixedPoint(market.tickSize);
      if (price <= 0n) {
        errors.price = "priceNotPositive";
      } else if (!isMultipleOf(price, tick)) {
        errors.price = "priceNotMultipleOfTick";
      } else {
        const deviation = priceDeviationError(
          price,
          mark,
          now,
          allowStaleMark,
          input.side,
          limits?.bandBps,
        );
        if (deviation) errors.price = deviation;
      }
    } catch {
      errors.price = "priceNotMultipleOfTick";
    }
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

function readableAmount(text: string): bigint | null {
  try {
    return toFixedPoint(text);
  } catch {
    return null;
  }
}

/**
 * The smallest order value the market takes, in its quote asset: the larger
 * of the minimum the market list states and the one its account states, or
 * null when neither is known (or readable), when no value is enforced here.
 */
export function minimumOrderValue(
  market: Pick<MarketInfo, "minOrderNotional">,
  limits?: Pick<MarketLimits, "minNotional">,
): string | null {
  let largest: { text: string; value: bigint } | null = null;
  for (const text of [market.minOrderNotional, limits?.minNotional]) {
    const value = text === undefined ? null : readableAmount(text);
    if (text !== undefined && value !== null && (largest === null || value > largest.value)) {
      largest = { text, value };
    }
  }
  return largest?.text ?? null;
}

/** Whether price times size falls under the market's minimum order value; an unreadable price is left to the price check. */
function orderValueBelowMinimum(
  quantity: bigint,
  priceText: string | undefined,
  minNotional: string,
) {
  try {
    const value = mulFixedPoint(quantity, toFixedPoint(priceText ?? ""));
    return value < toFixedPoint(minNotional);
  } catch {
    return false;
  }
}

function plainNumber(text: string): string {
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

/**
 * Plain-language text for a field error, per the design review: never a raw
 * validation code. `limits` supplies the numbers the market account states.
 */
export function describeFieldError(
  error: OrderFieldError,
  market: MarketInfo,
  limits?: Pick<MarketLimits, "bandBps" | "minSize" | "minNotional">,
): string {
  const bandPercent = limits ? `${limits.bandBps / 100}%` : "the allowed distance";
  switch (error) {
    case "quantityRequired":
      return `Enter a quantity in ${market.base}.`;
    case "quantityNotMultipleOfLot":
      return `Use increments of ${market.lotSize} ${market.base}.`;
    case "quantityBelowMinimum":
      return `Minimum order is ${plainNumber(limits ? limits.minSize : market.lotSize)} ${market.base}.`;
    case "notionalBelowMinimum":
      return `Minimum order value is ${plainNumber(minimumOrderValue(market, limits) ?? "0")} ${market.quote}. Raise the size or the price.`;
    case "bidAboveBand":
      return `A buy can be at most ${bandPercent} above the mark price.`;
    case "askBelowBand":
      return `A sell can be at most ${bandPercent} below the mark price.`;
    case "priceRequired":
      return `Enter a price in ${market.quote}.`;
    case "priceNotPositive":
      return `Price must be above zero.`;
    case "priceNotMultipleOfTick":
      return `Use increments of ${market.tickSize} ${market.quote}.`;
    case "priceTooFarFromMark":
      return `Price is more than ${MAX_LIMIT_PRICE_DEVIATION_BPS / 100}% away from the current price. Check for a typo.`;
    case "markStale":
      return `The current price of ${marketDisplayName(market.id)} is too old. Wait for a fresh price.`;
    case "markUnavailable":
      return `There is no price for ${marketDisplayName(market.id)} yet, so this order cannot be checked. Your funds are safe. It works as soon as prices load.`;
  }
}

/**
 * Translates a venue rejection reason (sim-noirwire's `MemoryVenue`, exact
 * strings read from its source) into a plain sentence. An unrecognised
 * reason still reads as a rejection, verbatim, rather than silently
 * swallowing new venue wording.
 */
export function describeRejectReason(reason: string): string {
  const known: Record<string, string> = {
    "unknown market": "This market is not available.",
    "trader not open": "This wallet is not open yet. Try again in a moment.",
    "size must be positive": "Quantity must be above zero.",
    "size must be a multiple of the lot size": "Quantity must be a whole number of lots.",
    "market order requires a worst price": "A market order needs a maximum or minimum price.",
    "price must be positive": "Price must be above zero.",
    "price must be a multiple of the tick size": "Price must align to the market's tick size.",
    "insufficient balance": "Venue rejected this order: insufficient balance. No fill occurred.",
    "insufficient margin": "Venue rejected this order: insufficient margin. No fill occurred.",
    "would cross the book":
      "This price would fill immediately; a resting order cannot cross the book.",
    "no price available": "The venue has no mark price for this market yet.",
    "stale price": "The venue's mark price is too old to open new exposure right now.",
    "reduce-only: no position to reduce": "There is no open position for reduce-only to close.",
  };
  return known[reason] ?? `Venue rejected this order: ${reason}. No fill occurred.`;
}
