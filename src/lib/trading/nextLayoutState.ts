import { seatHoldingOf, windingDownToName, type NextMarket } from "../rollup/nextMarkets";
import { positionOn, type View } from "../rollup/sdk";
import {
  gateOpen,
  NEXT_EXIT_LIMIT,
  NEXT_GATE,
  NEXT_INLINE_SLOTS,
  slotIsolated,
  type ListedExitFacts,
} from "../rollup/sdkNext";
import type { NextLayoutSession } from "../rollup/session";
import {
  chainAtomsToPrice,
  lotsToSize,
  quoteAtomsToAmount,
  type MarketUnits,
} from "../rollup/units";
import { formatDecimal } from "../format";
import { BPS_SCALE } from "./decimal";
import type {
  ChainMarkets,
  ChainMarketState,
  ListedExit,
  MarketMarginRead,
  TraderState,
} from "./types";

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
  priceDecimals: number;
}

function listedStateOf(facts: ListedExitFacts): ListedExit["state"] {
  if (facts.unfillable) return "unfillable";
  if (facts.blocked) return "blockedByRestingOrders";
  return facts.state === "waiting" ? "waiting" : "armed";
}

/** An exit as listed, in the market's own units: the price it fires at, its size, and how far past that price it may fill. */
export function listedExitOf(facts: ListedExitFacts, market: BoundMarket): ListedExit {
  const { trigger, worst } = facts;
  const distance = worst > trigger ? worst - trigger : trigger - worst;
  const slippage =
    worst === 0n || trigger === 0n ? null : Number((distance * BPS_SCALE + trigger / 2n) / trigger);
  return {
    id: facts.handle.toString(),
    kind: facts.kind,
    price: chainAtomsToPrice(market.units, facts.trigger, market.priceDecimals),
    size: facts.lots === null ? null : lotsToSize(market.units, facts.lots, market.sizeDecimals),
    slippageBps: slippage,
    withOrder: facts.fromOrder,
    ...(facts.orderShareBps !== null && facts.lots === 0n
      ? { orderShareBps: facts.orderShareBps }
      : {}),
    state: listedStateOf(facts),
  };
}

/** Whether the seat holds market `marketId` in isolated margin, by the view's isolated byte as last read; cross while nothing has been read. */
export function heldIsolated(
  read: Pick<NextAccountRead, "isolatedMask"> | undefined,
  seat: View["snapshot"]["seat"],
  marketId: number,
): boolean {
  return read !== undefined && slotIsolated(positionOn(seat, marketId).slot, read.isolatedMask);
}

/** Each traded perpetual's margin mode on the seat, how many direct slots are free, and how many exits each position holds as last listed, by market. */
export function nextAccountFigures(
  read: NextAccountRead,
  exitCounts: ReadonlyMap<number, number>,
  seat: View["snapshot"]["seat"],
  markets: Iterable<BoundMarket>,
): Pick<TraderState, "marginModes" | "freeDirectSlots" | "exitsHeld"> {
  const marginModes: Record<string, MarketMarginRead> = {};
  const exitsHeld: Record<string, number> = {};
  for (const market of markets) {
    const held = exitCounts.get(market.numericId) ?? 0;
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

/**
 * The markets being closed that the seat holds, read now, for a withdrawal by
 * order key to name. A market read that fails keeps the markets the session
 * was built with; a view that cannot be read names every one being closed.
 */
export async function windingDownHeld(
  next: Pick<NextLayoutSession, "gates" | "markets" | "readMarkets" | "readView">,
): Promise<number[]> {
  const markets = next.readMarkets
    ? await next.readMarkets().catch(() => next.markets)
    : next.markets;
  const closing = [...markets.values()].filter((market) => market.windDownPrice !== 0n);
  if (closing.length === 0) return [];
  const seat = next.readView ? await next.readView().then(seatHoldingOf, () => null) : null;
  return windingDownToName(closing, seat, gateOpen(next.gates, NEXT_GATE.sessions));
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
      windDownPrice:
        market.windDownPrice > 0n
          ? formatDecimal(
              chainAtomsToPrice(binding.units, market.windDownPrice, binding.priceDecimals),
              binding.priceDecimals,
            )
          : null,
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
