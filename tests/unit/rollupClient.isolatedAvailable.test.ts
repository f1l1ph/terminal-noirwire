import { describe, expect, it } from "vitest";
import type { View } from "@/lib/rollup/sdk";
import { NEXT_GATE } from "@/lib/rollup/sdkNext";
import type { MarketInfo } from "@/lib/market-data/types";
import { chainMarginAdapter } from "@/lib/trading/chainAdapters";
import { crossPositions, marginLookup } from "@/lib/trading/positionRisk";
import { ALL_GATES, NEXT_WALLET, nextRead, nextSetup } from "./support/nextLayoutFixtures";
import { deploymentMarket, PERP_MARKET, USDC } from "./support/rollupFixtures";

const NO_CALLS = {
  setMarginMode: async () => ({ ok: true as const }),
  moveIsolatedMargin: async () => ({ ok: true as const }),
  repayIsolatedDebt: async () => ({ ok: true as const }),
};

const ETH_MARKET: MarketInfo = { ...PERP_MARKET, id: "NETH-PERP", base: "ETH" };

const emptySlot = { base: 0n, quote: 0n, openBidLots: 0n, openAskLots: 0n };

/**
 * A seat with 200 nUSD of collateral: a long of 10 SOL bought for 1,000 in
 * inline slot 0, and a short of 1 ETH sold for 2,000 in inline slot 1. A lot
 * of either is 0.001.
 */
function seatView(): View {
  return {
    orderKeys: [],
    resultsWritten: 1,
    results: [],
    seatRecorded: true,
    snapshotOld: false,
    snapshot: {
      seat: {
        collateral: 200n * USDC,
        spot: [],
        positions: [
          { ...emptySlot, marketId: 0, slot: 0, base: 10_000n, quote: -1000n * USDC },
          { ...emptySlot, marketId: 1, slot: 1, base: -1_000n, quote: 2000n * USDC },
        ],
      },
      marketId: 1,
      orders: [],
      triggerStatus: null,
    },
  } as unknown as View;
}

/** The account as it reads with SOL and ETH at these marks, ETH held in isolated margin with 400 of its own unless `isolatedMask` says otherwise. */
async function accountAt(sol: string, eth: string, isolatedMask = 0b10, gates = ALL_GATES) {
  const view = seatView();
  const markedAt = Date.now();
  const settings: Record<string, MarketInfo> = {
    [PERP_MARKET.id]: { ...PERP_MARKET, markPrice: sol, markPriceUpdatedAtMs: markedAt },
    [ETH_MARKET.id]: { ...ETH_MARKET, markPrice: eth, markPriceUpdatedAtMs: markedAt },
  };
  const { rollup, session } = nextSetup({
    view: () => view,
    gates,
    marketSettings: (id) => settings[id],
    next: {
      readView: async () =>
        nextRead(view, { isolatedMask, bucketCash: { marketId: 1, cash: 400n * USDC } }),
    },
  });
  session.deployment = {
    ...session.deployment,
    markets: [...session.deployment.markets, deploymentMarket(1, ETH_MARKET.id, 9, "1000000")],
  };
  const limits = session.limits?.get(0);
  if (!limits) throw new Error("expected the SOL market's limits");
  session.limits = new Map([
    [0, limits],
    [1, limits],
  ]);
  session.maintenanceMarginBps = new Map([
    [0, 500],
    [1, 500],
  ]);
  const state = await rollup.fetchState(NEXT_WALLET);
  const chain = await rollup.chainMarkets(NEXT_WALLET);
  return { state, chain, settings };
}

async function collateralAt(sol: string, eth: string, isolatedMask = 0b10) {
  return (await accountAt(sol, eth, isolatedMask)).state.collateral;
}

describe("the collateral available beside an isolated position", () => {
  const cases = [
    { name: "cross in profit, isolated in profit", sol: "110", eth: "1800", available: "190" },
    { name: "cross in profit, isolated in loss", sol: "110", eth: "2200", available: "190" },
    { name: "cross in loss, isolated in profit", sol: "90", eth: "1800", available: "10" },
    { name: "cross in loss, isolated in loss", sol: "90", eth: "2200", available: "10" },
  ];
  for (const at of cases) {
    it(`counts only the collateral and the cross position: ${at.name}`, async () => {
      // Cross equity 200 + 10 * (mark - 100), less 10% initial margin on the SOL long alone.
      const collateral = await collateralAt(at.sol, at.eth);
      expect(collateral).toMatchObject({
        total: "200.000000",
        available: `${at.available}.000000`,
        transferable: `${at.available}.000000`,
      });
      expect(collateral?.availableUnknown).toBeUndefined();
    });
  }

  it("is not reduced by an isolated loss that runs past the position's own margin", async () => {
    // At 2,500 the ETH short has lost 500, 100 more than its margin of 400.
    expect(await collateralAt("110", "2500")).toMatchObject({
      available: "190.000000",
      transferable: "190.000000",
    });
  });

  it("leaves out exactly the positions the cards show isolated, with the switch on or off", async () => {
    for (const gates of [ALL_GATES, ALL_GATES & ~NEXT_GATE.isolatedMargin]) {
      const { state, chain, settings } = await accountAt("110", "2200", 0b10, gates);
      expect(state.collateral?.available).toBe("190.000000");
      const adapter = chainMarginAdapter(chain, state, NO_CALLS);
      const marginOf = marginLookup(adapter, (id) => settings[id]);
      const cross = crossPositions(Object.values(state.positions), marginOf);
      expect(cross.map((position) => position.market)).toEqual([PERP_MARKET.id]);
      expect(marginOf(ETH_MARKET.id).mode).toBe("isolated");
    }
  });

  it("counts both positions while both are cross", async () => {
    // Equity 200 + 100 + 200 = 500, less initial margin of 110 and 180.
    expect(await collateralAt("110", "1800", 0)).toMatchObject({
      available: "210.000000",
      reserved: "290.000000",
      transferable: "200.000000",
    });
  });
});
