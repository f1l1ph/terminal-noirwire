import { Keypair, type PublicKey } from "@solana/web3.js";
import { keypairOwnerSigner } from "@/lib/wallet/ownerSigner";
import { RollupTradingClient } from "@/lib/trading/rollupClient";
import type { NextLayoutSession, RollupSession, TraderClientLike } from "@/lib/rollup/session";
import type { NextMarket } from "@/lib/rollup/nextMarkets";
import type { MarketSettingsLookup, WalletIdentity } from "@/lib/trading/types";
import { watchLayout } from "@/lib/rollup/layout";
import {
  LAYOUT_WORD,
  NEXT_GATE,
  NextLayoutCalls,
  type NextPages,
  type NextViewRead,
  type ValuedKeyCall,
} from "@/lib/rollup/sdkNext";
import {
  PACKAGE_PROGRAM_ID,
  RESULT_STATUS_CODE,
  type OrderResult,
  type Timing,
  type View,
} from "@/lib/rollup/sdk";
import { memoryStore, PERP_MARKET, singleMarketDeployment, USDC } from "./rollupFixtures";

export const NEXT_WALLET: WalletIdentity = {
  address: "owner-address",
  secretKeyHex: "aa".repeat(64),
};

export const NEXT_PAGES: NextPages = {
  riskPages: [0],
  perps: [0],
  poolPages: undefined,
  withExt: [0],
  principal: true,
};

export const ALL_GATES =
  NEXT_GATE.attachedExits | NEXT_GATE.isolatedMargin | NEXT_GATE.sessions | NEXT_GATE.profitWait;

/** The SOL perpetual as the next layout's accounts state it: open, funding running. */
export const nextMarket = (over: Partial<NextMarket> = {}): NextMarket => ({
  marketId: 0,
  baseSymbol: "NSOL",
  quoteSymbol: "NUSD",
  perp: true,
  tick: 100n,
  lot: 1_000_000n,
  imBps: 1_000,
  mmBps: 500,
  positionCap: 4_000n,
  openInterestCap: 90_000n,
  session: "open",
  funding: { ratePerHourPpm: 12.5, nextStepAtMs: 1_800_000_600_000, sessionOpen: true },
  settledAt: 0n,
  windDownPrice: 0n,
  ...over,
});

const emptySlot = { base: 0n, quote: 0n, openBidLots: 0n, openAskLots: 0n };

/** A seated view holding `base` lots of market 0 in inline slot 0. */
export function nextView(base: bigint, resultsWritten = 1, results: OrderResult[] = []): View {
  return {
    orderKeys: [],
    resultsWritten,
    results,
    seatRecorded: true,
    snapshotOld: false,
    snapshot: {
      seat: {
        collateral: 500n * USDC,
        spot: [],
        positions: [
          { ...emptySlot, marketId: 0, slot: 0, base, quote: base === 0n ? 0n : -1000n * USDC },
        ],
      },
      marketId: 0,
      orders: [],
      triggerStatus: null,
    },
  } as unknown as View;
}

export const nextRead = (view: View, over: Partial<NextViewRead> = {}): NextViewRead => ({
  view,
  isolatedMask: 0,
  bucketCash: null,
  pooledPositions: 0,
  ...over,
});

/** An order-key call on market 0 as the package's client values it against `NEXT_PAGES`, with `key` standing in for every key it names. */
export const nextKeyCall = (
  over: Partial<ValuedKeyCall> = {},
  key: PublicKey = Keypair.generate().publicKey,
): ValuedKeyCall => ({
  orderKey: key,
  owner: key,
  expiresAt: 0n,
  replacement: key,
  clientOrderId: 1n,
  marketId: 0,
  riskPages: NEXT_PAGES.riskPages,
  withExt: true,
  withHeap: false,
  poolPages: NEXT_PAGES.poolPages,
  ...over,
});

/** A one-lot buy at the lowest price, as an order's instruction carries it. */
export const nextOrderInput = () => ({
  side: 0,
  orderType: 0,
  price: 1n,
  size: 1n,
  reduceOnly: false,
  secret: new Uint8Array(16),
  expiry: 0n,
});

export type SentResult = OrderResult & Timing & { secret: Uint8Array };

export function nextResult(overrides: Partial<OrderResult> = {}): SentResult {
  return {
    sentAt: 0,
    resultAt: 1,
    clientOrderId: 1n,
    orderSeq: 0n,
    filled: 0n,
    filledNotional: 0n,
    rested: 0n,
    cancelled: 0n,
    fee: 0n,
    kind: 10,
    status: RESULT_STATUS_CODE.done,
    code: 0,
    secret: new Uint8Array(16),
    ...overrides,
  } as unknown as SentResult;
}

/** A trading client over a fake session on the next layout. `view` is what the account reads as. */
export function nextSetup(
  options: {
    client?: Partial<TraderClientLike>;
    next?: Partial<NextLayoutSession>;
    view?: () => View;
    word?: number;
    gates?: number;
    marketSettings?: MarketSettingsLookup;
    now?: () => number;
  } = {},
) {
  const unused = async () => {
    throw new Error("unused");
  };
  const view = options.view ?? (() => nextView(0n));
  const calls = new NextLayoutCalls(PACKAGE_PROGRAM_ID, NEXT_PAGES);
  const client: TraderClientLike = {
    view: async () => view(),
    subscribeView: () => async () => {},
    placeOrder: unused,
    cancelOrder: unused,
    cancelAll: unused,
    syncView: unused,
    transferBetweenBalances: unused,
    ...options.client,
  };
  const gates = options.gates ?? ALL_GATES;
  const session: RollupSession = {
    owner: keypairOwnerSigner(Keypair.generate()),
    orderKeyPublicKeys: [],
    client,
    deployment: singleMarketDeployment(),
    tokenIndexBySymbol: new Map([["nUSD", 0]]),
    collateralToken: { mint: Keypair.generate().publicKey, custodyNonce: 0n },
    gate: Keypair.generate().publicKey,
    triggersLive: (gates & NEXT_GATE.attachedExits) !== 0,
    layout: watchLayout(async () => options.word ?? LAYOUT_WORD.next),
    limits: new Map([
      [
        0,
        {
          imBps: 1_000,
          mmBps: 500,
          takerFeeBps: 5,
          bandBps: 500,
          minSize: 1n,
          minNotional: 0n,
          positionCap: 4_000n,
          maxOpenOrders: 16,
        },
      ],
    ]),
    maintenanceMarginBps: new Map([[0, 500]]),
    next: {
      gates,
      profitWaitSeconds: 3_600,
      pages: NEXT_PAGES,
      calls,
      markets: new Map([[0, nextMarket()]]),
      readView: async () => nextRead(view()),
      ...options.next,
    },
    tokenExpiresAtMs: Number.MAX_SAFE_INTEGER,
    saveKeyCheckpoint: () => {},
    resyncKeys: () => {},
    close: () => {},
  };
  const storage = memoryStore();
  const rollup = new RollupTradingClient({
    simUrl: "http://sim.test",
    marketSettingsLookup:
      options.marketSettings ?? ((id) => (id === PERP_MARKET.id ? PERP_MARKET : undefined)),
    storage,
    buildSession: async () => session,
    now: options.now,
  });
  return { rollup, session, calls, storage };
}
