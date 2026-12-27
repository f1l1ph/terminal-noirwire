import { BPS_SCALE, FIXED_POINT_SCALE, abs, ceilDiv, toFixedPoint } from "./decimal";
import { crossEquityAtoms, type RiskPosition } from "./liquidation";
import { impliedInitialMarginBps } from "./risk";

/** A sim-scale (1e6) size times this is a fixed-point (1e9) size. */
const SIM_TO_FIXED = FIXED_POINT_SCALE / 1_000_000n;

/** One perp market the account has a position or resting orders in, in quote atoms and lots. */
export interface PerpExposure {
  /** Signed: long positive, short negative. */
  baseLots: bigint;
  /** Signed net quote cash flow of the position, in quote atoms: negative after buying, positive after selling. */
  quoteAtoms: bigint;
  openBidLots: bigint;
  openAskLots: bigint;
  /** Sim-scale (1e6) size of one lot. */
  sizePerLot: bigint;
  /** Decimal string; null when no fresh mark is available. */
  mark: string | null;
  maxLeverage: number;
  /** The market account's own initial margin ratio, in basis points; the ratio implied by `maxLeverage` stands in until it is known. */
  imBps?: number;
  /** Held in isolated margin: its own bucket backs it and its orders, so it neither adds to nor draws on the shared collateral. */
  isolated?: boolean;
}

export type MarginSummary =
  { kind: "known"; equity: bigint; reserved: bigint; available: bigint } | { kind: "unknown" };

function markAsFixedPoint(mark: string | null): bigint | null {
  if (mark === null) return null;
  try {
    const fixed = toFixedPoint(mark);
    return fixed > 0n ? fixed : null;
  } catch {
    return null;
  }
}

/**
 * Equity is the cross equity: collateral plus the cross positions' P&L at
 * the mark. Reserved is the initial margin on the worst position the resting
 * orders of each cross market could build; available is what is left, never
 * below zero. An isolated market counts in none of them, since its own bucket
 * backs it and its orders. Every figure rounds against the trader. The
 * initial margin ratio is the market account's own once known, and implied
 * by its advertised max leverage until then. A mark that is missing for any
 * exposed cross market makes the whole summary unknown, because collateral
 * alone would overstate the headroom.
 */
export function summarizeMargin(collateral: bigint, exposures: PerpExposure[]): MarginSummary {
  const positions: Pick<RiskPosition, "size" | "quoteAtoms" | "mark">[] = [];
  let reserved = 0n;
  for (const exposure of exposures) {
    const hasExposure =
      exposure.baseLots !== 0n || exposure.openBidLots !== 0n || exposure.openAskLots !== 0n;
    if (!hasExposure || exposure.isolated) continue;
    const mark = markAsFixedPoint(exposure.mark);
    const imBps = exposure.imBps ?? impliedInitialMarginBps(exposure.maxLeverage);
    if (mark === null || imBps === null) return { kind: "unknown" };

    if (exposure.baseLots !== 0n) {
      positions.push({
        size: exposure.baseLots * exposure.sizePerLot * SIM_TO_FIXED,
        quoteAtoms: exposure.quoteAtoms,
        mark,
      });
    }

    const worstLots = [
      abs(exposure.baseLots + exposure.openBidLots),
      abs(exposure.baseLots - exposure.openAskLots),
    ].reduce((a, b) => (a > b ? a : b));
    reserved += ceilDiv(
      worstLots * exposure.sizePerLot * mark * BigInt(imBps),
      FIXED_POINT_SCALE * BPS_SCALE,
    );
  }
  const equity = crossEquityAtoms(collateral, positions);
  if (equity === null) return { kind: "unknown" };
  const free = equity - reserved;
  return { kind: "known", equity, reserved, available: free > 0n ? free : 0n };
}
