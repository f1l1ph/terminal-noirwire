import { sizeDecimalsOf } from "@/lib/market-data/precision";
import type { MarketInfo } from "@/lib/market-data/types";
import { floorDiv, fromFixedPoint, parseFixed, toFixedPoint } from "./decimal";
import {
  breakEvenPrice,
  crossEquityAtoms,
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
import type { IsolatedPositionState, MarginAdapter } from "./marginAdapter";
import { isolatedEquity, isolatedLiquidation, isolatedMove } from "./marginMode";
import type { MarketLimits, MarketSettingsLookup, Position } from "./types";

/** Fixed-point quote units (9 decimals) per quote atom (6 decimals). */
const ATOM = 1_000n;

/** Quote atoms (6 decimals) from a decimal quote amount. */
function quoteToAtoms(amount: string): bigint {
  return toFixedPoint(amount) / ATOM;
}

/** How one market's position is margined, as the account last read it. */
export type PositionMargin =
  | { mode: "cross" }
  /** Backed by its own margin alone: `own` is null until that margin has been read, and `tick` is the market's tick its liquidation price is rounded to. */
  | { mode: "isolated"; own: IsolatedPositionState | null; tick: bigint | null };

export type MarginLookup = (market: string) => PositionMargin;

const CROSS: PositionMargin = { mode: "cross" };

/** Every position on the shared collateral, as where margin modes are not available. */
export const ALL_CROSS: MarginLookup = () => CROSS;

/** Each market's margin mode as the adapter reads it. A market reads isolated from its mode alone before its own margin has been read. */
export function marginLookup(adapter: MarginAdapter, settings: MarketSettingsLookup): MarginLookup {
  return (market) => {
    const read = adapter.position(market);
    const own = read?.mode === "isolated" ? read : null;
    if (own === null && adapter.marketMargin(market)?.mode !== "isolated") return CROSS;
    const tickSize = settings(market)?.tickSize;
    return { mode: "isolated", own, tick: tickSize === undefined ? null : parseFixed(tickSize) };
  };
}

/** The open positions that share the account's collateral. */
export function crossPositions(positions: Position[], marginOf: MarginLookup): Position[] {
  return positions.filter(
    (position) => Number(position.size) !== 0 && marginOf(position.market).mode === "cross",
  );
}

/** Whether a cross position on another market than `market` shares the account's collateral. */
export function otherCrossPositionsBeside(
  market: string,
  positions: Position[],
  marginOf: MarginLookup,
): boolean {
  return crossPositions(positions, marginOf).some((position) => position.market !== market);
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
  /** How far this market's mark can move against the position, every other mark held, before the account (an isolated position: its own margin) reaches its maintenance margin. */
  move: LiquidationMove;
  /** `|base| * mark` in quote atoms; null without a fresh mark. */
  notionalAtoms: bigint | null;
  /** Held in isolated margin: its liquidation, move and equity come from its own margin, never the collateral. */
  isolated: boolean;
  /**
   * The equity behind the position in quote atoms: for a cross position the
   * cross equity (collateral plus every cross position's P&L), null while a
   * cross position lacks a fresh mark; for an isolated one its own margin
   * plus its P&L, null until both are read.
   */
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

/** Leverage of the cross account: every cross position's notional over the equity they share. Isolated positions are left out; null without a cross position. */
export function accountLeverage(risks: Map<string, PositionRisk>): number | null {
  let notional = 0n;
  let equity: bigint | null = null;
  for (const risk of risks.values()) {
    if (risk.isolated) continue;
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
      isolated: false,
      equityAtoms: null,
    });
  }
  return risks;
}

interface IsolatedInput {
  market: string;
  input: RiskPosition;
  own: IsolatedPositionState | null;
  tick: bigint | null;
}

interface RiskInputs {
  collateralAtoms: bigint;
  /** The open cross positions, in the order of `inputs`: the collateral backs these alone. */
  open: Position[];
  inputs: RiskPosition[];
  /** The open isolated positions, each backed by its own margin alone. */
  isolated: IsolatedInput[];
}

/** The open positions in the program's terms, split by what backs them, or null when the account does not carry the cash flow, maintenance ratio and collateral they need. */
function riskInputs(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
  marginOf: MarginLookup,
): RiskInputs | null {
  if (collateral === null) return null;
  const open: Position[] = [];
  const inputs: RiskPosition[] = [];
  const isolated: IsolatedInput[] = [];
  for (const position of positions) {
    if (Number(position.size) === 0) continue;
    if (position.quote === undefined || position.maintenanceMarginBps === undefined) return null;
    const input: RiskPosition = {
      size: toFixedPoint(position.size),
      quoteAtoms: quoteToAtoms(position.quote),
      mark: markOrNull(markOf(position.market)),
      maintenanceBps: position.maintenanceMarginBps,
    };
    const margin = marginOf(position.market);
    if (margin.mode === "isolated") {
      isolated.push({ market: position.market, input, own: margin.own, tick: margin.tick });
    } else {
      open.push(position);
      inputs.push(input);
    }
  }
  return { collateralAtoms: quoteToAtoms(collateral), open, inputs, isolated };
}

/** What a position's figures are whatever backs it: its P&L, break-even and value at the mark. */
function ownFigures(
  input: RiskPosition,
): Pick<PositionRisk, "pnlAtoms" | "breakEven" | "notionalAtoms"> {
  return {
    pnlAtoms:
      input.mark === null ? null : positionPnlAtoms(input.size, input.quoteAtoms, input.mark),
    breakEven: breakEvenPrice(input.size, input.quoteAtoms),
    notionalAtoms: input.mark === null ? null : positionNotionalAtoms(input.size, input.mark),
  };
}

/** An isolated position's figures from its own margin alone, the same the position's own margin line works out. */
function ownMarginRisk({ input, own, tick }: IsolatedInput): PositionRisk {
  const { mark } = input;
  const equity = own === null || mark === null ? null : isolatedEquity(own, mark);
  const line = own !== null && tick !== null ? { position: own, mark, tick } : null;
  return {
    ...ownFigures(input),
    isolated: true,
    equityAtoms: equity === null ? null : floorDiv(equity.equity, ATOM),
    liquidation: line ? isolatedLiquidation({ ...line, extraMargin: 0n }) : { kind: "unknown" },
    move: line ? isolatedMove(line) : { kind: "unknown" },
  };
}

/**
 * Break-even, P&L and liquidation estimate for every open position of one
 * account, or null when the account does not carry what they need (the
 * program's cash flow per position, each market's maintenance margin, the
 * collateral). `markOf` gives a market's fresh mark as a decimal, or null.
 * A cross position's figures come from the collateral and the cross
 * positions alone; an isolated position's from its own margin alone.
 */
export function positionRisks(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
  marginOf: MarginLookup = ALL_CROSS,
): Map<string, PositionRisk> | null {
  const read = riskInputs(positions, collateral, markOf, marginOf);
  if (read === null) return null;
  const { collateralAtoms, open, inputs } = read;
  const equityAtoms = crossEquityAtoms(collateralAtoms, inputs);
  const risks = new Map<string, PositionRisk>();
  open.forEach((position, index) => {
    const input = inputs[index]!;
    risks.set(position.market, {
      ...ownFigures(input),
      isolated: false,
      equityAtoms,
      liquidation: estimateLiquidation(collateralAtoms, inputs, index),
      move: moveToLiquidation(collateralAtoms, inputs, index),
    });
  });
  for (const isolated of read.isolated) risks.set(isolated.market, ownMarginRisk(isolated));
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

/** How much the account can lose before liquidation, from the same inputs as `positionRisks` and each market's costs. Give it the cross positions: the collateral backs no other. */
export function accountRoom(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
  costsOf: (position: Position) => RoomCosts | null,
): LiquidationRoom {
  const read = riskInputs(positions, collateral, markOf, ALL_CROSS);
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
 * The reduce-only order that leaves `market`'s cross position at the largest
 * size the cross equity survives a move of `movePercent` against it with, cut
 * in whole lots of the market's listed lot (the lot the order form checks),
 * with the taker fee the market's account states. Unknown for an isolated
 * position, which the rest of the account does not back.
 */
export function positionSafeCut(
  positions: Position[],
  collateral: string | null,
  markOf: (market: string) => string | null,
  market: string,
  movePercent: number,
  limit: MarketLimits | undefined,
  settings: Pick<MarketInfo, "lotSize"> | undefined,
  marginOf: MarginLookup = ALL_CROSS,
): SafeCut {
  const read = riskInputs(positions, collateral, markOf, marginOf);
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
