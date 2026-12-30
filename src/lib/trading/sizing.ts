import { closedTicketText, type SessionNow } from "../market-data/session";
import { QUOTE_DECIMALS } from "../rollup/markets";
import { abs, FIXED_POINT_SCALE, fromFixedPoint, toFixedPoint } from "./decimal";
import { ASSUMED_TAKER_FEE_BPS, estimateOrderCost, orderMarginBps } from "./risk";
import type { OpenOrder, Side } from "./types";

export interface FundsShortfall {
  /** Which balance falls short: the base asset for a spot sell, the quote asset for everything else. */
  asset: "base" | "quote";
  needed: string;
  available: string;
}

export interface OrderFunds {
  /** Quote the order takes out of the available balance, fixed-point: nothing for a spot sell, which spends the base asset. */
  requiredQuote: bigint;
  /** Initial margin the order adds, fixed-point: zero when it does not grow the worst-case exposure. Perp only. */
  marginQuote: bigint;
  /** A reduce-only order that still raises the worst-case size, so the free balance matters to it. */
  reduceOnlyGrows: boolean;
  shortfall: FundsShortfall | null;
}

/** The trader's exposure on the order's market, in base units. */
export interface MarketExposure {
  /** Signed position size: positive long, negative short. */
  position: string;
  /** Total remaining size of resting buy orders. */
  openBids?: string;
  /** Total remaining size of resting sell orders. */
  openAsks?: string;
}

/** The trader's exposure on `market`: its signed position and the remaining size of its resting orders there, by side. */
export function marketExposure(
  market: string,
  position: string,
  openOrders: readonly OpenOrder[],
): MarketExposure {
  const resting = (side: Side) =>
    openOrders
      .filter((order) => order.market === market && order.side === side)
      .reduce((sum, order) => sum + toFixedPoint(order.remainingSize), 0n);
  return {
    position,
    openBids: fromFixedPoint(resting("buy"), 9),
    openAsks: fromFixedPoint(resting("sell"), 9),
  };
}

/** The larger of the position plus every resting buy and the position minus every resting sell, in absolute terms, fixed-point. */
export function worstCaseLots(base: bigint, bids: bigint, asks: bigint): bigint {
  const up = abs(base + bids);
  const down = abs(base - asks);
  return up > down ? up : down;
}

/**
 * How much the order grows the market's worst-case size, where worst case is
 * the larger of the position plus every resting buy and the position minus
 * every resting sell, in absolute terms. The order counts as resting in full.
 */
function worstCaseIncrease(side: Side, quantity: bigint, exposure: MarketExposure): bigint {
  const base = toFixedPoint(exposure.position);
  const bids = toFixedPoint(exposure.openBids ?? "0");
  const asks = toFixedPoint(exposure.openAsks ?? "0");
  const before = worstCaseLots(base, bids, asks);
  const after =
    side === "buy"
      ? worstCaseLots(base, bids + quantity, asks)
      : worstCaseLots(base, bids, asks + quantity);
  return after > before ? after - before : 0n;
}

/**
 * What an order draws on and whether the account covers it. A spot sell
 * spends the base asset it sells; a spot buy spends quote for the notional
 * and fee; a perp order, either side, needs quote for its fee and margin.
 * The venue takes margin at the market's fixed ratio (`maxLeverage`),
 * whatever leverage the form displays.
 */
export function orderFunds(params: {
  mode: "perp" | "spot";
  side: Side;
  quantity: string;
  price: string;
  /** Perp only: the market's mark, which the venue prices margin at. Defaults to `price`. */
  markPrice?: string;
  maxLeverage: number;
  availableQuote: string;
  availableBase?: string;
  /** Perp only: the trader's exposure on this market. Without it the order is treated as opening fresh. */
  exposure?: MarketExposure;
  /** Perp only: capped to the position and charged only if it still raises the worst-case size. */
  reduceOnly?: boolean;
  /** The market account's initial margin ratio in basis points; implied by `maxLeverage` when absent. */
  imBps?: number;
  /** The market account's taker fee in basis points; the assumed one when absent. */
  takerFeeBps?: number;
}): OrderFunds {
  if (params.mode === "spot" && params.side === "sell") {
    const available = params.availableBase ?? "0";
    const covered = toFixedPoint(params.quantity) <= toFixedPoint(available);
    return {
      requiredQuote: 0n,
      marginQuote: 0n,
      reduceOnlyGrows: false,
      shortfall: covered ? null : { asset: "base", needed: params.quantity, available },
    };
  }
  if (params.mode === "perp") return perpFunds(params);
  const cost = estimateOrderCost({
    side: params.side,
    quantity: params.quantity,
    price: params.price,
    leverage: params.maxLeverage,
    maxLeverage: params.maxLeverage,
    takerFeeBps: params.takerFeeBps,
  });
  const requiredQuote = cost.notional + cost.fee;
  return fundsOutcome(requiredQuote, 0n, false, params.availableQuote);
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

const BPS = 10_000n;

/** One quote atom at the fixed-point scale: the venue charges fees in whole atoms. */
const QUOTE_ATOM = FIXED_POINT_SCALE / 10n ** BigInt(QUOTE_DECIMALS);

function ceilToQuoteAtom(amount: bigint): bigint {
  return ceilDiv(amount, QUOTE_ATOM) * QUOTE_ATOM;
}

/**
 * A perp order the way the venue judges it. A resting order counts in full as
 * a bid or ask. A reduce-only order is capped to the position and judged as
 * filled in full, and asks for funds only if that raises the worst-case size
 * (resting orders on its side can). Margin is priced at the mark, the fee at
 * the order price, and both round up so the form is never looser.
 */
function perpFunds(params: {
  side: Side;
  quantity: string;
  price: string;
  markPrice?: string;
  maxLeverage: number;
  availableQuote: string;
  exposure?: MarketExposure;
  reduceOnly?: boolean;
  imBps?: number;
  takerFeeBps?: number;
}): OrderFunds {
  const exposure = params.exposure ?? { position: "0" };
  const base = toFixedPoint(exposure.position);
  const bids = toFixedPoint(exposure.openBids ?? "0");
  const asks = toFixedPoint(exposure.openAsks ?? "0");
  let quantity = toFixedPoint(params.quantity);
  let grown: bigint;
  if (params.reduceOnly) {
    const room = abs(base);
    if (quantity > room) quantity = room;
    const filled = params.side === "buy" ? base + quantity : base - quantity;
    const before = worstCaseLots(base, bids, asks);
    const after = worstCaseLots(filled, bids, asks);
    grown = after > before ? after - before : 0n;
    if (grown === 0n) return fundsOutcome(0n, 0n, false, params.availableQuote);
  } else {
    grown = worstCaseIncrease(params.side, quantity, exposure);
  }
  const price = toFixedPoint(params.price);
  const mark = toFixedPoint(params.markPrice ?? params.price);
  const marginBps = BigInt(orderMarginBps(params.imBps, params.maxLeverage));
  const marginQuote = ceilDiv(grown * mark * marginBps, FIXED_POINT_SCALE * BPS);
  const notional = ceilDiv(quantity * price, FIXED_POINT_SCALE);
  const feeBps = BigInt(params.takerFeeBps ?? ASSUMED_TAKER_FEE_BPS);
  const fee = ceilToQuoteAtom(ceilDiv(notional * feeBps, BPS));
  return fundsOutcome(
    fee + marginQuote,
    marginQuote,
    params.reduceOnly === true,
    params.availableQuote,
  );
}

function fundsOutcome(
  requiredQuote: bigint,
  marginQuote: bigint,
  grows: boolean,
  availableQuote: string,
): OrderFunds {
  const covered = requiredQuote <= toFixedPoint(availableQuote);
  return {
    requiredQuote,
    marginQuote,
    reduceOnlyGrows: grows,
    shortfall: covered
      ? null
      : {
          asset: "quote",
          needed: fromFixedPoint(requiredQuote, 6),
          available: availableQuote,
        },
  };
}

/**
 * Whether an unpriced collateral figure stops the order. A perp reduce-only
 * order that does not raise the worst-case size never looks at the free
 * balance, so it goes ahead; every other order waits for the figure.
 */
export function unknownCollateralBlocks(params: {
  availableUnknown: boolean;
  isPerp: boolean;
  reduceOnly: boolean;
  reduceOnlyGrows?: boolean;
}): boolean {
  return (
    params.availableUnknown && !(params.isPerp && params.reduceOnly && !params.reduceOnlyGrows)
  );
}

const VIEW_ONLY_NOTICE = "You can follow this market here, but not trade it.";

const CLOSED_WITH_POSITION_NOTE =
  "An order that only closes your position waits for the opening too, so it can be closed once the market reopens.";

/**
 * The one sentence that stops every order in this market, or null while
 * orders can go ahead: the market is listed here for viewing only, or it is
 * outside its trading session. Unlike a stale mark, neither lets even an
 * order that closes a position through. A trader holding a position is told
 * so, since an order that only closes it waits for the opening too.
 */
export function marketOrdersBlock(params: {
  viewOnly: boolean;
  session: SessionNow;
  now: number;
  holdsPosition?: boolean;
}): string | null {
  if (params.viewOnly) return VIEW_ONLY_NOTICE;
  if (params.session.open) return null;
  const closed = closedTicketText(params.session.opensAtMs, params.now);
  return params.holdsPosition ? `${closed} ${CLOSED_WITH_POSITION_NOTE}` : closed;
}

/**
 * Whether a stale mark stops the order. The venue takes a perp reduce-only
 * order on a stale price while it cannot raise the worst-case size, so only
 * that order, with its funds known not to grow, goes ahead; every other
 * order waits for a fresh mark.
 */
export function staleMarkBlocks(params: {
  markStale: boolean;
  isPerp: boolean;
  reduceOnly: boolean;
  reduceOnlyGrows?: boolean;
}): boolean {
  return (
    params.markStale && !(params.isPerp && params.reduceOnly && params.reduceOnlyGrows === false)
  );
}

/**
 * Whether kept (not live) market settings stop the order. Its margin would be
 * estimated from settings that may have changed since they were kept, so only
 * an order that cannot grow a position goes ahead, by the same rule as a
 * stale mark.
 */
export function keptSettingsBlock(params: {
  closingOnly: boolean;
  isPerp: boolean;
  reduceOnly: boolean;
  reduceOnlyGrows?: boolean;
}): boolean {
  return staleMarkBlocks({ ...params, markStale: params.closingOnly });
}

/**
 * The warning shown while a reduce-only order goes ahead on an old mark. On
 * the next layout each of its fills may only shrink the resting order's owner,
 * so it passes orders that would grow a position and may fill in part or not
 * at all; on the current layout the venue checks the price against its own
 * current one, so the order can be refused if the market has moved.
 */
export function staleReduceOnlyNotice(ageText: string | null, nextLayout: boolean): string {
  const risk = nextLayout
    ? "A close only fills against orders that also close a position, so part or all of it may not fill."
    : "A close can still go through, but it may be refused if the market has moved.";
  return `The price is ${ageText ?? "too"} old. ${risk} Wait for a fresh price to be safe.`;
}
