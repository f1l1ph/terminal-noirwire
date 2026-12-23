import { FIXED_POINT_SCALE, ceilDiv, floorDiv } from "./decimal";
import { accountOutside, type RiskPosition } from "./liquidation";

/**
 * How far an account stands from liquidation, worked in the program's own
 * terms (RULES 6 and 8): the account is liquidatable when `equity * 10000 <
 * sum(|base| * mark * mm_bps)`. Every figure rounds against the trader: the
 * room is never larger than it is, the move is the first whole basis point
 * that reaches the line, and a safe size is never larger than the largest
 * that survives. Funding the program has not yet settled is part of equity
 * there, but the index it is settled against sits in the market's sealed
 * book, so every figure here leaves it out.
 */
const ATOMS_SCALE = FIXED_POINT_SCALE * 1_000n;
const BPS = 10_000n;

/** Room under this share of maintenance margin, in percent, is a warning. */
const WARNING_PERCENT = 20n;
/** Room under this share of maintenance margin, in percent, is a danger. */
const DANGER_PERCENT = 5n;

export interface RoomPosition extends RiskPosition {
  /** The market account's taker fee in basis points: what closing the position would pay. */
  takerFeeBps: number;
  /** The market account's liquidation penalty, in basis points of the mark for every lot taken. */
  liqPenaltyBps: number;
  /** A size every lot of the market is a whole number of, in base units: the program rounds the penalty up per lot. */
  sizeStep: bigint;
}

export type RoomLevel = "normal" | "warning" | "danger";

export type LiquidationRoom =
  | {
      kind: "known";
      /** What the account can lose before liquidation in quote atoms, never below zero. */
      roomAtoms: bigint;
      /** Every position's maintenance margin together, rounded up, in quote atoms. */
      maintenanceAtoms: bigint;
      /** The program's own test holds at these marks: equity is below maintenance margin now. */
      belowMaintenance: boolean;
      level: RoomLevel;
    }
  | { kind: "unknown" };

export type LiquidationMove =
  /** The smallest whole number of basis points this market's mark can move against the position before the account is at or below its maintenance margin. */
  | { kind: "move"; bps: bigint }
  /** No price of this market, every other mark held, takes the account to its maintenance margin. */
  | { kind: "none" }
  /** The account is at or below its maintenance margin already. */
  | { kind: "reached" }
  | { kind: "unknown" };

export type SafeSize =
  /** The whole position already survives the move. */
  | { kind: "survives" }
  /** Keep `keep` of the position by reducing it by `cut`, both unsigned base units. */
  | { kind: "cut"; keep: bigint; cut: bigint }
  /** Not even closing the whole position leaves the account above its maintenance margin. */
  | { kind: "cannot" }
  | { kind: "unknown" };

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function roomLevel(roomAtoms: bigint, maintenanceAtoms: bigint): RoomLevel {
  if (roomAtoms * 100n < maintenanceAtoms * DANGER_PERCENT) return "danger";
  if (roomAtoms * 100n < maintenanceAtoms * WARNING_PERCENT) return "warning";
  return "normal";
}

/** The taker fee on `value` (base times mark, unscaled), rounded up to an atom as the program rounds it. */
function feeAtoms(value: bigint, takerFeeBps: number): bigint {
  return ceilDiv(value * BigInt(takerFeeBps), ATOMS_SCALE * BPS);
}

/**
 * The most a liquidation of the whole position could take as its penalty:
 * `liq_penalty_bps` of the mark for every lot, which the program rounds up
 * to a whole atom per lot, so one atom more for every size step it holds.
 */
function penaltyAtoms(position: RoomPosition, value: bigint): bigint {
  if (position.liqPenaltyBps <= 0) return 0n;
  const steps = ceilDiv(abs(position.size), position.sizeStep);
  return ceilDiv(
    value * BigInt(position.liqPenaltyBps) + steps * ATOMS_SCALE * BPS,
    ATOMS_SCALE * BPS,
  );
}

/**
 * What the account can lose before liquidation: equity at the mark less the
 * maintenance margin of every position, and less the taker fee to close each
 * position and the penalty a liquidation of it would take, which the
 * program's test itself leaves out. Unknown when any open position has no
 * fresh mark, no maintenance ratio or no size step.
 */
export function roomBeforeLiquidation(
  collateralAtoms: bigint,
  positions: RoomPosition[],
): LiquidationRoom {
  let equity = collateralAtoms * ATOMS_SCALE;
  let requirement = 0n;
  let costs = 0n;
  for (const position of positions) {
    equity += position.quoteAtoms * ATOMS_SCALE;
    if (position.size === 0n) continue;
    if (position.mark === null || position.maintenanceBps <= 0 || position.sizeStep <= 0n) {
      return { kind: "unknown" };
    }
    const value = abs(position.size) * position.mark;
    equity += position.size * position.mark;
    requirement += value * BigInt(position.maintenanceBps);
    costs += feeAtoms(value, position.takerFeeBps) + penaltyAtoms(position, value);
  }
  const room = floorDiv(BPS * equity - requirement, ATOMS_SCALE * BPS) - costs;
  const roomAtoms = room > 0n ? room : 0n;
  const maintenanceAtoms = ceilDiv(requirement, ATOMS_SCALE * BPS);
  return {
    kind: "known",
    roomAtoms,
    maintenanceAtoms,
    belowMaintenance: BPS * equity < requirement,
    level: roomLevel(roomAtoms, maintenanceAtoms),
  };
}

function usableOwn(
  position: RiskPosition | undefined,
): position is RiskPosition & { mark: bigint } {
  return (
    !!position &&
    position.size !== 0n &&
    position.mark !== null &&
    position.mark > 0n &&
    position.maintenanceBps > 0 &&
    BigInt(position.maintenanceBps) < BPS
  );
}

/**
 * Equity less maintenance margin, in quote atoms scaled by 1e12 * 10000^2,
 * after `own` is reduced by `cut` at its mark (paying the taker fee on the
 * cut) and its mark then moves `moveBps` against it, every other mark held.
 * Above zero is above the maintenance line.
 */
function marginAfterMove(
  outside: { cash: bigint; othersRequirement: bigint },
  own: RiskPosition & { mark: bigint },
  cut: bigint,
  moveBps: bigint,
  takerFeeBps: number,
): bigint {
  const side = own.size > 0n ? 1n : -1n;
  const keep = abs(own.size) - cut;
  const moved = own.mark * (BPS - side * moveBps);
  const fee = cut === 0n ? 0n : feeAtoms(cut * own.mark, takerFeeBps);
  const cash = outside.cash + side * cut * own.mark - fee * ATOMS_SCALE;
  return (
    BPS * (BPS * cash + side * keep * moved) -
    BPS * outside.othersRequirement -
    keep * moved * BigInt(own.maintenanceBps)
  );
}

/**
 * How far this market's mark can move against `positions[index]`, every
 * other mark held, before the account reaches its maintenance margin: the
 * smallest whole basis point at which it is at or below the line. A long
 * whose line sits at or below a price of zero has none.
 */
export function moveToLiquidation(
  collateralAtoms: bigint,
  positions: RiskPosition[],
  index: number,
): LiquidationMove {
  const own = positions[index];
  if (!usableOwn(own)) return { kind: "unknown" };
  const outside = accountOutside(collateralAtoms, positions, index);
  if (outside === null) return { kind: "unknown" };

  const gap = outside.othersRequirement - BPS * outside.cash;
  const mm = BigInt(own.maintenanceBps);
  let bps: bigint;
  if (own.size > 0n) {
    if (gap <= 0n) return { kind: "none" };
    bps = BPS - floorDiv(BPS * gap, own.size * own.mark * (BPS - mm));
  } else {
    const need = -BPS * gap;
    if (need <= 0n) return { kind: "reached" };
    bps = ceilDiv(need, -own.size * own.mark * (BPS + mm)) - BPS;
  }
  return bps <= 0n ? { kind: "reached" } : { kind: "move", bps };
}

/**
 * The largest size of `positions[index]` that survives a move of `moveBps`
 * against it, every other mark held: equity after the move stays above
 * maintenance margin, counting the taker fee on the cut. The cut is a whole
 * number of `lot`s (or the whole position), so the size kept is rounded
 * down to the lot whenever the position is itself a whole number of lots.
 */
export function safeSize(
  collateralAtoms: bigint,
  positions: RiskPosition[],
  index: number,
  { moveBps, takerFeeBps, lot }: { moveBps: bigint; takerFeeBps: number; lot: bigint },
): SafeSize {
  const own = positions[index];
  if (!usableOwn(own) || lot <= 0n || moveBps <= 0n) return { kind: "unknown" };
  if (own.size > 0n && moveBps >= BPS) return { kind: "unknown" };
  const outside = accountOutside(collateralAtoms, positions, index);
  if (outside === null) return { kind: "unknown" };

  const held = abs(own.size);
  const survives = (cut: bigint) => marginAfterMove(outside, own, cut, moveBps, takerFeeBps) > 0n;
  if (survives(0n)) return { kind: "survives" };
  if (!survives(held)) return { kind: "cannot" };

  const cutAt = (lots: bigint) => (lots * lot < held ? lots * lot : held);
  let failing = 0n;
  let passing = ceilDiv(held, lot);
  while (passing - failing > 1n) {
    const middle = (failing + passing) / 2n;
    if (survives(cutAt(middle))) passing = middle;
    else failing = middle;
  }
  const cut = cutAt(passing);
  return { kind: "cut", keep: held - cut, cut };
}
