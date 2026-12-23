import { describe, expect, it } from "vitest";
import { fetchDeployment, type PublicDeployment } from "@/lib/rollup/deployment";
import { tradableHere } from "@/lib/rollup/markets";
import { MAINNET_PINS } from "@/lib/rollup/pins";

function deploymentMarket(marketId: number, symbol: string) {
  return {
    marketId,
    symbol,
    kind: "perp",
    market: `Market${marketId}11111111111111111111111111111111111`,
    tape: `Tape${marketId}111111111111111111111111111111111111`,
    priceFeed: `Feed${marketId}11111111111111111111111111111111111`,
    baseToken: null,
    quoteToken: { symbol: "USDC", mint: MAINNET_PINS.usdcMint, decimals: 6 },
    baseDecimals: 9,
    quoteDecimals: 6,
    lotSize: "1000000",
    tick: "1",
  };
}

function mainnetAnswer(markets: ReturnType<typeof deploymentMarket>[]) {
  return {
    network: "mainnet",
    programId: MAINNET_PINS.programId,
    solanaRpcUrl: "https://api.mainnet-beta.solana.com",
    rollupRpcUrl: "https://rollup.example",
    rollupWsUrl: "wss://rollup.example",
    exchange: "Exchange1111111111111111111111111111111111",
    stats: "Stats11111111111111111111111111111111111111",
    markets,
  };
}

let counter = 0;
function fetchMainnet(body: unknown): Promise<PublicDeployment> {
  const fetchFn = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  counter += 1;
  return fetchDeployment(
    `https://sim-view-only-${counter}.example`,
    { pins: MAINNET_PINS },
    fetchFn,
  );
}

describe("a market the service lists but this build cannot trade", () => {
  it("is view only when this build pins no such market, whatever the deployment says", async () => {
    const accepted = await fetchMainnet(mainnetAnswer([deploymentMarket(0, "NSOL-PERP")]));
    expect(tradableHere("NBTC-PERP", accepted)).toBe(false);
    expect(tradableHere("NBTC-PERP", null)).toBe(false);
  });

  it("stays out of a mainnet deployment whose market id the pins do not list, so it stays view only", async () => {
    const unlistedId = Math.max(...MAINNET_PINS.marketIds) + 1;
    const accepted = await fetchMainnet(
      mainnetAnswer([deploymentMarket(0, "NSOL-PERP"), deploymentMarket(unlistedId, "NNVDA-PERP")]),
    );
    expect(accepted.markets.map((market) => market.symbol)).toEqual(["NSOL-PERP"]);
    expect(tradableHere("NNVDA-PERP", accepted)).toBe(false);
  });

  it("is tradable once pinned and in the deployment", async () => {
    const accepted = await fetchMainnet(mainnetAnswer([deploymentMarket(0, "NSOL-PERP")]));
    expect(tradableHere("NSOL-PERP", accepted)).toBe(true);
  });

  it("is not called view only before the deployment has loaded", () => {
    expect(tradableHere("NSOL-PERP", null)).toBeNull();
  });
});
