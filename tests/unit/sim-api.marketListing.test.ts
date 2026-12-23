import { describe, expect, it } from "vitest";
import { marketInfoSchema, marketsResponseSchema } from "@/lib/sim-api/schema";

const BARE = {
  id: "NSOL-PERP",
  kind: "perp",
  base: "SOL",
  quote: "nUSD",
  tickSize: "0.010000",
  lotSize: "0.001000",
  maxLeverage: 5,
  markPrice: "150.000000",
  markPriceUpdatedAtMs: 1_800_000_000_000,
  change24hPercent: 1.5,
  volume24h: "1000.000000",
  openInterest: "10.000000",
};

const LISTED = {
  ...BARE,
  id: "NGME-PERP",
  base: "GMEx",
  group: "stock",
  name: "GameStop",
  priceDecimals: 3,
  minOrderNotional: "1.000000",
  session: { open: false, nextChangeAtMs: 1_800_000_360_000 },
};

describe("a market as /v1/markets lists it", () => {
  it("reads a market sent without any of the listing fields, as an older service sends it", () => {
    const market = marketInfoSchema.parse(BARE);
    expect(market.group).toBeUndefined();
    expect(market.name).toBeUndefined();
    expect(market.priceDecimals).toBeUndefined();
    expect(market.minOrderNotional).toBeUndefined();
    expect(market.session).toBeUndefined();
  });

  it("reads every listing field when the service sends them", () => {
    const market = marketInfoSchema.parse(LISTED);
    expect(market).toMatchObject({
      group: "stock",
      name: "GameStop",
      priceDecimals: 3,
      minOrderNotional: "1.000000",
      session: { open: false, nextChangeAtMs: 1_800_000_360_000 },
    });
  });

  it("reads a session that never changes", () => {
    const market = marketInfoSchema.parse({
      ...BARE,
      session: { open: true, nextChangeAtMs: null },
    });
    expect(market.session).toEqual({ open: true, nextChangeAtMs: null });
  });

  it("keeps a market in a group this build does not know, rather than refusing the list", () => {
    const parsed = marketsResponseSchema.parse({
      network: "devnet",
      simulated: true,
      markets: [BARE, { ...LISTED, group: "bond" }],
    });
    expect(parsed.markets.map((market) => market.group)).toEqual([undefined, "bond"]);
  });

  it("keeps the first of each market id the service lists", () => {
    const parsed = marketsResponseSchema.parse({
      network: "devnet",
      simulated: true,
      markets: [LISTED, BARE, { ...LISTED, name: "Second GameStop" }, { ...BARE, maxLeverage: 2 }],
    });
    expect(parsed.markets.map((market) => market.id)).toEqual(["NGME-PERP", "NSOL-PERP"]);
    expect(parsed.markets[0].name).toBe("GameStop");
    expect(parsed.markets[1].maxLeverage).toBe(5);
  });

  it("refuses listing fields of the wrong shape", () => {
    expect(marketInfoSchema.safeParse({ ...BARE, priceDecimals: 2.5 }).success).toBe(false);
    expect(marketInfoSchema.safeParse({ ...BARE, priceDecimals: -1 }).success).toBe(false);
    expect(marketInfoSchema.safeParse({ ...BARE, minOrderNotional: 1 }).success).toBe(false);
    expect(marketInfoSchema.safeParse({ ...BARE, session: { open: "yes" } }).success).toBe(false);
  });
});
