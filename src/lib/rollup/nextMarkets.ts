import { MARKET_KIND_CODE, type decodeMarketAccount } from "./sdk";
import { NEXT_SESSION, type MarketExt, type RiskRow } from "./sdkNext";

type ChainMarket = ReturnType<typeof decodeMarketAccount>;

/** What one market is read from on the next layout: its account, its risk row and its extension, the last two where they exist. */
export interface NextMarketSource {
  chain: Pick<ChainMarket, "baseSymbol" | "quoteSymbol"> & {
    params: Pick<
      ChainMarket["params"],
      | "marketId"
      | "kind"
      | "tick"
      | "baseLot"
      | "imBps"
      | "mmBps"
      | "positionCap"
      | "openInterestCap"
    >;
  };
  row: Pick<RiskRow, "imBps" | "mmBps" | "openInterestCap" | "settledAt"> | null;
  ext: Pick<MarketExt, "session" | "running" | "due" | "rateMicroBp" | "windDown"> | null;
}

/** A market's funding as its extension states it: the last step's rate and when the step in progress ends. */
export interface NextFunding {
  /** The rate the last step charged, in parts per million of a position's value per hour; positive means longs pay shorts. */
  ratePerHourPpm: number;
  /** The end of the funding step in progress, in milliseconds of the rollup's clock. */
  nextStepAtMs: number;
  sessionOpen: boolean;
}

/** One market as the next layout's accounts state it, in the program's own units. */
export interface NextMarket {
  marketId: number;
  baseSymbol: string;
  quoteSymbol: string;
  perp: boolean;
  /** Quote atoms per lot. */
  tick: bigint;
  /** Base atoms in one lot. */
  lot: bigint;
  imBps: number;
  mmBps: number;
  /** The most lots one seat may hold on one side. */
  positionCap: bigint;
  /** The most lots every seat together may hold open. */
  openInterestCap: bigint;
  /** Null where the market has no extension, so the program never closes it. */
  session: "open" | "closed" | null;
  /** Null where the market has no funding clock running. */
  funding: NextFunding | null;
  /** The last time the market was found unsettled, in rollup seconds; zero for never. */
  settledAt: bigint;
  /** The price, in quote atoms per lot, every position on a market being closed for good is settled at; zero for a market that is not. */
  windDownPrice: bigint;
}

const MICRO_BP_PER_EIGHT_HOURS_IN_ONE_PPM_PER_HOUR = 80_000;

/** A rate in micro basis points per eight hours as parts per million per hour. */
export function ratePerHourPpm(rateMicroBp: bigint): number {
  return Number(rateMicroBp) / MICRO_BP_PER_EIGHT_HOURS_IN_ONE_PPM_PER_HOUR;
}

export function sessionOfExt(ext: NextMarketSource["ext"]): "open" | "closed" | null {
  if (!ext) return null;
  return ext.session === NEXT_SESSION.closed ? "closed" : "open";
}

export function fundingOfExt(ext: NextMarketSource["ext"]): NextFunding | null {
  if (!ext || !ext.running || ext.due <= 0n) return null;
  return {
    ratePerHourPpm: ratePerHourPpm(ext.rateMicroBp),
    nextStepAtMs: Number(ext.due) * 1000,
    sessionOpen: sessionOfExt(ext) === "open",
  };
}

/** Every market of `chains` as its account, risk row and extension state it, by market id. */
export function nextMarketsFrom(
  chains: ReadonlyMap<number, NextMarketSource["chain"]>,
  state: {
    rows: ReadonlyMap<number, NextMarketSource["row"]>;
    exts: ReadonlyMap<number, NextMarketSource["ext"]>;
  },
): Map<number, NextMarket> {
  const markets = new Map<number, NextMarket>();
  for (const [marketId, chain] of chains) {
    markets.set(
      marketId,
      nextMarketOf({
        chain,
        row: state.rows.get(marketId) ?? null,
        ext: state.exts.get(marketId) ?? null,
      }),
    );
  }
  return markets;
}

/** A market's margins, cap and settled time come from its risk row where it has one: the row is what the program values a seat against. */
export function nextMarketOf({ chain, row, ext }: NextMarketSource): NextMarket {
  const { params } = chain;
  return {
    marketId: params.marketId,
    baseSymbol: chain.baseSymbol,
    quoteSymbol: chain.quoteSymbol,
    perp: params.kind === MARKET_KIND_CODE.perp,
    tick: params.tick,
    lot: params.baseLot,
    imBps: row?.imBps ?? params.imBps,
    mmBps: row?.mmBps ?? params.mmBps,
    positionCap: params.positionCap,
    openInterestCap: row?.openInterestCap ?? params.openInterestCap,
    session: sessionOfExt(ext),
    funding: fundingOfExt(ext),
    settledAt: row?.settledAt ?? 0n,
    windDownPrice: ext?.windDown.price ?? 0n,
  };
}

/** The markets a seat holds a position on, as its view lists them, and whether it keeps more the view does not list. */
export interface SeatHolding {
  held: number[];
  unlisted: boolean;
}

export function seatHoldingOf(read: {
  view: { snapshot: { seat: { positions: readonly { marketId: number; base: bigint }[] } } };
  pooledPositions: number;
}): SeatHolding {
  return {
    held: read.view.snapshot.seat.positions
      .filter((position) => position.base !== 0n)
      .map((position) => position.marketId),
    unlisted: read.pooledPositions > 0,
  };
}

/**
 * The markets being closed that a withdrawal names, so each position on one
 * is valued at its settlement price: those the seat holds a position on, or
 * every one while the seat may hold positions its view does not list or that
 * could not be read (`seat` null). None while the exchange states no
 * sessions, since the program then refuses a market named this way.
 */
export function windingDownToName(
  markets: Iterable<Pick<NextMarket, "marketId" | "windDownPrice">>,
  seat: SeatHolding | null,
  sessionsOpen: boolean,
): number[] {
  if (!sessionsOpen) return [];
  const named: number[] = [];
  for (const market of markets) {
    if (market.windDownPrice === 0n) continue;
    if (!seat || seat.unlisted || seat.held.includes(market.marketId)) named.push(market.marketId);
  }
  return named.sort((a, b) => a - b);
}
