import { UNCONFIRMED_OUTCOME_REASON, UNCONFIRMED_PLACE_RESULT } from "@/lib/rollup/outcome";
import {
  abs,
  BPS_SCALE as BPS,
  bpsOfFixedPoint,
  ceilDiv,
  ceilToTick,
  FIXED_POINT_SCALE,
  floorToTick,
  fromFixedPoint,
  mulFixedPoint,
  parseFixed,
} from "./decimal";
import { estimateLiquidation, positionNotionalAtoms } from "./liquidation";
import { penaltyAtoms, roomBeforeLiquidation, type RoomPosition } from "./liquidationRoom";
import { DEFAULT_SLIPPAGE_BPS } from "./marketBound";
import { ASSUMED_TAKER_FEE_BPS } from "./risk";
import {
  bpsFromMark,
  describeTriggerError,
  DEFAULT_TRIGGER_SLIPPAGE_BPS,
  estimatedPnl,
  percentFromBps,
  plainNumber,
  priceFromBps,
  slippageBpsFromPercent,
  TRIGGER_KINDS,
  TRIGGER_NAME,
  validateTriggerDraft,
  worstPriceFor,
} from "./triggers";
import type { MarketLimits, PlaceOrderResult, TriggerKind, TriggerRequest } from "./types";

/**
 * The share of the distance between the entry and the liquidation price that
 * a protective stop loss keeps clear of the liquidation price, in percent. The
 * stop never sits closer to the liquidation price than the closing order's
 * own slippage either, so the order that closes the position still fills
 * before the line.
 */
export const PROTECT_DISTANCE_SHARE_PERCENT = 20n;

export const NOT_FILLED_NOTE = "The order did not fill, so no take profit or stop loss was set.";
export const RESTING_NOTE =
  "The order has not filled yet, so no take profit or stop loss was set. Set them on the position once it fills.";
export const UNKNOWN_OUTCOME_NOTE =
  "The order's outcome is unknown, so no take profit or stop loss was set. Check Positions, then set them there.";

const ATOMS_PER_FIXED_UNIT = 1_000n;

/** What the trader entered for one exit: a price, or a percent from the entry. Null: nothing entered. */
export interface ExitInput {
  source: "price" | "percent";
  text: string;
}

export type ExitInputs = Record<TriggerKind, ExitInput | null>;

export const NO_EXIT_INPUTS: ExitInputs = { takeProfit: null, stopLoss: null };

export type ExitError =
  "priceNotANumber" | "priceNotOnTick" | "priceWrongSide" | "entryUnavailable" | "percentInvalid";

export type ExitErrors = Partial<Record<TriggerKind, ExitError>>;

/** Which way from the entry the exit sits: up for a long's take profit and a short's stop loss. */
function direction(kind: TriggerKind, long: boolean): 1 | -1 {
  return (kind === "takeProfit") === long ? 1 : -1;
}

/** How far `price` sits from the entry in the exit's own direction, in percent: negative when it is on the wrong side. */
export function exitPercent(
  kind: TriggerKind,
  long: boolean,
  price: string,
  entry: string,
): string | null {
  const bps = bpsFromMark(price, entry);
  return bps === null ? null : percentFromBps(bps * direction(kind, long));
}

/** The price and the percent of one exit, each worked out from whichever the trader entered. */
export function resolveExit(params: {
  kind: TriggerKind;
  long: boolean;
  entry: string | null;
  tick: string;
  priceDecimals: number;
  input: ExitInput | null;
}): { price: string | null; percent: string | null } {
  const { kind, long, entry, tick, priceDecimals, input } = params;
  const text = input?.text.trim() ?? "";
  if (!input || !text) return { price: null, percent: null };
  if (input.source === "price") {
    return { price: text, percent: entry === null ? null : exitPercent(kind, long, text, entry) };
  }
  const bps = slippageBpsFromPercent(text);
  if (bps === null || entry === null) return { price: null, percent: null };
  const sign = direction(kind, long);
  const towardEntry = kind === "stopLoss";
  const price = priceFromBps(
    bps * sign,
    entry,
    tick,
    priceDecimals,
    (sign === 1) !== towardEntry ? "up" : "down",
  );
  return { price, percent: price === null ? null : exitPercent(kind, long, price, entry) };
}

export interface ExitDraft {
  inputs: ExitInputs;
  protect: boolean;
}

/**
 * The draft after the trader edits one exit field. Emptying the stop loss
 * turns "Protect me" off, so the switch never stays on over a field it no
 * longer fills; whatever is typed over the filled stop is kept.
 */
export function editExitInput(
  draft: ExitDraft,
  kind: TriggerKind,
  source: ExitInput["source"],
  text: string,
): ExitDraft {
  if (kind === "stopLoss" && text.trim() === "") {
    return { inputs: { ...draft.inputs, stopLoss: null }, protect: false };
  }
  return { ...draft, inputs: { ...draft.inputs, [kind]: { source, text } } };
}

/** The same side, tick and number rules a trigger on an open position has, held against the estimated entry price. */
export function validateExits(params: {
  long: boolean;
  entry: string | null;
  tick: string;
  prices: Record<TriggerKind, string | null>;
}): ExitErrors {
  const { long, entry, tick, prices } = params;
  const found = validateTriggerDraft(
    {
      takeProfit: prices.takeProfit ?? "",
      stopLoss: prices.stopLoss ?? "",
      whole: true,
      size: "",
      slippagePercent: percentFromBps(DEFAULT_TRIGGER_SLIPPAGE_BPS),
    },
    { long, mark: entry, tick, lot: "0", positionSize: "0" },
  );
  const errors: ExitErrors = {};
  for (const kind of TRIGGER_KINDS) {
    const error = found[kind];
    if (!error) continue;
    errors[kind] = error === "markUnavailable" ? "entryUnavailable" : (error as ExitError);
  }
  return errors;
}

export function describeExitError(
  error: ExitError,
  kind: TriggerKind,
  long: boolean,
  tick: string,
): string {
  switch (error) {
    case "entryUnavailable":
      return "There is no price yet to measure this from.";
    case "percentInvalid":
      return "Enter a percent that gives a price above zero.";
    case "priceWrongSide": {
      const above = direction(kind, long) === 1;
      return `A ${TRIGGER_NAME[kind].toLowerCase()} on a ${long ? "long" : "short"} has to be ${above ? "above" : "below"} your entry price.`;
    }
    default:
      return describeTriggerError(error, kind, {
        long,
        mark: null,
        tick,
        lot: "0",
        positionSize: "0",
        base: "",
        quote: "",
      });
  }
}

/**
 * The stop loss "Protect me" fills in: between the liquidation price and the
 * entry, on the tick, a share of their distance away from the liquidation
 * price (and never nearer to it than the closing order's slippage). Null when
 * the liquidation price is not on the loss side of the entry or no price on
 * the tick fits strictly between the two.
 */
export function protectStop(params: {
  long: boolean;
  entry: string;
  liquidation: string;
  tick: string;
  priceDecimals: number;
}): string | null {
  const entry = parseFixed(params.entry);
  const liquidation = parseFixed(params.liquidation);
  const tick = parseFixed(params.tick);
  if (entry === null || liquidation === null || tick === null) return null;
  const distance = params.long ? entry - liquidation : liquidation - entry;
  if (distance <= 0n || liquidation <= 0n) return null;
  const share = (distance * PROTECT_DISTANCE_SHARE_PERCENT) / 100n;
  const bound = slippageBound(params.long, liquidation);
  const stop = params.long
    ? ceilToTick(maxOf(liquidation + share, bound), tick)
    : floorToTick(minOf(liquidation - share, bound), tick);
  const clear = params.long
    ? stop > liquidation && stop < entry
    : stop < liquidation && stop > entry && stop > 0n;
  return clear ? fromFixedPoint(stop, params.priceDecimals) : null;
}

/** The nearest a stop loss may sit to the liquidation price: the closing order's worst price, one slippage from the stop, stays on the safe side of it. */
function slippageBound(long: boolean, liquidation: bigint): bigint {
  const slippage = BigInt(DEFAULT_SLIPPAGE_BPS);
  return long
    ? ceilDiv(liquidation * BPS, BPS - slippage)
    : liquidation - (liquidation * slippage) / BPS;
}

/** Set when the stop loss sits closer to the liquidation price than the safe bound "Protect me" keeps, with the stop to use instead (null when none is safe). */
export function stopPastLiquidation(params: {
  long: boolean;
  stop: string;
  liquidation: string | null;
  protect: string | null;
}): { suggested: string | null } | null {
  const stop = parseFixed(params.stop);
  const liquidation = params.liquidation === null ? null : parseFixed(params.liquidation);
  if (stop === null || liquidation === null) return null;
  const bound = slippageBound(params.long, liquidation);
  const past = params.long ? stop < bound : stop > bound;
  return past ? { suggested: params.protect } : null;
}

function maxOf(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

function minOf(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

function feeOn(size: bigint, price: bigint, takerFeeBps: number): bigint {
  return bpsOfFixedPoint(mulFixedPoint(size, price), takerFeeBps);
}

function mulRoundedUp(a: bigint, b: bigint): bigint {
  return ceilDiv(a * b, FIXED_POINT_SCALE);
}

function feeRoundedUp(size: bigint, price: bigint, takerFeeBps: number): bigint {
  return ceilDiv(mulRoundedUp(size, price) * BigInt(Math.round(takerFeeBps)), BPS);
}

/** What closing at `price` would add to the account at the ticket's size, after the fee to open and the fee to close. A fixed-point amount in the quote token. */
export function exitOutcome(params: {
  long: boolean;
  entry: string;
  price: string;
  size: string;
  takerFeeBps: number;
}): bigint | null {
  const pnl = estimatedPnl(params);
  const size = parseFixed(params.size);
  const entry = parseFixed(params.entry);
  const price = parseFixed(params.price);
  if (pnl === null || size === null || size <= 0n || entry === null || price === null) return null;
  return pnl - feeOn(size, entry, params.takerFeeBps) - feeOn(size, price, params.takerFeeBps);
}

/**
 * The most the trade loses if it stops out at `stop`: the closing order fills
 * as badly as its worst price allows, both fees are paid, and every figure is
 * rounded against the trader, so the amount is never below the real loss.
 * Never below zero.
 */
export function maxLossOnStop(params: {
  long: boolean;
  entry: string;
  stop: string;
  size: string;
  takerFeeBps: number;
  tick: string;
  priceDecimals: number;
}): bigint | null {
  const worstText = worstPriceFor({
    triggerPrice: params.stop,
    long: params.long,
    slippageBps: DEFAULT_TRIGGER_SLIPPAGE_BPS,
    tick: params.tick,
    priceDecimals: params.priceDecimals,
  });
  const size = parseFixed(params.size);
  const entry = parseFixed(params.entry);
  const worst = worstText === null ? null : parseFixed(worstText);
  if (size === null || size <= 0n || entry === null || worst === null) return null;
  const move = mulRoundedUp(params.long ? entry - worst : worst - entry, size);
  const loss =
    move +
    feeRoundedUp(size, entry, params.takerFeeBps) +
    feeRoundedUp(size, worst, params.takerFeeBps);
  return loss > 0n ? loss : 0n;
}

/** What this order's account can lose before liquidation and the liquidation penalty, if the order were its only position, never more than the collateral. */
export function liquidationRoomLoss(params: {
  long: boolean;
  entry: string;
  size: string;
  collateral: string | null;
  lot: string;
  limits: MarketLimits | undefined;
}): bigint | null {
  const { limits } = params;
  const size = parseFixed(params.size);
  const entry = parseFixed(params.entry);
  const lot = parseFixed(params.lot);
  const collateral = params.collateral === null ? null : parseFixed(params.collateral);
  if (!limits || size === null || size <= 0n || entry === null || entry <= 0n) return null;
  if (lot === null || lot <= 0n || collateral === null) return null;
  const notional = positionNotionalAtoms(size, entry);
  const position: RoomPosition = {
    size: params.long ? size : -size,
    quoteAtoms: params.long ? -notional : notional,
    mark: entry,
    maintenanceBps: limits.mmBps,
    takerFeeBps: limits.takerFeeBps,
    liqPenaltyBps: limits.liqPenaltyBps ?? 0,
    sizeStep: lot,
  };
  const collateralAtoms = collateral / ATOMS_PER_FIXED_UNIT;
  const room = roomBeforeLiquidation(collateralAtoms, [position]);
  if (room.kind !== "known") return null;
  const liquidation = estimateLiquidation(collateralAtoms, [position], 0);
  const penaltyMark = liquidation.kind === "price" && !params.long ? liquidation.price : entry;
  const penalty = penaltyAtoms(position, abs(position.size) * penaltyMark);
  const loss = room.roomAtoms + penalty;
  return (loss < collateralAtoms ? loss : collateralAtoms) * ATOMS_PER_FIXED_UNIT;
}

export interface MaxLoss {
  /** Where the figure comes from: the stop loss, or the account's room before liquidation. */
  basis: "stop" | "liquidation";
  /** A fixed-point amount in the quote token. */
  amount: bigint;
}

export interface ExitFieldView {
  priceText: string;
  percentText: string;
  message: string | null;
  /** The profit or loss at this exit, a fixed-point amount; null until both a price and a size are known. */
  outcome: bigint | null;
}

export interface TicketExitsView {
  fields: Record<TriggerKind, ExitFieldView>;
  /** The prices that will be set: only those entered, readable and on the right side. */
  prices: Record<TriggerKind, string | null>;
  /** The stop loss is the one "Protect me" filled in. */
  protectFilled: boolean;
  /** The stop "Protect me" would use, null when none fits. */
  protectPrice: string | null;
  pastLiquidation: { suggested: string | null } | null;
  maxLoss: MaxLoss | null;
  hasError: boolean;
}

/** Everything the ticket's exits section shows, worked out from what the trader entered and the order as it stands. */
export function ticketExitsView(params: {
  long: boolean;
  entry: string | null;
  size: string;
  tick: string;
  priceDecimals: number;
  takerFeeBps?: number;
  liquidation: string | null;
  collateral: string | null;
  lot: string;
  limits: MarketLimits | undefined;
  inputs: ExitInputs;
  protect: boolean;
}): TicketExitsView {
  const { long, entry, size, tick, priceDecimals, liquidation, inputs } = params;
  const takerFeeBps = params.takerFeeBps ?? ASSUMED_TAKER_FEE_BPS;
  const protectPrice =
    entry !== null && liquidation !== null
      ? protectStop({ long, entry, liquidation, tick, priceDecimals })
      : null;
  const protectFilled = params.protect && inputs.stopLoss === null && protectPrice !== null;
  const effective: ExitInputs = {
    takeProfit: inputs.takeProfit,
    stopLoss:
      protectFilled && protectPrice !== null
        ? { source: "price", text: protectPrice }
        : inputs.stopLoss,
  };

  const resolveKind = (kind: TriggerKind) =>
    resolveExit({ kind, long, entry, tick, priceDecimals, input: effective[kind] });
  const resolved = { takeProfit: resolveKind("takeProfit"), stopLoss: resolveKind("stopLoss") };
  const checked = validateExits({
    long,
    entry,
    tick,
    prices: { takeProfit: resolved.takeProfit.price, stopLoss: resolved.stopLoss.price },
  });

  const fieldFor = (kind: TriggerKind): { field: ExitFieldView; price: string | null } => {
    const input = effective[kind];
    const text = input?.text.trim() ?? "";
    const { price, percent } = resolved[kind];
    let error: ExitError | null = checked[kind] ?? null;
    if (text && price === null) error = entry === null ? "entryUnavailable" : "percentInvalid";
    const valid = error === null && price !== null ? price : null;
    const priceText = input?.source === "price" ? input.text : (price ?? "");
    const percentText = input?.source === "percent" ? input.text : (percent ?? "");
    return {
      price: valid,
      field: {
        priceText,
        percentText,
        message: error === null ? null : describeExitError(error, kind, long, tick),
        outcome:
          valid !== null && entry !== null
            ? exitOutcome({ long, entry, price: valid, size, takerFeeBps })
            : null,
      },
    };
  };
  const takeProfit = fieldFor("takeProfit");
  const stopLoss = fieldFor("stopLoss");
  const prices = { takeProfit: takeProfit.price, stopLoss: stopLoss.price };

  let maxLoss: MaxLoss | null = null;
  if (entry !== null) {
    const stopped =
      prices.stopLoss === null
        ? null
        : maxLossOnStop({
            long,
            entry,
            stop: prices.stopLoss,
            size,
            takerFeeBps,
            tick,
            priceDecimals,
          });
    if (stopped !== null) {
      maxLoss = { basis: "stop", amount: stopped };
    } else {
      const room = liquidationRoomLoss({
        long,
        entry,
        size,
        collateral: params.collateral,
        lot: params.lot,
        limits: params.limits,
      });
      if (room !== null) maxLoss = { basis: "liquidation", amount: room };
    }
  }

  return {
    fields: { takeProfit: takeProfit.field, stopLoss: stopLoss.field },
    prices,
    protectFilled,
    protectPrice,
    pastLiquidation:
      prices.stopLoss === null
        ? null
        : stopPastLiquidation({ long, stop: prices.stopLoss, liquidation, protect: protectPrice }),
    maxLoss,
    hasError: takeProfit.field.message !== null || stopLoss.field.message !== null,
  };
}

export interface ExitPlan {
  requests: TriggerRequest[];
  /** What to tell the trader instead of, or beside, the exits being set. */
  note: string | null;
}

/**
 * What to set on the new position once its order has an outcome: exits sized
 * to what filled (the whole position when it filled in full), nothing when it
 * did not fill, is still resting or cannot be known, and a note saying why.
 */
export function planExitsAfterOrder(params: {
  outcome: PlaceOrderResult | "unknown";
  orderSize: string;
  long: boolean;
  exits: Record<TriggerKind, string | null>;
  tick: string;
  priceDecimals: number;
}): ExitPlan {
  const { outcome, exits } = params;
  if (!exits.takeProfit && !exits.stopLoss) return { requests: [], note: null };
  if (
    outcome === "unknown" ||
    (outcome.status === "rejected" && outcome.reason === UNCONFIRMED_OUTCOME_REASON)
  ) {
    return { requests: [], note: UNKNOWN_OUTCOME_NOTE };
  }
  const filled = parseFixed(outcome.filledSize) ?? 0n;
  if (filled <= 0n) {
    return { requests: [], note: outcome.status === "open" ? RESTING_NOTE : NOT_FILLED_NOTE };
  }
  const ordered = parseFixed(params.orderSize) ?? filled;
  const partial = outcome.status === "partiallyFilled" || filled < ordered;
  const size = outcome.filledSize;
  const requests: TriggerRequest[] = [];
  for (const kind of TRIGGER_KINDS) {
    const price = exits[kind];
    if (!price) continue;
    const worstPrice = worstPriceFor({
      triggerPrice: price,
      long: params.long,
      slippageBps: DEFAULT_TRIGGER_SLIPPAGE_BPS,
      tick: params.tick,
      priceDecimals: params.priceDecimals,
    });
    if (worstPrice === null) {
      return {
        requests: [],
        note: `${TRIGGER_NAME[kind]} could not be prepared, so no take profit or stop loss was set. Set them on the position.`,
      };
    }
    requests.push({ kind, price, worstPrice, size });
  }
  const covered = plainNumber(outcome.filledSize);
  const rest = partial && ordered !== filled ? " The rest of the order is not covered." : "";
  return {
    requests,
    note: partial
      ? `Only ${covered} of ${plainNumber(params.orderSize)} filled, so the take profit and stop loss cover the ${covered} that filled.${rest}`
      : null,
  };
}

export interface ExitsNotice {
  /** What went through, and what a partial fill leaves uncovered. */
  lines: string[];
  /** Why the exits were not set, or not all of them. */
  failure: string | null;
}

/** What to tell the trader once the plan has been carried out: null `applied` when no exit was sent. */
export function exitsNotice(
  plan: ExitPlan,
  applied: { done: string[]; failure: string | null } | null,
): ExitsNotice {
  if (!applied) return { lines: [], failure: plan.note };
  return {
    lines: plan.note ? [plan.note, ...applied.done] : applied.done,
    failure: applied.failure ? `Your order went through. ${applied.failure}` : null,
  };
}

/** The result of an order once it is certain: waits for one still being checked, and takes an answer that never came as unconfirmed. */
export async function settledPlaceResult(result: PlaceOrderResult): Promise<PlaceOrderResult> {
  if (!result.pending) return result;
  try {
    return await result.pending.settled;
  } catch {
    return UNCONFIRMED_PLACE_RESULT;
  }
}
