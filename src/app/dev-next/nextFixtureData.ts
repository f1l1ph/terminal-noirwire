import type { PriceCurve } from "@/lib/market-data/curve";
import type { MarketInfo } from "@/lib/market-data/types";
import { toFixedPoint } from "@/lib/trading/decimal";
import { FILL_LIMIT_REASON } from "@/lib/trading/fillLimit";
import type {
  AdapterResult,
  IsolatedPositionState,
  MarginAdapter,
  MarketFundingState,
  MarketMarginState,
} from "@/lib/trading/marginAdapter";
import type { MarketSessionState, SessionAdapter } from "@/lib/trading/sessionAdapter";
import type { TicketSize } from "@/lib/trading/ticketSizePrice";
import type {
  Balance,
  MarketLimits,
  OpenOrder,
  PlaceOrderResult,
  Position,
} from "@/lib/trading/types";

export type NextScenario =
  | "closed"
  | "isolated"
  | "besideIsolated"
  | "exits"
  | "edit"
  | "moving"
  | "upgraded"
  | "empty"
  | "refusals"
  | "ticket"
  | "fillLimit"
  | "windingDown";

export const NEXT_SCENARIOS: readonly NextScenario[] = [
  "closed",
  "isolated",
  "besideIsolated",
  "exits",
  "edit",
  "moving",
  "upgraded",
  "empty",
  "refusals",
  "ticket",
  "fillLimit",
  "windingDown",
];

/** Saturday 2026-12-26, 14:00 UTC: crypto trades, stocks, the index and the metals are shut for the weekend. */
export const NOW = Date.UTC(2026, 11, 26, 14, 0);
const STOCKS_REOPEN = Date.UTC(2026, 11, 28, 1, 0);
const METALS_REOPEN = Date.UTC(2026, 11, 27, 23, 0);
const MARK_AGE_MS = 2_000;

type Group = "crypto" | "stock" | "index" | "metal";

interface Listing {
  id: string;
  base: string;
  name: string;
  group: Group;
  tick: string;
  lot: string;
  mark: string;
  change: number;
  volume: string;
  openInterest: string;
}

const LISTINGS: Listing[] = [
  {
    id: "NSOL-PERP",
    base: "SOL",
    name: "Solana",
    group: "crypto",
    tick: "0.010000",
    lot: "0.001000",
    mark: "183.10",
    change: 2.41,
    volume: "18452310.55",
    openInterest: "48211.442",
  },
  {
    id: "NBTC-PERP",
    base: "BTC",
    name: "Bitcoin",
    group: "crypto",
    tick: "10.000000",
    lot: "0.000001",
    mark: "104230",
    change: -0.82,
    volume: "96210448.10",
    openInterest: "812.553201",
  },
  {
    id: "NETH-PERP",
    base: "ETH",
    name: "Ether",
    group: "crypto",
    tick: "0.200000",
    lot: "0.000010",
    mark: "3412.80",
    change: 1.07,
    volume: "40112003.92",
    openInterest: "9120.55210",
  },
  {
    id: "NHYPE-PERP",
    base: "HYPE",
    name: "Hyperliquid",
    group: "crypto",
    tick: "0.002000",
    lot: "0.001000",
    mark: "31.274",
    change: -4.18,
    volume: "5120334.40",
    openInterest: "220114.250",
  },
  {
    id: "NNVDA-PERP",
    base: "NVDAx",
    name: "NVIDIA",
    group: "stock",
    tick: "0.010000",
    lot: "0.000100",
    mark: "182.31",
    change: 0.64,
    volume: "2210931.18",
    openInterest: "15210.4400",
  },
  {
    id: "NTSLA-PERP",
    base: "TSLAx",
    name: "Tesla",
    group: "stock",
    tick: "0.040000",
    lot: "0.000025",
    mark: "421.08",
    change: -1.92,
    volume: "1830220.05",
    openInterest: "4021.330025",
  },
  {
    id: "NAAPL-PERP",
    base: "AAPLx",
    name: "Apple",
    group: "stock",
    tick: "0.020000",
    lot: "0.000050",
    mark: "254.12",
    change: 0.18,
    volume: "990114.72",
    openInterest: "3120.11005",
  },
  {
    id: "NGME-PERP",
    base: "GMEx",
    name: "GameStop",
    group: "stock",
    tick: "0.002000",
    lot: "0.000500",
    mark: "22.418",
    change: 7.35,
    volume: "411203.33",
    openInterest: "60221.5005",
  },
  {
    id: "NSPYX-PERP",
    base: "SPYx",
    name: "S&P 500 token",
    group: "index",
    tick: "0.050000",
    lot: "0.000020",
    mark: "684.35",
    change: 0.31,
    volume: "3120448.90",
    openInterest: "2210.00004",
  },
  {
    id: "NXAU-PERP",
    base: "XAU",
    name: "Gold",
    group: "metal",
    tick: "0.250000",
    lot: "0.000004",
    mark: "4486.25",
    change: -0.27,
    volume: "1210554.00",
    openInterest: "88.120004",
  },
  {
    id: "NXAG-PERP",
    base: "XAG",
    name: "Silver",
    group: "metal",
    tick: "0.004000",
    lot: "0.000250",
    mark: "71.236",
    change: 1.55,
    volume: "640220.18",
    openInterest: "9021.75025",
  },
];

const REOPENS: Partial<Record<Group, number>> = {
  stock: STOCKS_REOPEN,
  index: STOCKS_REOPEN,
  metal: METALS_REOPEN,
};

const marketOf = (listing: Listing): MarketInfo => {
  const reopens = REOPENS[listing.group];
  return {
    id: listing.id,
    kind: "perp",
    base: listing.base,
    quote: "USDC",
    tickSize: listing.tick,
    lotSize: listing.lot,
    maxLeverage: listing.group === "crypto" ? 10 : 5,
    markPrice: listing.mark,
    markPriceUpdatedAtMs: NOW - MARK_AGE_MS,
    change24hPercent: listing.change,
    volume24h: listing.volume,
    openInterest: listing.openInterest,
    group: listing.group,
    name: listing.name,
    minOrderNotional: "1.000000",
    session:
      reopens === undefined
        ? undefined
        : { open: false, nextChangeAtMs: reopens, followingChangeAtMs: null },
  };
};

export const MARKETS: MarketInfo[] = LISTINGS.map(marketOf);

export const marketById = (id: string): MarketInfo | undefined =>
  MARKETS.find((market) => market.id === id);

export const MARKS: Record<string, { price: string; time: number }> = Object.fromEntries(
  MARKETS.map((market) => [market.id, { price: market.markPrice ?? "0", time: NOW - MARK_AGE_MS }]),
);

export const LIMITS = new Map<string, MarketLimits>(
  MARKETS.map((market) => {
    const crypto = market.group === "crypto";
    return [
      market.id,
      {
        imBps: crypto ? 1000 : 2000,
        mmBps: crypto ? 500 : 1000,
        takerFeeBps: 5,
        liqPenaltyBps: 100,
        bandBps: 500,
        minSize: market.lotSize,
        minNotional: "1.000000",
        positionCap: "1000000.000000",
        maxOpenOrders: 32,
      },
    ];
  }),
);

const SESSIONS: Record<string, MarketSessionState> = Object.fromEntries(
  LISTINGS.map((listing) => {
    const reopens = REOPENS[listing.group];
    const state: MarketSessionState =
      reopens === undefined
        ? { state: "open", reopensAt: null, closesAt: null }
        : { state: "closed", reopensAt: reopens, closesAt: null };
    return [listing.id, state];
  }),
);

const SESSION: SessionAdapter = { session: (id) => SESSIONS[id] ?? null };

/** HYPE being closed for good, every position on it to be settled at 29.850. */
const WINDING_DOWN: SessionAdapter = {
  session: (id) =>
    id === "NHYPE-PERP"
      ? { state: "closed", reopensAt: null, closesAt: null, windDownPrice: "29.850" }
      : SESSION.session(id),
};

export const sessionOf = (scenario: NextScenario): SessionAdapter =>
  scenario === "windingDown" ? WINDING_DOWN : SESSION;

const RATE_PPM: Record<string, number> = {
  "NSOL-PERP": 125,
  "NBTC-PERP": 42,
  "NETH-PERP": 60,
  "NHYPE-PERP": -310,
};

const FUNDING: Record<string, MarketFundingState> = Object.fromEntries(
  LISTINGS.map((listing) => {
    const open = REOPENS[listing.group] === undefined;
    return [
      listing.id,
      {
        ratePerHourPpm: RATE_PPM[listing.id] ?? 18,
        nextStepAtMs: NOW + 38 * 60_000,
        sessionOpen: open,
      },
    ];
  }),
);

/** A signed position with the quote cash flow the program holds for it: `-size * entry`. */
function held(market: string, size: string, entryPrice: string, mmBps: number): Position {
  const quote = (-Number(size) * Number(entryPrice)).toFixed(6);
  return { market, size, entryPrice, quote, maintenanceMarginBps: mmBps };
}

export interface ScenarioData {
  selected: string;
  positions: Position[];
  collateral: Balance;
  /** Each market's margin mode on the ticket, or the default for a market not named. */
  marginStates: Record<string, MarketMarginState>;
  /** Positions held in isolated margin, by market. */
  isolated: Record<string, IsolatedPositionState>;
  /** Orders still resting, none unless named. */
  openOrders?: OpenOrder[];
  /** The market maker's shown prices on the selected market, none unless named. */
  priceCurve?: PriceCurve;
  /** What an order sent from the ticket comes to; the ticket sends nothing unless named. */
  placed?: PlaceOrderResult;
}

const FREE_CROSS: MarketMarginState = {
  mode: "cross",
  holdsPosition: false,
  hasRestingOrder: false,
  hasExit: false,
  freeDirectSlots: 3,
};

const crossHolding = (hasExit = false): MarketMarginState => ({
  ...FREE_CROSS,
  holdsPosition: true,
  hasExit,
});

const funded = (total: string, available: string): Balance => ({
  asset: "USDC",
  available,
  reserved: "0",
  total,
});

const isolatedOf = (position: Position, bucketMargin: string): IsolatedPositionState => ({
  mode: "isolated",
  bucketMargin,
  size: position.size,
  quote: position.quote ?? "0",
  maintenanceBps: position.maintenanceMarginBps ?? 500,
});

const SOL_TINY = held("NSOL-PERP", "0.003", "185.20", 500);
const BTC_BIG = held("NBTC-PERP", "2.483519", "98410", 500);
const BTC_SMALL = held("NBTC-PERP", "0.050000", "101200", 500);
const NVDA_LONG = held("NNVDA-PERP", "12.5000", "176.84", 1000);
const GOLD_SHORT = held("NXAU-PERP", "-0.120000", "4510.50", 1000);
const HYPE_LONG = held("NHYPE-PERP", "120.000", "33.10", 500);

/** The isolated scenario's available collateral: 54,000 plus the cross BTC profit of 151.50, less the cross HYPE loss of 219.12 and the initial margin of those two alone (521.15 and 375.29). The isolated SOL and ETH positions take nothing from it. */
const BESIDE_ISOLATED_AVAILABLE = "53035.94";
const SOL_ISOLATED = held("NSOL-PERP", "40.000", "187.00", 500);
const ETH_ISOLATED = held("NETH-PERP", "-1.50000", "3450.00", 500);
const SOL_WITH_EXITS = held("NSOL-PERP", "3.000", "180.20", 500);

/** A market held in isolated margin with `bucketMargin` of its own, as the account reads it for both the market and its position. */
const isolatedHolding = (bucketMargin: string, hasExit = false): MarketMarginState => ({
  ...crossHolding(hasExit),
  mode: "isolated",
  freeDirectSlots: 1,
  bucketMargin,
});

/** HYPE in isolated margin with 250 of its own and no position yet: an order there draws on those 250 alone. */
const HYPE_ISOLATED_FLAT: MarketMarginState = {
  ...FREE_CROSS,
  mode: "isolated",
  freeDirectSlots: 1,
  bucketMargin: "250",
};

/** Ten asks of one SOL each, from 183.20 up by 0.10, and ten bids below: more than one order fills against. */
const TEN_DEEP: PriceCurve = {
  sequence: 1,
  referencePrice: toFixedPoint("183.10"),
  reason: null,
  asks: Array.from({ length: 10 }, (_, index) => ({
    price: toFixedPoint((183.2 + index / 10).toFixed(2)),
    size: toFixedPoint("1"),
  })),
  bids: Array.from({ length: 10 }, (_, index) => ({
    price: toFixedPoint((183.0 - index / 10).toFixed(2)),
    size: toFixedPoint("1"),
  })),
};

/** An order that stopped at the most resting orders one order fills against. */
const ENDED_AT_FILL_LIMIT: PlaceOrderResult = {
  orderId: "",
  tag: "",
  status: "partiallyFilled",
  filledSize: "8.000",
  remainingSize: "2.500",
  reason: FILL_LIMIT_REASON,
  endedAtFillLimit: true,
  restCancelled: true,
};

/** The fill limit scenario's order as the price for size panel prices it: 10.5 SOL at the 183.10 mark. */
export const FILL_LIMIT_TICKET: TicketSize = {
  side: "buy",
  quantity: toFixedPoint("10.5"),
  notional: toFixedPoint("1922.55"),
  limitPrice: null,
};

const SCENARIOS: Record<NextScenario, ScenarioData> = {
  closed: {
    selected: "NNVDA-PERP",
    positions: [NVDA_LONG, BTC_BIG, SOL_TINY, GOLD_SHORT],
    collateral: funded("61250.00", "12480.35"),
    marginStates: { "NNVDA-PERP": crossHolding() },
    isolated: {},
  },
  isolated: {
    selected: "NSOL-PERP",
    positions: [SOL_ISOLATED, ETH_ISOLATED, BTC_SMALL, HYPE_LONG],
    collateral: funded("54000.00", BESIDE_ISOLATED_AVAILABLE),
    marginStates: {
      "NSOL-PERP": isolatedHolding("540", true),
      "NETH-PERP": isolatedHolding("900"),
    },
    isolated: {
      "NSOL-PERP": isolatedOf(SOL_ISOLATED, "540"),
      "NETH-PERP": isolatedOf(ETH_ISOLATED, "900"),
    },
  },
  besideIsolated: {
    selected: "NBTC-PERP",
    positions: [SOL_ISOLATED, ETH_ISOLATED],
    collateral: funded("54000.00", "54000.00"),
    marginStates: {
      "NSOL-PERP": isolatedHolding("540"),
      "NETH-PERP": isolatedHolding("900"),
      "NHYPE-PERP": HYPE_ISOLATED_FLAT,
    },
    isolated: {
      "NSOL-PERP": isolatedOf(SOL_ISOLATED, "540"),
      "NETH-PERP": isolatedOf(ETH_ISOLATED, "900"),
    },
  },
  exits: {
    selected: "NSOL-PERP",
    positions: [SOL_WITH_EXITS],
    collateral: funded("2400.00", "1860.00"),
    marginStates: { "NSOL-PERP": crossHolding(true) },
    isolated: {},
  },
  edit: {
    selected: "NSOL-PERP",
    positions: [SOL_WITH_EXITS],
    collateral: funded("2400.00", "1860.00"),
    marginStates: { "NSOL-PERP": crossHolding(true) },
    isolated: {},
  },
  moving: {
    selected: "NSOL-PERP",
    positions: [SOL_WITH_EXITS],
    collateral: funded("2400.00", "1860.00"),
    marginStates: { "NSOL-PERP": crossHolding(true) },
    isolated: {},
    openOrders: [
      {
        orderId: "41",
        tag: "",
        market: "NSOL-PERP",
        side: "buy",
        type: "limit",
        price: "176.00",
        size: "1.000",
        remainingSize: "1.000",
        reduceOnly: false,
        expiresAtMs: null,
      },
    ],
  },
  upgraded: {
    selected: "NSOL-PERP",
    positions: [SOL_WITH_EXITS, NVDA_LONG],
    collateral: funded("4800.00", "2210.00"),
    marginStates: { "NSOL-PERP": crossHolding(true), "NNVDA-PERP": crossHolding(true) },
    isolated: {},
  },
  empty: {
    selected: "NSOL-PERP",
    positions: [],
    collateral: funded("0", "0"),
    marginStates: {},
    isolated: {},
  },
  refusals: {
    selected: "NSOL-PERP",
    positions: [],
    collateral: funded("500.00", "500.00"),
    marginStates: {},
    isolated: {},
  },
  ticket: {
    selected: "NSOL-PERP",
    positions: [],
    collateral: funded("2400.00", "2400.00"),
    marginStates: {},
    isolated: {},
  },
  fillLimit: {
    selected: "NSOL-PERP",
    positions: [],
    collateral: funded("2400.00", "2400.00"),
    marginStates: {},
    isolated: {},
    priceCurve: TEN_DEEP,
    placed: ENDED_AT_FILL_LIMIT,
  },
  windingDown: {
    selected: "NHYPE-PERP",
    positions: [HYPE_LONG, BTC_SMALL],
    collateral: funded("6200.00", "4310.00"),
    marginStates: { "NHYPE-PERP": crossHolding() },
    isolated: {},
  },
};

export const scenarioData = (scenario: NextScenario): ScenarioData => SCENARIOS[scenario];

const OK: AdapterResult = { ok: true };

/** The margin adapter a scenario reads: its modes, its isolated positions, and funding for every market. */
export function marginAdapterOf(data: ScenarioData): MarginAdapter {
  return {
    marketMargin: (id) => data.marginStates[id] ?? FREE_CROSS,
    position: (id) => data.isolated[id] ?? null,
    funding: (id) => FUNDING[id] ?? null,
    setMarginMode: async () => OK,
    addMargin: async () => OK,
    removeMargin: async () => OK,
  };
}
