import { formatDuration } from "../format";
import { FILL_LIMIT_NOTHING_REASON, FILL_LIMIT_REASON } from "../trading/fillLimit";
import type {
  CancelResult,
  OrderStatus,
  PlaceOrderResult,
  Side,
  TransferResult,
} from "../trading/types";
import {
  describeProgramError,
  describeTransactionError,
  PROGRAM_ERROR,
  programNumberOf,
  type RefusalContext,
} from "./refusals";
import { isKeysRecovering, keysRecoveringText } from "./recovering";
import type { MarketUnits } from "./units";
import { lotsToSize } from "./units";
import {
  ALL_KEYS_BUSY_MESSAGE,
  MAX_SKIPS,
  OrderInvalid,
  OutcomeUnknown,
  RESULT_STATUS_CODE,
  TransactionFailed,
  type OrderResult,
  type Placed,
  type Settled,
  type Timing,
} from "./sdk";

const EXPIRED_NOT_PLACED_REASON =
  "Expired, not placed. The venue never ran this order; its order key is free again.";
const ALL_SLOTS_BUSY_REASON =
  "All four of this wallet's order-key slots are busy right now. Wait for one to free up, then try again.";
const NOTHING_TO_CANCEL_REASON =
  "Nothing to cancel: the order already filled, expired or was cancelled.";
const ORDER_REFUSED_REASON =
  "The exchange refused this order. Nothing was charged and nothing filled. Try again in a moment.";
const CANCEL_REFUSED_REASON =
  "The exchange did not accept the cancel. Your orders are unchanged. Try again in a moment.";
/** Only for a status number the exchange's client does not define. */
export const UNRECOGNISED_RESULT_REASON =
  "The exchange gave an answer this terminal does not recognise. Check your open orders and positions before trying again.";
const DONE_WITHOUT_DETAIL_REASON =
  "The exchange marked this order done without its usual detail. Check your open orders and positions to see what happened.";

/** Shown when a pending call's answer never arrived, so what became of it is not known. */
export const UNCONFIRMED_OUTCOME_REASON =
  "We could not confirm what happened to this request. Check your positions and open orders before trying again. Nothing will be sent again automatically.";

/** Shown when the order keys were refused twice with this device's own keys still in the view: another tab is using this account. */
export const KEYS_IN_USE_ELSEWHERE_REASON =
  "This account is being used in another tab or on another device, so this did not go through. Nothing was charged.";

/** Shown when a key action is refused on this device without sending anything, because the account's order keys are another device's. */
export const KEYS_AWAY_REASON = "Trading is on another device. Nothing was sent.";

/** Shown when this tab's keys fell behind the ones another tab of this browser installed and picking them up again failed: nothing was sent a second time. */
export const KEYS_REBUILD_FAILED_REASON =
  "This tab could not pick up the account's trading keys again. Reload the page and try again. Nothing was sent.";

/** Shown when a reduce-only order was refused because the position is already gone or smaller. */
export const POSITION_ALREADY_REDUCED_REASON =
  "Your position was already closed or reduced, possibly by liquidation, so this order did not run. Check your positions and balance.";

export const UNCONFIRMED_PLACE_RESULT: PlaceOrderResult = {
  orderId: "",
  tag: "",
  status: "rejected",
  filledSize: "0",
  remainingSize: "0",
  reason: UNCONFIRMED_OUTCOME_REASON,
};

/** A failed transaction's refusal, or one written to the result ring, carrying the program's number; null for anything else. */
export function refusalNumberOf(error: unknown): number | null {
  return error instanceof TransactionFailed ? programNumberOf(error.code) : null;
}

/** The program's number when a result is a refusal, else null. */
export function resultRefusalNumber(result: OrderResult): number | null {
  return result.status === RESULT_STATUS_CODE.refused ? result.code : null;
}

/** `keys.take()`'s own synchronous refusal, thrown before anything is sent, when every slot is already lent to another in-flight call. */
function isAllKeysBusy(error: unknown): boolean {
  return error instanceof Error && error.message === ALL_KEYS_BUSY_MESSAGE;
}

/**
 * Maps the program's own outcome (RULES.md section 3: a book-dependent
 * refusal is never an error, it is a result only the trader can read) onto
 * this terminal's existing `OrderStatus` wire enum (open / filled /
 * partiallyFilled / cancelled / rejected), so the witness rail needs no new
 * step types for rollup mode. `orderId` is the order's sequence number as a
 * decimal string when one was assigned (a resting or partially-filled
 * order), so a per-order cancel can reference it; otherwise empty.
 * `sentAtMs`/`resultAtMs` (the package's `Timing`, both `performance.now()`)
 * let the caller compute a more precise speed figure against its own click
 * timestamp than wrapping the whole call. `expiresAtMs` is this device's own
 * clock reading of when the order can no longer run (the caller's own
 * `expirySeconds` added to when it sent the call) - needed only for the
 * `unknown` branch, since neither `Placed` nor `Settled` carries it.
 * `market` words a refusal: the market's own price age limit and kind.
 */
export function placedToResult(
  placed: Placed,
  units: MarketUnits,
  sizeDecimals: number,
  expiresAtMs?: number,
  market: RefusalContext = {},
): PlaceOrderResult {
  if (placed.outcome === "unknown") {
    const unknownAtMs = Date.now();
    return {
      orderId: "",
      tag: "",
      status: "open",
      filledSize: "0",
      remainingSize: "0",
      reason: "Checking with the venue. Do not resend yet.",
      sentAtMs: placed.sentAt,
      pending: {
        expiresAtMs: expiresAtMs ?? Date.now(),
        settled: placed.settled
          .then((settled) => settledToResult(settled, units, sizeDecimals, market, unknownAtMs))
          .catch(() => UNCONFIRMED_PLACE_RESULT),
      },
    };
  }
  return settledToResult(placed, units, sizeDecimals, market);
}

/**
 * `unknownAtMs`, when given, means this result is what an `unknown` outcome
 * settled to: a `placed` branch then gets a "landed late" note (how long
 * after the device gave up it actually showed in the view).
 */
function settledToResult(
  settled: Settled,
  units: MarketUnits,
  sizeDecimals: number,
  market: RefusalContext,
  unknownAtMs?: number,
): PlaceOrderResult {
  if (settled.outcome === "expired") {
    return {
      orderId: "",
      tag: "",
      status: "rejected",
      filledSize: "0",
      remainingSize: "0",
      reason: EXPIRED_NOT_PLACED_REASON,
      sentAtMs: settled.sentAt,
    };
  }
  return ranToResult(settled.result, settled, units, sizeDecimals, market, unknownAtMs);
}

/** An order that ran, whichever way its result reached this device. */
function ranToResult(
  result: OrderResult,
  timing: Timing,
  units: MarketUnits,
  sizeDecimals: number,
  market: RefusalContext,
  unknownAtMs?: number,
): PlaceOrderResult {
  const filledSize = lotsToSize(units, result.filled, sizeDecimals);
  const restedSize = lotsToSize(units, result.rested, sizeDecimals);
  const cancelledSize = lotsToSize(units, result.cancelled, sizeDecimals);
  const orderId = result.rested > 0n || result.orderSeq > 0n ? result.orderSeq.toString() : "";

  const { status, reason } = describeStatus(result, filledSize, market);
  const landedLateNote =
    unknownAtMs !== undefined
      ? `Landed late, about ${formatDuration(Date.now() - unknownAtMs)} after the venue first seemed unresponsive.`
      : null;
  return {
    orderId,
    tag: "",
    status,
    filledSize,
    remainingSize: result.rested > 0n ? restedSize : cancelledSize,
    reason: [reason, landedLateNote].filter(Boolean).join(" ") || null,
    sentAtMs: timing.sentAt,
    resultAtMs: timing.resultAt,
    ...(endedAtFillLimit(result, market) ? { endedAtFillLimit: true } : {}),
    ...(restCancelled(result) ? { restCancelled: true } : {}),
  };
}

function restCancelled(result: OrderResult): boolean {
  return result.filled > 0n && result.rested === 0n && result.cancelled > 0n;
}

function endedAtFillLimit(result: OrderResult, market: RefusalContext): boolean {
  return (
    market.makerLimit === true && result.status === RESULT_STATUS_CODE.remainderCancelledStepLimit
  );
}

function stepLimitReason(filledAny: boolean, market: RefusalContext): string {
  if (market.makerLimit) return filledAny ? FILL_LIMIT_REASON : FILL_LIMIT_NOTHING_REASON;
  return `${nothingFilledLead(filledAny)}The remainder was cancelled: this order crossed the venue's per-order fill limit.`;
}

/**
 * `placeOrder` throws instead of returning an outcome for three cases:
 * `OrderInvalid` when the order would be refused on the market's own public
 * settings alone, checked before anything is signed; `TransactionFailed`
 * when the transaction landed on chain and the program refused it; and a
 * plain `Error` from `keys.take()` when every one of the four order-key
 * slots is already lent to another in-flight call. All three are certain,
 * immediate outcomes (nothing to await), mapped to the witness rail's
 * ordinary rejected state with a plain sentence, exactly like a
 * book-dependent refusal, rather than surfacing as a raw thrown error.
 * `OutcomeUnknown` is NOT handled here - it is not certain, and the caller
 * (`RollupTradingClient.placeOrder`) maps it to a pending result instead,
 * through `placeUnknownToResult`.
 */
export function thrownToResult(
  error: unknown,
  market: RefusalContext = {},
): PlaceOrderResult | null {
  if (error instanceof OrderInvalid) {
    return {
      orderId: "",
      tag: "",
      status: "rejected",
      filledSize: "0",
      remainingSize: "0",
      reason: describeOrderInvalid(error.reason),
    };
  }
  if (error instanceof TransactionFailed) {
    return {
      orderId: "",
      tag: "",
      status: "rejected",
      filledSize: "0",
      remainingSize: "0",
      reason:
        error.code === null
          ? "Refused by the venue. No fill occurred."
          : (describeTransactionError(error.code, market) ?? ORDER_REFUSED_REASON),
    };
  }
  if (isAllKeysBusy(error)) {
    return {
      orderId: "",
      tag: "",
      status: "rejected",
      filledSize: "0",
      remainingSize: "0",
      reason: ALL_SLOTS_BUSY_REASON,
    };
  }
  if (isKeysRecovering(error)) {
    return {
      orderId: "",
      tag: "",
      status: "rejected",
      filledSize: "0",
      remainingSize: "0",
      reason: keysRecoveringText(error.readyAtMs, Date.now()),
    };
  }
  return null;
}

/**
 * `placeOrder` throws `OutcomeUnknown` when a send or a read failed after
 * the signed order went out: the order may still run, so this is the same
 * pending result an `unknown` outcome gets, never a reason to send again.
 * Its `settled` resolves to the order's result, or to null once it can no
 * longer run.
 */
export function placeUnknownToResult(
  error: unknown,
  units: MarketUnits,
  sizeDecimals: number,
  expiresAtMs: number,
  market: RefusalContext = {},
): PlaceOrderResult | null {
  if (!(error instanceof OutcomeUnknown)) return null;
  const unknownAtMs = Date.now();
  return {
    orderId: "",
    tag: "",
    status: "open",
    filledSize: "0",
    remainingSize: "0",
    reason: "Checking with the venue. Do not resend yet.",
    pending: {
      expiresAtMs,
      settled: error.settled
        .then((result): PlaceOrderResult => {
          if (!result) {
            return {
              orderId: "",
              tag: "",
              status: "rejected",
              filledSize: "0",
              remainingSize: "0",
              reason: EXPIRED_NOT_PLACED_REASON,
            };
          }
          return ranToResult(result, result, units, sizeDecimals, market, unknownAtMs);
        })
        .catch(() => UNCONFIRMED_PLACE_RESULT),
    },
  };
}

function describeOrderInvalid(
  reason: "SizeTooSmall" | "PriceOffTick" | "NotionalTooSmall",
): string {
  switch (reason) {
    case "SizeTooSmall":
      return "This order is smaller than the market's minimum size.";
    case "PriceOffTick":
      return "This price is not a multiple of the market's tick.";
    case "NotionalTooSmall":
      return "This order's notional is below the market's minimum.";
  }
}

function nothingFilledLead(filledAny: boolean): string {
  return filledAny ? "" : "Nothing filled. ";
}

/** The side that would have had to be resting for this order to match: a sell needs buyers. */
function counterparties(side: Side | undefined): string {
  if (side === undefined) return "orders";
  return side === "sell" ? "buyers" : "sellers";
}

/**
 * An order that matched nothing, or only part, and whose remainder was
 * cancelled. The book is private, so the cause is named only as possible:
 * nothing is quoted at that price, or the market maker has no quotes up at
 * all. A reduce-only limit never rests, so one that did not match says so.
 */
function noMatchReason(filledAny: boolean, market: RefusalContext): string {
  const others = counterparties(market.side);
  if (filledAny) return `Part filled; the rest found no ${others} and was cancelled.`;
  if (market.reduceOnly && market.limit) {
    return "Nothing could close at your price or better, so nothing filled and nothing was charged. A reduce-only limit order never rests. Your position is unchanged. Set a price the market can meet, or close at the market price.";
  }
  if (market.reduceOnly) {
    return "Nothing was available to close against, so nothing filled and nothing was charged. The market may be quiet, or its market maker may have no quotes up. Your position is unchanged. Try again later.";
  }
  return `No ${others} at your price, so nothing filled and nothing was charged. The market may have nothing quoted at that price, or its market maker may have no quotes up. Try again later or at a different price.`;
}

/** Matching stops at the first fill the taker cannot take: too little margin, the market's open-interest cap, or the USDC guard. */
function fillCheckReason(filledAny: boolean): string {
  return `${nothingFilledLead(filledAny)}The rest was cancelled because the next fill failed a check: your margin may be too low, this market's open-interest limit may be reached, or the USDC price guard may be on. Lower the size, add collateral or try again later. Nothing was charged for the part that did not fill.`;
}

const WALK_LIMIT_WHY = `while only closing orders are allowed, an order fills only against orders that also close a position, and this one passed ${MAX_SKIPS} resting orders that do not, the most one order may pass`;

/** Matching passed the most resting orders one order may pass without filling them, which happens only while only closing orders are allowed. */
export function walkLimitReason(filledAny: boolean): string {
  return filledAny
    ? `The rest was cancelled because, ${WALK_LIMIT_WHY}.`
    : `Nothing filled. The order was cancelled because, ${WALK_LIMIT_WHY}.`;
}

interface StatusWording {
  status: OrderStatus;
  reason: string | null;
}

/** Ended with some or none of it filled and the rest cancelled, for `reason`. */
function restCancelledWith(filledAny: boolean, reason: string): StatusWording {
  return { status: filledAny ? "partiallyFilled" : "cancelled", reason };
}

/** What the sizes alone say, for a result whose status gives no more. */
function statusFromSizes(result: OrderResult, filledAny: boolean): OrderStatus {
  if (result.rested > 0n) return filledAny ? "partiallyFilled" : "open";
  if (!filledAny) return "cancelled";
  return result.cancelled > 0n ? "partiallyFilled" : "filled";
}

type ResultStatusName = keyof typeof RESULT_STATUS_CODE;

/**
 * The wording of every order result status the exchange's client defines,
 * under its own name there, so a status it gains fails the type check (and
 * the test that walks the client's list) until it is worded here.
 */
const STATUS_WORDING: Record<
  ResultStatusName,
  (result: OrderResult, filledAny: boolean, market: RefusalContext) => StatusWording
> = {
  done: (result, filledAny) => ({
    status: statusFromSizes(result, filledAny),
    reason: DONE_WITHOUT_DETAIL_REASON,
  }),
  filled: () => ({ status: "filled", reason: null }),
  rested: (_result, filledAny) => ({
    status: filledAny ? "partiallyFilled" : "open",
    reason: null,
  }),
  remainderCancelled: (_result, filledAny, market) =>
    restCancelledWith(filledAny, noMatchReason(filledAny, market)),
  remainderCancelledStepLimit: (_result, filledAny, market) =>
    restCancelledWith(filledAny, stepLimitReason(filledAny, market)),
  remainderCancelledBookFull: (_result, filledAny) =>
    restCancelledWith(
      filledAny,
      `${nothingFilledLead(filledAny)}The remainder was cancelled: that side of the book is full.`,
    ),
  refusedPostOnlyWouldMatch: () => ({
    status: "rejected",
    reason: "Refused: a post-only order would have matched.",
  }),
  remainderCancelledFillCheck: (_result, filledAny) =>
    restCancelledWith(filledAny, fillCheckReason(filledAny)),
  remainderCancelledWalkLimit: (_result, filledAny) =>
    restCancelledWith(filledAny, walkLimitReason(filledAny)),
  refused: (result, _filledAny, market) => ({
    status: "rejected",
    reason: describeProgramError(result.code, market) ?? ORDER_REFUSED_REASON,
  }),
};

const STATUS_NAMES = new Map<number, ResultStatusName>(
  Object.entries(RESULT_STATUS_CODE).map(([name, code]) => [code, name as ResultStatusName]),
);

function describeStatus(
  result: OrderResult,
  filledSize: string,
  market: RefusalContext,
): StatusWording {
  const name = STATUS_NAMES.get(result.status);
  if (name === undefined) return { status: "rejected", reason: UNRECOGNISED_RESULT_REASON };
  return STATUS_WORDING[name](result, Number(filledSize) > 0, market);
}

/**
 * A cancel that cancelled something is `{ cancelled }`. One that cancelled
 * nothing says why: the order is gone (filled, expired or cancelled before),
 * or the program refused the cancel with a code of its own.
 */
export function cancelToResult(result: OrderResult & Partial<Timing>): CancelResult {
  const cancelled = Number(result.cancelled);
  if (cancelled > 0) return { cancelled };
  const refusedForAnotherReason =
    result.status === RESULT_STATUS_CODE.refused && result.code !== PROGRAM_ERROR.orderNotFound;
  return {
    cancelled,
    reason: refusedForAnotherReason
      ? (describeProgramError(result.code) ?? CANCEL_REFUSED_REASON)
      : NOTHING_TO_CANCEL_REASON,
  };
}

/**
 * Maps whatever `cancelOrder`/`cancelAll` (or `syncView`, same contract)
 * throws onto a `CancelResult` the caller can render without a raw error
 * reaching the UI: `OutcomeUnknown` becomes a pending result that resolves
 * once the rollup's own clock has passed the call's expiry; every slot
 * busy becomes an immediate, certain zero with a plain reason; a program
 * refusal that landed on chain becomes a zero with its sentence. Any other
 * error is the caller's to handle (typically a session problem `withSession`
 * already retries once).
 */
export function cancelErrorToResult(error: unknown, expiresAtMs: number): CancelResult | null {
  if (error instanceof OutcomeUnknown) {
    return {
      cancelled: 0,
      pending: {
        expiresAtMs,
        settled: error.settled
          .then((result): CancelResult =>
            result
              ? cancelToResult(result)
              : {
                  cancelled: 0,
                  reason: "Expired, not run. The venue never ran this cancel; try again.",
                },
          )
          .catch((): CancelResult => ({ cancelled: 0, reason: UNCONFIRMED_OUTCOME_REASON })),
      },
    };
  }
  if (isAllKeysBusy(error)) {
    return { cancelled: 0, reason: ALL_SLOTS_BUSY_REASON };
  }
  if (isKeysRecovering(error)) {
    return { cancelled: 0, reason: keysRecoveringText(error.readyAtMs, Date.now()) };
  }
  if (error instanceof TransactionFailed) {
    const reason =
      error.code === null
        ? CANCEL_REFUSED_REASON
        : (describeTransactionError(error.code, {}) ?? CANCEL_REFUSED_REASON);
    return { cancelled: 0, reason };
  }
  return null;
}

/** Same contract as `cancelErrorToResult`, for `transferBetweenBalances`. */
export function transferErrorToResult(error: unknown, expiresAtMs: number): TransferResult | null {
  if (error instanceof OutcomeUnknown) {
    return {
      kind: "pending",
      pending: {
        expiresAtMs,
        settled: error.settled
          .then((result): TransferResult =>
            result
              ? { kind: "ok" }
              : {
                  kind: "error",
                  message: "Expired, not run. The venue never ran this transfer; try again.",
                },
          )
          .catch((): TransferResult => ({ kind: "error", message: UNCONFIRMED_OUTCOME_REASON })),
      },
    };
  }
  if (isAllKeysBusy(error)) {
    return { kind: "error", message: ALL_SLOTS_BUSY_REASON };
  }
  if (isKeysRecovering(error)) {
    return { kind: "error", message: keysRecoveringText(error.readyAtMs, Date.now()) };
  }
  return null;
}
