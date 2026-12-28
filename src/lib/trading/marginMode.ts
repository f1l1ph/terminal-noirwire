import {
  BPS_SCALE,
  abs,
  ceilDiv,
  ceilToTick,
  FIXED_POINT_SCALE,
  floorDiv,
  floorToTick,
  fromFixedPoint,
  parseFixed,
} from "./decimal";
import { roomLevel, type LiquidationMove, type RoomLevel } from "./liquidationRoom";
import type { IsolatedPositionState, MarginMode, MarketMarginState } from "./marginAdapter";
import { worstCaseLots, type MarketExposure } from "./sizing";

const CENT = FIXED_POINT_SCALE / 100n;

export const MODE_LABEL: Record<MarginMode, string> = { cross: "Cross", isolated: "Isolated" };

export const MODE_EXPLANATION: Record<MarginMode, string> = {
  cross: "Cross: your whole account backs every position, so a bad loss here can use all of it.",
  isolated:
    "Isolated: each position gets its own margin. You can lose only that margin, and you can add more.",
};

export type ModeLock = "position" | "order" | "exit";

export type ModeChange =
  { allowed: true } | { allowed: false; reasons: ModeLock[]; text: string; checking?: true };

const CHECKING_EXITS = "Checking your exits.";

const LOCK_WORDS: Record<ModeLock, string> = {
  position: "you hold a position here",
  order: "you have an order waiting here",
  exit: "you have a take profit or stop loss set here",
};

function joinWords(items: string[]): string {
  const last = items[items.length - 1];
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${last}`;
}

/**
 * Whether the market's mode may change now, and if not, why in plain words.
 * Exits counted before the position last changed lock nothing: while they
 * are read again it only waits, and says so.
 */
export function modeChange(state: MarketMarginState): ModeChange {
  const reasons: ModeLock[] = [];
  const exitsKnown = state.exitsChecking !== true;
  if (state.holdsPosition) reasons.push("position");
  if (state.hasRestingOrder) reasons.push("order");
  if (state.hasExit && exitsKnown) reasons.push("exit");
  if (reasons.length === 0) {
    return state.hasExit && !exitsKnown
      ? { allowed: false, checking: true, reasons, text: CHECKING_EXITS }
      : { allowed: true };
  }
  const because = joinWords(reasons.map((reason) => LOCK_WORDS[reason]));
  return {
    allowed: false,
    reasons,
    text: `The mode is locked because ${because}. It can change only when this market has no position, no waiting order and no exit.`,
  };
}

/** Why Isolated cannot be chosen, or null when it can (or is already chosen). */
export function isolatedUnavailable(state: MarketMarginState): string | null {
  if (state.mode === "isolated" || state.freeDirectSlots > 0) return null;
  return "Isolated needs a free position slot, and all four of your account's slots are in use. Close a position to free one.";
}

/** The most a trader can lose on a position, in a sentence. */
export function lossLimitSentence(
  mode: MarginMode,
  bucketMargin: string | null,
  quoteSymbol: string,
): string {
  if (mode === "cross") {
    return "A loss on this position can use your whole account, not only the margin it needs.";
  }
  const margin = bucketMargin === null ? null : parseFixed(bucketMargin);
  if (margin === null) {
    return "The most you can lose on this position is its own margin. The rest of your account is not touched.";
  }
  return `The most you can lose on this position is its margin, ${fromFixedPoint(margin, 2)} ${quoteSymbol}. The rest of your account is not touched.`;
}

/** The margin an isolated position of this size must keep at this mark, at the market's own initial margin in basis points, rounded up. */
export function initialMarginRequirement(size: bigint, mark: bigint, imBps: number): bigint {
  return ceilDiv(abs(size) * mark * BigInt(imBps), FIXED_POINT_SCALE * BPS_SCALE);
}

interface IsolatedEquity {
  size: bigint;
  /** The position's own margin plus `size * mark + quote`, in fixed-point quote units. */
  equity: bigint;
}

/**
 * An isolated position's own equity at `mark`: its bucket's margin plus its
 * P&L, `size * mark + quote`, rounded down. Neither the collateral nor any
 * other position counts, and the figure goes below zero once a loss runs past
 * the margin. Null when a figure cannot be read.
 */
export function isolatedEquity(
  position: IsolatedPositionState,
  mark: bigint,
): IsolatedEquity | null {
  const margin = parseFixed(position.bucketMargin);
  const size = parseFixed(position.size);
  const quote = parseFixed(position.quote);
  if (margin === null || size === null || quote === null) return null;
  return { size, equity: margin + floorDiv(size * mark, FIXED_POINT_SCALE) + quote };
}

/**
 * The most margin that can be taken out of an isolated position, as the
 * program allows it: what leaves its bucket's equity at the market's own
 * initial margin (`imBps`) on the worst case of the position and its resting
 * orders, never more than was put in, cut down to a whole cent. Null when a
 * figure, or the market's setting, cannot be read.
 */
export function maxRemovableMargin(
  position: IsolatedPositionState,
  mark: string,
  imBps: number | null,
  open: Omit<MarketExposure, "position"> = {},
): bigint | null {
  const margin = parseFixed(position.bucketMargin);
  const markPrice = parseFixed(mark);
  const bids = parseFixed(open.openBids ?? "0");
  const asks = parseFixed(open.openAsks ?? "0");
  const own = markPrice === null ? null : isolatedEquity(position, markPrice);
  if (margin === null || markPrice === null || own === null || imBps === null) return null;
  if (bids === null || asks === null) return null;
  const worst = worstCaseLots(own.size, bids, asks);
  const spare = own.equity - initialMarginRequirement(worst, markPrice, imBps);
  const removable = spare < margin ? spare : margin;
  return removable > 0n ? floorToTick(removable, CENT) : 0n;
}

export type MarginDirection = "add" | "remove";

export type MarginAmount =
  { kind: "empty" } | { kind: "problem"; text: string } | { kind: "ok"; amount: bigint };

/**
 * A typed margin amount checked against what can move: adding is capped by
 * the funds the account has free (when known), removing by `maxRemovable`.
 */
export function checkMarginAmount(params: {
  direction: MarginDirection;
  text: string;
  maxRemovable: bigint | null;
  available: bigint | null;
}): MarginAmount {
  const { direction, text, maxRemovable, available } = params;
  if (text.trim() === "") return { kind: "empty" };
  const amount = parseFixed(text);
  if (amount === null || amount <= 0n) {
    return { kind: "problem", text: "Enter an amount above zero." };
  }
  if (direction === "remove") {
    if (maxRemovable === null || amount > maxRemovable) {
      return {
        kind: "problem",
        text: "That is more than can be taken out while the position keeps its required margin.",
      };
    }
  } else if (available !== null && amount > available) {
    return { kind: "problem", text: "That is more than your account has free." };
  }
  return { kind: "ok", amount };
}

export type IsolatedLiquidation =
  { kind: "price"; price: bigint } | { kind: "none" } | { kind: "now" } | { kind: "unknown" };

/**
 * The mark at which an isolated position's own margin falls below its
 * maintenance requirement: `margin + quote + size * p < |size| * p * mm`.
 * A long's line is rounded up and a short's down, so it is never further
 * away than it really is. `extraMargin` previews adding (positive) or
 * removing (negative) margin, in fixed-point quote units.
 */
export function isolatedLiquidation(params: {
  position: IsolatedPositionState;
  mark: bigint | null;
  tick: bigint;
  extraMargin: bigint;
}): IsolatedLiquidation {
  const { position, mark, tick, extraMargin } = params;
  const margin = parseFixed(position.bucketMargin);
  const size = parseFixed(position.size);
  const quote = parseFixed(position.quote);
  if (margin === null || size === null || quote === null || size === 0n) return { kind: "unknown" };
  if (position.maintenanceBps <= 0) return { kind: "unknown" };
  const cash = margin + extraMargin + quote;
  const mm = BigInt(position.maintenanceBps);
  if (size > 0n) {
    const exact = ceilDiv(-cash * BPS_SCALE * FIXED_POINT_SCALE, size * (BPS_SCALE - mm));
    if (exact <= 0n) return { kind: "none" };
    const price = ceilToTick(exact, tick);
    return mark !== null && mark < price ? { kind: "now" } : { kind: "price", price };
  }
  if (cash <= 0n) return { kind: "now" };
  const exact = floorDiv(cash * BPS_SCALE * FIXED_POINT_SCALE, -size * (BPS_SCALE + mm));
  const price = floorToTick(exact, tick);
  return mark !== null && mark > price ? { kind: "now" } : { kind: "price", price };
}

/**
 * How far the mark can move against an isolated position before its own
 * margin is liquidated: the move to its liquidation price, cut down to a
 * whole basis point. The rest of the account plays no part.
 */
export function isolatedMove(params: {
  position: IsolatedPositionState;
  mark: bigint | null;
  tick: bigint;
}): LiquidationMove {
  const { position, mark, tick } = params;
  if (mark === null || mark <= 0n) return { kind: "unknown" };
  const line = isolatedLiquidation({ position, mark, tick, extraMargin: 0n });
  switch (line.kind) {
    case "price":
      return { kind: "move", bps: floorDiv(abs(mark - line.price) * BPS_SCALE, mark) };
    case "now":
      return { kind: "reached" };
    case "none":
      return { kind: "none" };
    case "unknown":
      return { kind: "unknown" };
  }
}

interface IsolatedFigures {
  notional: bigint;
  equity: bigint;
  maintenance: bigint;
}

function isolatedFigures(position: IsolatedPositionState, mark: bigint): IsolatedFigures | null {
  const own = isolatedEquity(position, mark);
  if (own === null || own.size === 0n) return null;
  const notional = floorDiv(abs(own.size) * mark, FIXED_POINT_SCALE);
  return {
    notional,
    equity: own.equity,
    maintenance: ceilDiv(notional * BigInt(position.maintenanceBps), BPS_SCALE),
  };
}

/** How close an isolated position stands to its own liquidation, on the account room's scale; null when it cannot be read. */
export function isolatedRoomLevel(
  position: IsolatedPositionState,
  mark: bigint | null,
): RoomLevel | null {
  if (mark === null) return null;
  const figures = isolatedFigures(position, mark);
  if (figures === null) return null;
  return roomLevel(figures.equity - figures.maintenance, figures.maintenance);
}

/** An isolated position's value at the mark over its own margin plus P&L; null once that is used up or cannot be read. */
export function isolatedLeverage(
  position: IsolatedPositionState,
  mark: bigint | null,
): number | null {
  if (mark === null) return null;
  const figures = isolatedFigures(position, mark);
  if (figures === null || figures.equity <= 0n) return null;
  return Number(figures.notional) / Number(figures.equity);
}
