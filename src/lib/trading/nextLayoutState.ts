import type { NextMarket } from "../rollup/nextMarkets";
import { positionOn, type View } from "../rollup/sdk";
import {
  gateOpen,
  NEXT_EXIT_LIMIT,
  NEXT_GATE,
  NEXT_INLINE_SLOTS,
  slotIsolated,
  type NextLayoutCalls,
} from "../rollup/sdkNext";
import type { NextLayoutSession } from "../rollup/session";
import { lotsToSize, quoteAtomsToAmount, type MarketUnits } from "../rollup/units";
import type { ChainMarkets, ChainMarketState, MarketMarginRead, TraderState } from "./types";

/** What only the next layout's view states for an account, as last read. */
export interface NextAccountRead {
  /** Bit `k` says inline slot `k` is held in isolated margin. */
  isolatedMask: number;
  /** How many positions the seat keeps beyond its inline slots. */
  pooledPositions: number;
  /** Market id -> its isolated bucket's cash, as last read. */
  bucketCash: Map<number, bigint>;
}

/** A listed market bound to its market account on the rollup. */
interface BoundMarket {
  marketId: string;
  numericId: number;
  isPerp: boolean;
  units: MarketUnits;
  sizeDecimals: number;
}

/** Whether the seat holds market `marketId` in isolated margin, by the view's isolated byte as last read; cross while nothing has been read. */
export function heldIsolated(
  read: Pick<NextAccountRead, "isolatedMask"> | undefined,
  seat: View["snapshot"]["seat"],
  marketId: number,
): boolean {
  return read !== undefined && slotIsolated(positionOn(seat, marketId).slot, read.isolatedMask);
}

/** Each traded perpetual's margin mode on the seat, how many direct slots are free, and how many exits this device holds a handle of, by market. */
export function nextAccountFigures(
  read: NextAccountRead,
  calls: Pick<NextLayoutCalls, "exitHandles">,
  seat: View["snapshot"]["seat"],
  markets: Iterable<BoundMarket>,
): Pick<TraderState, "marginModes" | "freeDirectSlots" | "exitsHeld"> {
  const marginModes: Record<string, MarketMarginRead> = {};
  const exitsHeld: Record<string, number> = {};
  for (const market of markets) {
    const held =
      calls.exitHandles(market.numericId, "takeProfit").length +
      calls.exitHandles(market.numericId, "stopLoss").length;
    if (held > 0) exitsHeld[market.marketId] = held;
    if (!market.isPerp) continue;
    const isolated = heldIsolated(read, seat, market.numericId);
    const cash = read.bucketCash.get(market.numericId);
    marginModes[market.marketId] = {
      mode: isolated ? "isolated" : "cross",
      bucketMargin: isolated && cash !== undefined ? quoteAtomsToAmount(cash) : null,
    };
  }
  return {
    marginModes,
    freeDirectSlots: Math.max(0, NEXT_INLINE_SLOTS - seat.positions.length),
    exitsHeld,
  };
}

/** The traded markets as the next layout's accounts state them, in listed units and on this device's clock, which runs `aheadMs` behind the rollup's. */
export function chainMarketsOf(
  next: Pick<NextLayoutSession, "gates" | "profitWaitSeconds">,
  read: ReadonlyMap<number, NextMarket>,
  bound: Iterable<[string, BoundMarket]>,
  aheadMs: number,
): ChainMarkets {
  const markets: Record<string, ChainMarketState> = {};
  for (const [symbol, binding] of bound) {
    const market = read.get(binding.numericId);
    if (!market) continue;
    markets[symbol] = {
      session: market.session,
      funding: market.funding && {
        ...market.funding,
        nextStepAtMs: market.funding.nextStepAtMs - aheadMs,
      },
      positionCap: lotsToSize(binding.units, market.positionCap, binding.sizeDecimals),
      openInterestCap: lotsToSize(binding.units, market.openInterestCap, binding.sizeDecimals),
      settledAtMs: market.settledAt > 0n ? Number(market.settledAt) * 1000 - aheadMs : 0,
    };
  }
  return {
    markets,
    profitWaitSeconds: next.profitWaitSeconds,
    isolatedMargin: gateOpen(next.gates, NEXT_GATE.isolatedMargin),
    sessions: gateOpen(next.gates, NEXT_GATE.sessions),
    exitLimit: gateOpen(next.gates, NEXT_GATE.attachedExits) ? NEXT_EXIT_LIMIT : 0,
  };
}
