import { formatFixedPoint } from "@/lib/format";
import type { LiquidationMove, LiquidationRoom, RoomLevel } from "./liquidationRoom";

export const FUNDING_NOTE =
  "Funding the venue has not yet settled onto the position is not included.";

export const CLOSE_TO_LIQUIDATION = "Close to liquidation. Add funds or reduce a position.";

const ADD_FUNDS_OR_REDUCE = "Add funds or reduce a position.";

export const ROOM_BASIS = `Your equity at the mark, less the maintenance margin of every position and the taker fee to close each one, worked out on this device. ${FUNDING_NOTE}`;

/** How the next layout's liquidation counts a position whose market has no price it may act on, or that is being closed, which these estimates leave out. */
export const UNPRICED_NOTE =
  "A position in a market without a live price counts against you at a worse price, and its profit does not count.";

/** Under the account's room line while it holds isolated positions, which that line leaves out. */
export const ISOLATED_LEFT_OUT =
  "Not counting your isolated positions, which each risk only their own margin.";

export const ROOM_UNAVAILABLE = `Not available: it needs a fresh mark for every open position and each market's fees. ${ROOM_BASIS}`;

export const MOVE_BASIS = `This assumes the prices in your other markets do not move. It is the move from the current mark, cut down to a whole 0.01%, that takes your account to its maintenance margin. ${FUNDING_NOTE}`;

/** Quote atoms (6 decimals) of the room under one cent. */
const CENT_ATOMS = 10_000n;

function money(amount: string, quoteSymbol: string): string {
  return quoteSymbol ? `${amount} ${quoteSymbol}` : amount;
}

/** The room line's sentence: how much more the account can lose, or that there is no room left. */
export function roomSentence(
  room: Extract<LiquidationRoom, { kind: "known" }>,
  quoteSymbol: string,
): string {
  if (room.roomAtoms >= CENT_ATOMS) {
    const amount = formatFixedPoint(room.roomAtoms * 1_000n, 2, "down");
    return `You can lose about ${money(amount, quoteSymbol)} more before liquidation.`;
  }
  if (room.roomAtoms > 0n) {
    return `You can lose less than ${money("0.01", quoteSymbol)} more before liquidation.`;
  }
  return room.belowMaintenance
    ? "This account can be liquidated now."
    : "No room left before liquidation once closing fees are counted.";
}

/** The most a liquidation could take as its penalty, rounded up; null when it takes none. */
export function penaltySentence(
  room: Extract<LiquidationRoom, { kind: "known" }>,
  quoteSymbol: string,
): string | null {
  if (room.penaltyAtoms <= 0n) return null;
  const amount = formatFixedPoint(room.penaltyAtoms * 1_000n, 2, "up");
  return `A liquidation also takes a penalty of up to ${money(amount, quoteSymbol)}.`;
}

/** What to do once the room runs short; null while it does not. */
export function roomAdvice(room: Extract<LiquidationRoom, { kind: "known" }>): string | null {
  if (room.level === "normal") return null;
  return room.roomAtoms > 0n ? CLOSE_TO_LIQUIDATION : ADD_FUNDS_OR_REDUCE;
}

/** Basis points as a percent with two decimals: 874 reads "8.74%". */
export function percentOfBps(bps: bigint): string {
  const whole = (bps / 100n).toLocaleString("en-US");
  return `${whole}.${(bps % 100n).toString().padStart(2, "0")}%`;
}

/** The position card's sentence on how far this market can move before the account is liquidated; null when it is not known. */
export function moveSentence(move: LiquidationMove): string | null {
  switch (move.kind) {
    case "move":
      if (move.bps === 0n) return "Less than 0.01% against you liquidates this account.";
      return `A move of ${percentOfBps(move.bps)} against you liquidates this account.`;
    case "none":
      return "No move in this market alone liquidates this account.";
    case "reached":
      return "This account has reached its liquidation line.";
    case "unknown":
      return null;
  }
}

export const ISOLATED_MOVE_BASIS = `The move from the current mark, cut down to a whole 0.01%, that takes this position's own margin to its maintenance margin. The rest of your account plays no part. ${FUNDING_NOTE}`;

/** The isolated position card's sentence on how far this market can move before the position alone is liquidated. */
export function isolatedMoveSentence(move: LiquidationMove): string | null {
  switch (move.kind) {
    case "move":
      if (move.bps === 0n) return "Less than 0.01% against you liquidates this position.";
      return `A move of ${percentOfBps(move.bps)} against you liquidates this position.`;
    case "none":
      return "Its margin covers its whole value, so no price liquidates this position.";
    case "reached":
      return "This position has reached its liquidation line.";
    case "unknown":
      return null;
  }
}

/** What to do once an isolated position runs short of its own margin; null while it does not. */
export function isolatedAdvice(move: LiquidationMove, level: RoomLevel | null): string | null {
  if (level !== "warning" && level !== "danger") return null;
  return move.kind === "reached"
    ? "Add margin or reduce it."
    : "This position is close to liquidation. Add margin or reduce it.";
}

export function safeCutLabel(percent: number): string {
  return `Reduce to survive a ${percent}% move`;
}

export function survivesSentence(percent: number): string {
  return `Your account already survives a ${percent}% move against this position.`;
}

export function cannotSurviveSentence(percent: number): string {
  return `Reducing this position alone cannot survive a ${percent}% move.`;
}
