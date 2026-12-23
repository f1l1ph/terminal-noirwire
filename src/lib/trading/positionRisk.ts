import { sizeDecimalsOf } from "@/lib/market-data/precision";
import type { MarketInfo } from "@/lib/market-data/types";
import { fromFixedPoint, parseFixed, toFixedPoint } from "./decimal";
import {
  accountEquityAtoms,
  breakEvenPrice,
  estimateLiquidation,
  positionNotionalAtoms,
  positionPnlAtoms,
  type LiquidationEstimate,
  type RiskPosition,
} from "./liquidation";
import {
  moveToLiquidation,
  roomBeforeLiquidation,
  safeSize,
  type LiquidationMove,
  type LiquidationRoom,
  type RoomPosition,
} from "./liquidationRoom";
import type { MarketLimits, MarketSettingsLookup, Position } from "./types";

/** Quote atoms (6 decimals) from a decimal quote amount. */
function quoteToAtoms(amount: string): bigint {
  return toFixedPoint(amount) / 1_000n;
}

function markOrNull(price: string | null): bigint | null {
  if (price === null) return null;
  try {
    const mark = toFixedPoint(price);
    return mark > 0n ? mark : null;
  } catch {
    return null;
  }
}

export interface PositionRisk {
  /** `base * mark + quote` in quote atoms; null without a fresh mark. */
  pnlAtoms: bigint | null;
  /** Fixed-point price where the position's own cash flow nets to zero; null when it already has. */
  breakEven: bigint | null;
  liquidation: LiquidationEstimate;
  /** How far this market's mark can move against the position, every other mark held, before the account reaches its maintenance margin. */
  move: LiquidationMove;
  /** `|base| * mark` in quote atoms; null without a fresh mark. */
  notionalAtoms: bigint | null;
  /** The whole account's equity in quote atoms; null while any open position lacks a fresh mark. */
  equityAtoms: bigint | null;
}

/** Notional over equity, or null when either is missing or equity is not positive. */
export function leverageRatio(
  notionalAtoms: bigint | null,
  equityAtoms: bigint | null,
): number | null {
  if (notionalAtoms === null || equityAtoms === null || equityAtoms <= 0n) return null;
  const ratio = Number(notionalAtoms) / Number(equityAtoms);
  return Number.isFinite(ratio) ? ratio : null;
}

/** Leverage of the whole account: every position's notional over the shared equity. */
export function accountLeverage(risks: Map<string, PositionRisk>): number | null {
  let notional = 0n;
  let equity: bigint | null = null;
  for (const risk of risks.values()) {
    if (risk.notionalAtoms === null) return null;
    notional += risk.notionalAtoms;
    equity = risk.equityAtoms;
  }
  return leverageRatio(notional, equity);
}

/** "3.2x" with one decimal, "<0.1x" for tiny figures. */
export function formatLeverage(ratio: number): string {
  return ratio < 0.1 ? "<0.1x" : `${ratio.toFixed(1)}x`;
}

/**
 * Risk figures for an account that also holds exposure this terminal cannot
 * read: nothing about equity, leverage or liquidation can be known, so every
 * open position shows them as unknown. A position's own break-even still
 * stands, since it comes from that position alone.
 */
export function unknownPositionRisks(positions: Position[]): Map<string, PositionRisk> {
  const risks = new Map<string, PositionRisk>();
  for (const position of positions) {
    if (Number(position.size) === 0) continue;
    let breakEven: bigint | null = null;
    if (position.quote !== undefined) {
      try {
        breakEven = breakEvenPrice(toFixedPoint(position.size), quoteToAtoms(position.quote));
      } catch {
        breakEven = null;
      }
    }
    risks.set(position.market, {
      pnlAtoms: null,
      breakEven,
      liquidation: { kind: "unknown" },
      move: { kind: "unknown" },
      notionalAtoms: null,
      equityAtoms: null,
    });
  }
  return risks;
}

interface RiskInputs {
  collateralAtoms: bigint;
  /** The open positions, in the order of `inputs`. */
  open: Position[];
  inputs: RiskPosition[];
}

/** The open positions in the program's terms, or null when the account does not carry the cash flow, maintenance ratio and collateral they need. */
function riskInputs(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
): RiskInputs | null {
  if (collateral === null) return null;
  const open = positions.filter((position) => Number(position.size) !== 0);
  const inputs: RiskPosition[] = [];
  for (const position of open) {
    if (position.quote === undefined || position.maintenanceMarginBps === undefined) return null;
    inputs.push({
      size: toFixedPoint(position.size),
      quoteAtoms: quoteToAtoms(position.quote),
      mark: markOrNull(markOf(position.market)),
      maintenanceBps: position.maintenanceMarginBps,
    });
  }
  return { collateralAtoms: quoteToAtoms(collateral), open, inputs };
}

/**
 * Break-even, P&L and liquidation estimate for every open position of one
 * account, or null when the account does not carry what they need (the
 * program's cash flow per position, each market's maintenance margin, the
 * collateral). `markOf` gives a market's fresh mark as a decimal, or null.
 */
export function positionRisks(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
): Map<string, PositionRisk> | null {
  const read = riskInputs(positions, collateral, markOf);
  if (read === null) return null;
  const { collateralAtoms, open, inputs } = read;
  const equityAtoms = accountEquityAtoms(collateralAtoms, inputs);
  const risks = new Map<string, PositionRisk>();
  open.forEach((position, index) => {
    const input = inputs[index]!;
    risks.set(position.market, {
      notionalAtoms: input.mark === null ? null : positionNotionalAtoms(input.size, input.mark),
      equityAtoms,
      pnlAtoms:
        input.mark === null ? null : positionPnlAtoms(input.size, input.quoteAtoms, input.mark),
      breakEven: breakEvenPrice(input.size, input.quoteAtoms),
      liquidation: estimateLiquidation(collateralAtoms, inputs, index),
      move: moveToLiquidation(collateralAtoms, inputs, index),
    });
  });
  return risks;
}

/** What a market's account charges that the liquidation test leaves out, and the size step its penalty is rounded on. */
export type RoomCosts = Pick<RoomPosition, "takerFeeBps" | "liqPenaltyBps" | "sizeStep">;

/**
 * Each position's costs from its market's account: its taker fee and
 * liquidation penalty, and the smallest step of the lot it is held in (the
 * position's own lot decimals, else the listed lot's). Null while the
 * market's account or settings have not been read.
 */
export function marketRoomCosts(
  limits: ReadonlyMap<string, MarketLimits>,
  marketSettings: MarketSettingsLookup,
): (position: Position) => RoomCosts | null {
  return (position) => {
    const limit = limits.get(position.market);
    const settings = marketSettings(position.market);
    if (!limit || limit.liqPenaltyBps === undefined || !settings) return null;
    const decimals = position.sizeDecimals ?? sizeDecimalsOf(settings);
    return {
      takerFeeBps: limit.takerFeeBps,
      liqPenaltyBps: limit.liqPenaltyBps,
      sizeStep: 10n ** BigInt(Math.max(9 - decimals, 0)),
    };
  };
}

/** How much the account can lose before liquidation, from the same inputs as `positionRisks` and each market's costs. */
export function accountRoom(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
  costsOf: (position: Position) => RoomCosts | null,
): LiquidationRoom {
  const read = riskInputs(positions, collateral, markOf);
  if (read === null) return { kind: "unknown" };
  const withCosts: RoomPosition[] = [];
  for (const [index, position] of read.open.entries()) {
    const costs = costsOf(position);
    if (costs === null) return { kind: "unknown" };
    withCosts.push({ ...read.inputs[index]!, ...costs });
  }
  return roomBeforeLiquidation(read.collateralAtoms, withCosts);
}

export type SafeCut =
  | { kind: "survives" }
  /** `size` is the reduce-only order to send, a decimal string of base units. */
  | { kind: "cut"; size: string }
  | { kind: "cannot" }
  | { kind: "unknown" };

function plainSize(size: bigint): string {
  const text = fromFixedPoint(size, 9);
  return text.replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * The reduce-only order that leaves `market`'s position at the largest size
 * surviving a move of `movePercent` against it, cut in whole lots of the
 * market's listed lot (the lot the order form checks), with the taker fee
 * the market's account states.
 */
export function positionSafeCut(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
  market: string,
  movePercent: number,
  limit: MarketLimits | undefined,
  settings: Pick<MarketInfo, "lotSize"> | undefined,
): SafeCut {
  const read = riskInputs(positions, collateral, markOf);
  const index = read ? read.open.findIndex((position) => position.market === market) : -1;
  const lot = settings ? parseFixed(settings.lotSize) : null;
  if (read === null || index < 0 || !limit || lot === null) return { kind: "unknown" };
  const safe = safeSize(read.collateralAtoms, read.inputs, index, {
    moveBps: BigInt(Math.round(movePercent * 100)),
    takerFeeBps: limit.takerFeeBps,
    lot,
  });
  return safe.kind === "cut" ? { kind: "cut", size: plainSize(safe.cut) } : safe;
}
