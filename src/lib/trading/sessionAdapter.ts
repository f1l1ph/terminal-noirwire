/**
 * What the terminal needs to know about a market's trading session, as plain
 * data. Whatever supplies it answers from what the exchange has already
 * reported; nothing here calls the chain. Times are milliseconds since the
 * epoch.
 */

/** Whether the market takes orders right now. "unknown" is a market whose session could not be read. */
export type SessionPhase = "open" | "closed" | "unknown";

export interface MarketSessionState {
  state: SessionPhase;
  /** When a closed market opens again; null when it is not known. */
  reopensAt: number | null;
  /** When an open market next closes; null when it is not known or the market never closes. */
  closesAt: number | null;
  /** Set only on a market being closed for good: the price every position on it is settled at, as shown. It takes no order of any kind. */
  windDownPrice?: string;
}

export interface SessionAdapter {
  /** Null where no session state is available for this market. */
  session(market: string): MarketSessionState | null;
}

/** The adapter until the exchange's session state is connected: nothing new shows. */
export const SESSION_NOT_AVAILABLE: SessionAdapter = {
  session: () => null,
};
