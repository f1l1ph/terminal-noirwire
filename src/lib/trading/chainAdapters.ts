import {
  MARGIN_NOT_AVAILABLE,
  type AdapterResult,
  type MarginAdapter,
  type MarginMode,
} from "./marginAdapter";
import { SESSION_NOT_AVAILABLE, type SessionAdapter } from "./sessionAdapter";
import type { ChainMarkets, TraderState } from "./types";

/**
 * Market sessions as the exchange's own accounts state them. A market the
 * exchange trades but never closes reads as open. The accounts state no time
 * for the next change, so none is given.
 */
export function chainSessionAdapter(chain: ChainMarkets | null): SessionAdapter {
  if (!chain?.sessions) return SESSION_NOT_AVAILABLE;
  return {
    session: (market) => {
      const read = chain.markets[market];
      if (!read) return null;
      return { state: read.session ?? "open", reopensAt: null, closesAt: null };
    },
  };
}

/** The calls a margin adapter sends through; `amount` is signed, positive into the position's margin. */
export interface MarginCalls {
  setMarginMode(market: string, mode: MarginMode): Promise<AdapterResult>;
  moveIsolatedMargin(market: string, amount: string): Promise<AdapterResult>;
}

/**
 * Margin modes and funding from what the account and the exchange's markets
 * were last read as. Funding shows wherever a market states it; margin modes
 * only where the exchange has them switched on.
 */
export function chainMarginAdapter(
  chain: ChainMarkets | null,
  state: Pick<
    TraderState,
    "positions" | "openOrders" | "marginModes" | "freeDirectSlots" | "exitsHeld"
  >,
  calls: MarginCalls,
): MarginAdapter {
  if (!chain) return MARGIN_NOT_AVAILABLE;
  const modeOf = (market: string) =>
    chain.isolatedMargin ? (state.marginModes?.[market] ?? null) : null;
  return {
    marketMargin: (market) => {
      const read = modeOf(market);
      if (!read) return null;
      return {
        mode: read.mode,
        holdsPosition: state.positions[market] !== undefined,
        hasRestingOrder: state.openOrders.some((order) => order.market === market),
        hasExit: (state.exitsHeld?.[market] ?? 0) > 0,
        freeDirectSlots: state.freeDirectSlots ?? 0,
      };
    },
    position: (market) => {
      const read = modeOf(market);
      const position = state.positions[market];
      if (!read || !position || position.quote === undefined) return null;
      if (read.mode === "isolated" && read.bucketMargin === null) return null;
      if (position.maintenanceMarginBps === undefined) return null;
      return {
        mode: read.mode,
        bucketMargin: read.bucketMargin ?? "0",
        size: position.size,
        quote: position.quote,
        maintenanceBps: position.maintenanceMarginBps,
      };
    },
    funding: (market) => chain.markets[market]?.funding ?? null,
    setMarginMode: (market, mode) => calls.setMarginMode(market, mode),
    addMargin: (market, amount) => calls.moveIsolatedMargin(market, amount),
    removeMargin: (market, amount) => calls.moveIsolatedMargin(market, `-${amount}`),
  };
}
