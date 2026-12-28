import { ceilDiv, FIXED_POINT_SCALE, fromFixedPoint, parseFixed, toFixedPoint } from "./decimal";
import { isolatedEquity } from "./marginMode";
import type { PositionMargin } from "./positionRisk";
import { impliedInitialMarginBps } from "./risk";
import { worstCaseLots, type MarketExposure } from "./sizing";

const BPS = 10_000n;
const QUOTE_ATOM = FIXED_POINT_SCALE / 1_000_000n;

/** Where an order's margin and fee come from: the account's shared collateral, or an isolated market's own margin. */
export type BackingSource = "account" | "ownMargin";

export interface OrderBacking {
  source: BackingSource;
  /** What the order may draw on, in quote units to the atom; "0" while unknown. */
  available: string;
  /** The figure cannot be worked out right now. */
  unknown: boolean;
}

const UNKNOWN_OWN_MARGIN: OrderBacking = { source: "ownMargin", available: "0", unknown: true };

/**
 * What an order on this market may draw on. On a cross market that is the
 * account's available collateral. On an isolated market it is the market's own
 * margin: its equity at the mark (its margin cash before any position is held)
 * less the initial margin its position and resting orders already hold, never
 * below zero. The program checks an isolated order against that alone.
 */
export function orderBacking(params: {
  margin: PositionMargin;
  /** The market's own margin cash, read while no position is held there; null while not read. */
  flatCash: string | null;
  exposure?: MarketExposure;
  /** A fresh mark, fixed-point; null while there is none. */
  mark: bigint | null;
  imBps?: number;
  maxLeverage: number;
  account: { available: string; unknown: boolean };
}): OrderBacking {
  if (params.margin.mode === "cross") return { source: "account", ...params.account };
  const exposure = params.exposure ?? { position: "0" };
  const base = parseFixed(exposure.position);
  if (base === null) return UNKNOWN_OWN_MARGIN;
  const own = params.margin.own;
  const equity =
    own !== null
      ? params.mark === null
        ? null
        : (isolatedEquity(own, params.mark)?.equity ?? null)
      : base === 0n && params.flatCash !== null
        ? parseFixed(params.flatCash)
        : null;
  if (equity === null) return UNKNOWN_OWN_MARGIN;
  const worstCase = worstCaseLots(
    base,
    toFixedPoint(exposure.openBids ?? "0"),
    toFixedPoint(exposure.openAsks ?? "0"),
  );
  if (worstCase > 0n && params.mark === null) return UNKNOWN_OWN_MARGIN;
  const marginBps = BigInt(params.imBps ?? impliedInitialMarginBps(params.maxLeverage) ?? 10_000);
  const held = ceilDiv(worstCase * (params.mark ?? 0n) * marginBps, FIXED_POINT_SCALE * BPS);
  const free = equity - held;
  const atoms = free > 0n ? (free / QUOTE_ATOM) * QUOTE_ATOM : 0n;
  return { source: "ownMargin", available: fromFixedPoint(atoms, 6), unknown: false };
}

const OWN_MARGIN = "This position's own margin";

/** The line beside the amount field naming what backs an isolated order. */
export function backingAvailableText(
  backing: OrderBacking,
  money: (value: string) => string,
): string {
  return backing.unknown
    ? `${OWN_MARGIN}: unknown`
    : `${OWN_MARGIN}: ${money(backing.available)} free`;
}

/** The summary row's label for what is left after the order. */
export function backingLeftLabel(backing: Pick<OrderBacking, "source">): string {
  return backing.source === "ownMargin" ? "Left in its own margin" : "Left available";
}

/**
 * The line under an amount larger than what backs the order. `withAccount` is
 * the own margin and the account's free funds together, where the order may
 * move margin from the account first.
 */
export function backingOverAmountText(
  backing: OrderBacking,
  money: (value: string) => string,
  withAccount: string | null = null,
): string {
  if (backing.source === "account") return `More than your available ${money(backing.available)}`;
  return withAccount === null
    ? `More than this position's own margin, ${money(backing.available)} free`
    : `More than this position's own margin and your account, ${money(withAccount)} free together`;
}

/** The line for an order that needs more than what backs it, even counting the account's free funds where the order may move them first (`withAccount`). */
export function backingShortfallText(params: {
  needed: string;
  available: string;
  source: BackingSource;
  withAccount: boolean;
  money: (value: string) => string;
}): string {
  const { money } = params;
  const needs = `Needs up to ${money(params.needed)} for margin and fees`;
  const has =
    params.source === "account"
      ? `your account has ${money(params.available)}`
      : params.withAccount
        ? `this position's own margin and your account have ${money(params.available)} free together`
        : `this position's own margin has ${money(params.available)}`;
  return `${needs}, ${has}. Lower the amount or leverage`;
}

/** Why the order button is off, for an amount over what backs the order or an order it no longer covers. */
export function backingConfirmText(
  source: BackingSource,
  problem: "over" | "short",
  withAccount = false,
): string {
  if (source === "ownMargin" && withAccount) {
    return problem === "over"
      ? "Your amount is more than this position's own margin and your account have free."
      : "This position's own margin and your account no longer cover this order.";
  }
  if (source === "ownMargin") {
    return problem === "over"
      ? "Your amount is more than this position's own margin."
      : "This position's own margin no longer covers this order.";
  }
  return problem === "over"
    ? "Your amount is more than your available balance."
    : "Your available balance no longer covers this order.";
}

export const backingUnknownText =
  "This position's own margin is unknown right now. Only an order that reduces the position can be placed.";
