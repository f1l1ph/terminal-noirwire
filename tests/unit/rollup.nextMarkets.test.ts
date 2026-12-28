import { describe, expect, it } from "vitest";
import {
  fundingOfExt,
  nextMarketOf,
  ratePerHourPpm,
  seatHoldingOf,
  sessionOfExt,
  windingDownToName,
  type NextMarketSource,
} from "@/lib/rollup/nextMarkets";
import { NEXT_SESSION } from "@/lib/rollup/sdkNext";

const PERP = 2;

const chain = (over: Partial<NextMarketSource["chain"]["params"]> = {}) =>
  ({
    baseSymbol: "SOL",
    quoteSymbol: "USDC",
    params: {
      marketId: 3,
      kind: PERP,
      tick: 10n,
      baseLot: 1_000_000n,
      imBps: 1_000,
      mmBps: 500,
      positionCap: 4_000n,
      openInterestCap: 90_000n,
      ...over,
    },
  }) as NextMarketSource["chain"];

const ext = (over: Partial<NonNullable<NextMarketSource["ext"]>> = {}) =>
  ({
    session: NEXT_SESSION.open,
    running: true,
    due: 1_800_000_600n,
    rateMicroBp: 1_000_000n,
    lastFundingTime: 1_800_000_000n,
    windDown: { price: 0n, shortLots: 0n },
    ...over,
  }) as NonNullable<NextMarketSource["ext"]>;

describe("a funding rate as the terminal shows it", () => {
  it("turns micro basis points per eight hours into parts per million per hour", () => {
    expect(ratePerHourPpm(1_000_000n)).toBe(12.5);
    expect(ratePerHourPpm(-8_000_000n)).toBe(-100);
    expect(ratePerHourPpm(0n)).toBe(0);
  });
});

describe("a market's funding from its extension", () => {
  it("gives the rate and the end of the step in progress", () => {
    expect(fundingOfExt(ext())).toEqual({
      ratePerHourPpm: 12.5,
      nextStepAtMs: 1_800_000_600_000,
      sessionOpen: true,
    });
  });

  it("says the session is closed when it is", () => {
    expect(fundingOfExt(ext({ session: NEXT_SESSION.closed }))?.sessionOpen).toBe(false);
  });

  it("is nothing while the clock does not run or has no step in progress", () => {
    expect(fundingOfExt(ext({ running: false }))).toBeNull();
    expect(fundingOfExt(ext({ due: 0n }))).toBeNull();
    expect(fundingOfExt(null)).toBeNull();
  });
});

describe("a market's session from its extension", () => {
  it("is open or closed as the extension stores it, and nothing without one", () => {
    expect(sessionOfExt(ext())).toBe("open");
    expect(sessionOfExt(ext({ session: NEXT_SESSION.closed }))).toBe("closed");
    expect(sessionOfExt(null)).toBeNull();
  });
});

describe("a market as the next layout's accounts state it", () => {
  it("carries the market account's own steps, margins and caps", () => {
    const market = nextMarketOf({ chain: chain(), row: null, ext: ext() });
    expect(market).toMatchObject({
      marketId: 3,
      baseSymbol: "SOL",
      quoteSymbol: "USDC",
      perp: true,
      tick: 10n,
      lot: 1_000_000n,
      imBps: 1_000,
      mmBps: 500,
      positionCap: 4_000n,
      openInterestCap: 90_000n,
      session: "open",
      settledAt: 0n,
    });
    expect(market.funding?.ratePerHourPpm).toBe(12.5);
  });

  it("takes the margins, the open interest cap and the settled time from the risk row when there is one", () => {
    const row = { imBps: 2_000, mmBps: 900, openInterestCap: 70_000n, settledAt: 55n };
    const market = nextMarketOf({ chain: chain(), row, ext: null });
    expect(market.imBps).toBe(2_000);
    expect(market.mmBps).toBe(900);
    expect(market.openInterestCap).toBe(70_000n);
    expect(market.settledAt).toBe(55n);
    expect(market.session).toBeNull();
    expect(market.funding).toBeNull();
  });

  it("carries the settlement price of a market being closed, and zero for any other", () => {
    const closing = ext({ windDown: { price: 14_250n, shortLots: 3n } });
    expect(nextMarketOf({ chain: chain(), row: null, ext: closing }).windDownPrice).toBe(14_250n);
    expect(nextMarketOf({ chain: chain(), row: null, ext: ext() }).windDownPrice).toBe(0n);
    expect(nextMarketOf({ chain: chain(), row: null, ext: null }).windDownPrice).toBe(0n);
  });
});

describe("the markets being closed that a withdrawal names", () => {
  const closing = (marketId: number, price = 100n) => ({ marketId, windDownPrice: price });
  const markets = [closing(0, 0n), closing(1), closing(2), closing(5)];

  it("lists those the seat holds a position on, in rising order", () => {
    expect(windingDownToName(markets, { held: [5, 0, 1], unlisted: false }, true)).toEqual([1, 5]);
  });

  it("lists every market being closed while the seat keeps positions its view does not list", () => {
    expect(windingDownToName(markets, { held: [], unlisted: true }, true)).toEqual([1, 2, 5]);
  });

  it("lists every market being closed when what the seat holds could not be read", () => {
    expect(windingDownToName(markets, null, true)).toEqual([1, 2, 5]);
  });

  it("lists none while the exchange states no sessions, since the program then refuses one named", () => {
    expect(windingDownToName(markets, { held: [1, 5], unlisted: true }, false)).toEqual([]);
  });

  it("lists none when no market is being closed", () => {
    expect(windingDownToName([closing(0, 0n)], { held: [0], unlisted: true }, true)).toEqual([]);
  });

  it("reads what the seat holds from its view: each position not flat, and whether more are kept beyond it", () => {
    const position = (marketId: number, base: bigint) => ({ marketId, base });
    expect(
      seatHoldingOf({
        view: { snapshot: { seat: { positions: [position(1, 4n), position(2, 0n)] } } },
        pooledPositions: 0,
      }),
    ).toEqual({ held: [1], unlisted: false });
    expect(
      seatHoldingOf({ view: { snapshot: { seat: { positions: [] } } }, pooledPositions: 2 }),
    ).toEqual({ held: [], unlisted: true });
  });
});
