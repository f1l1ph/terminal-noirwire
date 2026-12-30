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
 * for the next change, so none is given. A market being closed for good reads
 * as closed, with its settlement price, whether or not the exchange states
 * sessions.
 */
export function chainSessionAdapter(chain: ChainMarkets | null): SessionAdapter {
  if (!chain) return SESSION_NOT_AVAILABLE;
  const closing = Object.values(chain.markets).some((read) => read.windDownPrice !== null);
  if (!chain.sessions && !closing) return SESSION_NOT_AVAILABLE;
  return {
    session: (market) => {
      const read = chain.markets[market];
      if (!read) return null;
      if (read.windDownPrice !== null) {
        return {
          state: "closed",
          reopensAt: null,
          closesAt: null,
          windDownPrice: read.windDownPrice,
        };
      }
      if (!chain.sessions) return null;
      return { state: read.session ?? "open", reopensAt: null, closesAt: null };
    },
  };
}

/** The calls a margin adapter sends through; `amount` is signed, positive into the position's margin. */
export interface MarginCalls {
  setMarginMode(market: string, mode: MarginMode): Promise<AdapterResult>;
  moveIsolatedMargin(market: string, amount: string): Promise<AdapterResult>;
  repayIsolatedDebt(market: string, owed: string): Promise<AdapterResult>;
}

/**
 * Margin modes and funding from what the account and the exchange's markets
 * were last read as. Funding shows wherever a market states it. A market the
 * seat holds isolated always shows as isolated, since the program and the
 * available figure both count it so; a cross market offers the switch only
 * where the exchange has margin modes switched on.
 */
export function chainMarginAdapter(
  chain: ChainMarkets | null,
  state: Pick<
    TraderState,
    "positions" | "openOrders" | "marginModes" | "freeDirectSlots" | "exitsHeld" | "exitsChecking"
  >,
  calls: MarginCalls,
): MarginAdapter {
  const switchable = chain?.isolatedMargin ?? false;
  const modeOf = (market: string) => {
    const read = state.marginModes?.[market] ?? null;
    return read && (switchable || read.mode === "isolated") ? read : null;
  };
  const anyIsolated = Object.values(state.marginModes ?? {}).some(
    (read) => read.mode === "isolated",
  );
  if (!chain && !anyIsolated) return MARGIN_NOT_AVAILABLE;
  return {
    debts: () =>
      Object.entries(state.marginModes ?? {}).flatMap(([market, read]) =>
        read.mode === "isolated" &&
        read.bucketMargin?.startsWith("-") &&
        state.positions[market] === undefined
          ? [{ market, owed: read.bucketMargin.slice(1) }]
          : [],
      ),
    marketMargin: (market) => {
      const read = modeOf(market);
      if (!read) return null;
      return {
        mode: read.mode,
        holdsPosition: state.positions[market] !== undefined,
        hasRestingOrder: state.openOrders.some((order) => order.market === market),
        hasExit: (state.exitsHeld?.[market] ?? 0) > 0,
        ...(state.exitsChecking?.[market] ? { exitsChecking: true } : {}),
        freeDirectSlots: state.freeDirectSlots ?? 0,
        bucketMargin: read.bucketMargin,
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
    funding: (market) => chain?.markets[market]?.funding ?? null,
    setMarginMode: (market, mode) => calls.setMarginMode(market, mode),
    repayDebt: (market, owed) => calls.repayIsolatedDebt(market, owed),
    addMargin: (market, amount) => calls.moveIsolatedMargin(market, amount),
    removeMargin: (market, amount) => calls.moveIsolatedMargin(market, `-${amount}`),
  };
}
