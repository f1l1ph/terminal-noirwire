import {
  BPS_SCALE,
  ceilDiv,
  ceilToTick,
  floorToTick,
  fromFixedPoint,
  parseFixed,
  toFixedPoint,
} from "./decimal";
import { UNCONFIRMED_OUTCOME_REASON } from "@/lib/rollup/outcome";
import type { AdapterResult } from "./marginAdapter";
import type { OrderBacking } from "./orderBacking";
import type { OrderStatus, PlaceOrderResult } from "./types";

const CENT = toFixedPoint("0.01");

/**
 * The account's free funds an order on an isolated market may move into the
 * market's own margin before it is sent, cut down to a whole cent. Zero for a
 * cross order, for an order that reduces the position (it never moves
 * margin), and while either figure is unknown.
 */
export function accountTopUpRoom(params: {
  backing: OrderBacking;
  account: { available: string; unknown: boolean };
  reducing: boolean;
}): bigint {
  const { backing, account } = params;
  if (backing.source !== "ownMargin" || backing.unknown || account.unknown || params.reducing) {
    return 0n;
  }
  const free = parseFixed(account.available);
  return free !== null && free > 0n ? floorToTick(free, CENT) : 0n;
}

export interface MarginTopUp {
  /** What moves from the account into the market's own margin before the order, in fixed-point quote units, a whole number of cents. */
  amount: bigint;
  /** The market's own margin and the move together cover the order's margin and fee. */
  covers: boolean;
}

/**
 * What an order on an isolated market moves from the account into the
 * market's own margin before it is sent, or null when it moves nothing: its
 * own margin already covers it, nothing can move (`room`), or it adds no
 * margin. The move is the order's margin at the chosen `leverage`, never less
 * than the market's own initial margin (`imBps`), plus the fee, less what the
 * own margin has free, rounded up to the cent and never more than `room`.
 */
export function marginTopUp(params: {
  backing: OrderBacking;
  room: bigint;
  funds: { requiredQuote: bigint; marginQuote: bigint } | null;
  leverage: number;
  imBps: number;
}): MarginTopUp | null {
  const { backing, room, funds } = params;
  if (backing.source !== "ownMargin" || backing.unknown || room <= 0n) return null;
  if (!funds || funds.marginQuote <= 0n || params.imBps <= 0) return null;
  const ownFree = parseFixed(backing.available);
  if (ownFree === null || funds.requiredQuote <= ownFree) return null;
  const leverageTenths = BigInt(Math.round(Math.max(params.leverage, 1) * 10));
  const chosen = ceilDiv(
    funds.marginQuote * BPS_SCALE * 10n,
    BigInt(params.imBps) * leverageTenths,
  );
  const fee = funds.requiredQuote - funds.marginQuote;
  const wanted = ceilToTick(
    (chosen > funds.marginQuote ? chosen : funds.marginQuote) + fee - ownFree,
    CENT,
  );
  const amount = wanted < room ? wanted : room;
  return { amount, covers: ownFree + amount >= funds.requiredQuote };
}

/** A market's own margin cash once `moved` has come in from the account; null while the cash is not read. */
export function cashAfterMove(cash: string | null, moved: bigint): string | null {
  const read = cash === null ? null : parseFixed(cash);
  return read === null ? null : fromFixedPoint(read + moved, 9);
}

/** The ticket's summary row naming the move. */
export const MARGIN_TOP_UP_LABEL = "Moves from your account first";

/** Under the order, and in its review: the move and the order are sent one after the other. */
export function marginTopUpNote(amount: bigint, money: (value: string) => string): string {
  return `This takes two steps: first ${money(fromFixedPoint(amount, 2))} moves from your account into this market's own margin, then the order is sent.`;
}

/** Why nothing was sent: the move came first and did not land. */
export function marginMoveFailedText(reason: string | null): string {
  const line =
    "The order was not sent, because moving margin from your account did not go through.";
  return reason ? `${line} ${reason}` : line;
}

const STATUSES_THAT_USE_THE_MARGIN = new Set<OrderStatus>(["open", "partiallyFilled", "filled"]);

/**
 * Where the moved margin is once the order after it did not go through, and
 * how to take it back; null once the order rests or filled, and so uses it.
 * A refused order leaves a market's idle own margin as it was, so the money
 * stays there until the trader orders again, switches the market to Cross or
 * takes it out of the position's margin.
 */
export function marginLeftNote(params: {
  amount: bigint;
  outcome: OrderStatus | "unknown" | "notSent";
  holdsPosition: boolean;
  money: (value: string) => string;
}): string | null {
  const { outcome, holdsPosition } = params;
  if (outcome !== "unknown" && outcome !== "notSent" && STATUSES_THAT_USE_THE_MARGIN.has(outcome)) {
    return null;
  }
  const moved = `${params.money(fromFixedPoint(params.amount, 2))} was moved into this ${holdsPosition ? "position" : "market"}'s own margin`;
  const back = holdsPosition
    ? "To take it back, use Add or remove margin on the position."
    : "To move it back to your account, switch this market to Cross.";
  if (outcome === "unknown") {
    return `${moved} first. If the order did not go through, it stays there. ${back}`;
  }
  const left = `${moved} and stays there. ${back}`;
  return outcome === "notSent" ? `The order was not sent. ${left}` : left;
}

/** What became of the order after the move, as `marginLeftNote` reads it: a settle that could not be confirmed is unknown. */
export function moveOutcomeOf(result: PlaceOrderResult): OrderStatus | "unknown" {
  return result.reason === UNCONFIRMED_OUTCOME_REASON ? "unknown" : result.status;
}

/**
 * Why the move a review showed no longer stands as the order is sent, or null
 * while it does. The reviewed amount is the one sent; it must still fit what
 * the account has free (`room`) and, with the own margin free now, still
 * cover the order. An order that now needs a move its review did not show
 * must be reviewed again.
 */
export function reviewedMoveProblem(params: {
  reviewed: bigint | null;
  needed: MarginTopUp | null;
  room: bigint;
  ownFree: string;
  requiredQuote: bigint | null;
}): string | null {
  const { reviewed } = params;
  if (reviewed === null) {
    return params.needed?.covers
      ? "This order now needs margin moved from your account first."
      : null;
  }
  if (reviewed > params.room) return "Your account no longer has free the margin this order moves.";
  const ownFree = parseFixed(params.ownFree) ?? 0n;
  if (params.requiredQuote !== null && ownFree + reviewed < params.requiredQuote) {
    return "The margin this order moves no longer covers it.";
  }
  return null;
}

export type MarginFirstOutcome<T> =
  { kind: "notMoved"; reason: string | null } | { kind: "placed"; moved: boolean; value: T };

/**
 * Sends an order that needs margin moved first as two transactions: the move,
 * then, only once it has landed, the order. A move that is refused or whose
 * outcome is not known sends no order. An order that cannot be placed throws
 * as `place` does, after the move has landed.
 */
export async function placeWithMarginFirst<T>(params: {
  move: { market: string; amount: bigint } | null;
  addMargin: (market: string, amount: string) => Promise<AdapterResult>;
  place: () => Promise<T>;
}): Promise<MarginFirstOutcome<T>> {
  const { move } = params;
  if (move) {
    let result: AdapterResult;
    try {
      result = await params.addMargin(move.market, fromFixedPoint(move.amount, 2));
    } catch {
      return { kind: "notMoved", reason: null };
    }
    if (!result.ok) return { kind: "notMoved", reason: result.reason };
  }
  return { kind: "placed", moved: move !== null, value: await params.place() };
}
