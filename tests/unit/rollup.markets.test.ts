import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { marketMatchesChain, pinnedBaseDecimals } from "@/lib/rollup/markets";
import type { PublicDeployment } from "@/lib/rollup/deployment";
import { MARKET_KIND_CODE } from "@/lib/rollup/sdk";

const QUOTE_MINT = Keypair.generate().publicKey.toBase58();
const MINTS = [QUOTE_MINT];

const PERP: PublicDeployment["markets"][number] = {
  marketId: 0,
  symbol: "NSOL-PERP",
  kind: "perp",
  market: "",
  tape: "",
  priceFeed: "",
  baseToken: null,
  quoteToken: { symbol: "nUSD", mint: QUOTE_MINT, decimals: 6 },
  baseDecimals: 9,
  quoteDecimals: 6,
  lotSize: "1000000",
  tick: "100",
};

const CHAIN = {
  header: { tag: "nwmarket", ready: true, marketId: 0, bump: 0 },
  params: {
    marketId: 0,
    kind: MARKET_KIND_CODE.perp,
    baseLot: 1_000_000n,
    tick: 100n,
    baseToken: 0,
    quoteToken: 0,
  },
  baseSymbol: "NSOL",
  quoteSymbol: "NUSD",
  capacity: 1024,
} as never;

describe("marketMatchesChain", () => {
  it("accepts an entry that says what the market account says", () => {
    expect(marketMatchesChain(PERP, CHAIN, MINTS)).toBe(true);
  });

  it.each([
    ["base decimals", { baseDecimals: 12 }],
    ["lot", { lotSize: "1000" }],
    ["tick", { tick: "1" }],
    ["market id", { marketId: 1 }],
    ["kind", { kind: "spot" as const }],
    ["quote decimals", { quoteDecimals: 9 }],
    ["quote mint", { quoteToken: { symbol: "nUSD", mint: "other", decimals: 6 } }],
    ["unpinned market", { symbol: "NBTC-PERP" }],
  ])("refuses a different %s", (_field, change) => {
    expect(marketMatchesChain({ ...PERP, ...change }, CHAIN, MINTS)).toBe(false);
  });

  describe("the USDC deployment's SOL perpetual, followed as NSOL-PERP", () => {
    const USDC_PERP = { ...PERP, quoteToken: { symbol: "USDC", mint: QUOTE_MINT, decimals: 6 } };
    const USDC_CHAIN = { ...(CHAIN as object), baseSymbol: "SOL", quoteSymbol: "USDC" } as never;

    it("accepts it: base SOL, quote USDC at 6 decimals", () => {
      expect(marketMatchesChain(USDC_PERP, USDC_CHAIN, MINTS)).toBe(true);
    });

    it("refuses an entry that names another quote token than the account", () => {
      expect(marketMatchesChain(PERP, USDC_CHAIN, MINTS)).toBe(false);
      expect(marketMatchesChain(USDC_PERP, CHAIN, MINTS)).toBe(false);
    });

    it("refuses a quote token this build does not trade in", () => {
      const other = { ...(USDC_CHAIN as object), quoteSymbol: "USDT" } as never;
      const otherEntry = {
        ...USDC_PERP,
        quoteToken: { symbol: "USDT", mint: QUOTE_MINT, decimals: 6 },
      };
      expect(marketMatchesChain(otherEntry, other, MINTS)).toBe(false);
    });

    it("refuses a base asset the pin does not list", () => {
      const btc = { ...(USDC_CHAIN as object), baseSymbol: "BTC" } as never;
      expect(marketMatchesChain(USDC_PERP, btc, MINTS)).toBe(false);
    });
  });

  describe("a market only the launch table pins", () => {
    const LAUNCH = new Map([["BTC", 8]]);
    const BTC_PERP = { ...PERP, symbol: "NBTC-PERP", baseDecimals: 8 };
    const BTC_CHAIN = { ...(CHAIN as object), baseSymbol: "BTC" } as never;

    it("is refused where no launch table is given", () => {
      expect(marketMatchesChain(BTC_PERP, BTC_CHAIN, MINTS)).toBe(false);
    });

    it("is accepted by its account's base asset and the table's decimals", () => {
      expect(marketMatchesChain(BTC_PERP, BTC_CHAIN, MINTS, LAUNCH)).toBe(true);
    });

    it("is refused with other decimals than the table's, or a base the table does not list", () => {
      expect(marketMatchesChain({ ...BTC_PERP, baseDecimals: 9 }, BTC_CHAIN, MINTS, LAUNCH)).toBe(
        false,
      );
      const doge = { ...(CHAIN as object), baseSymbol: "DOGE" } as never;
      expect(marketMatchesChain(BTC_PERP, doge, MINTS, LAUNCH)).toBe(false);
    });

    it("leaves a market this build pins on its own pin", () => {
      expect(marketMatchesChain({ ...PERP, baseDecimals: 8 }, CHAIN, MINTS, LAUNCH)).toBe(false);
    });
  });

  it("only pins the markets this build trades", () => {
    expect(pinnedBaseDecimals("NSOL-PERP")).toBe(9);
    expect(pinnedBaseDecimals("NNVDA-PERP")).toBe(6);
    expect(pinnedBaseDecimals("NBTC-PERP")).toBeNull();
  });
});
