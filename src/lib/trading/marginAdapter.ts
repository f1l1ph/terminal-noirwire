/**
 * What the terminal needs to know about margin modes and funding, as plain
 * data. Nothing here calls the chain: whatever supplies this data answers
 * from what the account has already read, and whatever carries out a request
 * reports how it came out. Money and prices are decimal strings in the quote
 * token's units; sizes are signed decimal strings (long positive).
 */

export type MarginMode = "cross" | "isolated";

/** What a market's margin mode and the account's room for it look like right now. */
export interface MarketMarginState {
  /** The market's current margin mode. */
  mode: MarginMode;
  /** The account holds a position in this market. */
  holdsPosition: boolean;
  /** The account has an order resting on this market's book. */
  hasRestingOrder: boolean;
  /** The account has an exit (take profit or stop loss) waiting on this market. */
  hasExit: boolean;
  /** The exits were counted before the position last changed and are being read again. */
  exitsChecking?: boolean;
  /** How many of the account's four direct slots are free; an isolated market needs one. */
  freeDirectSlots: number;
  /** Margin set aside for this market alone while it is isolated, in quote units. Null or absent while not read. */
  bucketMargin?: string | null;
}

/** One position's margin as the account holds it. */
export interface IsolatedPositionState {
  mode: MarginMode;
  /** Margin set aside for this position alone, in quote units. Meaningful when the mode is isolated. */
  bucketMargin: string;
  /** The position's signed size in base units. */
  size: string;
  /** The position's signed net quote cash flow in quote units (`-size * break-even price`). */
  quote: string;
  /** The market's maintenance margin ratio in basis points. */
  maintenanceBps: number;
}

/** A market's funding as the last step charged it, and when the next step comes. */
export interface MarketFundingState {
  /** The rate the last funding step charged, per hour in parts per million of a position's value; positive means longs pay shorts. The next step may charge another. */
  ratePerHourPpm: number;
  /** When funding is next settled, in milliseconds since the epoch. */
  nextStepAtMs: number;
  /** The market's session is open. While closed, funding stops and only orders that reduce a position are accepted. */
  sessionOpen: boolean;
}

export type AdapterResult = { ok: true } | { ok: false; reason: string };

/** An isolated market with no position whose own margin is below zero, and what it owes in quote units. */
export interface IsolatedDebt {
  market: string;
  owed: string;
}

export interface MarginAdapter {
  /** The isolated markets left in debt, among those whose own margin has been read. */
  debts(): IsolatedDebt[];
  /** Pays a market's debt, and sends nothing once it is no longer exactly `owed`. */
  repayDebt(market: string, owed: string): Promise<AdapterResult>;
  /** Null where margin modes are not available for this market. */
  marketMargin(market: string): MarketMarginState | null;
  /** Null where the account holds no margin figures for this position. */
  position(market: string): IsolatedPositionState | null;
  /** Null where funding is not available for this market. */
  funding(market: string): MarketFundingState | null;
  setMarginMode(market: string, mode: MarginMode): Promise<AdapterResult>;
  addMargin(market: string, amount: string): Promise<AdapterResult>;
  removeMargin(market: string, amount: string): Promise<AdapterResult>;
}

export const NOT_AVAILABLE: AdapterResult = { ok: false, reason: "Not available." };

/** The adapter until the program's margin modes and funding are connected: nothing new shows. */
export const MARGIN_NOT_AVAILABLE: MarginAdapter = {
  debts: () => [],
  repayDebt: async () => NOT_AVAILABLE,
  marketMargin: () => null,
  position: () => null,
  funding: () => null,
  setMarginMode: async () => NOT_AVAILABLE,
  addMargin: async () => NOT_AVAILABLE,
  removeMargin: async () => NOT_AVAILABLE,
};
